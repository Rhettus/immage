// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

#[cfg(target_os = "macos")]
const USB_TIMEOUT_MS: u32 = 8_000;
#[cfg(any(target_os = "macos", target_os = "linux"))]
const MAX_SLOT_PAYLOAD: usize = 128;

#[derive(Clone, Debug, PartialEq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OmUsbSlot {
    pub(crate) slot: u8,
    pub(crate) name: Option<String>,
    pub(crate) mac_count: u32,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OmUsbCamera {
    pub(crate) name: String,
    pub(crate) slots: Vec<OmUsbSlot>,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OmUsbPairResult {
    pub(crate) slot: u8,
    pub(crate) name: String,
    pub(crate) guid: String,
}

/// Validates a PC display name for OM-1 Mark II USB pairing (1..=15 UTF-8 bytes, no NUL).
#[cfg(any(target_os = "macos", target_os = "linux", test))]
pub(crate) fn validate_pc_name(name: &str) -> Result<&str, &'static str> {
    if name.is_empty() || name.contains('\0') || name.len() > 15 {
        return Err("settings");
    }
    Ok(name)
}

/// Validates a 1-based UI slot (`1..=4`) and returns its 0-based PTP parameter (`0..=3`).
#[cfg(any(target_os = "macos", target_os = "linux", test))]
pub(crate) fn validate_slot(slot: u8) -> Result<u8, &'static str> {
    if (1..=4).contains(&slot) {
        Ok(slot - 1)
    } else {
        Err("settings")
    }
}

/// Parses a raw `0x94C0` (`GetConnectPcInfo`) payload for UI slot `1..=4`.
#[cfg(any(target_os = "macos", target_os = "linux", test))]
pub(crate) fn parse_slot_payload(slot: u8, data: &[u8]) -> Result<OmUsbSlot, &'static str> {
    validate_slot(slot)?;
    let &name_len_u8 = data.first().ok_or("usb_io")?;
    if !(1..=16).contains(&name_len_u8) {
        return Err("usb_io");
    }
    let name_len = usize::from(name_len_u8);
    let mac_count_offset = 1 + name_len;
    let macs_offset = mac_count_offset + 4;
    if data.len() < macs_offset {
        return Err("usb_io");
    }
    let name_bytes = &data[1..mac_count_offset];
    if *name_bytes.last().unwrap() != 0 {
        return Err("usb_io");
    }
    let raw_name = &name_bytes[..name_len - 1];
    if raw_name.contains(&0) {
        return Err("usb_io");
    }
    let parsed_name = std::str::from_utf8(raw_name).map_err(|_| "usb_io")?;
    let mac_count = u32::from_le_bytes(data[mac_count_offset..macs_offset].try_into().unwrap());
    if mac_count > 5 {
        return Err("usb_io");
    }
    let expected_len = macs_offset + 8 * usize::try_from(mac_count).map_err(|_| "usb_io")?;
    if data.len() != expected_len {
        return Err("usb_io");
    }
    let name = (!parsed_name.is_empty()).then(|| parsed_name.to_owned());
    Ok(OmUsbSlot {
        slot,
        name,
        mac_count,
    })
}

/// Encodes a `0x94BF` (`SetConnectPcInfo`) payload with one pairing MAC.
#[cfg(any(target_os = "macos", target_os = "linux", test))]
pub(crate) fn encode_slot_payload(name: &str, forward_mac: [u8; 6]) -> Result<Vec<u8>, &'static str> {
    validate_pc_name(name)?;
    let name_len = name.len() + 1;
    let mut payload = Vec::with_capacity(1 + name_len + 4 + 8);
    payload.push(name_len as u8);
    payload.extend_from_slice(name.as_bytes());
    payload.push(0);
    payload.extend_from_slice(&1u32.to_le_bytes());
    // Camera stores each 48-bit MAC as a little-endian u64 (6 reversed bytes + 0x00, 0x00).
    payload.extend(forward_mac.iter().rev().copied());
    payload.extend_from_slice(&[0x00, 0x00]);
    Ok(payload)
}

/// Generates a random locally-administered unicast 48-bit MAC address.
#[cfg(any(target_os = "macos", target_os = "linux", test))]
pub(crate) fn generate_pairing_mac() -> [u8; 6] {
    let bytes = uuid::Uuid::new_v4().into_bytes();
    let mut mac = [bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]];
    mac[0] = (mac[0] & 0xfe) | 0x02;
    mac
}

/// Formats a forward-order 48-bit MAC into the 32-char lowercase PTP/IP GUID string.
#[cfg(any(target_os = "macos", target_os = "linux", test))]
pub(crate) fn mac_to_guid_hex(forward_mac: [u8; 6]) -> String {
    format!(
        "00000000000000000000{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        forward_mac[0],
        forward_mac[1],
        forward_mac[2],
        forward_mac[3],
        forward_mac[4],
        forward_mac[5]
    )
}

#[cfg(target_os = "macos")]
extern "C" {
    fn immage_om_usb_read_slots(
        timeout_ms: u32,
        name_buf: *mut std::ffi::c_char,
        name_cap: usize,
        slots_buf: *mut [u8; MAX_SLOT_PAYLOAD],
        slots_len: *mut usize,
    ) -> i32;

    fn immage_om_usb_write_slot(
        timeout_ms: u32,
        slot_index: u8,
        payload: *const u8,
        payload_len: usize,
        readback_buf: *mut u8,
        readback_cap: usize,
        readback_len: *mut usize,
    ) -> i32;

    fn immage_om_usb_clear_slot(timeout_ms: u32, slot_index: u8) -> i32;
}

#[cfg(target_os = "macos")]
fn map_bridge_error(rc: i32) -> &'static str {
    match rc {
        1 => "no_camera",
        _ => "usb_io",
    }
}

#[cfg(target_os = "macos")]
fn platform_read_slots() -> Result<OmUsbCamera, &'static str> {
    let mut name_buf = [0u8; 256];
    let mut slots_buf = [[0u8; MAX_SLOT_PAYLOAD]; 4];
    let mut slots_len = [0usize; 4];
    let rc = unsafe {
        immage_om_usb_read_slots(
            USB_TIMEOUT_MS,
            name_buf.as_mut_ptr().cast::<std::ffi::c_char>(),
            name_buf.len(),
            slots_buf.as_mut_ptr(),
            slots_len.as_mut_ptr(),
        )
    };
    if rc != 0 {
        return Err(map_bridge_error(rc));
    }
    let name_end = name_buf
        .iter()
        .position(|&b| b == 0)
        .unwrap_or(name_buf.len());
    let camera_name = String::from_utf8_lossy(&name_buf[..name_end]).into_owned();
    let mut slots = Vec::with_capacity(4);
    for (idx, len) in slots_len.iter().copied().enumerate() {
        if len > MAX_SLOT_PAYLOAD {
            return Err("usb_io");
        }
        slots.push(parse_slot_payload((idx + 1) as u8, &slots_buf[idx][..len])?);
    }
    Ok(OmUsbCamera {
        name: camera_name,
        slots,
    })
}

#[cfg(target_os = "macos")]
fn platform_write_slot(slot_index: u8, payload: &[u8]) -> Result<(), &'static str> {
    let mut readback_buf = [0u8; MAX_SLOT_PAYLOAD];
    let mut readback_len = 0usize;
    let rc = unsafe {
        immage_om_usb_write_slot(
            USB_TIMEOUT_MS,
            slot_index,
            payload.as_ptr(),
            payload.len(),
            readback_buf.as_mut_ptr(),
            readback_buf.len(),
            &mut readback_len,
        )
    };
    if rc != 0 {
        return Err(map_bridge_error(rc));
    }
    if readback_len > readback_buf.len() || &readback_buf[..readback_len] != payload {
        return Err("usb_io");
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn platform_clear_slot(slot_index: u8) -> Result<(), &'static str> {
    let rc = unsafe { immage_om_usb_clear_slot(USB_TIMEOUT_MS, slot_index) };
    if rc != 0 {
        return Err(map_bridge_error(rc));
    }
    Ok(())
}

#[cfg(target_os = "linux")]
mod linux {
    use super::*;
    use crate::om_capture::{connect_error, supported_model, Camera, ConnectionTarget};
    use std::io;
    use std::time::{Duration, Instant};

    const PAIR_TIMEOUT: Duration = Duration::from_secs(15);
    const GET_CONNECT_PC: u16 = 0x94c0;
    const SET_CONNECT_PC: u16 = 0x94bf;
    const CLEAR_CONNECT_PC: u16 = 0x94c1;
    const EMPTY_SLOT: [u8; 6] = [0x01, 0x00, 0x00, 0x00, 0x00, 0x00];

    /// The page's code for a failed USB step.
    pub(super) fn pair_error(error: &io::Error) -> &'static str {
        match connect_error(error) {
            "connect" if error.kind() == io::ErrorKind::NotFound => "no_camera",
            "connect" => "usb_io",
            code => code,
        }
    }

    fn open() -> Result<(Camera, String), &'static str> {
        let deadline = Instant::now() + PAIR_TIMEOUT;
        let mut camera =
            Camera::connect(&ConnectionTarget::Usb, deadline).map_err(|e| pair_error(&e))?;
        camera.close_on_drop();
        let info = camera.data(0x1001, &[], 64 * 1024).map_err(|e| pair_error(&e))?;
        // Only the OM-1 Mark II's slots are known; another OM camera is no match.
        if !supported_model(&info).map_err(|e| pair_error(&e))? {
            return Err("no_camera");
        }
        let name = crate::om_capture::device_fields(&info).map_err(|e| pair_error(&e))?.0;
        Ok((camera, name))
    }

    fn slot_payload(camera: &mut Camera, slot_index: u8) -> Result<Vec<u8>, &'static str> {
        let data = camera
            .data(GET_CONNECT_PC, &[u32::from(slot_index)], MAX_SLOT_PAYLOAD as u64)
            .map_err(|e| pair_error(&e))?;
        if data.is_empty() {
            return Err("usb_io");
        }
        Ok(data)
    }

    pub(super) fn read_slots() -> Result<OmUsbCamera, &'static str> {
        let (mut camera, name) = open()?;
        let mut slots = Vec::with_capacity(4);
        for index in 0..4u8 {
            let data = slot_payload(&mut camera, index)?;
            slots.push(parse_slot_payload(index + 1, &data)?);
        }
        Ok(OmUsbCamera { name, slots })
    }

    pub(super) fn write_slot(slot_index: u8, payload: &[u8]) -> Result<(), &'static str> {
        let (mut camera, _) = open()?;
        let status = camera
            .exchange(
                SET_CONNECT_PC,
                &[u32::from(slot_index)],
                Some(payload),
                io::sink(),
                0,
            )
            .map_err(|e| pair_error(&e))?;
        if status != crate::om_capture::OK {
            return Err("usb_io");
        }
        // The camera must read back exactly what was written.
        if slot_payload(&mut camera, slot_index)? != payload {
            return Err("usb_io");
        }
        Ok(())
    }

    pub(super) fn clear_slot(slot_index: u8) -> Result<(), &'static str> {
        let (mut camera, _) = open()?;
        let status = camera
            .operation(CLEAR_CONNECT_PC, &[u32::from(slot_index)], io::sink(), 0)
            .map_err(|e| pair_error(&e))?;
        if status != crate::om_capture::OK {
            return Err("usb_io");
        }
        if slot_payload(&mut camera, slot_index)? != EMPTY_SLOT {
            return Err("usb_io");
        }
        Ok(())
    }
}

#[cfg(target_os = "linux")]
fn platform_read_slots() -> Result<OmUsbCamera, &'static str> {
    linux::read_slots()
}

#[cfg(target_os = "linux")]
fn platform_write_slot(slot_index: u8, payload: &[u8]) -> Result<(), &'static str> {
    linux::write_slot(slot_index, payload)
}

#[cfg(target_os = "linux")]
fn platform_clear_slot(slot_index: u8) -> Result<(), &'static str> {
    linux::clear_slot(slot_index)
}

#[tauri::command]
#[specta::specta]
pub(crate) fn om_usb_pairing_supported() -> bool {
    cfg!(any(target_os = "macos", target_os = "linux"))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn om_usb_read_slots() -> Result<OmUsbCamera, String> {
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        Err("unsupported".into())
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        let guard = super::CameraUse::acquire().map_err(String::from)?;
        tauri::async_runtime::spawn_blocking(move || {
            let _guard = guard;
            platform_read_slots()
        })
        .await
        .map_err(|_| "usb_io".to_owned())?
        .map_err(String::from)
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn om_usb_pair_slot(slot: u8, name: String) -> Result<OmUsbPairResult, String> {
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = (slot, name);
        Err("unsupported".into())
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        let slot_index = validate_slot(slot).map_err(String::from)?;
        validate_pc_name(&name).map_err(String::from)?;
        let mac = generate_pairing_mac();
        let payload = encode_slot_payload(&name, mac).map_err(String::from)?;
        let guid = mac_to_guid_hex(mac);
        let guard = super::CameraUse::acquire().map_err(String::from)?;
        tauri::async_runtime::spawn_blocking(move || {
            let _guard = guard;
            platform_write_slot(slot_index, &payload)?;
            Ok::<_, &'static str>(OmUsbPairResult { slot, name, guid })
        })
        .await
        .map_err(|_| "usb_io".to_owned())?
        .map_err(String::from)
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn om_usb_clear_slot(slot: u8) -> Result<(), String> {
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = slot;
        Err("unsupported".into())
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        let slot_index = validate_slot(slot).map_err(String::from)?;
        let guard = super::CameraUse::acquire().map_err(String::from)?;
        tauri::async_runtime::spawn_blocking(move || {
            let _guard = guard;
            platform_clear_slot(slot_index)
        })
        .await
        .map_err(|_| "usb_io".to_owned())?
        .map_err(String::from)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_empty_slot_payload() {
        let slot = parse_slot_payload(2, &[0x01, 0x00, 0x00, 0x00, 0x00, 0x00]).unwrap();
        assert_eq!(
            slot,
            OmUsbSlot {
                slot: 2,
                name: None,
                mac_count: 0,
            }
        );
    }

    #[test]
    fn parses_populated_slot_with_multiple_macs() {
        let mut payload = vec![0x07];
        payload.extend_from_slice(b"TestPC\0");
        payload.extend_from_slice(&2u32.to_le_bytes());
        payload.extend_from_slice(&[0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x00, 0x00]);
        payload.extend_from_slice(&[0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0x02, 0x00, 0x00]);

        let slot = parse_slot_payload(1, &payload).unwrap();
        assert_eq!(
            slot,
            OmUsbSlot {
                slot: 1,
                name: Some("TestPC".to_owned()),
                mac_count: 2,
            }
        );
    }

    #[test]
    fn encodes_immage_example_exact_bytes_and_guid() {
        let mac = [0x47, 0x41, 0x4D, 0x4D, 0x49, 0x02];
        let payload = encode_slot_payload("Immage", mac).unwrap();
        assert_eq!(
            payload,
            vec![
                0x07, 0x49, 0x6D, 0x6D, 0x61, 0x67, 0x65, 0x00, // "Immage\0"
                0x01, 0x00, 0x00, 0x00, // mac_count = 1
                0x02, 0x49, 0x4D, 0x4D, 0x41, 0x47, 0x00, 0x00, // reversed MAC + 0x0000
            ]
        );
        assert_eq!(mac_to_guid_hex(mac), "0000000000000000000047414d4d4902");
    }

    #[test]
    fn round_trips_encode_and_parse() {
        let mac = [0x02, 0x11, 0x22, 0x33, 0x44, 0x55];
        let payload = encode_slot_payload("Studio-Mac", mac).unwrap();
        let parsed = parse_slot_payload(4, &payload).unwrap();
        assert_eq!(
            parsed,
            OmUsbSlot {
                slot: 4,
                name: Some("Studio-Mac".to_owned()),
                mac_count: 1,
            }
        );
    }

    #[test]
    fn generated_mac_is_locally_administered_unicast() {
        for _ in 0..32 {
            let mac = generate_pairing_mac();
            assert_eq!(mac[0] & 0x03, 0x02);
        }
    }

    #[test]
    fn rejects_invalid_pc_names() {
        assert_eq!(validate_pc_name(""), Err("settings"));
        assert_eq!(validate_pc_name("bad\0name"), Err("settings"));
        assert_eq!(validate_pc_name("1234567890123456"), Err("settings"));
        // 6 CJK chars = 18 UTF-8 bytes (> 15).
        assert_eq!(validate_pc_name("あいうえおあ"), Err("settings"));
        // 15 ASCII bytes and 5 CJK chars (15 UTF-8 bytes) are valid.
        assert_eq!(validate_pc_name("123456789012345"), Ok("123456789012345"));
        assert_eq!(validate_pc_name("あいうえお"), Ok("あいうえお"));
    }

    #[test]
    fn rejects_invalid_slots() {
        assert_eq!(validate_slot(0), Err("settings"));
        assert_eq!(validate_slot(5), Err("settings"));
        for s in 1..=4 {
            assert_eq!(validate_slot(s), Ok(s - 1));
        }
    }

    #[test]
    fn rejects_malformed_payloads() {
        // Truncated.
        assert_eq!(parse_slot_payload(1, &[]), Err("usb_io"));
        assert_eq!(parse_slot_payload(1, &[0x01, 0x00, 0x00, 0x00]), Err("usb_io"));
        // name_len = 0.
        assert_eq!(
            parse_slot_payload(1, &[0x00, 0x00, 0x00, 0x00, 0x00]),
            Err("usb_io")
        );
        // name_len > 16.
        let mut too_long = vec![17];
        too_long.extend_from_slice(&[b'a'; 16]);
        too_long.push(0);
        too_long.extend_from_slice(&0u32.to_le_bytes());
        assert_eq!(parse_slot_payload(1, &too_long), Err("usb_io"));
        // mac_count > 5.
        let mut too_many_macs = vec![0x02, b'A', 0x00];
        too_many_macs.extend_from_slice(&6u32.to_le_bytes());
        too_many_macs.extend_from_slice(&[0u8; 48]);
        assert_eq!(parse_slot_payload(1, &too_many_macs), Err("usb_io"));
        // Missing NUL terminator.
        assert_eq!(
            parse_slot_payload(1, &[0x02, b'A', b'B', 0x00, 0x00, 0x00, 0x00]),
            Err("usb_io")
        );
        // Trailing garbage.
        assert_eq!(
            parse_slot_payload(1, &[0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x99]),
            Err("usb_io")
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn pairing_errors_keep_the_usb_cause() {
        use super::linux::pair_error;
        use std::io;
        assert_eq!(pair_error(&io::ErrorKind::NotFound.into()), "no_camera");
        assert_eq!(pair_error(&io::ErrorKind::TimedOut.into()), "usb_io");
        assert_eq!(pair_error(&io::ErrorKind::BrokenPipe.into()), "usb_io");
        let held = crate::om_capture::usb_ptp::usb_connect_error(
            io::ErrorKind::ResourceBusy,
            "usbHeld",
            "held",
        );
        assert_eq!(pair_error(&held), "usbHeld");
    }

    #[test]
    fn usb_guard_rejects_concurrent_acquisition() {
        let _lock = crate::om_capture::TEST_LOCK.lock().unwrap();
        let guard = crate::om_capture::CameraUse::acquire().unwrap();
        assert_eq!(crate::om_capture::CameraUse::acquire().err(), Some("busy"));
        drop(guard);
        assert!(crate::om_capture::CameraUse::acquire().is_ok());
    }
}
