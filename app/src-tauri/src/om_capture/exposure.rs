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
        confirmed &= read_back == Some(change.value);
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
            .map_err(|_| "connect")?;
        let info = camera.data(0x1001, &[], 64 * 1024).map_err(|_| "connect")?;
        if !supported_model(&info).map_err(|_| "connect")? {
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
