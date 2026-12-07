use super::{connection_settings, preview, supported_model, Camera, CameraUse, OK};
use std::io;
use std::time::{Duration, Instant};

#[derive(Clone, Copy, serde::Deserialize, specta::Type)]
pub(crate) enum OmExposureProperty {
    Shutter,
    Aperture,
    Iso,
    WhiteBalance,
    HighRes,
}

impl OmExposureProperty {
    fn index(self) -> usize {
        match self {
            Self::Shutter => 0,
            Self::Aperture => 1,
            Self::Iso => 2,
            Self::WhiteBalance => 3,
            Self::HighRes => 4,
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
        }
    }
}

#[derive(serde::Serialize, specta::Type)]
pub(crate) struct OmExposureValue {
    current: u32,
    pub(super) choices: Vec<u32>,
}

#[derive(serde::Serialize, specta::Type)]
pub(crate) struct OmExposure {
    shutter: Option<OmExposureValue>,
    aperture: Option<OmExposureValue>,
    iso: Option<OmExposureValue>,
    white_balance: Option<OmExposureValue>,
    high_res: Option<OmExposureValue>,
    mode: Option<u32>,
    confirmed: bool,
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
    property: OmExposureProperty,
    value: u32,
}

#[derive(Default)]
pub(super) struct ExposureCache {
    choices: [Option<Vec<u32>>; 5],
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
        confirmed = allowed
            && matches!(
                camera.exchange(
                    0x1016,
                    &[u32::from(code)],
                    Some(&bytes[..width]),
                    io::sink(),
                    0
                ),
                Ok(OK)
            );
    }
    let shutter = read_setting(camera, OmExposureProperty::Shutter);
    let aperture = read_setting(camera, OmExposureProperty::Aperture);
    let iso = read_setting(camera, OmExposureProperty::Iso);
    let white_balance = read_setting(camera, OmExposureProperty::WhiteBalance);
    let high_res = read_setting(camera, OmExposureProperty::HighRes);
    let mode = descriptor(camera, 0x500e, 4).map(|value| value.current);
    if let Some(cache) = cache {
        cache.choices[0] = shutter.as_ref().map(|s| s.choices.clone());
        cache.choices[1] = aperture.as_ref().map(|s| s.choices.clone());
        cache.choices[2] = iso.as_ref().map(|s| s.choices.clone());
        cache.choices[3] = white_balance.as_ref().map(|s| s.choices.clone());
        cache.choices[4] = high_res.as_ref().map(|s| s.choices.clone());
    }
    if let Some(change) = change {
        let current = match change.property {
            OmExposureProperty::Shutter => &shutter,
            OmExposureProperty::Aperture => &aperture,
            OmExposureProperty::Iso => &iso,
            OmExposureProperty::WhiteBalance => &white_balance,
            OmExposureProperty::HighRes => &high_res,
        };
        confirmed &= current
            .as_ref()
            .is_some_and(|setting| setting.current == change.value);
    }
    OmExposure {
        shutter,
        aperture,
        iso,
        white_balance,
        high_res,
        mode,
        confirmed,
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn om_exposure(
    app: tauri::AppHandle,
    address: String,
    name: String,
    guid: String,
    change: Option<OmExposureChange>,
) -> Result<OmExposure, String> {
    let (address, guid) = connection_settings(&address, &name, &guid)?;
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
        let mut camera = Camera::connect(
            address,
            &name,
            guid,
            Instant::now() + Duration::from_secs(20),
        )
        .map_err(|_| "connect")?;
        let info = camera.data(0x1001, &[], 64 * 1024).map_err(|_| "connect")?;
        if !supported_model(&info).map_err(|_| "connect")? {
            return Err("unsupported");
        }
        camera.open_session().map_err(|_| "connect")?;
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
}
