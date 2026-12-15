// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

use super::{protocol, PtpEvent};
use std::io::{self, Write};
use std::time::{Duration, Instant};

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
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
#[cfg_attr(not(any(target_os = "macos", target_os = "linux", target_os = "windows", test)), allow(dead_code))]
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
#[cfg_attr(not(any(target_os = "linux", target_os = "windows", test)), allow(dead_code))]
pub(super) fn parse_ptp_response_status(response: &[u8]) -> io::Result<u16> {
    let status = response.get(6..8).ok_or_else(protocol)?;
    Ok(u16::from_le_bytes([status[0], status[1]]))
}

/// Parses a USB PTP interrupt event container (`len >= 12`, `type == 4`).
#[cfg_attr(not(any(target_os = "linux", target_os = "windows", test)), allow(dead_code))]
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

/// A USB connect failure the page can explain: `code` is what `connect_error`
/// reports. It rides inside the `io::Error` so a Wi-Fi permission error is
/// never mistaken for a USB one.
#[derive(Debug)]
pub(super) struct UsbConnectError {
    pub(super) code: &'static str,
    what: &'static str,
}

impl std::fmt::Display for UsbConnectError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.what)
    }
}

impl std::error::Error for UsbConnectError {}

#[cfg_attr(not(any(target_os = "linux", target_os = "windows", test)), allow(dead_code))]
pub(super) fn usb_connect_error(kind: io::ErrorKind, code: &'static str, what: &'static str) -> io::Error {
    io::Error::new(kind, UsbConnectError { code, what })
}

const PTP_DATA: u16 = 2;
const PTP_RESPONSE: u16 = 3;
const PTP_HEADER: usize = 12;
/// A response carries at most five parameters.
const PTP_RESPONSE_MAX: usize = PTP_HEADER + 20;

/// Encodes one data container (`len`, `type=2`, `code`, `tx_id`, payload).
#[cfg(any(target_os = "linux", target_os = "windows", test))]
fn encode_ptp_data(code: u16, tx_id: u32, payload: &[u8]) -> io::Result<Vec<u8>> {
    let total = u32::try_from(PTP_HEADER + payload.len()).map_err(|_| protocol())?;
    let mut bytes = Vec::with_capacity(PTP_HEADER + payload.len());
    bytes.extend(total.to_le_bytes());
    bytes.extend(PTP_DATA.to_le_bytes());
    bytes.extend(code.to_le_bytes());
    bytes.extend(tx_id.to_le_bytes());
    bytes.extend_from_slice(payload);
    Ok(bytes)
}

/// A transfer whose length is a multiple of the endpoint's packet size needs a
/// zero-length packet after it, or the camera keeps waiting for the rest.
#[cfg(any(target_os = "linux", target_os = "windows", test))]
fn needs_zero_length_packet(len: usize, max_packet: usize) -> bool {
    max_packet != 0 && len != 0 && len.is_multiple_of(max_packet)
}

#[cfg(any(target_os = "linux", target_os = "windows", test))]
enum ReadPhase {
    Header,
    Data(u64),
    Response(usize),
}

/// Reads the containers of one transaction from chunks of the bulk IN pipe,
/// whatever the chunk boundaries, and streams the data phase to a writer. The
/// data length is checked against the limit before its first byte is written.
#[cfg(any(target_os = "linux", target_os = "windows", test))]
struct ContainerReader {
    transaction: u32,
    limit: u64,
    phase: ReadPhase,
    head: Vec<u8>,
}

#[cfg(any(target_os = "linux", target_os = "windows", test))]
impl ContainerReader {
    fn new(transaction: u32, limit: u64) -> Self {
        Self { transaction, limit, phase: ReadPhase::Header, head: Vec::new() }
    }

    /// Takes the next chunk; `Some(status)` once the response is complete.
    fn feed(&mut self, mut chunk: &[u8], output: &mut dyn Write) -> io::Result<Option<u16>> {
        loop {
            match self.phase {
                ReadPhase::Header => {
                    let take = (PTP_HEADER - self.head.len()).min(chunk.len());
                    self.head.extend_from_slice(&chunk[..take]);
                    chunk = &chunk[take..];
                    if self.head.len() < PTP_HEADER {
                        return Ok(None);
                    }
                    let length = u32::from_le_bytes(self.head[0..4].try_into().unwrap()) as usize;
                    let kind = u16::from_le_bytes([self.head[4], self.head[5]]);
                    let transaction = u32::from_le_bytes(self.head[8..12].try_into().unwrap());
                    if length < PTP_HEADER || transaction != self.transaction {
                        return Err(protocol());
                    }
                    match kind {
                        PTP_DATA => {
                            let payload = (length - PTP_HEADER) as u64;
                            if payload > self.limit {
                                return Err(protocol());
                            }
                            self.head.clear();
                            self.phase = if payload == 0 { ReadPhase::Header } else { ReadPhase::Data(payload) };
                        }
                        PTP_RESPONSE if length <= PTP_RESPONSE_MAX => {
                            self.phase = ReadPhase::Response(length);
                        }
                        _ => return Err(protocol()),
                    }
                }
                ReadPhase::Data(left) => {
                    if chunk.is_empty() {
                        return Ok(None);
                    }
                    let take = usize::try_from(left).unwrap_or(usize::MAX).min(chunk.len());
                    output.write_all(&chunk[..take])?;
                    chunk = &chunk[take..];
                    let left = left - take as u64;
                    self.phase = if left == 0 { ReadPhase::Header } else { ReadPhase::Data(left) };
                }
                ReadPhase::Response(length) => {
                    let take = (length - self.head.len()).min(chunk.len());
                    // a response ends the transaction; bytes after it are not ours
                    self.head.extend_from_slice(&chunk[..take]);
                    if self.head.len() < length {
                        return Ok(None);
                    }
                    return parse_ptp_response_status(&self.head).map(Some);
                }
            }
        }
    }
}

/// The status code of a class Get Device Status reply (u16 length, u16 code).
#[cfg(any(target_os = "linux", target_os = "windows", test))]
fn parse_device_status(reply: &[u8]) -> Option<u16> {
    (reply.len() >= 4).then(|| u16::from_le_bytes([reply[2], reply[3]]))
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

    pub(super) fn close_on_drop(&mut self) {}
}

#[cfg(target_os = "macos")]
impl Drop for UsbTransport {
    fn drop(&mut self) {
        unsafe { immage_om_usb_ptp_close(self.handle.as_ptr(), 500) };
    }
}

#[cfg(any(target_os = "linux", target_os = "windows", test))]
struct ParkSlot<T> {
    slot: std::sync::Mutex<Option<T>>,
    occupied: std::sync::atomic::AtomicBool,
}

#[cfg(any(target_os = "linux", target_os = "windows", test))]
impl<T> ParkSlot<T> {
    const fn new() -> Self {
        Self {
            slot: std::sync::Mutex::new(None),
            occupied: std::sync::atomic::AtomicBool::new(false),
        }
    }

    fn is_occupied(&self) -> bool {
        self.occupied.load(std::sync::atomic::Ordering::Acquire)
    }

    fn take(&self) -> Option<T> {
        let mut guard = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        let item = guard.take();
        self.occupied.store(false, std::sync::atomic::Ordering::Release);
        item
    }

    /// Parks `item` iff not closing, `owner_epoch == release_epoch()`, and the
    /// slot is empty. Returns `Err(item)` with the lock released so `Drop`
    /// never runs while holding `slot`.
    fn try_park(&self, item: T, owner_epoch: u64) -> Result<(), T> {
        if super::is_closing() || owner_epoch != super::release_epoch() {
            return Err(item);
        }
        let mut guard = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        if !super::is_closing() && owner_epoch == super::release_epoch() && guard.is_none() {
            *guard = Some(item);
            self.occupied.store(true, std::sync::atomic::Ordering::Release);
            Ok(())
        } else {
            drop(guard);
            Err(item)
        }
    }

    fn release(&self) -> Option<T> {
        let _ = super::bump_release_epoch();
        self.take()
    }
}

#[cfg(any(target_os = "linux", target_os = "windows", test))]
trait ParkableSession: Sized {
    fn is_unusable(&self) -> bool;
    fn on_unpark(&mut self) -> io::Result<()>;
}

#[cfg(any(target_os = "linux", target_os = "windows", test))]
struct ParkedTransport<S: ParkableSession + 'static> {
    session: Option<S>,
    park_on_drop: bool,
    owner_epoch: u64,
    slot: &'static ParkSlot<S>,
    on_park: fn(),
}

#[cfg(any(target_os = "linux", target_os = "windows", test))]
impl<S: ParkableSession + 'static> ParkedTransport<S> {
    fn connect(
        slot: &'static ParkSlot<S>,
        on_park: fn(),
        on_reuse: impl FnOnce(),
        on_reap_fail: impl FnOnce(&io::Error),
        open: impl FnOnce() -> io::Result<S>,
    ) -> io::Result<Self> {
        if let Some(mut session) = slot.take() {
            match session.on_unpark() {
                Ok(()) => {
                    on_reuse();
                    return Ok(Self {
                        session: Some(session),
                        park_on_drop: true,
                        owner_epoch: super::owner_epoch(),
                        slot,
                        on_park,
                    });
                }
                Err(error) => {
                    on_reap_fail(&error);
                    drop(session);
                }
            }
        }
        let session = open()?;
        Ok(Self {
            session: Some(session),
            park_on_drop: true,
            owner_epoch: super::owner_epoch(),
            slot,
            on_park,
        })
    }

    fn close_on_drop(&mut self) {
        self.park_on_drop = false;
    }
}

#[cfg(any(target_os = "linux", target_os = "windows", test))]
impl<S: ParkableSession + 'static> Drop for ParkedTransport<S> {
    fn drop(&mut self) {
        let Some(session) = self.session.take() else {
            return;
        };
        if self.park_on_drop && !session.is_unusable() {
            match self.slot.try_park(session, self.owner_epoch) {
                Ok(()) => (self.on_park)(),
                Err(session) => drop(session),
            }
        } else {
            drop(session);
        }
    }
}

#[cfg(any(target_os = "linux", target_os = "windows"))]
mod raw_usb {
    use super::*;
    use nusb::descriptors::TransferType;
    use nusb::transfer::{
        Buffer, Bulk, BulkOrInterrupt, Completion, ControlIn, ControlOut, ControlType, Direction,
        EndpointDirection, In, Interrupt, Out, Recipient, TransferError,
    };
    use nusb::{Device, Endpoint, ErrorKind, Interface, MaybeFuture};
    use std::collections::VecDeque;

    /// OM Digital and its Olympus predecessor.
    const OM_VENDORS: [u16; 2] = [0x33a2, 0x07b4];
    const READ_SIZE: usize = 1 << 20;
    /// After a cancel, how long to wait for the cancelled transfers to return.
    const DRAIN: Duration = Duration::from_secs(1);
    const CLOSE: Duration = Duration::from_millis(500);
    /// The camera stops answering bulk transfers when its interrupt events
    /// back up, so keep several reads queued and reap them during every wait.
    const EVENT_READS: usize = 8;
    /// Events held for the caller; macOS keeps the same 64.
    const EVENT_QUEUE: usize = 64;
    /// Longest a bulk wait blocks before the event reads are reaped.
    const SLICE: Duration = Duration::from_millis(10);
    const OK: u16 = 0x2001;
    const SESSION_ALREADY_OPEN: u16 = 0x201e;
    const SESSION_NOT_OPEN: u16 = 0x2003;
    /// How long a busy interface is retried, and the gap between tries.
    const BUSY_WINDOW: Duration = Duration::from_millis(1500);
    const BUSY_STEP: Duration = Duration::from_millis(100);
    /// Longest wait for one endpoint's cancelled transfers to return on drop.
    const RELEASE_DRAIN: Duration = Duration::from_millis(200);
    /// Time given to the reset when a broken transport is dropped.
    const RESET_ON_DROP: Duration = Duration::from_secs(2);
    /// Gap between Get Device Status polls after a reset.
    const STATUS_POLL: Duration = Duration::from_millis(100);

    fn note(line: &str) {
        super::super::trace::note(line);
    }

    /// Counts the bytes a response wrote, so a retry only follows an empty one.
    struct Counting<W: Write> {
        inner: W,
        bytes: u64,
    }

    impl<W: Write> Write for Counting<W> {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            let n = self.inner.write(buf)?;
            self.bytes += n as u64;
            Ok(n)
        }

        fn flush(&mut self) -> io::Result<()> {
            self.inner.flush()
        }
    }

    fn from_nusb(error: nusb::Error) -> io::Error {
        match error.kind() {
            #[cfg(target_os = "windows")]
            ErrorKind::Unsupported => usb_connect_error(
                io::ErrorKind::Unsupported,
                "usbDriver",
                "check the WinUSB driver for the camera interface",
            ),
            #[cfg(target_os = "linux")]
            ErrorKind::PermissionDenied => usb_connect_error(
                io::ErrorKind::PermissionDenied,
                "usbPermission",
                "usb camera access denied",
            ),
            // nusb maps Busy to io::ErrorKind::Other, so say it here.
            ErrorKind::Busy => usb_connect_error(
                io::ErrorKind::ResourceBusy,
                "usbHeld",
                "usb camera is in use by another program",
            ),
            ErrorKind::Disconnected => {
                io::Error::new(io::ErrorKind::BrokenPipe, "usb camera disconnected")
            }
            ErrorKind::NotFound => io::Error::new(io::ErrorKind::NotFound, error),
            _ => io::Error::other(error),
        }
    }

    fn from_transfer(error: TransferError) -> io::Error {
        match error {
            TransferError::Disconnected => {
                io::Error::new(io::ErrorKind::BrokenPipe, "usb camera disconnected")
            }
            other => io::Error::new(io::ErrorKind::BrokenPipe, other),
        }
    }

    fn outcome(result: &io::Result<u16>) -> String {
        match result {
            Ok(status) => format!("{status:04x}"),
            Err(error) => format!("error {:?}", error.kind()),
        }
    }

    fn poisoned() -> io::Error {
        io::Error::new(io::ErrorKind::BrokenPipe, "usb transport unusable")
    }

    /// Events reaped but not yet handed out; the oldest is dropped when full.
    struct EventQueue {
        events: VecDeque<PtpEvent>,
        cap: usize,
    }

    impl EventQueue {
        fn new(cap: usize) -> Self {
            Self { events: VecDeque::new(), cap }
        }

        fn push(&mut self, event: PtpEvent) {
            if self.events.len() >= self.cap {
                self.events.pop_front();
            }
            self.events.push_back(event);
        }

        fn pop(&mut self) -> Option<PtpEvent> {
            self.events.pop_front()
        }

        fn clear(&mut self) {
            self.events.clear();
        }
    }

    /// The interrupt endpoint with its reaped events.
    struct EventPipe {
        endpoint: Endpoint<Interrupt, In>,
        queue: EventQueue,
        disconnected: bool,
    }

    impl EventPipe {
        /// One wait on the event reads. A read that is not an event is put back.
        fn poll(&mut self, wait: Duration) -> io::Result<Polled> {
            let Some(completion) = self.endpoint.wait_next_complete(wait) else {
                return Ok(Polled::Empty);
            };
            let Completion { mut buffer, status, .. } = completion;
            match status {
                Ok(()) | Err(TransferError::Cancelled) => {
                    let event = if status.is_ok() { parse_ptp_event(&buffer) } else { None };
                    buffer.clear();
                    self.endpoint.submit(buffer);
                    Ok(event.map_or(Polled::Skipped, Polled::Event))
                }
                Err(error) => {
                    if matches!(error, TransferError::Disconnected) {
                        self.disconnected = true;
                    }
                    Err(from_transfer(error))
                }
            }
        }

        /// Moves every completed event read into the queue and resubmits it.
        fn reap(&mut self) -> io::Result<()> {
            loop {
                match self.poll(Duration::ZERO)? {
                    Polled::Event(event) => self.queue.push(event),
                    Polled::Skipped => {}
                    Polled::Empty => return Ok(()),
                }
            }
        }
    }

    /// The next completion on `endpoint`, reaping `events` between short
    /// slices so the camera's events never back up behind a long transfer. On
    /// timeout the endpoint's transfers are cancelled and given a bounded time
    /// to return, so nothing outlives the call.
    fn wait_one<T: BulkOrInterrupt, D: EndpointDirection>(
        endpoint: &mut Endpoint<T, D>,
        events: &mut EventPipe,
        deadline: Instant,
    ) -> io::Result<Completion> {
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            let slice = left.min(SLICE);
            if let Some(completion) = endpoint.wait_next_complete(slice) {
                return Ok(completion);
            }
            events.reap()?;
            if slice == left {
                break;
            }
        }
        endpoint.cancel_all();
        let end = Instant::now() + DRAIN;
        while endpoint.pending() > 0 {
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() || endpoint.wait_next_complete(left).is_none() {
                break;
            }
        }
        Err(io::ErrorKind::TimedOut.into())
    }

    enum Polled {
        Event(PtpEvent),
        Skipped,
        Empty,
    }

    static PARKED: ParkSlot<UsbSession> = ParkSlot::new();

    pub(in super::super) fn has_parked() -> bool {
        PARKED.is_occupied()
    }

    pub(in super::super) fn release_parked() {
        if let Some(session) = PARKED.release() {
            drop(session);
            note("[ptp usb] released parked session");
        }
    }

    struct UsbSession {
        // Field order is drop order: endpoints, then the interface, then the device.
        bulk_out: Endpoint<Bulk, Out>,
        bulk_in: Endpoint<Bulk, In>,
        events: EventPipe,
        interface: Interface,
        _device: Device,
        out_packet: usize,
        read_size: usize,
        in_buf: Option<Buffer>,
        transaction: u32,
        /// A transfer was abandoned or the data phase broke: the camera may be
        /// mid-transaction, so every later call fails and Drop sends nothing.
        poisoned: bool,
        /// The USB device disconnected: skip CloseSession and reset on drop.
        disconnected: bool,
        /// The session was reopened after a 0x2003; done at most once.
        reopened: bool,
    }

    impl ParkableSession for UsbSession {
        fn is_unusable(&self) -> bool {
            self.poisoned || self.disconnected || self.events.disconnected
        }

        fn on_unpark(&mut self) -> io::Result<()> {
            if let Err(error) = self.events.reap() {
                self.poisoned = true;
                self.disconnected |= self.events.disconnected;
                return Err(error);
            }
            self.events.queue.clear();
            self.reopened = false;
            Ok(())
        }
    }

    pub(in super::super) struct UsbTransport(ParkedTransport<UsbSession>);

    impl UsbTransport {
        pub(in super::super) fn connect(deadline: Instant) -> io::Result<Self> {
            if deadline <= Instant::now() {
                return Err(io::ErrorKind::TimedOut.into());
            }
            ParkedTransport::connect(
                &PARKED,
                || note("[ptp usb] parked session"),
                || note("[ptp usb] reused parked session"),
                |error| {
                    note(&format!(
                        "[ptp usb] parked session unusable ({:?}), reconnecting",
                        error.kind()
                    ));
                },
                || UsbSession::connect_fresh(deadline),
            )
            .map(Self)
        }

        pub(in super::super) fn exchange(
            &mut self,
            code: u16,
            params: &[u32],
            outgoing: Option<&[u8]>,
            output: impl Write,
            limit: u64,
            deadline: Instant,
        ) -> io::Result<u16> {
            self.0
                .session
                .as_mut()
                .ok_or_else(poisoned)?
                .exchange(code, params, outgoing, output, limit, deadline)
        }

        pub(in super::super) fn try_event(&mut self) -> io::Result<Option<PtpEvent>> {
            self.0.session.as_mut().ok_or_else(poisoned)?.try_event()
        }

        pub(in super::super) fn wait_event(
            &mut self,
            deadline: Instant,
            idle_timeout: Duration,
        ) -> io::Result<Option<PtpEvent>> {
            self.0
                .session
                .as_mut()
                .ok_or_else(poisoned)?
                .wait_event(deadline, idle_timeout)
        }

        pub(in super::super) fn close_on_drop(&mut self) {
            self.0.close_on_drop();
        }
    }

    impl UsbSession {
        fn connect_fresh(deadline: Instant) -> io::Result<Self> {
            // One attempt with the whole deadline: OpenSession can take 2-3 s on
            // a healthy camera, and a reset after a shorter cap closed the new
            // session late (0x2003). A broken connection is reset when its
            // session is dropped.
            let mut session = Self::open(deadline)?;
            if let Err(error) = session.open_session(deadline) {
                note(&format!("[ptp usb] connect attempt failed: {:?}", error.kind()));
                session.poisoned = true;
                session.disconnected |= session.events.disconnected;
                return Err(error);
            }
            Ok(session)
        }

        fn open(deadline: Instant) -> io::Result<Self> {
            if deadline <= Instant::now() {
                return Err(io::ErrorKind::TimedOut.into());
            }
            let busy_end = deadline.min(Instant::now() + BUSY_WINDOW);
            let mut found = None;
            let mut om_present = false;
            #[cfg(target_os = "windows")]
            let mut descriptor_error = None;
            for info in nusb::list_devices().wait().map_err(from_nusb)? {
                if !OM_VENDORS.contains(&info.vendor_id()) {
                    continue;
                }
                om_present = true;
                #[cfg(target_os = "linux")]
                let ptp = info
                    .interfaces()
                    .find(|i| i.class() == 6 && i.subclass() == 1 && i.protocol() == 1)
                    .map(|i| i.interface_number());
                #[cfg(target_os = "linux")]
                let candidate = ptp.map(|number| (info, number));
                // nusb's Windows enumeration summaries omit interfaces for
                // whole-device WinUSB bindings. Read the active descriptors
                // from the hub before trying to claim the PTP interface.
                #[cfg(target_os = "windows")]
                let candidate = match info.open().wait() {
                    Ok(device) => match device.active_configuration() {
                        Ok(config) => config
                            .interface_alt_settings()
                            .find(|i| i.class() == 6 && i.subclass() == 1 && i.protocol() == 1)
                            .map(|i| (device.clone(), i.interface_number())),
                        Err(error) => {
                            descriptor_error.get_or_insert_with(|| io::Error::other(error));
                            continue;
                        }
                    },
                    Err(error) => {
                        descriptor_error.get_or_insert_with(|| from_nusb(error));
                        continue;
                    }
                };
                if candidate.is_some() {
                    found = candidate;
                    break;
                }
            }
            let Some((candidate, number)) = found else {
                #[cfg(target_os = "windows")]
                if let Some(error) = descriptor_error {
                    return Err(error);
                }
                return Err(if om_present {
                    usb_connect_error(
                        io::ErrorKind::InvalidInput,
                        "usbMode",
                        "usb camera is not in tether mode",
                    )
                } else {
                    io::Error::new(io::ErrorKind::NotFound, "no usb camera")
                });
            };
            // Claim the existing binding without detaching or replacing a driver.
            // Windows requires this interface to be bound to WinUSB.
            // Our own just-dropped transport may still hold the interface for a
            // moment, so a busy claim is retried briefly before it is reported.
            let mut retried = false;
            let (device, interface) = loop {
                #[cfg(target_os = "linux")]
                let attempt = candidate.open().wait().and_then(|device| {
                    let interface = device.claim_interface(number).wait()?;
                    Ok((device, interface))
                });
                #[cfg(target_os = "windows")]
                let attempt = candidate.claim_interface(number).wait()
                    .map(|interface| (candidate.clone(), interface));
                match attempt {
                    Ok(pair) => {
                        if retried {
                            note("[ptp usb] interface busy, claimed after retrying");
                        }
                        break pair;
                    }
                    Err(error)
                        if error.kind() == ErrorKind::Busy
                            && Instant::now() + BUSY_STEP < busy_end =>
                    {
                        if !retried {
                            note("[ptp usb] interface busy, retrying");
                            retried = true;
                        }
                        std::thread::sleep(BUSY_STEP);
                    }
                    Err(error) => {
                        if retried {
                            note(&format!("[ptp usb] interface still busy: {error}"));
                        }
                        return Err(from_nusb(error));
                    }
                }
            };

            let (out, inn, int, alt) = {
                let alt = interface
                    .descriptors()
                    .find(|d| d.class() == 6 && d.subclass() == 1 && d.protocol() == 1)
                    .ok_or_else(protocol)?;
                let (mut out, mut inn, mut int) = (None, None, None);
                for ep in alt.endpoints() {
                    match (ep.transfer_type(), ep.direction()) {
                        (TransferType::Bulk, Direction::Out) => out = out.or(Some(ep.address())),
                        (TransferType::Bulk, Direction::In) => inn = inn.or(Some(ep.address())),
                        (TransferType::Interrupt, Direction::In) => int = int.or(Some(ep.address())),
                        _ => {}
                    }
                }
                (out, inn, int, alt.alternate_setting())
            };
            if alt != interface.get_alt_setting() {
                interface.set_alt_setting(alt).wait().map_err(from_nusb)?;
            }
            let (Some(out), Some(inn), Some(int)) = (out, inn, int) else {
                return Err(protocol());
            };
            let bulk_out = interface.endpoint::<Bulk, Out>(out).map_err(from_nusb)?;
            let bulk_in = interface.endpoint::<Bulk, In>(inn).map_err(from_nusb)?;
            let mut endpoint = interface.endpoint::<Interrupt, In>(int).map_err(from_nusb)?;

            let in_packet = bulk_in.max_packet_size();
            let event_packet = endpoint.max_packet_size();
            if in_packet == 0 || event_packet == 0 || bulk_out.max_packet_size() == 0 {
                return Err(protocol());
            }
            // No event thread: these reads are reaped during every wait (wait_one).
            let event_size = 64usize.div_ceil(event_packet) * event_packet;
            for _ in 0..EVENT_READS {
                let buffer = endpoint.allocate(event_size);
                endpoint.submit(buffer);
            }
            let events = EventPipe {
                endpoint,
                queue: EventQueue::new(EVENT_QUEUE),
                disconnected: false,
            };
            Ok(Self {
                out_packet: bulk_out.max_packet_size(),
                read_size: READ_SIZE / in_packet * in_packet,
                bulk_out,
                bulk_in,
                events,
                interface,
                _device: device,
                in_buf: None,
                transaction: 0,
                poisoned: false,
                disconnected: false,
                reopened: false,
            })
        }

        fn open_session(&mut self, deadline: Instant) -> io::Result<()> {
            let started = Instant::now();
            let status = self.run(0x1002, &[1], 0, None, &mut io::sink(), 0, deadline);
            note(&format!(
                "[ptp usb] OpenSession tx 0 -> {} {} ms",
                outcome(&status),
                started.elapsed().as_millis()
            ));
            let mut status = status?;
            if status == SESSION_ALREADY_OPEN {
                let tx = self.next_transaction();
                let closed = self.run(0x1003, &[], tx, None, &mut io::sink(), 0, deadline);
                note(&format!("[ptp usb] 201e: CloseSession tx {tx} -> {}", outcome(&closed)));
                closed?;
                let reopened = self.run(0x1002, &[1], 0, None, &mut io::sink(), 0, deadline);
                note(&format!("[ptp usb] 201e: OpenSession tx 0 -> {}", outcome(&reopened)));
                status = reopened?;
            }
            if status != OK {
                self.poisoned = true;
                return Err(protocol());
            }
            self.transaction = 0;
            Ok(())
        }

        /// Device Reset, then Get Device Status until the camera says OK: the
        /// class spec has the host wait, and a session opened before the reset
        /// finishes is closed by it. Halts are cleared once the camera is ready.
        fn reset(&mut self, deadline: Instant) -> io::Result<()> {
            let sent = self
                .interface
                .control_out(
                    ControlOut {
                        control_type: ControlType::Class,
                        recipient: Recipient::Interface,
                        request: 0x66,
                        value: 0,
                        index: u16::from(self.interface.interface_number()),
                        data: &[],
                    },
                    Duration::from_secs(2),
                )
                .wait();
            note(&format!("[ptp usb] device reset -> {:?}", sent.as_ref().map(|_| ())));
            let index = u16::from(self.interface.interface_number());
            // A camera that refuses the request entirely gets the old
            // behavior (carry on) instead of losing the whole connect deadline.
            let mut refused = 0;
            loop {
                let left = deadline.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    note("[ptp usb] device status wait timed out");
                    return Err(io::ErrorKind::TimedOut.into());
                }
                let reply = self
                    .interface
                    .control_in(
                        ControlIn {
                            control_type: ControlType::Class,
                            recipient: Recipient::Interface,
                            request: 0x67,
                            value: 0,
                            index,
                            length: 32,
                        },
                        left.min(Duration::from_secs(1)),
                    )
                    .wait();
                match reply.as_ref().map(|bytes| parse_device_status(bytes)) {
                    Ok(Some(code)) => {
                        note(&format!("[ptp usb] device status {code:04x}"));
                        if code == OK {
                            break;
                        }
                    }
                    Ok(None) => note("[ptp usb] device status reply too short"),
                    Err(error) => {
                        note(&format!("[ptp usb] device status error: {error}"));
                        refused += 1;
                        if refused == 3 {
                            note("[ptp usb] device status unsupported, continuing");
                            break;
                        }
                    }
                }
                std::thread::sleep(STATUS_POLL.min(deadline.saturating_duration_since(Instant::now())));
            }
            let _ = self.bulk_in.clear_halt().wait();
            let _ = self.bulk_out.clear_halt().wait();
            Ok(())
        }

        fn next_transaction(&mut self) -> u32 {
            self.transaction = self.transaction.wrapping_add(1);
            if self.transaction == 0 {
                self.transaction = 1;
            }
            self.transaction
        }

        fn transfer_err(&mut self, error: TransferError) -> io::Error {
            if matches!(error, TransferError::Disconnected) {
                self.disconnected = true;
            }
            from_transfer(error)
        }

        #[allow(clippy::too_many_arguments)]
        fn run(
            &mut self,
            code: u16,
            params: &[u32],
            transaction: u32,
            outgoing: Option<&[u8]>,
            output: &mut dyn Write,
            limit: u64,
            deadline: Instant,
        ) -> io::Result<u16> {
            if self.poisoned {
                return Err(poisoned());
            }
            let result = self.transact(code, params, transaction, outgoing, output, limit, deadline);
            if result.is_err() {
                self.poisoned = true;
                self.disconnected |= self.events.disconnected;
            }
            result
        }

        #[allow(clippy::too_many_arguments)]
        fn transact(
            &mut self,
            code: u16,
            params: &[u32],
            transaction: u32,
            outgoing: Option<&[u8]>,
            output: &mut dyn Write,
            limit: u64,
            deadline: Instant,
        ) -> io::Result<u16> {
            self.send(&encode_ptp_command(code, transaction, params)?, deadline)?;
            if let Some(payload) = outgoing.filter(|bytes| !bytes.is_empty()) {
                self.send(&encode_ptp_data(code, transaction, payload)?, deadline)?;
            }
            let mut reader = ContainerReader::new(transaction, limit);
            loop {
                let mut buffer = match self.in_buf.take() {
                    Some(buffer) => buffer,
                    None => self.bulk_in.allocate(self.read_size),
                };
                buffer.clear();
                self.bulk_in.submit(buffer);
                let completion = wait_one(&mut self.bulk_in, &mut self.events, deadline)?;
                if let Err(error) = completion.status {
                    return Err(self.transfer_err(error));
                }
                // A zero-length read ends a data phase; there is nothing to parse.
                let done = if completion.buffer.is_empty() {
                    None
                } else {
                    reader.feed(&completion.buffer, output)?
                };
                self.in_buf = Some(completion.buffer);
                if let Some(status) = done {
                    self.events.reap()?;
                    return Ok(status);
                }
            }
        }

        fn send(&mut self, bytes: &[u8], deadline: Instant) -> io::Result<()> {
            let mut buffer = Buffer::new(bytes.len());
            buffer.extend_from_slice(bytes);
            self.bulk_out.submit(buffer);
            let completion = wait_one(&mut self.bulk_out, &mut self.events, deadline)?;
            if let Err(error) = completion.status {
                return Err(self.transfer_err(error));
            }
            if completion.actual_len != bytes.len() {
                return Err(io::Error::new(io::ErrorKind::BrokenPipe, "usb write was cut short"));
            }
            if needs_zero_length_packet(bytes.len(), self.out_packet) {
                self.bulk_out.submit(Buffer::new(0));
                if let Err(error) = wait_one(&mut self.bulk_out, &mut self.events, deadline)?.status {
                    return Err(self.transfer_err(error));
                }
            }
            Ok(())
        }

        fn exchange(
            &mut self,
            code: u16,
            params: &[u32],
            outgoing: Option<&[u8]>,
            mut output: impl Write,
            limit: u64,
            deadline: Instant,
        ) -> io::Result<u16> {
            if self.poisoned {
                return Err(poisoned());
            }
            if deadline <= Instant::now() {
                return Err(io::ErrorKind::TimedOut.into());
            }
            let mut output = Counting { inner: &mut output, bytes: 0 };
            let transaction = self.next_transaction();
            let status = self.run(code, params, transaction, outgoing, &mut output, limit, deadline)?;
            // A closed session answers 0x2003 with no data phase, so the
            // operation can be sent again once; later ones report the status.
            if status != SESSION_NOT_OPEN || self.reopened || output.bytes != 0 {
                return Ok(status);
            }
            self.reopened = true;
            note(&format!("[ptp usb] {code:04x} -> 2003, reopening the session"));
            if deadline <= Instant::now() {
                return Err(io::ErrorKind::TimedOut.into());
            }
            self.open_session(deadline)?;
            let transaction = self.next_transaction();
            self.run(code, params, transaction, outgoing, &mut output, limit, deadline)
        }

        fn try_event(&mut self) -> io::Result<Option<PtpEvent>> {
            if self.poisoned {
                return Err(poisoned());
            }
            if let Some(event) = self.events.queue.pop() {
                return Ok(Some(event));
            }
            if let Err(error) = self.events.reap() {
                self.poisoned = true;
                self.disconnected |= self.events.disconnected;
                return Err(error);
            }
            Ok(self.events.queue.pop())
        }

        fn wait_event(
            &mut self,
            deadline: Instant,
            idle_timeout: Duration,
        ) -> io::Result<Option<PtpEvent>> {
            if self.poisoned {
                return Err(poisoned());
            }
            if let Some(event) = self.events.queue.pop() {
                return Ok(Some(event));
            }
            loop {
                let polled = match self.events.poll(remaining(deadline, idle_timeout)?) {
                    Ok(polled) => polled,
                    Err(error) => {
                        self.poisoned = true;
                        self.disconnected |= self.events.disconnected;
                        return Err(error);
                    }
                };
                match polled {
                    Polled::Event(event) => {
                        // Later completions wait in the queue for the next call.
                        if let Err(error) = self.events.reap() {
                            self.poisoned = true;
                            self.disconnected |= self.events.disconnected;
                            return Err(error);
                        }
                        return Ok(Some(event));
                    }
                    Polled::Skipped => {}
                    Polled::Empty => return Err(io::ErrorKind::TimedOut.into()),
                }
            }
        }
    }

    /// Cancels `endpoint`'s transfers and waits briefly for them to return,
    /// so they do not keep the interface claimed after the drop.
    fn release<T: BulkOrInterrupt, D: EndpointDirection>(endpoint: &mut Endpoint<T, D>) {
        endpoint.cancel_all();
        let end = Instant::now() + RELEASE_DRAIN;
        while endpoint.pending() > 0 {
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() || endpoint.wait_next_complete(left).is_none() {
                break;
            }
        }
    }

    impl Drop for UsbSession {
        fn drop(&mut self) {
            if self.disconnected || self.events.disconnected {
                release(&mut self.bulk_in);
                release(&mut self.bulk_out);
                release(&mut self.events.endpoint);
            } else if self.poisoned {
                // Abandoned transfers first, then the class reset: a camera left
                // mid-transaction answers nothing until it. Errors are ignored.
                release(&mut self.bulk_in);
                release(&mut self.bulk_out);
                release(&mut self.events.endpoint);
                let reset = self.reset(Instant::now() + RESET_ON_DROP);
                note(&format!("[ptp usb] reset on drop -> {:?}", reset.map_err(|e| e.kind())));
            } else {
                let transaction = self.next_transaction();
                let closed = self.run(
                    0x1003,
                    &[],
                    transaction,
                    None,
                    &mut io::sink(),
                    0,
                    Instant::now() + CLOSE,
                );
                note(&format!("[ptp usb] CloseSession tx {transaction} -> {}", outcome(&closed)));
                release(&mut self.events.endpoint);
            }
        }
    }

    #[cfg(test)]
    mod queue_tests {
        use super::*;

        fn event(param1: u32) -> PtpEvent {
            PtpEvent { code: 0xc108, param1 }
        }

        #[test]
        fn queue_keeps_order_and_drops_the_oldest_when_full() {
            let mut queue = EventQueue::new(3);
            for n in 1..=5 {
                queue.push(event(n));
            }
            assert_eq!(queue.pop(), Some(event(3)));
            assert_eq!(queue.pop(), Some(event(4)));
            assert_eq!(queue.pop(), Some(event(5)));
            assert_eq!(queue.pop(), None);
        }

        #[test]
        fn queue_clear_drops_stale_events() {
            let mut queue = EventQueue::new(8);
            queue.push(event(1));
            queue.push(event(2));
            queue.clear();
            assert_eq!(queue.pop(), None);
        }
    }
}

#[cfg(any(target_os = "linux", target_os = "windows"))]
pub(super) use raw_usb::{has_parked, release_parked, UsbTransport};

#[cfg(not(any(target_os = "linux", target_os = "windows")))]
pub(super) fn has_parked() -> bool {
    false
}

#[cfg(not(any(target_os = "linux", target_os = "windows")))]
pub(super) fn release_parked() {}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
pub(super) struct UsbTransport;

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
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

    pub(super) fn close_on_drop(&mut self) {}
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
        if cfg!(any(target_os = "macos", target_os = "linux", target_os = "windows")) {
            assert!(matches!(usb, Ok(ConnectionTarget::Usb)));
        } else {
            assert_eq!(usb.unwrap_err(), "unsupported");
        }
    }

    fn response(transaction: u32, status: u16) -> Vec<u8> {
        let mut bytes = Vec::new();
        bytes.extend(12u32.to_le_bytes());
        bytes.extend(3u16.to_le_bytes());
        bytes.extend(status.to_le_bytes());
        bytes.extend(transaction.to_le_bytes());
        bytes
    }

    #[test]
    fn data_phase_split_across_reads_is_streamed() {
        let payload: Vec<u8> = (0..200u8).collect();
        let mut stream = encode_ptp_data(0x9484, 5, &payload).unwrap();
        stream.extend(response(5, 0x2001));
        for size in [1, 5, 11, 12, 13, 64, 211, 1000] {
            let mut reader = ContainerReader::new(5, 1000);
            let mut out = Vec::new();
            let mut status = None;
            for chunk in stream.chunks(size) {
                status = reader.feed(chunk, &mut out).unwrap();
            }
            assert_eq!(status, Some(0x2001), "chunk size {size}");
            assert_eq!(out, payload, "chunk size {size}");
        }
    }

    #[test]
    fn response_alone_and_zero_length_reads() {
        let mut reader = ContainerReader::new(9, 0);
        let mut out = Vec::new();
        assert_eq!(reader.feed(&[], &mut out).unwrap(), None);
        assert_eq!(reader.feed(&response(9, 0x2019), &mut out).unwrap(), Some(0x2019));
        assert!(out.is_empty());
    }

    #[test]
    fn empty_data_phase_then_response() {
        let mut stream = encode_ptp_data(0x1001, 2, &[]).unwrap();
        stream.extend(response(2, 0x2001));
        let mut reader = ContainerReader::new(2, 0);
        assert_eq!(reader.feed(&stream, &mut Vec::new()).unwrap(), Some(0x2001));
    }

    struct RefuseWrites;

    impl Write for RefuseWrites {
        fn write(&mut self, _: &[u8]) -> io::Result<usize> {
            panic!("a refused data phase must not write");
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn oversized_data_phase_is_refused_before_any_write() {
        // The header alone claims 101 payload bytes; the limit is 100.
        let stream = encode_ptp_data(0x9484, 3, &[0; 101]).unwrap();
        let mut reader = ContainerReader::new(3, 100);
        let error = reader.feed(&stream[..12], &mut RefuseWrites).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        let mut at_limit = ContainerReader::new(3, 101);
        let mut out = Vec::new();
        at_limit.feed(&stream, &mut out).unwrap();
        assert_eq!(out.len(), 101);
    }

    #[test]
    fn wrong_transaction_or_container_is_a_protocol_error() {
        let mut reader = ContainerReader::new(4, 10);
        assert!(reader.feed(&response(5, 0x2001), &mut Vec::new()).is_err());
        let data = encode_ptp_data(0x9484, 6, &[1, 2]).unwrap();
        assert!(ContainerReader::new(4, 10).feed(&data, &mut Vec::new()).is_err());
        let mut event = response(4, 0x2001);
        event[4] = 4;
        assert!(ContainerReader::new(4, 10).feed(&event, &mut Vec::new()).is_err());
        let mut short = response(4, 0x2001);
        short[0] = 8;
        assert!(ContainerReader::new(4, 10).feed(&short, &mut Vec::new()).is_err());
    }

    #[test]
    fn output_failure_is_returned() {
        struct Full;
        impl Write for Full {
            fn write(&mut self, _: &[u8]) -> io::Result<usize> {
                Err(io::ErrorKind::StorageFull.into())
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        let data = encode_ptp_data(0x9484, 1, &[1, 2, 3]).unwrap();
        let error = ContainerReader::new(1, 10).feed(&data, &mut Full).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::StorageFull);
    }

    #[test]
    fn out_transfers_end_with_a_zero_length_packet_on_packet_multiples() {
        assert!(needs_zero_length_packet(512, 512));
        assert!(needs_zero_length_packet(1024, 512));
        assert!(needs_zero_length_packet(64, 64));
        assert!(!needs_zero_length_packet(28, 512));
        assert!(!needs_zero_length_packet(513, 512));
        assert!(!needs_zero_length_packet(0, 512));
        assert!(!needs_zero_length_packet(512, 0));
    }

    #[test]
    fn parses_device_status() {
        assert_eq!(parse_device_status(&[4, 0, 0x01, 0x20]), Some(0x2001));
        assert_eq!(parse_device_status(&[4, 0, 0x19, 0x20, 0, 0]), Some(0x2019));
        assert_eq!(parse_device_status(&[4, 0, 1]), None);
    }

    #[test]
    fn encodes_data_containers() {
        assert_eq!(
            encode_ptp_data(0x9407, 7, &[0xaa, 0xbb]).unwrap(),
            vec![14, 0, 0, 0, 2, 0, 0x07, 0x94, 7, 0, 0, 0, 0xaa, 0xbb]
        );
    }

    #[test]
    fn connect_errors_carry_the_usb_code() {
        use crate::om_capture::connect_error;
        let mode = usb_connect_error(io::ErrorKind::InvalidInput, "usbMode", "mode");
        let permission = usb_connect_error(io::ErrorKind::PermissionDenied, "usbPermission", "p");
        let held = usb_connect_error(io::ErrorKind::ResourceBusy, "usbHeld", "h");
        assert_eq!(connect_error(&mode), "usbMode");
        assert_eq!(connect_error(&permission), "usbPermission");
        assert_eq!(connect_error(&held), "usbHeld");
        // a Wi-Fi permission error is not a USB one
        assert_eq!(connect_error(&io::ErrorKind::PermissionDenied.into()), "connect");
        assert_eq!(connect_error(&io::ErrorKind::NotFound.into()), "connect");
    }

    mod parking_tests {
        use super::*;
        use crate::om_capture::{begin_shutdown, clear_closing_for_test, CameraUse, TEST_LOCK};
        use std::sync::{Arc, Mutex};

        #[derive(Debug, PartialEq)]
        enum Action {
            Opened(u32),
            Reused(u32),
            Parked,
            Closed(u32),
            Reset(u32),
            FastDrop(u32),
            UnparkFailed(u32),
        }

        struct FakeSession {
            id: u32,
            transaction: u32,
            reopened: bool,
            poisoned: bool,
            disconnected: bool,
            unpark_error: Option<io::ErrorKind>,
            log: Arc<Mutex<Vec<Action>>>,
        }

        impl ParkableSession for FakeSession {
            fn is_unusable(&self) -> bool {
                self.poisoned || self.disconnected
            }

            fn on_unpark(&mut self) -> io::Result<()> {
                if let Some(kind) = self.unpark_error {
                    self.poisoned = true;
                    if kind == io::ErrorKind::BrokenPipe {
                        self.disconnected = true;
                    }
                    return Err(kind.into());
                }
                self.reopened = false;
                Ok(())
            }
        }

        impl Drop for FakeSession {
            fn drop(&mut self) {
                // Dropping / closing must never happen while ParkSlot's mutex is held.
                assert!(TEST_PARKED.slot.try_lock().is_ok(), "dropped while PARKED mutex held");
                let action = if self.disconnected {
                    Action::FastDrop(self.id)
                } else if self.poisoned {
                    Action::Reset(self.id)
                } else {
                    Action::Closed(self.id)
                };
                self.log.lock().unwrap().push(action);
            }
        }

        static TEST_PARKED: ParkSlot<FakeSession> = ParkSlot::new();
        static LOG: Mutex<Option<Arc<Mutex<Vec<Action>>>>> = Mutex::new(None);

        struct ResetGuard;
        impl Drop for ResetGuard {
            fn drop(&mut self) {
                drop(TEST_PARKED.take());
                clear_closing_for_test();
                *LOG.lock().unwrap() = None;
            }
        }

        fn setup() -> (ResetGuard, Arc<Mutex<Vec<Action>>>) {
            clear_closing_for_test();
            drop(TEST_PARKED.take());
            let log = Arc::new(Mutex::new(Vec::new()));
            *LOG.lock().unwrap() = Some(log.clone());
            (ResetGuard, log)
        }

        fn connect(id: u32, next_id: &mut u32) -> ParkedTransport<FakeSession> {
            let log = LOG.lock().unwrap().clone().unwrap();
            let opened_id = *next_id;
            ParkedTransport::connect(
                &TEST_PARKED,
                || {
                    LOG.lock().unwrap().as_ref().unwrap().lock().unwrap().push(Action::Parked);
                },
                || {
                    log.lock().unwrap().push(Action::Reused(id));
                },
                |_| {
                    log.lock().unwrap().push(Action::UnparkFailed(id));
                },
                || {
                    *next_id += 1;
                    log.lock().unwrap().push(Action::Opened(opened_id));
                    Ok(FakeSession {
                        id: opened_id,
                        transaction: 0,
                        reopened: false,
                        poisoned: false,
                        disconnected: false,
                        unpark_error: None,
                        log: log.clone(),
                    })
                },
            )
            .unwrap()
        }

        #[test]
        fn healthy_drop_parks_and_reuse_preserves_transaction_and_resets_reopened() {
            let _lock = TEST_LOCK.lock().unwrap();
            let (_guard, log) = setup();
            let mut next_id = 1;

            {
                let _use = CameraUse::acquire().unwrap();
                let mut t = connect(1, &mut next_id);
                let s = t.session.as_mut().unwrap();
                s.transaction = 42;
                s.reopened = true;
                assert!(!TEST_PARKED.is_occupied());
            }
            assert!(TEST_PARKED.is_occupied());

            {
                let _use = CameraUse::acquire().unwrap();
                let t = connect(1, &mut next_id);
                assert!(!TEST_PARKED.is_occupied());
                let s = t.session.as_ref().unwrap();
                assert_eq!(s.id, 1);
                assert_eq!(s.transaction, 42);
                assert!(!s.reopened);
            }
            assert!(TEST_PARKED.is_occupied());
            drop(TEST_PARKED.release());
            assert!(!TEST_PARKED.is_occupied());

            assert_eq!(
                *log.lock().unwrap(),
                vec![
                    Action::Opened(1),
                    Action::Parked,
                    Action::Reused(1),
                    Action::Parked,
                    Action::Closed(1),
                ]
            );
        }

        #[test]
        fn poisoned_and_disconnected_never_park_and_unpark_failure_reconnects() {
            let _lock = TEST_LOCK.lock().unwrap();
            let (_guard, log) = setup();
            let mut next_id = 1;

            // Poisoned session resets on drop and does not park.
            {
                let _use = CameraUse::acquire().unwrap();
                let mut t = connect(1, &mut next_id);
                t.session.as_mut().unwrap().poisoned = true;
            }
            assert!(!TEST_PARKED.is_occupied());

            // Disconnected session fast-drops on drop and does not park.
            {
                let _use = CameraUse::acquire().unwrap();
                let mut t = connect(2, &mut next_id);
                t.session.as_mut().unwrap().disconnected = true;
            }
            assert!(!TEST_PARKED.is_occupied());

            // Healthy session parks, then simulates unplug while parked -> fast-drop + reconnect.
            {
                let _use = CameraUse::acquire().unwrap();
                let mut t = connect(3, &mut next_id);
                t.session.as_mut().unwrap().unpark_error = Some(io::ErrorKind::BrokenPipe);
            }
            assert!(TEST_PARKED.is_occupied());

            {
                let _use = CameraUse::acquire().unwrap();
                let mut t = connect(3, &mut next_id);
                assert_eq!(t.session.as_ref().unwrap().id, 4);
                t.close_on_drop();
            }
            assert!(!TEST_PARKED.is_occupied());

            assert_eq!(
                *log.lock().unwrap(),
                vec![
                    Action::Opened(1),
                    Action::Reset(1),
                    Action::Opened(2),
                    Action::FastDrop(2),
                    Action::Opened(3),
                    Action::Parked,
                    Action::UnparkFailed(3),
                    Action::FastDrop(3),
                    Action::Opened(4),
                    Action::Closed(4),
                ]
            );
        }

        #[test]
        fn close_on_drop_never_parks() {
            let _lock = TEST_LOCK.lock().unwrap();
            let (_guard, log) = setup();
            let mut next_id = 1;

            {
                let _use = CameraUse::acquire().unwrap();
                let mut t = connect(1, &mut next_id);
                t.close_on_drop();
            }
            assert!(!TEST_PARKED.is_occupied());
            assert_eq!(*log.lock().unwrap(), vec![Action::Opened(1), Action::Closed(1)]);
        }

        #[test]
        fn release_during_camera_use_prevents_parking_even_on_second_connect() {
            let _lock = TEST_LOCK.lock().unwrap();
            let (_guard, log) = setup();
            let mut next_id = 1;

            {
                let _use = CameraUse::acquire().unwrap();
                let mut t1 = connect(1, &mut next_id);
                t1.close_on_drop();
                drop(t1);

                // Release runs while CameraUse is still held (e.g. before restore's verifier).
                assert!(TEST_PARKED.release().is_none());

                // A second connect inside the same CameraUse inherits the stale OWNER_EPOCH.
                let _verifier = connect(2, &mut next_id);
            }
            assert!(!TEST_PARKED.is_occupied());

            // A subsequent CameraUse captures the new RELEASE_EPOCH and parks again.
            {
                let _use = CameraUse::acquire().unwrap();
                let _t3 = connect(3, &mut next_id);
            }
            assert!(TEST_PARKED.is_occupied());
            drop(TEST_PARKED.release());

            assert_eq!(
                *log.lock().unwrap(),
                vec![
                    Action::Opened(1),
                    Action::Closed(1),
                    Action::Opened(2),
                    Action::Closed(2),
                    Action::Opened(3),
                    Action::Parked,
                    Action::Closed(3),
                ]
            );
        }

        #[test]
        fn begin_shutdown_prevents_parking_and_release_clears_slot() {
            let _lock = TEST_LOCK.lock().unwrap();
            let (_guard, log) = setup();
            let mut next_id = 1;

            {
                let _use = CameraUse::acquire().unwrap();
                let _t = connect(1, &mut next_id);
                begin_shutdown();
            }
            assert!(!TEST_PARKED.is_occupied());
            assert_eq!(*log.lock().unwrap(), vec![Action::Opened(1), Action::Closed(1)]);
        }
    }
}
