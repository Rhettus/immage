// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

use super::{
    le32, press_shutter, Camera, CaptureFile, CaptureProgress, CaptureTransfer, ReportProgress,
    MAX_RAW, OK,
};
use std::io;
use std::time::{Duration, Instant};

pub(super) const ITEM_READY_CODE: u16 = 0xc104;
const ITEM_INFO: u16 = 0x9495;
const READ_ITEM: u16 = 0x9493;
const CHUNK_SIZE: u32 = 4 * 1024 * 1024;

#[derive(Debug, PartialEq)]
struct DirectItem {
    file: CaptureFile,
    size: u32,
    handle: u32,
}

impl DirectItem {
    fn parse(data: &[u8]) -> Option<Self> {
        if data.len() != 22 {
            return None;
        }
        // the type alone: the number before it says how the shot was made
        // (2 single, 3 High Res), which for the body's own shutter is not known
        let file = match &data[4..8] {
            b"FRO." => CaptureFile::Raw,
            b"IRO." => CaptureFile::Reference,
            b"GPJ." => CaptureFile::Preview,
            _ => return None,
        };
        // The next word is separate metadata. Handheld captures set it to 1.
        let size = le32(data, 8).ok()?;
        let handle = le32(data, 16).ok()?;
        if size == 0 || u64::from(size) > MAX_RAW || handle == 0 {
            return None;
        }
        Some(Self {
            file,
            size,
            handle,
        })
    }
}

fn wait_for_item(camera: &mut Camera, deadline: Instant) -> io::Result<()> {
    let wait_deadline = deadline.min(Instant::now() + Duration::from_secs(45));
    loop {
        if let Some(event) = camera.wait_event(wait_deadline, Duration::from_secs(45))? {
            if event.code == ITEM_READY_CODE {
                return Ok(());
            }
        }
    }
}

fn read_item<W: io::Write>(
    camera: &mut Camera,
    item: &DirectItem,
    output: Option<&mut W>,
    report: ReportProgress<'_>,
) -> Result<u32, &'static str> {
    let kept = output.is_some();
    let mut transfer = CaptureTransfer::new(item.file, item.size, output, report)?;
    let mut offset = 0;
    while offset < item.size {
        let size = CHUNK_SIZE.min(item.size - offset);
        let clear = u32::from(offset + size == item.size);
        let status = camera.operation(
            READ_ITEM,
            &[item.handle, offset, size, clear],
            &mut transfer,
            u64::from(size),
        );
        // Once every byte of a kept file is here the camera may have dropped its
        // copy, so a lost or failed reply does not discard the file.
        let complete = kept && transfer.received == item.size;
        if !complete && (!matches!(status, Ok(OK)) || transfer.received != offset + size) {
            return Err("uncertain");
        }
        offset += size;
    }
    transfer.finish()
}

/// Whether the camera holds a shot for the computer to read.
pub(super) fn waiting(camera: &mut Camera) -> io::Result<bool> {
    let mut info = Vec::new();
    Ok(camera.operation(ITEM_INFO, &[], &mut info, 256)? == OK && !info.is_empty())
}

// The item the camera holds, looked for until `wait` has passed.
fn next_item(camera: &mut Camera, wait: Duration) -> Result<Option<DirectItem>, &'static str> {
    let until = Instant::now() + wait;
    loop {
        let mut info = Vec::new();
        let status = camera.operation(ITEM_INFO, &[], &mut info, 256).map_err(|_| "uncertain")?;
        if status == OK && !info.is_empty() {
            return DirectItem::parse(&info).ok_or("uncertain").map(Some);
        }
        if Instant::now() >= until {
            return Ok(None);
        }
        // its announcement is not waited for: it may have come already
        while camera.try_event().map_err(|_| "uncertain")?.is_some() {}
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Reads the shot made with the camera's own shutter, which with the capture
/// target in memory waits there and holds the camera up. Never fires. The RAW
/// goes to `output`, or the JPEG when the camera makes no RAW.
pub(super) fn collect<W: io::Write>(
    camera: &mut Camera,
    output: &mut W,
    report: ReportProgress<'_>,
) -> Result<(u32, CaptureFile), &'static str> {
    camera.set_deadline(Instant::now() + Duration::from_secs(120));
    let raw = camera.data(0x1015, &[0xD00D], 2).map_or(true, |format| super::records_raw(&format));
    let high_res = camera.data(0x1015, &[0xD009], 2).is_ok_and(|drive| drive == [0x21, 0]);
    let mut found = false;
    // as in capture(): a preview and a reference can come before the RAW
    for _ in 0..3 {
        let wait = Duration::from_secs(if found && high_res { 45 } else { 3 });
        let Some(item) = next_item(camera, wait)? else { break };
        found = true;
        let wanted = matches!(item.file, CaptureFile::Raw) || (!raw && matches!(item.file, CaptureFile::Preview));
        let written = read_item(camera, &item, wanted.then_some(&mut *output), report)?;
        if wanted {
            return Ok((written, item.file));
        }
    }
    Err("nothing")
}

pub(super) fn capture<W: io::Write>(
    camera: &mut Camera,
    high_res: bool,
    output: &mut W,
    report: ReportProgress<'_>,
) -> Result<u32, &'static str> {
    let deadline = Instant::now() + Duration::from_secs(120);
    camera.set_deadline(deadline);
    // An existing direct-store item may belong to a previous capture. Leave
    // it intact and refuse to associate it with a new shutter release.
    let mut pending = Vec::new();
    let status = camera
        .operation(ITEM_INFO, &[], &mut pending, 256)
        .map_err(|_| "settings")?;
    match (status, pending.is_empty()) {
        (OK, true) => {}
        (_, false) => return Err("pendingTransfer"),
        _ => return Err("settings"),
    }
    // Hold the shutter briefly before releasing: in live view, an immediate
    // release can arrive before the camera registers the press.
    let _ = high_res;
    press_shutter(camera, deadline, Duration::from_millis(120))?;
    // Each file is announced separately. High Res can add a JPEG and an
    // ORI reference. Retain the ORF from either shooting mode.
    for _ in 0..3 {
        report(CaptureProgress::WaitingForCamera);
        wait_for_item(camera, deadline).map_err(|_| "noRaw")?;
        let data = camera.data(ITEM_INFO, &[], 256).map_err(|_| "uncertain")?;
        let item = DirectItem::parse(&data).ok_or("uncertain")?;
        let target = matches!(item.file, CaptureFile::Raw).then_some(&mut *output);
        let written = read_item(camera, &item, target, report)?;
        if matches!(item.file, CaptureFile::Raw) {
            return Ok(written);
        }
    }
    Err("noRaw")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::om_capture::{Channel, IO_TIMEOUT, SHUTTER};
    use std::net::TcpListener;

    #[test]
    fn direct_item_distinguishes_combined_raw_from_reference_frame() {
        let info = [
            3, 0, 0, 0, b'F', b'R', b'O', b'.', 0xbf, 0x90, 0xc1, 0x03, 0, 0, 0, 0, 2, 0x7f, 0, 0,
            0, 0,
        ];
        assert_eq!(
            DirectItem::parse(&info),
            Some(DirectItem {
                file: CaptureFile::Raw,
                size: 63_017_151,
                handle: 0x7f02,
            })
        );
        let mut reference = info;
        reference[..8].copy_from_slice(&[4, 0, 0, 0, b'I', b'R', b'O', b'.']);
        assert_eq!(
            DirectItem::parse(&reference).unwrap().file,
            CaptureFile::Reference
        );
        // Descriptor from a real Handheld High Res transfer.
        let handheld = [
            3, 0, 0, 0, b'F', b'R', b'O', b'.', 0xce, 0x47, 0x5b, 0x02,
            1, 0, 0, 0, 2, 0x7f, 0, 0, 0, 0,
        ];
        assert_eq!(DirectItem::parse(&handheld).unwrap().size, 39_536_590);
        reference[11] = 0xff;
        assert!(DirectItem::parse(&reference).is_none());
    }

    #[test]
    fn capture_drains_companions_and_returns_the_combined_raw() {
        check_transfer(true);
    }

    #[test]
    fn single_shot_transfers_the_first_announced_raw() {
        check_transfer(false);
    }

    // the last chunk tells the camera to clear the item, so a reply lost
    // after every byte arrived must not lose the file
    #[test]
    fn a_lost_reply_after_the_last_byte_keeps_the_raw() {
        check_transfer_reply(false, false);
    }

    fn check_transfer(high_res: bool) {
        check_transfer_reply(high_res, true);
    }

    fn check_transfer_reply(high_res: bool, last_reply: bool) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let deadline = Instant::now() + IO_TIMEOUT;
        let simulator = std::thread::spawn(move || {
            let mut commands = Channel {
                socket: listener.accept().unwrap().0,
                deadline,
                idle_timeout: IO_TIMEOUT,
            };
            let mut events = Channel {
                socket: listener.accept().unwrap().0,
                deadline,
                idle_timeout: IO_TIMEOUT,
            };
            let mut expect = |opcode: u16, args: &[u32], payload: &[u8], reply: bool| {
                let request = commands.expect(6).unwrap();
                assert_eq!(request[4..6], opcode.to_le_bytes());
                assert_eq!(
                    request[10..]
                        .as_chunks::<4>()
                        .0
                        .iter()
                        .copied()
                        .map(u32::from_le_bytes)
                        .collect::<Vec<_>>(),
                    args
                );
                let id = &request[6..10];
                if !payload.is_empty() {
                    commands
                        .send(9, &[id, &(payload.len() as u64).to_le_bytes()].concat())
                        .unwrap();
                    commands.send(12, &[id, payload].concat()).unwrap();
                }
                if reply {
                    commands
                        .send(7, &[&OK.to_le_bytes()[..], id].concat())
                        .unwrap();
                }
            };
            expect(ITEM_INFO, &[], &[], true);
            expect(SHUTTER, &[3], &[], true);
            expect(SHUTTER, &[6], &[], true);
            let items = [
                (5u32, b"GPJ.", &b"jpeg"[..]),
                (4u32, b"IRO.", &b"reference"[..]),
                (3u32, b"FRO.", &b"raw"[..]),
            ];
            for &(kind, extension, payload) in &items[if high_res { 0 } else { 2 }..] {
                events
                    .send(8, &[&ITEM_READY_CODE.to_le_bytes()[..], &[0; 16]].concat())
                    .unwrap();
                let info = [
                    &kind.to_le_bytes()[..],
                    extension,
                    &(payload.len() as u32).to_le_bytes(),
                    &1u32.to_le_bytes(),
                    &0x7f02u32.to_le_bytes(),
                    &[0; 2],
                ]
                .concat();
                expect(ITEM_INFO, &[], &info, true);
                let reply = last_reply || kind != 3;
                expect(READ_ITEM, &[0x7f02, 0, payload.len() as u32, 1], payload, reply);
            }
        });
        let mut camera = Camera::from_wifi_channels(
            Channel::open(address, deadline).unwrap(),
            Channel::open(address, deadline).unwrap(),
            deadline,
        );
        let progress = std::cell::RefCell::new(Vec::new());
        let mut raw = Vec::new();
        assert_eq!(
            capture(&mut camera, high_res, &mut raw, &|event| progress.borrow_mut().push(event)).unwrap(),
            3
        );
        assert_eq!(raw, b"raw");
        let files: Vec<_> = progress
            .into_inner()
            .into_iter()
            .filter_map(|event| match event {
                CaptureProgress::Transferring {
                    file,
                    received,
                    total,
                } if received == total => Some(file),
                _ => None,
            })
            .collect();
        let expected = [CaptureFile::Preview, CaptureFile::Reference, CaptureFile::Raw];
        assert_eq!(files, expected[if high_res { 0 } else { 2 }..]);
        simulator.join().unwrap();
    }
}
