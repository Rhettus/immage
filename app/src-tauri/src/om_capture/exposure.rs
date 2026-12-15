use super::{parse_connection, preview, supported_model, Camera, CameraUse, OmConnection, OK};
use std::io;
use std::time::{Duration, Instant};

#[derive(Clone, Copy, serde::Deserialize, specta::Type)]
pub(crate) enum OmExposureProperty {
    Shutter,
    Aperture,
    Iso,
    WhiteBalance,
    HighRes,
    ExposureComp,
    FocusMode,
    DriveMode,
    Metering,
}

impl OmExposureProperty {
    fn index(self) -> usize {
        match self {
            Self::Shutter => 0,
            Self::Aperture => 1,
            Self::Iso => 2,
            Self::WhiteBalance => 3,
            Self::HighRes => 4,
            Self::ExposureComp => 5,
            Self::FocusMode => 6,
            Self::DriveMode => 7,
            Self::Metering => 8,
        }
    }

    fn descriptor(self) -> (u16, u16) {
        match self {
            Self::Shutter => (0x500d, 6),
            // The OM-1 Mark II reports the lens setting through the Olympus
            // aperture property, in tenths of an f-number.
            Self::Aperture => (0xd002, 4),
            Self::Iso => (0x500f, 4),
            Self::WhiteBalance => (0xd01e, 4),
            Self::HighRes => (0xd1b9, 4),
            // Signed two's-complement u16 thousandths of EV (e.g. 65236 = -0.3 EV).
            Self::ExposureComp => (0xd008, 4),
            Self::FocusMode => (0xd003, 4),
            Self::DriveMode => (0xd009, 4),
            Self::Metering => (0xd004, 4),
        }
    }
}

#[derive(serde::Serialize, specta::Type)]
pub(crate) struct OmExposureValue {
    pub(crate) current: u32,
    pub(crate) choices: Vec<u32>,
}

#[derive(serde::Serialize, specta::Type)]
pub(crate) struct OmExposure {
    pub(crate) shutter: Option<OmExposureValue>,
    pub(crate) aperture: Option<OmExposureValue>,
    pub(crate) iso: Option<OmExposureValue>,
    pub(crate) white_balance: Option<OmExposureValue>,
    pub(crate) high_res: Option<OmExposureValue>,
    pub(crate) exposure_comp: Option<OmExposureValue>,
    pub(crate) focus_mode: Option<OmExposureValue>,
    pub(crate) drive_mode: Option<OmExposureValue>,
    pub(crate) metering: Option<OmExposureValue>,
    pub(crate) mode: Option<u32>,
    pub(crate) confirmed: bool,
}

pub(super) fn parse_descriptor(data: &[u8], code: u16, datatype: u16) -> Option<OmExposureValue> {
    let header = data.get(..5)?;
    if header[..2] != code.to_le_bytes() || header[2..4] != datatype.to_le_bytes() {
        return None;
    }
    let width = if datatype == 6 { 4 } else { 2 };
    let read = |bytes: &[u8]| {
        let mut value = [0; 4];
        value[..width].copy_from_slice(bytes);
        u32::from_le_bytes(value)
    };
    let current = read(data.get(5 + width..5 + 2 * width)?);
    let mut choices = Vec::new();
    let form = data.get(5 + 2 * width..)?;
    if header[4] == 1 {
        match form {
            [2, lo, hi, values @ ..] => {
                let count = usize::from(u16::from_le_bytes([*lo, *hi]));
                // Some descriptors append data after the declared list.
                if let Some(declared) = values.get(..count * width) {
                    choices.extend(declared.chunks_exact(width).map(read));
                }
            }
            [1, values @ ..] if values.len() == 3 * width => {
                let min = read(&values[..width]);
                let max = read(&values[width..2 * width]);
                let step = read(&values[2 * width..]);
                if let Some(count) = max.checked_sub(min).and_then(|span| span.checked_div(step)) {
                    if count < 512 {
                        choices.extend((0..=count).map(|index| min + index * step));
                    }
                }
            }
            _ => {}
        }
    }
    choices.sort_unstable();
    choices.dedup();
    Some(OmExposureValue { current, choices })
}

fn descriptor(camera: &mut Camera, code: u16, datatype: u16) -> Option<OmExposureValue> {
    let data = camera.data(0x1014, &[u32::from(code)], 4096).ok()?;
    parse_descriptor(&data, code, datatype)
}

fn read_setting(camera: &mut Camera, property: OmExposureProperty) -> Option<OmExposureValue> {
    let (code, datatype) = property.descriptor();
    descriptor(camera, code, datatype)
}

/// PTP DevicePropNotSupported. The OM-1 Mark II answers it over USB to a
/// SetDevicePropValue on the standard shutter (0x500D) and ISO (0x500F)
/// properties, which it accepts over Wi-Fi.
const NOT_SUPPORTED: u16 = 0x200a;
/// The Olympus shutter speed, `numerator << 16 | denominator` seconds.
const VENDOR_SHUTTER: u16 = 0xd01c;
/// The Olympus ISO: libgphoto2's 0xD007 on older bodies, 0xD1C0 on the
/// OM-1 Mark II (it reads the camera's ISO and offers 31 choices to
/// 0x500F's 25; 0xD1C1 and 0xD1C2 beside it read 6400 and 200). Any other
/// body's is found by `find_vendor_iso`.
const VENDOR_ISO: [u16; 2] = [0xd007, 0xd1c0];
/// The ISO property found on this camera: None until searched, then
/// Some(None) when nothing matched. Held only to read or store, never
/// across camera I/O.
static FOUND_ISO: std::sync::Mutex<Option<Option<u16>>> = std::sync::Mutex::new(None);
/// Vendor properties known to mean something else, skipped by the search.
const KNOWN_VENDOR: [u16; 13] = [
    0xd002, 0xd003, 0xd004, 0xd008, 0xd009, 0xd01c, 0xd01e, 0xd1b9, 0xd0dc, 0xd052, 0xd06d,
    0xd121, 0xd051,
];

/// Whether `candidate` is the vendor twin of the standard ISO setting:
/// at the same value, offering most of the numeric ISOs it offers (the
/// vendor list may add extended ISOs or code Auto differently).
pub(super) fn iso_twin(standard: &OmExposureValue, candidate: &OmExposureValue) -> bool {
    let numeric: Vec<u32> = standard.choices.iter().copied().filter(|&v| v < 0xfff0).collect();
    let shared = numeric.iter().filter(|v| candidate.choices.contains(v)).count();
    candidate.current == standard.current && numeric.len() >= 3 && shared * 5 >= numeric.len() * 4
}

/// Searches the camera's vendor properties for its ISO, once per run of the app.
fn find_vendor_iso(camera: &mut Camera) -> Option<u16> {
    if let Some(found) = *FOUND_ISO.lock().unwrap_or_else(|e| e.into_inner()) {
        return found;
    }
    let standard = read_setting(camera, OmExposureProperty::Iso)?;
    let info = camera.data(0x1001, &[], 64 * 1024).ok()?;
    let codes = super::device_properties(&info).ok()?;
    let mut found = None;
    let mut seen = Vec::new();
    for code in codes
        .into_iter()
        .filter(|code| *code >= 0xd000 && !KNOWN_VENDOR.contains(code))
    {
        let Some((_, candidate)) = vendor_setting(camera, code) else { continue };
        seen.push(format!("{code:04x}={}/{}", candidate.current, candidate.choices.len()));
        if iso_twin(&standard, &candidate) {
            super::trace::note(&format!(
                "[exposure] vendor iso candidate {code:04x}: current {}, {} choices",
                candidate.current,
                candidate.choices.len()
            ));
            found.get_or_insert(code);
        }
    }
    super::trace::note(&format!(
        "[exposure] vendor iso search for {} ({} choices): {found:04x?}; checked {}",
        standard.current,
        standard.choices.len(),
        seen.join(" ")
    ));
    *FOUND_ISO.lock().unwrap_or_else(|e| e.into_inner()) = Some(found);
    found
}

/// Whether a property the camera reports as changed (event 0xC108) is one
/// the exposure panel shows, standard or vendor twin, or the mode.
pub(super) fn shown(code: u16) -> bool {
    code == 0x500e
        || code == VENDOR_SHUTTER
        || VENDOR_ISO.contains(&code)
        || matches!(*FOUND_ISO.lock().unwrap_or_else(|e| e.into_inner()), Some(Some(found)) if found == code)
        || ALL.iter().any(|property| property.descriptor().0 == code)
        || super::more::MORE.contains(&code)
}

const ALL: [OmExposureProperty; 9] = [
    OmExposureProperty::Shutter,
    OmExposureProperty::Aperture,
    OmExposureProperty::Iso,
    OmExposureProperty::WhiteBalance,
    OmExposureProperty::HighRes,
    OmExposureProperty::ExposureComp,
    OmExposureProperty::FocusMode,
    OmExposureProperty::DriveMode,
    OmExposureProperty::Metering,
];

/// Reads a vendor descriptor whatever datatype the camera gives it.
fn vendor_setting(camera: &mut Camera, code: u16) -> Option<(Vec<u8>, OmExposureValue)> {
    let data = camera.data(0x1014, &[u32::from(code)], 4096).ok()?;
    let datatype = u16::from_le_bytes([*data.get(2)?, *data.get(3)?]);
    let setting = parse_descriptor(&data, code, datatype)?;
    Some((data, setting))
}

fn vendor_current(camera: &mut Camera, code: u16) -> Option<u32> {
    vendor_setting(camera, code).map(|(_, setting)| setting.current)
}

/// An Olympus shutter value in 0x500D's units, ten-thousandths of a second.
/// Bulb, Time and Composite (numerator 0xFFFF) have no duration.
fn vendor_shutter_units(value: u32) -> Option<u32> {
    let (numerator, denominator) = (u64::from(value >> 16), u64::from(value & 0xffff));
    if numerator == 0xffff || denominator == 0 {
        return None;
    }
    u32::try_from((numerator * 10_000 + denominator / 2) / denominator).ok()
}

/// The vendor choice that means `value`, a 0x500D or 0x500F value.
pub(super) fn vendor_choice(property: OmExposureProperty, value: u32, choices: &[u32]) -> Option<u32> {
    match property {
        OmExposureProperty::Iso => choices.contains(&value).then_some(value),
        // Rounding to whole ten-thousandths differs between the two lists
        // (1/3 s is 3333 or 3334), so take the nearest within 3%.
        OmExposureProperty::Shutter => choices
            .iter()
            .filter_map(|&choice| Some((choice, vendor_shutter_units(choice)?)))
            .map(|(choice, units)| (choice, units.abs_diff(value)))
            .filter(|&(_, off)| u64::from(off) * 100 <= u64::from(value) * 3)
            .min_by_key(|&(_, off)| off)
            .map(|(choice, _)| choice),
        _ => None,
    }
}

/// Writes shutter or ISO through the Olympus property after the camera
/// refused the standard one. Returns the code and value written.
fn write_vendor(camera: &mut Camera, property: OmExposureProperty, value: u32) -> Option<(u16, u32)> {
    let code = match property {
        OmExposureProperty::Shutter => VENDOR_SHUTTER,
        OmExposureProperty::Iso => {
            let standard = read_setting(camera, OmExposureProperty::Iso)?;
            let known = VENDOR_ISO.into_iter().find(|&code| {
                vendor_setting(camera, code).is_some_and(|(_, setting)| setting.current == standard.current)
            });
            match known {
                Some(code) => code,
                None => find_vendor_iso(camera)?,
            }
        }
        _ => return None,
    };
    let Some((data, setting)) = vendor_setting(camera, code) else {
        super::trace::note(&format!("[exposure] vendor {code:04x}: no descriptor"));
        return None;
    };
    let head: String = data.iter().take(24).map(|b| format!("{b:02x}")).collect();
    super::trace::note(&format!(
        "[exposure] vendor {code:04x}: current {:#x}, {} choices, {} bytes, head {head}",
        setting.current,
        setting.choices.len(),
        data.len()
    ));
    let Some(choice) = vendor_choice(property, value, &setting.choices) else {
        super::trace::note(&format!(
            "[exposure] vendor {code:04x}: no choice for {value} among {:?}",
            setting.choices
        ));
        return None;
    };
    let datatype = u16::from_le_bytes([data[2], data[3]]);
    let width = if datatype == 6 { 4 } else { 2 };
    let bytes = choice.to_le_bytes();
    let written = camera.exchange(0x1016, &[u32::from(code)], Some(&bytes[..width]), io::sink(), 0);
    super::trace::note(&format!(
        "[exposure] vendor set {code:04x} = {choice:#x}: {}",
        match &written {
            Ok(status) => format!("camera answered {status:04x}"),
            Err(e) => format!("error {:?}", e.kind()),
        }
    ));
    matches!(written, Ok(OK)).then_some((code, choice))
}

#[derive(Clone, serde::Deserialize, specta::Type)]
pub(crate) struct OmExposureChange {
    pub(crate) property: OmExposureProperty,
    pub(crate) value: u32,
}

#[derive(Default)]
pub(super) struct ExposureCache {
    choices: [Option<Vec<u32>>; 9],
}

pub(super) fn run_on_camera(
    camera: &mut Camera,
    change: Option<OmExposureChange>,
    cache: Option<&mut ExposureCache>,
) -> OmExposure {
    let mut confirmed = true;
    let mut vendor_written = None;
    if let Some(change) = &change {
        let (code, datatype) = change.property.descriptor();
        let cached_allowed = cache
            .as_deref()
            .and_then(|c| c.choices[change.property.index()].as_deref())
            .map(|choices| choices.contains(&change.value));
        let allowed = match cached_allowed {
            Some(true) => true,
            _ => read_setting(camera, change.property)
                .is_some_and(|setting| setting.choices.contains(&change.value)),
        };
        let bytes = change.value.to_le_bytes();
        let width = if datatype == 6 { 4 } else { 2 };
        let written = allowed.then(|| {
            camera.exchange(0x1016, &[u32::from(code)], Some(&bytes[..width]), io::sink(), 0)
        });
        super::trace::note(&format!(
            "[exposure] set {:04x} = {} ({}): {}",
            code,
            change.value,
            match cached_allowed {
                Some(true) => "allowed, cached",
                _ if allowed => "allowed",
                _ => "not among the camera's choices",
            },
            match &written {
                None => "not written".to_owned(),
                Some(Ok(status)) => format!("camera answered {status:04x}"),
                Some(Err(e)) => format!("error {:?}", e.kind()),
            }
        ));
        confirmed = matches!(written, Some(Ok(OK)));
        if matches!(written, Some(Ok(NOT_SUPPORTED))) {
            vendor_written = write_vendor(camera, change.property, change.value);
            confirmed = vendor_written.is_some();
        }
    }
    let shutter = read_setting(camera, OmExposureProperty::Shutter);
    let aperture = read_setting(camera, OmExposureProperty::Aperture);
    let iso = read_setting(camera, OmExposureProperty::Iso);
    let white_balance = read_setting(camera, OmExposureProperty::WhiteBalance);
    let high_res = read_setting(camera, OmExposureProperty::HighRes);
    let exposure_comp = read_setting(camera, OmExposureProperty::ExposureComp);
    let focus_mode = read_setting(camera, OmExposureProperty::FocusMode);
    let drive_mode = read_setting(camera, OmExposureProperty::DriveMode);
    let metering = read_setting(camera, OmExposureProperty::Metering);
    let mode = descriptor(camera, 0x500e, 4).map(|value| value.current);
    if let Some(cache) = cache {
        for (property, setting) in [
            (OmExposureProperty::Shutter, &shutter),
            (OmExposureProperty::Aperture, &aperture),
            (OmExposureProperty::Iso, &iso),
            (OmExposureProperty::WhiteBalance, &white_balance),
            (OmExposureProperty::HighRes, &high_res),
            (OmExposureProperty::ExposureComp, &exposure_comp),
            (OmExposureProperty::FocusMode, &focus_mode),
            (OmExposureProperty::DriveMode, &drive_mode),
            (OmExposureProperty::Metering, &metering),
        ] {
            cache.choices[property.index()] = setting.as_ref().map(|s| s.choices.clone());
        }
    }
    let unread: Vec<&str> = [
        ("shutter", shutter.is_none()),
        ("aperture", aperture.is_none()),
        ("iso", iso.is_none()),
        ("wb", white_balance.is_none()),
        ("high_res", high_res.is_none()),
        ("ev", exposure_comp.is_none()),
        ("focus", focus_mode.is_none()),
        ("drive", drive_mode.is_none()),
        ("metering", metering.is_none()),
        ("mode", mode.is_none()),
    ]
    .into_iter()
    .filter_map(|(name, missing)| missing.then_some(name))
    .collect();
    if !unread.is_empty() {
        super::trace::note(&format!("[exposure] could not read: {}", unread.join(", ")));
    }
    if let Some(change) = change {
        let current = match change.property {
            OmExposureProperty::Shutter => &shutter,
            OmExposureProperty::Aperture => &aperture,
            OmExposureProperty::Iso => &iso,
            OmExposureProperty::WhiteBalance => &white_balance,
            OmExposureProperty::HighRes => &high_res,
            OmExposureProperty::ExposureComp => &exposure_comp,
            OmExposureProperty::FocusMode => &focus_mode,
            OmExposureProperty::DriveMode => &drive_mode,
            OmExposureProperty::Metering => &metering,
        };
        let read_back = current.as_ref().map(|setting| setting.current);
        // After a vendor write the standard property may lag or stay put;
        // the vendor property's own read-back is then the confirmation.
        let vendor_back = vendor_written
            .map(|(code, written)| vendor_current(camera, code) == Some(written));
        confirmed &= read_back == Some(change.value) || vendor_back == Some(true);
        super::trace::note(&format!(
            "[exposure] read back {:?}, confirmed {confirmed}",
            read_back
        ));
    }
    OmExposure {
        shutter,
        aperture,
        iso,
        white_balance,
        high_res,
        exposure_comp,
        focus_mode,
        drive_mode,
        metering,
        mode,
        confirmed,
    }
}

pub(crate) async fn om_exposure(
    app: tauri::AppHandle,
    connection: OmConnection,
    change: Option<OmExposureChange>,
) -> Result<OmExposure, String> {
    let target = parse_connection(connection)?;
    match preview::try_exposure(change.clone()).await {
        preview::SessionDispatch::Completed(result) => return result.map_err(str::to_owned),
        preview::SessionDispatch::Inactive => {}
    }
    let recovery = preview::recovery_path(&app)?;
    // Reuse camera ownership. Exposure I/O runs off the event loop and
    // releases the camera before capture or live view can start.
    tauri::async_runtime::spawn_blocking(move || {
        let _owner = CameraUse::acquire()?;
        if recovery.try_exists().unwrap_or(true) {
            return Err("recovery");
        }
        let mut camera = Camera::connect(&target, Instant::now() + Duration::from_secs(20))
            .map_err(|e| super::connect_error(&e))?;
        let info = camera.data(0x1001, &[], 64 * 1024).map_err(|_| "connect")?;
        let Ok(supported) = supported_model(&info) else {
            camera.close_on_drop();
            return Err("connect");
        };
        if !supported {
            camera.close_on_drop();
            return Err("unsupported");
        }
        camera.open_session(false).map_err(|_| "connect")?;
        Ok(run_on_camera(&mut camera, change, None))
    })
    .await
    .map_err(|_| "connect")?
    .map_err(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aperture_uses_the_olympus_descriptor() {
        let (code, datatype) = OmExposureProperty::Aperture.descriptor();
        let data = [
            0x02, 0xd0, 4, 0, 1, 0, 0, 40, 0, 2, 3, 0, 35, 0, 40, 0, 45, 0,
        ];
        let aperture = parse_descriptor(&data, code, datatype).unwrap();
        assert_eq!(aperture.current, 40);
        assert_eq!(aperture.choices, [35, 40, 45]);
    }

    #[test]
    fn exposure_descriptor_only_offers_complete_writable_choices() {
        let mut iso = [0x0f, 0x50, 4, 0, 1, 100, 0, 200, 0, 2, 2, 0, 200, 0, 144, 1];
        let setting = parse_descriptor(&iso, 0x500f, 4).unwrap();
        assert_eq!(setting.current, 200);
        assert_eq!(setting.choices, [200, 400]);

        let mut padded = iso.to_vec();
        padded.extend(800u16.to_le_bytes());
        assert_eq!(
            parse_descriptor(&padded, 0x500f, 4).unwrap().choices,
            [200, 400]
        );

        assert!(parse_descriptor(&iso[..15], 0x500f, 4)
            .unwrap()
            .choices
            .is_empty());
        iso[4] = 0;
        assert!(parse_descriptor(&iso, 0x500f, 4)
            .unwrap()
            .choices
            .is_empty());
        assert!(parse_descriptor(&iso, 0x5007, 4).is_none());
    }

    #[test]
    fn vendor_choice_maps_standard_values_to_olympus_ones() {
        let shutter = |n: u32, d: u32| n << 16 | d;
        let choices = [
            shutter(1, 8000),
            shutter(1, 160),
            shutter(1, 60),
            shutter(1, 30),
            shutter(1, 3),
            shutter(1, 1),
            shutter(60, 1),
            0xffff_fffc, // Bulb
        ];
        let pick = |value| vendor_choice(OmExposureProperty::Shutter, value, &choices);
        assert_eq!(pick(62), Some(shutter(1, 160)));
        assert_eq!(pick(166), Some(shutter(1, 60)));
        assert_eq!(pick(333), Some(shutter(1, 30)));
        assert_eq!(pick(3334), Some(shutter(1, 3)));
        assert_eq!(pick(10_000), Some(shutter(1, 1)));
        assert_eq!(pick(600_000), Some(shutter(60, 1)));
        assert_eq!(pick(1), Some(shutter(1, 8000)));
        assert_eq!(pick(80), None, "1/125 is not among the choices");
        assert_eq!(vendor_shutter_units(0xffff_fffc), None);

        let isos = [200, 400, 800, 1600, 0xffff];
        let iso = |value| vendor_choice(OmExposureProperty::Iso, value, &isos);
        assert_eq!(iso(800), Some(800));
        assert_eq!(iso(0xffff), Some(0xffff));
        assert_eq!(iso(640), None);
        assert_eq!(vendor_choice(OmExposureProperty::Aperture, 40, &[40]), None);
    }

    #[test]
    fn device_properties_reads_the_third_array() {
        let mut info = vec![100, 0, 6, 0, 0, 0, 100, 0];
        info.extend([2, b'O', 0, 0, 0]); // vendor description "O"
        info.extend([0, 0]); // functional mode
        let array = |codes: &[u16]| {
            let mut bytes = (codes.len() as u32).to_le_bytes().to_vec();
            codes.iter().for_each(|c| bytes.extend(c.to_le_bytes()));
            bytes
        };
        info.extend(array(&[0x1001, 0x1014]));
        info.extend(array(&[0xc108]));
        info.extend(array(&[0x500d, 0xd002, 0xd0f3]));
        info.extend(array(&[]));
        assert_eq!(super::super::device_properties(&info).unwrap(), [0x500d, 0xd002, 0xd0f3]);
        assert!(super::super::device_properties(&info[..20]).is_err());
    }

    #[test]
    fn iso_twin_needs_the_same_value_and_every_numeric_choice() {
        let value = |current, choices: &[u32]| OmExposureValue { current, choices: choices.to_vec() };
        let standard = value(1600, &[200, 400, 800, 1600, 0xffff]);
        assert!(iso_twin(&standard, &value(1600, &[64, 200, 400, 800, 1600, 3200])));
        assert!(!iso_twin(&standard, &value(800, &[200, 400, 800, 1600])), "another value");
        assert!(!iso_twin(&standard, &value(1600, &[400, 800, 1600])), "a choice missing");
        assert!(!iso_twin(&value(1, &[1, 2]), &value(1, &[1, 2])), "too few to tell");
    }

    #[test]
    fn shown_covers_the_panel_and_skips_live_view_properties() {
        for code in [0x500d, 0xd01c, 0x500f, 0xd1c0, 0xd002, 0xd009, 0xd1b9, 0x500e, 0xd0ad, 0xd1d0] {
            assert!(shown(code), "{code:04x}");
        }
        for code in [0xd121, 0xd122, 0xd084, 0xd06d] {
            assert!(!shown(code), "{code:04x}");
        }
    }

    fn u16_enum_descriptor(code: u16, datatype: u16, current: u16, choices: &[u16]) -> Vec<u8> {
        let mut data = Vec::with_capacity(12 + choices.len() * 2);
        data.extend(code.to_le_bytes());
        data.extend(datatype.to_le_bytes());
        data.push(1);
        data.extend(0u16.to_le_bytes());
        data.extend(current.to_le_bytes());
        data.push(2);
        data.extend((choices.len() as u16).to_le_bytes());
        for &choice in choices {
            data.extend(choice.to_le_bytes());
        }
        data
    }

    #[test]
    fn exposure_comp_parses_twos_complement_thousandths_of_ev() {
        let (code, datatype) = OmExposureProperty::ExposureComp.descriptor();
        assert_eq!((code, datatype), (0xd008, 4));
        let data = u16_enum_descriptor(code, datatype, 65236, &[60536, 65236, 0, 300, 5000]);
        let parsed = parse_descriptor(&data, code, datatype).unwrap();
        assert_eq!(parsed.current, 65236);
        assert_eq!(parsed.choices, [0, 300, 5000, 60536, 65236]);
    }

    #[test]
    fn focus_drive_and_metering_descriptors_parse_enum_choices() {
        for (property, expected_code, current, choices) in [
            (OmExposureProperty::FocusMode, 0xd003, 2u16, &[1u16, 2, 3, 4, 5][..]),
            (OmExposureProperty::DriveMode, 0xd009, 1u16, &[1u16, 2, 3, 4][..]),
            (OmExposureProperty::Metering, 0xd004, 5u16, &[1u16, 2, 3, 4, 5][..]),
        ] {
            let (code, datatype) = property.descriptor();
            assert_eq!((code, datatype), (expected_code, 4));
            let data = u16_enum_descriptor(code, datatype, current, choices);
            let parsed = parse_descriptor(&data, code, datatype).unwrap();
            assert_eq!(parsed.current, u32::from(current));
            assert_eq!(
                parsed.choices,
                choices.iter().map(|&c| u32::from(c)).collect::<Vec<_>>()
            );
        }
    }
}
