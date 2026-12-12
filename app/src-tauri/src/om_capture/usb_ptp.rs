// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

use super::{protocol, PtpEvent};
use std::io::{self, Write};
use std::time::{Duration, Instant};

#[cfg(target_os = "macos")]
use super::remaining;

#[cfg(target_os = "macos")]
const RC_OK: i32 = 0;
#[cfg(target_os = "macos")]
const RC_NO_CAMERA: i32 = 1;
#[cfg(target_os = "macos")]
const RC_TIMEOUT: i32 = 3;

#[cfg(target_os = "macos")]
extern "C" {
    fn immage_om_usb_ptp_open(timeout_ms: u32, out_rc: *mut i32) -> *mut std::ffi::c_void;

    fn immage_om_usb_ptp_exchange(
        handle: *mut std::ffi::c_void,
        timeout_ms: u32,
        cmd: *const u8,
        cmd_len: usize,
        out_data: *const u8,
        out_len: usize,
        out_status: *mut u16,
        out_in_data: *mut *mut u8,
        out_in_len: *mut usize,
    ) -> i32;

    fn immage_om_usb_ptp_free_buf(ptr: *mut u8);

    fn immage_om_usb_ptp_poll_event(
        handle: *mut std::ffi::c_void,
        timeout_ms: u32,
        out_code: *mut u16,
        out_param1: *mut u32,
    ) -> i32;

    fn immage_om_usb_ptp_close(handle: *mut std::ffi::c_void, timeout_ms: u32);
}

#[cfg(target_os = "macos")]
struct FreeBuf(*mut u8);

#[cfg(target_os = "macos")]
impl Drop for FreeBuf {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { immage_om_usb_ptp_free_buf(self.0) };
        }
    }
}

/// Encodes a standard USB PTP command container (`len`, `type=1`, `code`, `tx_id`, `params...`).
#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
pub(super) fn encode_ptp_command(code: u16, tx_id: u32, params: &[u32]) -> io::Result<Vec<u8>> {
    if params.len() > 5 {
        return Err(protocol());
    }
    let total_len = 12 + params.len() * 4;
    let mut bytes = Vec::with_capacity(total_len);
    bytes.extend((total_len as u32).to_le_bytes());
    bytes.extend(1u16.to_le_bytes());
    bytes.extend(code.to_le_bytes());
    bytes.extend(tx_id.to_le_bytes());
    for &param in params {
        bytes.extend(param.to_le_bytes());
    }
    Ok(bytes)
}

/// Extracts the little-endian PTP response status code at bytes `6..8`.
#[cfg_attr(not(test), allow(dead_code))]
pub(super) fn parse_ptp_response_status(response: &[u8]) -> io::Result<u16> {
    let status = response.get(6..8).ok_or_else(protocol)?;
    Ok(u16::from_le_bytes([status[0], status[1]]))
}

/// Parses a USB PTP interrupt event container (`len >= 12`, `type == 4`).
#[cfg_attr(not(test), allow(dead_code))]
pub(super) fn parse_ptp_event(data: &[u8]) -> Option<PtpEvent> {
    if data.len() < 12 {
        return None;
    }
    let container_len = u32::from_le_bytes(data[0..4].try_into().ok()?) as usize;
    if container_len < 12 || container_len > data.len() {
        return None;
    }
    let container_type = u16::from_le_bytes([data[4], data[5]]);
    if container_type != 4 {
        return None;
    }
    let code = u16::from_le_bytes([data[6], data[7]]);
    let param1 = if container_len >= 16 {
        u32::from_le_bytes(data[12..16].try_into().ok()?)
    } else {
        0
    };
    Some(PtpEvent { code, param1 })
}

#[cfg(target_os = "macos")]
fn duration_to_ms(duration: Duration) -> u32 {
    let ms = duration.as_millis();
    if ms == 0 && !duration.is_zero() {
        1
    } else {
        ms.min(u128::from(u32::MAX)) as u32
    }
}

#[cfg(target_os = "macos")]
pub(super) struct UsbTransport {
    handle: std::ptr::NonNull<std::ffi::c_void>,
    transaction: u32,
}

#[cfg(target_os = "macos")]
unsafe impl Send for UsbTransport {}

#[cfg(target_os = "macos")]
impl UsbTransport {
    pub(super) fn connect(deadline: Instant) -> io::Result<Self> {
        let wait = deadline.saturating_duration_since(Instant::now());
        if wait.is_zero() {
            return Err(io::ErrorKind::TimedOut.into());
        }
        let mut rc = 0;
        let ptr = unsafe { immage_om_usb_ptp_open(duration_to_ms(wait), &mut rc) };
        match std::ptr::NonNull::new(ptr) {
            Some(handle) if rc == RC_OK => Ok(Self {
                handle,
                transaction: 0,
            }),
            Some(handle) => {
                unsafe { immage_om_usb_ptp_close(handle.as_ptr(), 500) };
                Err(io::Error::new(io::ErrorKind::BrokenPipe, "usb ptp open failed"))
            }
            None => {
                let kind = match rc {
                    RC_NO_CAMERA => io::ErrorKind::NotFound,
                    RC_TIMEOUT => io::ErrorKind::TimedOut,
                    _ => io::ErrorKind::BrokenPipe,
                };
                Err(io::Error::new(kind, "usb ptp open failed"))
            }
        }
    }

    pub(super) fn exchange(
        &mut self,
        code: u16,
        params: &[u32],
        outgoing: Option<&[u8]>,
        mut output: impl Write,
        limit: u64,
        deadline: Instant,
    ) -> io::Result<u16> {
        let wait = deadline.saturating_duration_since(Instant::now());
        if wait.is_zero() {
            return Err(io::ErrorKind::TimedOut.into());
        }
        self.transaction = self.transaction.wrapping_add(1);
        if self.transaction == 0 {
            self.transaction = 1;
        }
        let cmd = encode_ptp_command(code, self.transaction, params)?;
        let (out_ptr, out_len) = match outgoing {
            Some(bytes) if !bytes.is_empty() => (bytes.as_ptr(), bytes.len()),
            _ => (std::ptr::null(), 0),
        };
        let mut status = 0u16;
        let mut in_ptr: *mut u8 = std::ptr::null_mut();
        let mut in_len = 0usize;
        let rc = unsafe {
            immage_om_usb_ptp_exchange(
                self.handle.as_ptr(),
                duration_to_ms(wait),
                cmd.as_ptr(),
                cmd.len(),
                out_ptr,
                out_len,
                &mut status,
                &mut in_ptr,
                &mut in_len,
            )
        };
        let _free = FreeBuf(in_ptr);
        match rc {
            RC_OK => {}
            RC_TIMEOUT => return Err(io::ErrorKind::TimedOut.into()),
            _ => return Err(io::Error::new(io::ErrorKind::BrokenPipe, "usb ptp exchange failed")),
        }
        let len_u64 = u64::try_from(in_len).map_err(|_| protocol())?;
        if len_u64 > limit {
            return Err(protocol());
        }
        if in_len > 0 {
            if in_ptr.is_null() {
                return Err(protocol());
            }
            let payload = unsafe { std::slice::from_raw_parts(in_ptr, in_len) };
            for chunk in payload.chunks(64 * 1024) {
                output.write_all(chunk)?;
            }
        }
        Ok(status)
    }

    pub(super) fn try_event(&mut self) -> io::Result<Option<PtpEvent>> {
        let mut code = 0u16;
        let mut param1 = 0u32;
        let rc = unsafe {
            immage_om_usb_ptp_poll_event(self.handle.as_ptr(), 0, &mut code, &mut param1)
        };
        match rc {
            RC_OK => Ok(Some(PtpEvent { code, param1 })),
            RC_TIMEOUT => Ok(None),
            _ => Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "usb camera disconnected",
            )),
        }
    }

    pub(super) fn wait_event(
        &mut self,
        deadline: Instant,
        idle_timeout: Duration,
    ) -> io::Result<Option<PtpEvent>> {
        let wait = remaining(deadline, idle_timeout)?;
        let mut code = 0u16;
        let mut param1 = 0u32;
        let rc = unsafe {
            immage_om_usb_ptp_poll_event(
                self.handle.as_ptr(),
                duration_to_ms(wait),
                &mut code,
                &mut param1,
            )
        };
        match rc {
            RC_OK => Ok(Some(PtpEvent { code, param1 })),
            RC_TIMEOUT => Err(io::ErrorKind::TimedOut.into()),
            _ => Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "usb camera disconnected",
            )),
        }
    }
}

#[cfg(target_os = "macos")]
impl Drop for UsbTransport {
    fn drop(&mut self) {
        unsafe { immage_om_usb_ptp_close(self.handle.as_ptr(), 500) };
    }
}

#[cfg(not(target_os = "macos"))]
pub(super) struct UsbTransport;

#[cfg(not(target_os = "macos"))]
impl UsbTransport {
    pub(super) fn connect(_deadline: Instant) -> io::Result<Self> {
        Err(io::ErrorKind::Unsupported.into())
    }

    pub(super) fn exchange(
        &mut self,
        _code: u16,
        _params: &[u32],
        _outgoing: Option<&[u8]>,
        _output: impl Write,
        _limit: u64,
        _deadline: Instant,
    ) -> io::Result<u16> {
        Err(io::ErrorKind::Unsupported.into())
    }

    pub(super) fn try_event(&mut self) -> io::Result<Option<PtpEvent>> {
        Err(io::ErrorKind::Unsupported.into())
    }

    pub(super) fn wait_event(
        &mut self,
        _deadline: Instant,
        _idle_timeout: Duration,
    ) -> io::Result<Option<PtpEvent>> {
        Err(io::ErrorKind::Unsupported.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::om_capture::{parse_connection, ConnectionTarget, OmConnection};

    #[test]
    fn encodes_ptp_command_containers() {
        assert_eq!(
            encode_ptp_command(0x1001, 1, &[]).unwrap(),
            vec![12, 0, 0, 0, 1, 0, 0x01, 0x10, 1, 0, 0, 0]
        );
        assert_eq!(
            encode_ptp_command(0x1014, 7, &[0xd051]).unwrap(),
            vec![16, 0, 0, 0, 1, 0, 0x14, 0x10, 7, 0, 0, 0, 0x51, 0xd0, 0, 0]
        );
        assert_eq!(
            encode_ptp_command(0x9487, 9, &[2, 0x3c]).unwrap(),
            vec![
                20, 0, 0, 0, 1, 0, 0x87, 0x94, 9, 0, 0, 0, 2, 0, 0, 0, 0x3c, 0, 0, 0
            ]
        );
        assert_eq!(
            encode_ptp_command(0x9493, 42, &[0x7f02, 0, 4096, 1]).unwrap(),
            vec![
                28, 0, 0, 0, 1, 0, 0x93, 0x94, 42, 0, 0, 0, 0x02, 0x7f, 0, 0, 0, 0, 0, 0, 0x00,
                0x10, 0, 0, 1, 0, 0, 0,
            ]
        );
        assert!(encode_ptp_command(0x1001, 1, &[1, 2, 3, 4, 5, 6]).is_err());
    }

    #[test]
    fn parses_ptp_response_status() {
        let ok = [12, 0, 0, 0, 3, 0, 0x01, 0x20, 1, 0, 0, 0];
        assert_eq!(parse_ptp_response_status(&ok).unwrap(), 0x2001);

        let busy = [8, 0, 0, 0, 3, 0, 0x19, 0x20];
        assert_eq!(parse_ptp_response_status(&busy).unwrap(), 0x2019);

        assert!(parse_ptp_response_status(&ok[..7]).is_err());
        assert!(parse_ptp_response_status(&[]).is_err());
    }

    #[test]
    fn parses_ptp_interrupt_events() {
        let event_packet = |code: u16, param1: Option<u32>| {
            let len = if param1.is_some() { 16u32 } else { 12u32 };
            let mut bytes = Vec::with_capacity(len as usize);
            bytes.extend(len.to_le_bytes());
            bytes.extend(4u16.to_le_bytes());
            bytes.extend(code.to_le_bytes());
            bytes.extend(99u32.to_le_bytes());
            if let Some(p1) = param1 {
                bytes.extend(p1.to_le_bytes());
            }
            bytes
        };

        assert_eq!(
            parse_ptp_event(&event_packet(0xC104, None)),
            Some(PtpEvent {
                code: 0xC104,
                param1: 0,
            })
        );
        assert_eq!(
            parse_ptp_event(&event_packet(0xC111, Some(1))),
            Some(PtpEvent {
                code: 0xC111,
                param1: 1,
            })
        );
        assert_eq!(
            parse_ptp_event(&event_packet(0xC103, Some(1))),
            Some(PtpEvent {
                code: 0xC103,
                param1: 1,
            })
        );
        assert_eq!(
            parse_ptp_event(&event_packet(0x4002, Some(0x0001_000A))),
            Some(PtpEvent {
                code: 0x4002,
                param1: 0x0001_000A,
            })
        );

        // Short packet
        assert_eq!(parse_ptp_event(&[11, 0, 0, 0, 4, 0, 4, 0xc1, 1, 0, 0]), None);
        // Wrong container type (response = 3 instead of event = 4)
        let mut wrong_type = event_packet(0xC104, None);
        wrong_type[4] = 3;
        assert_eq!(parse_ptp_event(&wrong_type), None);
        // Declared length exceeds buffer
        let mut truncated = event_packet(0xC104, Some(1));
        truncated.pop();
        assert_eq!(parse_ptp_event(&truncated), None);
        // Declared length smaller than minimum 12
        let mut bad_len = event_packet(0xC104, None);
        bad_len[0] = 8;
        assert_eq!(parse_ptp_event(&bad_len), None);
    }

    #[test]
    fn parse_connection_validates_wifi_and_usb() {
        let wifi = OmConnection::Wifi {
            address: "192.168.0.10".into(),
            name: "Immage".into(),
            guid: "00112233445566778899aabbccddeeff".into(),
        };
        match parse_connection(wifi).unwrap() {
            ConnectionTarget::Wifi {
                address,
                name,
                guid,
            } => {
                assert_eq!(address.to_string(), "192.168.0.10:15740");
                assert_eq!(name, "Immage");
                assert_eq!(
                    guid,
                    [
                        0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb,
                        0xcc, 0xdd, 0xee, 0xff
                    ]
                );
            }
            ConnectionTarget::Usb => panic!("expected wifi target"),
        }

        let bad_ip = OmConnection::Wifi {
            address: "8.8.8.8".into(),
            name: "Immage".into(),
            guid: "00112233445566778899aabbccddeeff".into(),
        };
        assert_eq!(parse_connection(bad_ip).unwrap_err(), "settings");

        let bad_guid = OmConnection::Wifi {
            address: "192.168.0.10".into(),
            name: "Immage".into(),
            guid: "short".into(),
        };
        assert_eq!(parse_connection(bad_guid).unwrap_err(), "settings");

        let usb = parse_connection(OmConnection::Usb);
        if cfg!(target_os = "macos") {
            assert!(matches!(usb, Ok(ConnectionTarget::Usb)));
        } else {
            assert_eq!(usb.unwrap_err(), "unsupported");
        }
    }
}
