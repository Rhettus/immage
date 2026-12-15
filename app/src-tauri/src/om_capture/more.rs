// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! "More settings": a curated set of further OM vendor properties, shown with
//! the camera's own raw values (the page names the ones it knows). The page's
//! `MoreSettings.tsx` holds the names and groups for these same codes; keep
//! the two lists in step. This list is also the write guard: nothing outside
//! it is ever written.

use super::{parse_connection, preview, supported_model, Camera, CameraUse, OmConnection};
use crate::camera::types::{Setting, SettingKey, SettingValue};
use std::collections::HashMap;
use std::io;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Every property More settings reads, and the only ones it may write.
pub(super) const MORE: &[u16] = &[
    // Drive and bracketing
    0xd0a7, 0xd0a8, 0xd0a9, 0xd0aa, 0xd0ab, 0xd0ac, 0xd0ad, 0xd0cb, 0xd0cc, 0xd0cd, 0xd0c7, 0xd0c9,
    0xd1d1, 0xd1a1, 0xd1a4, 0xd1ad, 0xd1b0, 0xd0a2, 0xd0a3, 0xd0a4,
    // Focus
    0xd00c, 0xd050, 0xd069, 0xd1d0, 0xd1cd, 0xd1cc, 0xd1cb,
    // Image
    0xd00d, 0xd01b, 0xd01d, 0xd0ae,
    // White balance
    0xd00e, 0xd01f, 0xd031, 0xd032,
    // Flash
    0xd005, 0xd00f, 0xd04c, 0xd07a, 0xd07b, 0xd07c, 0xd1bf,
];

/// Shown but never written: capture needs an image quality that includes RAW.
pub(super) const READ_ONLY: &[u16] = &[0xd00d];

/// Whether More settings may write `code`.
fn may_write(code: u16) -> bool {
    MORE.contains(&code) && !READ_ONLY.contains(&code)
}

struct Parsed {
    width: usize,
    signed: bool,
    current: u32,
    choices: Vec<u32>,
    writable: bool,
}

/// An integer descriptor of any width. Values keep their raw bits (zero
/// extended to u32); `signed` says how to read them.
fn parse(data: &[u8], code: u16) -> Option<Parsed> {
    let header = data.get(..5)?;
    if header[..2] != code.to_le_bytes() {
        return None;
    }
    let datatype = u16::from_le_bytes([header[2], header[3]]);
    let width = match datatype {
        1 | 2 => 1,
        3 | 4 => 2,
        5 | 6 => 4,
        _ => return None,
    };
    let signed = datatype % 2 == 1;
    let read = |bytes: &[u8]| {
        let mut value = [0; 4];
        value[..width].copy_from_slice(bytes);
        u32::from_le_bytes(value)
    };
    let widen = |raw: u32| -> i64 {
        if !signed {
            return i64::from(raw);
        }
        match width {
            1 => i64::from(raw as u8 as i8),
            2 => i64::from(raw as u16 as i16),
            _ => i64::from(raw as i32),
        }
    };
    let narrow = |value: i64| (value as u32) & (u32::MAX >> (32 - 8 * width));
    let current = read(data.get(5 + width..5 + 2 * width)?);
    let mut choices: Vec<u32> = Vec::new();
    let mut writable = header[4] == 1;
    match data.get(5 + 2 * width..)? {
        [2, lo, hi, values @ ..] if writable => {
            let count = usize::from(u16::from_le_bytes([*lo, *hi]));
            // Descriptors may carry bytes after the declared list.
            if let Some(declared) = values.get(..count * width) {
                for choice in declared.chunks_exact(width).map(read) {
                    if !choices.contains(&choice) {
                        choices.push(choice);
                    }
                }
            }
        }
        [1, values @ ..] if writable && values.len() >= 3 * width => {
            let min = widen(read(&values[..width]));
            let max = widen(read(&values[width..2 * width]));
            let step = widen(read(&values[2 * width..3 * width]));
            if step > 0 && max >= min && (max - min) / step < 512 {
                choices.extend((0..=(max - min) / step).map(|index| narrow(min + index * step)));
            } else {
                writable = false;
            }
        }
        _ => {}
    }
    if choices.is_empty() {
        writable = false;
    }
    Some(Parsed { width, signed, current, choices, writable })
}

fn value(parsed: &Parsed, raw: u32) -> SettingValue {
    let text = parsed.signed.then(|| {
        let signed = match parsed.width {
            1 => i64::from(raw as u8 as i8),
            2 => i64::from(raw as u16 as i16),
            _ => i64::from(raw as i32),
        };
        signed.to_string()
    });
    SettingValue { code: raw.to_string(), text }
}

fn read_one(camera: &mut Camera, code: u16) -> Option<(Parsed, Setting)> {
    let data = camera.data(0x1014, &[u32::from(code)], 4096).ok()?;
    let parsed = parse(&data, code)?;
    let setting = Setting {
        key: SettingKey::Other(format!("{code:04x}")),
        current: value(&parsed, parsed.current),
        choices: parsed.choices.iter().map(|&raw| value(&parsed, raw)).collect(),
        writable: parsed.writable && may_write(code),
    };
    Some((parsed, setting))
}

/// What each code last logged, so a choice list is traced once and again only
/// when it changes. Locked only to compare and update, never across I/O.
/// A property's last traced current value and choices, by code.
type Traced = HashMap<u16, (u32, Vec<u32>)>;
static SEEN: Mutex<Option<Traced>> = Mutex::new(None);

/// The trace line for one property's current value and choices, in the camera's order.
fn choices_line(code: u16, parsed: &Parsed, writable: bool) -> String {
    let list: Vec<String> = parsed.choices.iter().map(u32::to_string).collect();
    format!(
        "[more] {code:04x}: current {}, {}, choices {}",
        parsed.current,
        if writable { "writable" } else { "read-only" },
        list.join(" ")
    )
}

/// Traces `code`'s choices unless this exact (current, choices) was traced last.
fn note_choices(code: u16, parsed: &Parsed, writable: bool) {
    let key = (parsed.current, parsed.choices.clone());
    let fresh = {
        let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
        seen.get_or_insert_with(HashMap::new).insert(code, key.clone()) != Some(key)
    };
    if fresh {
        super::trace::note(&choices_line(code, parsed, writable));
    }
}

pub(super) fn run_more(camera: &mut Camera, change: Option<(u16, u32)>) -> Vec<Setting> {
    if let Some((code, wanted)) = change {
        let outcome = if !may_write(code) {
            "refused: not a writable More setting".to_owned()
        } else {
            match read_one(camera, code) {
                Some((parsed, setting)) if setting.writable && parsed.choices.contains(&wanted) => {
                    let bytes = wanted.to_le_bytes();
                    match camera.exchange(0x1016, &[u32::from(code)], Some(&bytes[..parsed.width]), io::sink(), 0) {
                        Ok(status) => format!("camera answered {status:04x}"),
                        Err(e) => format!("error {:?}", e.kind()),
                    }
                }
                Some(_) => "not writable or not among the camera's choices".to_owned(),
                None => "no descriptor".to_owned(),
            }
        };
        super::trace::note(&format!("[more] set {code:04x} = {wanted}: {outcome}"));
    }
    let mut settings = Vec::new();
    let mut skipped = Vec::new();
    for &code in MORE {
        match read_one(camera, code) {
            Some((parsed, setting)) => {
                if change.is_none() {
                    note_choices(code, &parsed, setting.writable);
                }
                settings.push(setting);
            }
            None => skipped.push(format!("{code:04x}")),
        }
    }
    if !skipped.is_empty() {
        super::trace::note(&format!("[more] could not read: {}", skipped.join(" ")));
    }
    settings
}

pub(crate) async fn om_more(
    app: tauri::AppHandle,
    connection: OmConnection,
    change: Option<(u16, u32)>,
) -> Result<Vec<Setting>, String> {
    let target = parse_connection(connection)?;
    match preview::try_more(change).await {
        preview::SessionDispatch::Completed(result) => return result.map_err(str::to_owned),
        preview::SessionDispatch::Inactive => {}
    }
    let recovery = preview::recovery_path(&app)?;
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
        Ok(run_more(&mut camera, change))
    })
    .await
    .map_err(|_| "connect")?
    .map_err(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn descriptor(code: u16, datatype: u16, writable: u8, width: usize, current: u32, form: &[u8]) -> Vec<u8> {
        let mut data = Vec::new();
        data.extend(code.to_le_bytes());
        data.extend(datatype.to_le_bytes());
        data.push(writable);
        data.extend(&0u32.to_le_bytes()[..width]);
        data.extend(&current.to_le_bytes()[..width]);
        data.extend(form);
        data
    }

    fn list(width: usize, values: &[u32]) -> Vec<u8> {
        let mut form = vec![2];
        form.extend((values.len() as u16).to_le_bytes());
        for v in values {
            form.extend(&v.to_le_bytes()[..width]);
        }
        form
    }

    #[test]
    fn choice_lines_keep_the_cameras_order() {
        let parsed = Parsed { width: 4, signed: false, current: 1, choices: vec![1, 3, 2], writable: true };
        assert_eq!(choices_line(0xd0ad, &parsed, true), "[more] d0ad: current 1, writable, choices 1 3 2");
        assert_eq!(choices_line(0xd0ad, &parsed, false), "[more] d0ad: current 1, read-only, choices 1 3 2");
    }

    #[test]
    fn enum_forms_of_every_width() {
        for (datatype, width) in [(2u16, 1usize), (4, 2), (6, 4)] {
            let data = descriptor(0xd0a7, datatype, 1, width, 2, &list(width, &[0, 2, 5]));
            let p = parse(&data, 0xd0a7).unwrap();
            assert_eq!((p.width, p.current, p.choices.as_slice(), p.writable), (width, 2, &[0, 2, 5][..], true));
            assert!(value(&p, 2).text.is_none());
        }
    }

    #[test]
    fn signed_values_keep_bits_and_show_the_sign() {
        let data = descriptor(0xd00f, 1, 1, 1, 0xfd, &list(1, &[0xfd, 0, 3]));
        let p = parse(&data, 0xd00f).unwrap();
        assert_eq!(p.choices, [0xfd, 0, 3]);
        let v = value(&p, p.current);
        assert_eq!((v.code.as_str(), v.text.as_deref()), ("253", Some("-3")));
        let data = descriptor(0xd00f, 5, 1, 4, (-3i32) as u32, &list(4, &[(-3i32) as u32]));
        let p = parse(&data, 0xd00f).unwrap();
        assert_eq!(value(&p, p.current).text.as_deref(), Some("-3"));
        let data = descriptor(0xd00f, 3, 1, 2, 0xfffd, &list(2, &[0xfffd]));
        let p = parse(&data, 0xd00f).unwrap();
        assert_eq!(value(&p, p.current).text.as_deref(), Some("-3"));
    }

    #[test]
    fn range_forms_step_and_signed() {
        let mut form = vec![1];
        form.extend(0xfeu8.to_le_bytes());
        form.extend(2u8.to_le_bytes());
        form.extend(1u8.to_le_bytes());
        let data = descriptor(0xd1ad, 1, 1, 1, 0, &form);
        // datatype 1 is i8: -2..=2 step 1
        let p = parse(&data, 0xd1ad).unwrap();
        assert_eq!(p.choices, [0xfe, 0xff, 0, 1, 2]);
        let mut form = vec![1, 1, 0, 9, 0, 4, 0];
        let data = descriptor(0xd1ad, 4, 1, 2, 1, &form);
        assert_eq!(parse(&data, 0xd1ad).unwrap().choices, [1, 5, 9]);
        form = vec![1, 0, 0, 0xff, 0xff, 1, 0];
        let p = parse(&descriptor(0xd1ad, 4, 1, 2, 0, &form), 0xd1ad).unwrap();
        assert!(p.choices.is_empty() && !p.writable, "too many steps");
    }

    #[test]
    fn trailing_bytes_and_flags() {
        let mut data = descriptor(0xd0a7, 4, 1, 2, 1, &list(2, &[1, 2]));
        data.extend([9, 9, 9]);
        assert_eq!(parse(&data, 0xd0a7).unwrap().choices, [1, 2]);
        let short = &data[..data.len() - 5];
        assert!(parse(short, 0xd0a7).unwrap().choices.is_empty());
        let read_only = descriptor(0xd0a7, 4, 0, 2, 1, &list(2, &[1, 2]));
        let p = parse(&read_only, 0xd0a7).unwrap();
        assert!(!p.writable);
        assert!(parse(&data, 0xd0a8).is_none(), "wrong code");
        assert!(parse(&descriptor(0xd0a7, 0xffff, 1, 2, 1, &[]), 0xd0a7).is_none(), "string type");
    }

    #[test]
    fn writes_are_guarded() {
        assert!(may_write(0xd0ad));
        assert!(!may_write(0xd00d), "image quality is read-only");
        assert!(!may_write(0xd002), "not in the list");
        assert!(MORE.contains(&0xd00d));
        assert!(READ_ONLY.iter().all(|code| MORE.contains(code)));
        let mut seen = MORE.to_vec();
        seen.sort_unstable();
        seen.dedup();
        assert_eq!(seen.len(), MORE.len());
    }
}
