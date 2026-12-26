// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

use std::collections::HashSet;
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

const IO_TIMEOUT: Duration = Duration::from_secs(6);
const MAX_PACKET: usize = 8 * 1024 * 1024;
pub(crate) const MAX_RAW: u64 = 128 * 1024 * 1024;
const SHUTTER: u16 = 0x9481;
const OK: u16 = 0x2001;

mod high_res;
mod usb_ptp;

#[derive(Clone, Debug, serde::Deserialize, serde::Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum OmConnection {
    Wifi { address: String, name: String, guid: String },
    Usb,
}

#[derive(Clone, Debug)]
pub(super) enum ConnectionTarget {
    Wifi { address: SocketAddr, name: String, guid: [u8; 16] },
    Usb,
}

impl ConnectionTarget {
    pub(super) fn wifi_address(&self) -> Option<SocketAddr> {
        match self {
            Self::Wifi { address, .. } => Some(*address),
            Self::Usb => None,
        }
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) fn om_usb_tethering_supported() -> bool {
    cfg!(any(target_os = "macos", target_os = "linux", target_os = "windows"))
}

pub(super) fn parse_connection(connection: OmConnection) -> Result<ConnectionTarget, &'static str> {
    match connection {
        OmConnection::Wifi { address, name, guid } => {
            let (address, guid) = connection_settings(&address, &name, &guid)?;
            Ok(ConnectionTarget::Wifi { address, name, guid })
        }
        OmConnection::Usb => {
            if om_usb_tethering_supported() {
                Ok(ConnectionTarget::Usb)
            } else {
                Err("unsupported")
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum CaptureFile {
    Raw,
    Preview,
    Reference,
}

#[derive(serde::Serialize, specta::Type)]
#[serde(tag = "stage", rename_all = "camelCase")]
pub(crate) enum CaptureProgress {
    WaitingForCamera,
    Transferring { file: CaptureFile, received: u32, total: u32 },
    Saving,
}

type ReportProgress<'a> = &'a dyn Fn(CaptureProgress);

struct CaptureTransfer<'a, W: Write> {
    file: CaptureFile,
    total: u32,
    received: u32,
    output: Option<&'a mut W>,
    last_update: Instant,
    report: ReportProgress<'a>,
}

impl<'a, W: Write> CaptureTransfer<'a, W> {
    fn new(
        file: CaptureFile,
        total: u32,
        output: Option<&'a mut W>,
        report: ReportProgress<'a>,
    ) -> Result<Self, &'static str> {
        let transfer = Self {
            file,
            total,
            received: 0,
            output,
            last_update: Instant::now(),
            report,
        };
        transfer.update();
        Ok(transfer)
    }

    fn update(&self) {
        (self.report)(CaptureProgress::Transferring {
            file: self.file, received: self.received, total: self.total,
        });
    }

    fn finish(mut self) -> Result<u32, &'static str> {
        if self.received != self.total {
            return Err("uncertain");
        }
        if let Some(output) = self.output.as_mut() {
            output.flush().map_err(|_| "save")?;
        }
        self.update();
        Ok(self.received)
    }
}

impl<W: Write> Write for CaptureTransfer<'_, W> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let count = u32::try_from(bytes.len()).map_err(|_| protocol())?;
        if count > self.total - self.received {
            return Err(protocol());
        }
        if matches!(self.file, CaptureFile::Raw) {
            if let Some(output) = self.output.as_mut() {
                output.write_all(bytes)?;
            }
        }
        self.received += count;
        if self.received < self.total && self.last_update.elapsed() >= Duration::from_millis(125) {
            self.update();
            self.last_update = Instant::now();
        }
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        if let Some(output) = self.output.as_mut() {
            output.flush()?;
        }
        Ok(())
    }
}

/// The code the page maps for a failed connect: a USB-specific cause, or
/// plain `connect`.
fn connect_error(error: &io::Error) -> &'static str {
    error
        .get_ref()
        .and_then(|inner| inner.downcast_ref::<usb_ptp::UsbConnectError>())
        .map_or("connect", |usb| usb.code)
}

fn protocol() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "unexpected camera response")
}

fn le32(bytes: &[u8], offset: usize) -> io::Result<u32> {
    let value = bytes.get(offset..offset + 4).ok_or_else(protocol)?;
    Ok(u32::from_le_bytes(value.try_into().unwrap()))
}

struct Channel {
    socket: TcpStream,
    deadline: Instant,
    idle_timeout: Duration,
}

impl Channel {
    fn open(address: SocketAddr, deadline: Instant) -> io::Result<Self> {
        let socket = TcpStream::connect_timeout(&address, remaining(deadline, IO_TIMEOUT)?)?;
        socket.set_nodelay(true)?;
        Ok(Self {
            socket,
            deadline,
            idle_timeout: IO_TIMEOUT,
        })
    }

    fn send(&mut self, kind: u32, payload: &[u8]) -> io::Result<()> {
        let mut bytes = Vec::with_capacity(payload.len() + 8);
        bytes.extend(((payload.len() + 8) as u32).to_le_bytes());
        bytes.extend(kind.to_le_bytes());
        bytes.extend(payload);
        let mut pending = bytes.as_slice();
        while !pending.is_empty() {
            self.socket
                .set_write_timeout(Some(remaining(self.deadline, self.idle_timeout)?))?;
            let count = self.socket.write(pending)?;
            if count == 0 {
                return Err(io::ErrorKind::WriteZero.into());
            }
            pending = &pending[count..];
        }
        Ok(())
    }

    fn read(&mut self, mut pending: &mut [u8]) -> io::Result<()> {
        let mut last_timeout = Instant::now();
        self.socket
            .set_read_timeout(Some(remaining(self.deadline, self.idle_timeout)?))?;
        while !pending.is_empty() {
            if last_timeout.elapsed() >= Duration::from_secs(1) {
                self.socket
                    .set_read_timeout(Some(remaining(self.deadline, self.idle_timeout)?))?;
                last_timeout = Instant::now();
            }
            let count = match self.socket.read(pending) {
                Ok(count) => count,
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(error) => return Err(error),
            };
            if count == 0 {
                return Err(io::ErrorKind::UnexpectedEof.into());
            }
            pending = &mut pending[count..];
        }
        Ok(())
    }

    fn read_header(&mut self, limit: usize) -> io::Result<(u32, usize)> {
        let mut header = [0; 8];
        self.read(&mut header)?;
        let size = le32(&header, 0)? as usize;
        if !(8..=limit).contains(&size) {
            return Err(protocol());
        }
        Ok((le32(&header, 4)?, size - 8))
    }

    fn stream_exact(&mut self, mut remaining_bytes: usize, scratch: &mut [u8], mut out: impl Write) -> io::Result<()> {
        let mut last_timeout = Instant::now();
        self.socket
            .set_read_timeout(Some(remaining(self.deadline, self.idle_timeout)?))?;
        while remaining_bytes > 0 {
            if last_timeout.elapsed() >= Duration::from_secs(1) {
                self.socket
                    .set_read_timeout(Some(remaining(self.deadline, self.idle_timeout)?))?;
                last_timeout = Instant::now();
            }
            let want = remaining_bytes.min(scratch.len());
            let count = match self.socket.read(&mut scratch[..want]) {
                Ok(count) => count,
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(error) => return Err(error),
            };
            if count == 0 {
                return Err(io::ErrorKind::UnexpectedEof.into());
            }
            out.write_all(&scratch[..count])?;
            remaining_bytes -= count;
        }
        Ok(())
    }

    fn packet(&mut self) -> io::Result<(u32, Vec<u8>)> {
        self.packet_with_limit(MAX_PACKET)
    }

    fn packet_with_limit(&mut self, limit: usize) -> io::Result<(u32, Vec<u8>)> {
        let (kind, body_len) = self.read_header(limit)?;
        let mut data = vec![0; body_len];
        self.read(&mut data)?;
        Ok((kind, data))
    }

    fn expect(&mut self, expected: u32) -> io::Result<Vec<u8>> {
        let (kind, bytes) = self.packet()?;
        if kind != expected {
            return Err(protocol());
        }
        Ok(bytes)
    }
}

fn remaining(deadline: Instant, idle_timeout: Duration) -> io::Result<Duration> {
    let duration = deadline.saturating_duration_since(Instant::now());
    if duration.is_zero() {
        return Err(io::ErrorKind::TimedOut.into());
    }
    Ok(duration.min(idle_timeout))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct PtpEvent {
    pub(super) code: u16,
    pub(super) param1: u32,
}

fn parse_ptpip_event(body: &[u8]) -> io::Result<PtpEvent> {
    if body.len() < 6 {
        return Err(protocol());
    }
    let code = u16::from_le_bytes([body[0], body[1]]);
    let param1 = if body.len() >= 10 {
        le32(body, 6)?
    } else {
        0
    };
    Ok(PtpEvent { code, param1 })
}

struct WifiTransport {
    commands: Channel,
    events: Channel,
    transaction: u32,
}

impl WifiTransport {
    fn connect(
        address: SocketAddr,
        name: &str,
        guid: [u8; 16],
        deadline: Instant,
    ) -> io::Result<Self> {
        let mut commands = Channel::open(address, deadline)?;
        let mut greeting = guid.to_vec();
        for unit in name.encode_utf16().chain([0]) {
            greeting.extend(unit.to_le_bytes());
        }
        greeting.extend(0x00010000u32.to_le_bytes());
        commands.send(1, &greeting)?;
        let acknowledgement = commands.expect(2)?;
        if acknowledgement.len() < 26 {
            return Err(protocol());
        }
        let mut events = Channel::open(address, deadline)?;
        events.send(3, &acknowledgement[..4])?;
        events.expect(4)?;
        Ok(Self {
            commands,
            events,
            transaction: 0,
        })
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
        self.commands.deadline = deadline;
        self.transaction += 1;
        let id = self.transaction;
        let mut request = if outgoing.is_some() { 2u32 } else { 1 }.to_le_bytes().to_vec();
        request.extend(code.to_le_bytes());
        request.extend(id.to_le_bytes());
        for param in params {
            request.extend(param.to_le_bytes());
        }
        self.commands.send(6, &request)?;
        if let Some(value) = outgoing {
            let mut start = id.to_le_bytes().to_vec();
            start.extend((value.len() as u64).to_le_bytes());
            self.commands.send(9, &start)?;
            let mut end = id.to_le_bytes().to_vec();
            end.extend(value);
            self.commands.send(12, &end)?;
        }
        let mut announced = None;
        let mut ended = false;
        let mut received = 0;
        let allow_late_press = code == SHUTTER && params == [6];
        let mut ignored_late_press = false;
        let packet_limit = if code == 0x9484 { limit as usize + 12 } else { MAX_PACKET };
        let mut scratch = Vec::new();
        loop {
            let (kind, body_len) = self.commands.read_header(packet_limit)?;
            match kind {
                10 | 12 if announced.is_some() && !ended => {
                    if body_len < 4 {
                        return Err(protocol());
                    }
                    let mut tx = [0; 4];
                    self.commands.read(&mut tx)?;
                    if u32::from_le_bytes(tx) != id {
                        return Err(protocol());
                    }
                    let payload_len = body_len - 4;
                    received += payload_len as u64;
                    if received > announced.unwrap() {
                        return Err(protocol());
                    }
                    if payload_len > 0 {
                        if scratch.is_empty() {
                            scratch.resize(64 * 1024, 0);
                        }
                        self.commands.stream_exact(payload_len, &mut scratch, &mut output)?;
                    }
                    if kind == 12 {
                        if Some(received) != announced {
                            return Err(protocol());
                        }
                        ended = true;
                    }
                }
                _ => {
                    let mut body = vec![0; body_len];
                    self.commands.read(&mut body)?;
                    match kind {
                        7 => {
                            let response_id = le32(&body, 2)?;
                            if allow_late_press && !ignored_late_press && response_id == id - 1 {
                                ignored_late_press = true;
                                continue;
                            }
                            if response_id != id || (announced.is_some() && !ended) {
                                return Err(protocol());
                            }
                            return Ok(u16::from_le_bytes(body[..2].try_into().unwrap()));
                        }
                        9 if announced.is_none() && limit > 0 => {
                            let size = body.get(4..12).ok_or_else(protocol)?;
                            let size = u64::from_le_bytes(size.try_into().unwrap());
                            if le32(&body, 0)? != id || size > limit {
                                return Err(protocol());
                            }
                            announced = Some(size);
                        }
                        13 if body.is_empty() => self.commands.send(14, &[])?,
                        _ => return Err(protocol()),
                    }
                }
            }
        }
    }

    fn try_event(&mut self, deadline: Instant) -> io::Result<Option<PtpEvent>> {
        self.events.socket.set_nonblocking(true)?;
        let result = self.events.socket.peek(&mut [0]);
        self.events.socket.set_nonblocking(false)?;
        match result {
            Ok(0) => Err(io::ErrorKind::UnexpectedEof.into()),
            Ok(_) => {
                self.events.deadline = deadline;
                match self.events.packet_with_limit(1024)? {
                    (8, body) => parse_ptpip_event(&body).map(Some),
                    (13, data) if data.is_empty() => {
                        self.events.send(14, &[])?;
                        Ok(None)
                    }
                    _ => Err(protocol()),
                }
            }
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => Ok(None),
            Err(error) => Err(error),
        }
    }

    fn wait_event(
        &mut self,
        deadline: Instant,
        idle_timeout: Duration,
    ) -> io::Result<Option<PtpEvent>> {
        self.events.deadline = deadline;
        self.events.idle_timeout = idle_timeout;
        match self.events.packet_with_limit(4096)? {
            (8, body) => parse_ptpip_event(&body).map(Some),
            (13, data) if data.is_empty() => {
                self.events.send(14, &[])?;
                Ok(None)
            }
            _ => Err(protocol()),
        }
    }
}

enum Transport {
    Wifi(WifiTransport),
    Usb(Box<usb_ptp::UsbTransport>),
}

struct Camera {
    transport: Transport,
    session_open: bool,
    deadline: Instant,
}

impl Camera {
    fn connect(target: &ConnectionTarget, deadline: Instant) -> io::Result<Self> {
        let connected = match target {
            ConnectionTarget::Wifi { address, name, guid } => {
                WifiTransport::connect(*address, name, *guid, deadline).map(Transport::Wifi)
            }
            ConnectionTarget::Usb => usb_ptp::UsbTransport::connect(deadline)
                .map(Box::new)
                .map(Transport::Usb),
        };
        let kind = if matches!(target, ConnectionTarget::Usb) { "usb" } else { "wifi" };
        match &connected {
            Ok(_) => trace::note(&format!("[ptp {kind}] connected")),
            Err(e) => trace::note(&format!("[ptp {kind}] connect failed: {:?}", e.kind())),
        }
        let transport = connected?;
        Ok(Self {
            transport,
            session_open: false,
            deadline,
        })
    }

    #[cfg(test)]
    fn from_wifi_channels(commands: Channel, events: Channel, deadline: Instant) -> Self {
        Self {
            transport: Transport::Wifi(WifiTransport {
                commands,
                events,
                transaction: 0,
            }),
            session_open: false,
            deadline,
        }
    }

    fn open_session(&mut self, allow_already_open: bool) -> io::Result<()> {
        match &self.transport {
            Transport::Wifi(_) => {
                let status = self.operation(0x1002, &[1], io::sink(), 0)?;
                let ok = status == OK || (allow_already_open && status == 0x201e);
                if !ok {
                    return Err(protocol());
                }
                self.session_open = true;
                Ok(())
            }
            Transport::Usb(_) => {
                self.session_open = true;
                Ok(())
            }
        }
    }

    fn set_deadline(&mut self, deadline: Instant) {
        self.deadline = deadline;
        if let Transport::Wifi(wifi) = &mut self.transport {
            wifi.commands.deadline = deadline;
            wifi.events.deadline = deadline;
        }
    }

    fn close_on_drop(&mut self) {
        if let Transport::Usb(usb) = &mut self.transport {
            usb.close_on_drop();
        }
    }

    fn deadline(&self) -> Instant {
        self.deadline
    }

    fn operation(
        &mut self,
        code: u16,
        params: &[u32],
        output: impl Write,
        limit: u64,
    ) -> io::Result<u16> {
        self.exchange(code, params, None, output, limit)
    }

    fn exchange(
        &mut self,
        code: u16,
        params: &[u32],
        outgoing: Option<&[u8]>,
        output: impl Write,
        limit: u64,
    ) -> io::Result<u16> {
        let deadline = self.deadline;
        let started = Instant::now();
        let mut output = Counted { inner: output, bytes: 0 };
        let result = match &mut self.transport {
            Transport::Wifi(wifi) => wifi.exchange(code, params, outgoing, &mut output, limit, deadline),
            Transport::Usb(usb) => usb.exchange(code, params, outgoing, &mut output, limit, deadline),
        };
        trace::exchange(self.kind(), code, params, outgoing, output.bytes, started.elapsed(), &result);
        result
    }

    fn kind(&self) -> &'static str {
        match self.transport {
            Transport::Wifi(_) => "wifi",
            Transport::Usb(_) => "usb",
        }
    }

    fn data(&mut self, code: u16, params: &[u32], limit: u64) -> io::Result<Vec<u8>> {
        let mut data = Vec::new();
        if self.operation(code, params, &mut data, limit)? != OK {
            return Err(protocol());
        }
        Ok(data)
    }

    fn try_event(&mut self) -> io::Result<Option<PtpEvent>> {
        let deadline = self.deadline;
        let event = match &mut self.transport {
            Transport::Wifi(wifi) => wifi.try_event(deadline),
            Transport::Usb(usb) => usb.try_event(),
        };
        self.trace_event(&event);
        event
    }

    fn trace_event(&self, event: &io::Result<Option<PtpEvent>>) {
        match event {
            Ok(Some(event)) => trace::note(&format!("[ptp {}] event {:04x}({:x})", self.kind(), event.code, event.param1)),
            Ok(None) => {}
            Err(e) => trace::note(&format!("[ptp {}] event error {:?}", self.kind(), e.kind())),
        }
    }

    fn wait_event(
        &mut self,
        deadline: Instant,
        idle_timeout: Duration,
    ) -> io::Result<Option<PtpEvent>> {
        let event = match &mut self.transport {
            Transport::Wifi(wifi) => wifi.wait_event(deadline, idle_timeout),
            Transport::Usb(usb) => usb.wait_event(deadline, idle_timeout),
        };
        if !matches!(event, Err(ref e) if e.kind() == io::ErrorKind::TimedOut) {
            self.trace_event(&event);
        }
        event
    }

    fn handles(&mut self) -> io::Result<HashSet<u32>> {
        let mut parents = vec![u32::MAX];
        let mut visited = HashSet::new();
        let mut handles = HashSet::new();
        while let Some(parent) = parents.pop() {
            if !visited.insert(parent) {
                continue;
            }
            for format in [0, 0x3001] {
                let data = self.data(0x1007, &[u32::MAX, format, parent], 4 * 1024 * 1024)?;
                let count = le32(&data, 0)? as usize;
                if (data.len() - 4) % 4 != 0 || count != (data.len() - 4) / 4 {
                    return Err(protocol());
                }
                let values = data[4..]
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .copied()
                    .map(u32::from_le_bytes);
                if format == 0 {
                    handles.extend(values);
                } else {
                    parents.extend(values);
                }
            }
        }
        Ok(handles)
    }
}

fn ptp_string(data: &mut &[u8]) -> io::Result<String> {
    let (&units, tail) = data.split_first().ok_or_else(protocol)?;
    let length = usize::from(units) * 2;
    let text = tail.get(..length).ok_or_else(protocol)?;
    *data = &tail[length..];
    let units = text
        .as_chunks::<2>()
        .0
        .iter()
        .copied()
        .map(u16::from_le_bytes);
    Ok(char::decode_utf16(units)
        .map(|unit| unit.unwrap_or(char::REPLACEMENT_CHARACTER))
        .collect::<String>()
        .trim_end_matches('\0')
        .to_owned())
}

/// DeviceInfo's DevicePropertiesSupported, its third u16 array.
/// DeviceInfo's three code arrays: operations, events and
/// DevicePropertiesSupported, in that order.
fn device_arrays(info: &[u8]) -> io::Result<[Vec<u16>; 3]> {
    let mut remaining = info.get(8..).ok_or_else(protocol)?;
    ptp_string(&mut remaining)?;
    remaining = remaining.get(2..).ok_or_else(protocol)?;
    let mut array = || -> io::Result<Vec<u16>> {
        let count = le32(remaining, 0)? as usize;
        if count > (remaining.len() - 4) / 2 {
            return Err(protocol());
        }
        let (items, rest) = remaining[4..].split_at(count * 2);
        remaining = rest;
        Ok(items.as_chunks::<2>().0.iter().copied().map(u16::from_le_bytes).collect())
    };
    Ok([array()?, array()?, array()?])
}

pub(super) fn device_properties(info: &[u8]) -> io::Result<Vec<u16>> {
    let [_, _, properties] = device_arrays(info)?;
    Ok(properties)
}

/// Traces the camera's operation and event lists once per run, so a
/// support bundle records what the body advertises.
fn note_device_info(info: &[u8]) {
    static NOTED: AtomicBool = AtomicBool::new(false);
    if NOTED.swap(true, Ordering::Relaxed) {
        return;
    }
    if let Ok([operations, events, properties]) = device_arrays(info) {
        let hex = |codes: &[u16]| codes.iter().map(|c| format!("{c:04x}")).collect::<Vec<_>>().join(" ");
        trace::note(&format!("[device] {} operations: {}", operations.len(), hex(&operations)));
        trace::note(&format!("[device] {} events: {}", events.len(), hex(&events)));
        trace::note(&format!("[device] {} properties: {}", properties.len(), hex(&properties)));
    }
}

fn device_fields(info: &[u8]) -> io::Result<(String, &[u8])> {
    let mut remaining = info.get(8..).ok_or_else(protocol)?;
    ptp_string(&mut remaining)?;
    remaining = remaining.get(2..).ok_or_else(protocol)?;
    for _ in 0..5 {
        let count = le32(remaining, 0)? as usize;
        if count > (remaining.len() - 4) / 2 {
            return Err(protocol());
        }
        remaining = &remaining[4 + count * 2..];
    }
    ptp_string(&mut remaining)?;
    Ok((ptp_string(&mut remaining)?, remaining))
}

fn supported_model(info: &[u8]) -> io::Result<bool> {
    note_device_info(info);
    Ok(matches!(device_fields(info)?.0.as_str(), "OM-1 Mark II" | "OM-1MarkII"))
}

fn raw_size(info: &[u8]) -> io::Result<Option<u64>> {
    let mut tail = info.get(52..).ok_or_else(protocol)?;
    let name = ptp_string(&mut tail)?;
    if name.to_ascii_lowercase().ends_with(".orf") {
        let size = u64::from(le32(info, 8)?);
        if size == 0 || size > MAX_RAW {
            return Err(protocol());
        }
        return Ok(Some(size));
    }
    Ok(None)
}

fn transfer<W: Write>(
    camera: &mut Camera,
    mut seen: HashSet<u32>,
    output: &mut W,
    report: ReportProgress<'_>,
) -> Result<u32, &'static str> {
    let mut wait_deadline = camera.deadline().min(Instant::now() + Duration::from_secs(20));
    let mut handles = Vec::new();
    loop {
        match camera.wait_event(wait_deadline, Duration::from_secs(20)) {
            Ok(Some(event))
                if matches!(event.code, 0x4002 | 0xC002 | 0xC004 | 0xC102)
                    && event.param1 != 0
                    && seen.insert(event.param1) =>
            {
                if handles.is_empty() {
                    // No card queries during the write interval. Collect related
                    // events while the camera settles, including RAW+JPEG pairs.
                    wait_deadline = wait_deadline.min(Instant::now() + Duration::from_secs(4));
                }
                handles.push(event.param1);
            }
            Ok(_) => {}
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock
                ) =>
            {
                break
            }
            Err(_) => return Err("uncertain"),
        }
    }
    if handles.is_empty() {
        // A single fallback enumeration after the full wait covers a missed
        // notification without polling the card during the verified write window.
        let current = camera.handles().map_err(|_| "uncertain")?;
        handles.extend(current.difference(&seen).copied());
    }
    let mut candidate = None;
    for handle in handles {
        let info = camera
            .data(0x1008, &[handle], 4096)
            .map_err(|_| "uncertain")?;
        let Some(size) = raw_size(&info).map_err(|_| "uncertain")? else {
            continue;
        };
        if candidate.replace((handle, size)).is_some() {
            return Err("ambiguous");
        }
    }
    let (handle, size) = candidate.ok_or("noRaw")?;
    let mut transfer = CaptureTransfer::new(CaptureFile::Raw, size as u32, Some(output), report)?;
    if camera.operation(0x1009, &[handle], &mut transfer, size).map_err(|_| "uncertain")? != OK {
        return Err("uncertain");
    }
    transfer.finish()
}

impl Drop for Camera {
    fn drop(&mut self) {
        // Closing a broken session is best effort. Dropping the sockets also
        // releases them when the camera has stopped responding. UsbTransport
        // closes its ImageCaptureCore session in its own Drop impl.
        if self.session_open && matches!(self.transport, Transport::Wifi(_)) {
            self.set_deadline(Instant::now() + Duration::from_millis(500));
            let _ = self.operation(0x1003, &[], io::sink(), 0);
        }
    }
}

// the record mode (0xD00D) makes a RAW, alone or with a JPEG
fn records_raw(format: &[u8]) -> bool {
    matches!(format, [0x20, 0] | [0x21..=0x24, 1])
}

fn check_shooting_mode(camera: &mut Camera) -> Result<bool, &'static str> {
    let format = camera.data(0x1015, &[0xD00D], 2).map_err(|_| "settings")?;
    if !records_raw(&format) {
        return Err("rawDisabled");
    }
    let drive = camera.data(0x1015, &[0xD009], 2).map_err(|_| "settings")?;
    let high_res = drive == [0x21, 0]
        && matches!(camera.data(0x1015, &[0xd1b9], 2).map_err(|_| "settings")?.as_slice(),
            [2 | 3, 0]);
    if drive != [1, 0] && !high_res {
        return Err("singleShotRequired");
    }
    let exposure = camera.data(0x1015, &[0x500D], 4).map_err(|_| "settings")?;
    let exposure = le32(&exposure, 0).map_err(|_| "settings")?;
    if !(1..=10_000).contains(&exposure) {
        return Err("shortExposureRequired");
    }
    Ok(high_res)
}

static CAMERA_IN_USE: AtomicBool = AtomicBool::new(false);
static CAMERA_CLOSING: AtomicBool = AtomicBool::new(false);
static RELEASE_EPOCH: AtomicU64 = AtomicU64::new(0);
static OWNER_EPOCH: AtomicU64 = AtomicU64::new(0);

#[cfg(any(target_os = "linux", target_os = "windows", test))]
pub(super) fn is_closing() -> bool {
    CAMERA_CLOSING.load(Ordering::Acquire)
}

#[cfg(any(target_os = "linux", target_os = "windows", test))]
pub(super) fn release_epoch() -> u64 {
    RELEASE_EPOCH.load(Ordering::SeqCst)
}

#[cfg(any(target_os = "linux", target_os = "windows", test))]
pub(super) fn owner_epoch() -> u64 {
    OWNER_EPOCH.load(Ordering::Acquire)
}

#[cfg(any(target_os = "linux", target_os = "windows", test))]
pub(super) fn bump_release_epoch() -> u64 {
    RELEASE_EPOCH.fetch_add(1, Ordering::SeqCst) + 1
}

pub(crate) fn begin_shutdown() {
    CAMERA_CLOSING.store(true, Ordering::Release);
    RELEASE_EPOCH.fetch_add(1, Ordering::SeqCst);
    preview::request_stop();
}

pub(crate) fn release_parked() {
    usb_ptp::release_parked();
}

pub(crate) async fn release(connection: OmConnection) {
    match connection {
        OmConnection::Wifi { .. } => {}
        OmConnection::Usb => {
            let _ = tauri::async_runtime::spawn_blocking(release_parked).await;
        }
    }
}

pub(super) struct CameraUse;

impl CameraUse {
    pub(super) fn acquire() -> Result<Self, &'static str> {
        if CAMERA_CLOSING.load(Ordering::Acquire) {
            return Err("busy");
        }
        CAMERA_IN_USE
            .compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
            .map_err(|_| "busy")?;
        let owner = Self;
        if CAMERA_CLOSING.load(Ordering::Acquire) {
            return Err("busy");
        }
        OWNER_EPOCH.store(RELEASE_EPOCH.load(Ordering::SeqCst), Ordering::Release);
        Ok(owner)
    }
}

impl Drop for CameraUse {
    fn drop(&mut self) {
        CAMERA_IN_USE.store(false, Ordering::Release);
    }
}

fn capture<W: Write>(
    target: &ConnectionTarget,
    recovery: Option<&Path>,
    output: &mut W,
    report: ReportProgress<'_>,
) -> Result<u32, &'static str> {
    let _camera_use = CameraUse::acquire()?;
    if let Some(path) = recovery {
        if path.try_exists().unwrap_or(true) {
            return Err("recovery");
        }
    }
    let deadline = Instant::now() + Duration::from_secs(70);
    let connect = || {
        let mut camera = Camera::connect(target, deadline).map_err(|e| connect_error(&e))?;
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
        Ok((camera, info))
    };
    let (mut camera, info) = connect()?;
    let high_res = check_shooting_mode(&mut camera)?;
    if let Some(recovery) = recovery {
        let Ok(serial) = preview::camera_serial(&info) else {
            camera.close_on_drop();
            return Err("unsupported");
        };
        let result = preview::with_direct_capture(camera, target, serial, recovery,
            |camera| high_res::capture(camera, high_res, output, report));
        // Settings failures precede the shutter and recovery has already
        // completed. Only then can a single shot fall back to the card.
        if high_res || !matches!(result, Err("settings")) {
            return result;
        }
        (camera, _) = connect()?;
        if check_shooting_mode(&mut camera)? {
            return Err("settings");
        }
    } else if high_res {
        return Err("recovery");
    }
    let before = camera.handles().map_err(|_| "connect")?;
    press_shutter(&mut camera, deadline, Duration::ZERO)?;
    report(CaptureProgress::WaitingForCamera);
    transfer(&mut camera, before, output, report)
}

fn press_shutter(camera: &mut Camera, deadline: Instant, hold: Duration) -> Result<(), &'static str> {
    // Reserve a separate release window even if the press times out. A
    // failed write can already have sent bytes, so attempt release once.
    camera.set_deadline(deadline - IO_TIMEOUT);
    let down = camera.operation(SHUTTER, &[3], io::sink(), 0);
    if matches!(down, Ok(OK)) && !hold.is_zero() {
        std::thread::sleep(hold);
    }
    camera.set_deadline(deadline);
    let release = camera.operation(SHUTTER, &[6], io::sink(), 0);
    if !matches!(release, Ok(OK)) {
        return Err("releaseUnconfirmed");
    }
    if !matches!(down, Ok(OK)) {
        return Err("uncertain");
    }
    Ok(())
}

pub(crate) fn active() -> bool {
    CAMERA_IN_USE.load(Ordering::Acquire)
}

fn connection_settings(
    address: &str,
    name: &str,
    guid: &str,
) -> Result<(SocketAddr, [u8; 16]), &'static str> {
    let address = address
        .parse::<Ipv4Addr>()
        .ok()
        .filter(|ip| ip.is_private() || ip.is_link_local())
        .ok_or("settings")?;
    if name.is_empty()
        || name.contains('\0')
        || name.encode_utf16().count() > 254
        || guid.len() != 32
        || !guid.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return Err("settings");
    }
    let mut identity = [0; 16];
    for (i, byte) in identity.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&guid[i * 2..i * 2 + 2], 16).map_err(|_| "settings")?;
    }
    Ok((SocketAddr::from((address, 15740)), identity))
}

#[derive(serde::Deserialize, serde::Serialize, specta::Type)]
pub(crate) struct OmPairing {
    address: String,
    name: String,
    guid: String,
}

fn pairing_entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new("app.immage", "om-wifi-pairing").map_err(|_| "keychain".into())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn load_om_pairing() -> Result<Option<OmPairing>, String> {
    tauri::async_runtime::spawn_blocking(|| match pairing_entry()?.get_password() {
        Ok(value) => {
            let pairing: OmPairing = serde_json::from_str(&value).map_err(|_| "settings")?;
            connection_settings(&pairing.address, &pairing.name, &pairing.guid)?;
            Ok(Some(pairing))
        }
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("keychain".into()),
    })
    .await
    .map_err(|_| "keychain".to_owned())?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn save_om_pairing(pairing: Option<OmPairing>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(pairing) = pairing {
            connection_settings(&pairing.address, &pairing.name, &pairing.guid)?;
            let value = serde_json::to_string(&pairing).map_err(|_| "settings")?;
            pairing_entry()?.set_password(&value).map_err(|_| "keychain".into())
        } else {
            match pairing_entry()?.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(_) => Err("keychain".into()),
            }
        }
    })
    .await
    .map_err(|_| "keychain".to_owned())?
}

pub(crate) mod preview;
pub(crate) mod exposure;
pub(crate) mod more;
pub(crate) mod trace;

// counts the bytes a camera sends back, for the trace
struct Counted<W: Write> {
    inner: W,
    bytes: u64,
}

impl<W: Write> Write for Counted<W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let n = self.inner.write(buf)?;
        self.bytes += n as u64;
        Ok(n)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}
pub(crate) mod usb_pair;

const MAX_SEQUENCE: u32 = 999_999_999;
const SEQUENCE_TOKEN: &str = "{seq}";

#[derive(serde::Deserialize, specta::Type)]
pub(crate) struct CaptureNaming {
    pattern: String,
    sequence: u32,
}

impl CaptureNaming {
    pub(crate) fn validate(&self) -> Result<(), &'static str> {
        let stem = self.pattern.replacen(SEQUENCE_TOKEN, "", 1);
        if !(1..=MAX_SEQUENCE).contains(&self.sequence)
            || self.pattern.len() > 120
            || !self.pattern.contains(SEQUENCE_TOKEN)
            || !stem.bytes().all(|b| b.is_ascii_alphanumeric() || b" _-".contains(&b))
            || self.pattern.starts_with(' ')
        {
            return Err("naming");
        }
        Ok(())
    }

    fn filenames<'a>(&'a self, ext: &'a str) -> impl Iterator<Item = (String, Option<u32>)> + 'a {
        (self.sequence..=MAX_SEQUENCE).take(10_000).map(move |sequence| {
            let stem = self.pattern.replace(SEQUENCE_TOKEN, &format!("{sequence:04}"));
            (format!("{stem}.{ext}"), Some(sequence + 1))
        })
    }
}

#[derive(Debug, PartialEq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SavedCapture {
    pub(crate) filename: String,
    pub(crate) next_sequence: Option<u32>,
}

pub(crate) async fn take_om_photo(
    app: tauri::AppHandle,
    folder: String,
    connection: OmConnection,
    naming: Option<CaptureNaming>,
    // read the shot the camera already holds (PreviewStatus::shots), and never fire
    collect: bool,
    on_progress: tauri::ipc::Channel<CaptureProgress>,
) -> Result<SavedCapture, String> {
    let target = parse_connection(connection)?;
    let recovery = preview::recovery_path(&app)?;
    let (folder, staged, first) = tauri::async_runtime::spawn_blocking(move || {
        if let Some(naming) = naming.as_ref() {
            naming.validate()?;
        }
        let folder = PathBuf::from(folder);
        if !folder.is_absolute() || !crate::volumes::answering(&folder) {
            return Err("destination");
        }
        let folder = folder.canonicalize().map_err(|_| "destination")?;
        if crate::volumes::on_network(&folder)
            || crate::cache::free_space(&folder).is_none_or(|free| free < MAX_RAW)
        {
            return Err("destination");
        }
        let first = first_destination(&folder, OM_RAW_EXT, naming.as_ref())?;
        let staged = crate::capture_file::staging(&folder, &staging_suffix(OM_RAW_EXT))
            .map_err(|_| "destination")?;
        Ok((folder, staged, (first, naming)))
    })
    .await
    .map_err(|_| "uncertain")?
    .map_err(String::from)?;
    let (first, naming) = first;
    let staged_handle = staged.as_file().try_clone().map_err(|_| "destination")?;
    match preview::try_capture(staged_handle, collect, on_progress.clone()).await {
        preview::SessionDispatch::Completed(result) => {
            tauri::async_runtime::spawn_blocking(move || {
                // publish() can only check a RAW: a JPEG is kept as it came
                if matches!(result, Ok((_, CaptureFile::Preview))) {
                    crate::capture_file::keep(staged, "JPG");
                    return Err("jpegOnly");
                }
                let (expected_size, staged) = transferred(result.map(|(size, _)| size), staged)?;
                let _ = on_progress.send(CaptureProgress::Saving);
                let destinations = std::iter::once(first).chain(
                    naming
                        .iter()
                        .flat_map(|n| n.filenames(OM_RAW_EXT))
                        .map(|(filename, next_sequence)| {
                            (
                                folder.join(&filename),
                                SavedCapture {
                                    filename,
                                    next_sequence,
                                },
                            )
                        }),
                );
                crate::capture_file::publish(staged, OM_RAW_EXT, u64::from(expected_size), destinations)
                    .map_err(|_| "save")
            })
            .await
            .map_err(|_| "uncertain")?
            .map_err(String::from)
        }
        preview::SessionDispatch::Inactive if collect => Err("nothing".into()),
        preview::SessionDispatch::Inactive => {
            tauri::async_runtime::spawn_blocking(move || {
                shoot_staged(
                    &target,
                    &folder,
                    staged,
                    first,
                    Some(&recovery),
                    naming.as_ref(),
                    &|progress| {
                        let _ = on_progress.send(progress);
                    },
                )
            })
            .await
            .map_err(|_| "uncertain")?
            .map_err(String::from)
        }
    }
}

// The extension of the files an OM camera captures, in the case it names them.
const OM_RAW_EXT: &str = "ORF";

fn staging_suffix(ext: &str) -> String {
    format!(".{}.part", ext.to_ascii_lowercase())
}

pub(crate) fn first_destination(
    folder: &Path,
    ext: &str,
    naming: Option<&CaptureNaming>,
) -> Result<(PathBuf, SavedCapture), &'static str> {
    let mut destinations = naming
        .into_iter()
        .flat_map(|n| n.filenames(ext))
        .chain(
            naming
                .is_none()
                .then(|| (format!("Capture-{}.{ext}", uuid::Uuid::new_v4()), None)),
        )
        .map(|(filename, next_sequence)| {
            (
                folder.join(&filename),
                SavedCapture {
                    filename,
                    next_sequence,
                },
            )
        });
    // Check for an available name before firing. Publication still uses
    // no-clobber because a file can arrive while the camera is transferring.
    loop {
        let candidate = destinations.next().ok_or("sequence")?;
        match candidate.0.symlink_metadata() {
            Ok(_) => continue,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(candidate),
            Err(_) => return Err("destination"),
        }
    }
}

// "save" is a transfer that reached us and could not be written out: what did
// land is kept. Other errors are of a transfer that did not finish.
fn transferred(
    captured: Result<u32, &'static str>,
    staged: tempfile::NamedTempFile,
) -> Result<(u32, tempfile::NamedTempFile), &'static str> {
    match captured {
        Ok(size) => Ok((size, staged)),
        Err(error) => {
            if error == "save" {
                crate::capture_file::keep(staged, OM_RAW_EXT);
            }
            Err(error)
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn shoot_staged(
    target: &ConnectionTarget,
    folder: &Path,
    mut staged: tempfile::NamedTempFile,
    first: (PathBuf, SavedCapture),
    recovery: Option<&Path>,
    naming: Option<&CaptureNaming>,
    report: ReportProgress<'_>,
) -> Result<SavedCapture, &'static str> {
    let captured = {
        let mut writer = io::BufWriter::with_capacity(256 * 1024, staged.as_file_mut());
        capture(target, recovery, &mut writer, report)
    };
    let (expected_size, staged) = transferred(captured, staged)?;
    report(CaptureProgress::Saving);
    let destinations = std::iter::once(first).chain(
        naming
            .into_iter()
            .flat_map(|n| n.filenames(OM_RAW_EXT))
            .map(|(filename, next_sequence)| {
                (
                    folder.join(&filename),
                    SavedCapture {
                        filename,
                        next_sequence,
                    },
                )
            }),
    );
    crate::capture_file::publish(staged, OM_RAW_EXT, u64::from(expected_size), destinations).map_err(|_| "save")
}

#[cfg(test)]
fn shoot(
    target: &ConnectionTarget,
    folder: &Path,
    recovery: Option<&Path>,
    naming: Option<&CaptureNaming>,
    report: ReportProgress<'_>,
) -> Result<SavedCapture, &'static str> {
    if let Some(naming) = naming {
        naming.validate()?;
    }
    let first = first_destination(folder, OM_RAW_EXT, naming)?;
    let staged = crate::capture_file::staging(folder, &staging_suffix(OM_RAW_EXT))
        .map_err(|_| "destination")?;
    shoot_staged(target, folder, staged, first, recovery, naming, report)
}

#[cfg(test)]
pub(super) static TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(test)]
pub(super) fn clear_closing_for_test() {
    CAMERA_CLOSING.store(false, Ordering::Release);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn a_transfer_that_could_not_be_written_out_is_kept() {
        let directory = tempfile::tempdir().unwrap();
        for (error, kept) in [("uncertain", 0), ("save", 1)] {
            let staged = crate::capture_file::staging(directory.path(), ".orf.part").unwrap();
            std::fs::write(staged.path(), b"raw").unwrap();
            assert_eq!(transferred(Err(error), staged).unwrap_err(), error);
            assert_eq!(directory.path().read_dir().unwrap().count(), kept, "{error}");
        }
    }

    fn simulated_shot(second_raw: bool, jpeg_only: bool) {
        let _simulation = TEST_LOCK.lock().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let mut raw = b"IIRO\x08\0\0\0\x02\0".to_vec();
        raw.extend([17, 1, 4, 0, 1, 0, 0, 0, 38, 0, 0, 0]);
        raw.extend([23, 1, 4, 0, 1, 0, 0, 0, 10, 0, 0, 0]);
        raw.resize(48, 0);
        let camera_raw = raw.clone();
        let simulator = std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(15);
            let accept = || Channel {
                socket: listener.accept().unwrap().0,
                deadline,
                idle_timeout: IO_TIMEOUT,
            };
            let mut commands = accept();
            commands.expect(1).unwrap();
            commands.send(2, &[0; 26]).unwrap();
            let mut events = accept();
            assert_eq!(events.expect(3).unwrap(), [0; 4]);
            events.send(4, &[]).unwrap();
            let mut shutter = Vec::new();
            loop {
                let request = commands.expect(6).unwrap();
                let op = u16::from_le_bytes(request[4..6].try_into().unwrap());
                let id = le32(&request, 6).unwrap();
                let data = match op {
                    0x1001 => {
                        let mut info = vec![0; 32];
                        info.push(13);
                        for unit in "OM-1 Mark II".encode_utf16().chain([0]) {
                            info.extend(unit.to_le_bytes());
                        }
                        info
                    }
                    0x1015 => match le32(&request, 10).unwrap() {
                        0xD00D if jpeg_only => vec![1, 1],
                        0xD00D => vec![0x20, 0],
                        0xD009 => vec![1, 0],
                        0x500D => 333u32.to_le_bytes().to_vec(),
                        _ => panic!("unexpected property"),
                    },
                    0x1007 if le32(&request, 14).unwrap() == 0 => {
                        [1u32.to_le_bytes(), 9u32.to_le_bytes()].concat()
                    }
                    0x1007 => vec![0; 4],
                    SHUTTER => {
                        let action = le32(&request, 10).unwrap();
                        shutter.push(action);
                        if action == 6 {
                            let mut handles = vec![9u32, 10, 10];
                            if second_raw {
                                handles.push(11);
                            }
                            // A late response to the press cannot acknowledge the release.
                            let mut stale = OK.to_le_bytes().to_vec();
                            stale.extend((id - 1).to_le_bytes());
                            commands.send(7, &stale).unwrap();
                            for handle in handles {
                                let mut event = 0xC102u16.to_le_bytes().to_vec();
                                event.extend(id.to_le_bytes());
                                event.extend(handle.to_le_bytes());
                                events.send(8, &event).unwrap();
                            }
                        }
                        Vec::new()
                    }
                    0x1008 => {
                        assert!(matches!(le32(&request, 10).unwrap(), 10 | 11));
                        let mut info = vec![0; 52];
                        info[8..12].copy_from_slice(&(camera_raw.len() as u32).to_le_bytes());
                        info.push(8);
                        for unit in "NEW.ORF".encode_utf16().chain([0]) {
                            info.extend(unit.to_le_bytes());
                        }
                        info
                    }
                    0x1009 => {
                        assert_eq!(le32(&request, 10).unwrap(), 10);
                        camera_raw.clone()
                    }
                    0x1002 | 0x1003 => Vec::new(),
                    _ => panic!("unexpected operation {op:#06x}"),
                };
                if !data.is_empty() {
                    let mut start = id.to_le_bytes().to_vec();
                    start.extend((data.len() as u64).to_le_bytes());
                    commands.send(9, &start).unwrap();
                    let mut end = id.to_le_bytes().to_vec();
                    end.extend(data);
                    commands.send(12, &end).unwrap();
                }
                let mut response = OK.to_le_bytes().to_vec();
                response.extend(id.to_le_bytes());
                commands.send(7, &response).unwrap();
                if op == 0x1003 {
                    if jpeg_only {
                        assert!(shutter.is_empty());
                    } else {
                        assert_eq!(shutter, [3, 6]);
                    }
                    break;
                }
            }
        });
        let directory = tempfile::tempdir().unwrap();
        let naming = CaptureNaming { pattern: "Studio-{seq}".into(), sequence: 7 };
        let existing = directory.path().join("Studio-0007.ORF");
        if !jpeg_only && !second_raw {
            std::fs::write(&existing, b"original RAW").unwrap();
        }
        let target = ConnectionTarget::Wifi {
            address,
            name: "Immage test".into(),
            guid: [0; 16],
        };
        let result = shoot(&target, directory.path(), None, Some(&naming), &|_| {});
        simulator.join().unwrap();
        if jpeg_only {
            assert_eq!(result, Err("rawDisabled"));
            assert_eq!(directory.path().read_dir().unwrap().count(), 0);
        } else if second_raw {
            assert_eq!(result, Err("ambiguous"));
            assert_eq!(directory.path().read_dir().unwrap().count(), 0);
        } else {
            let result = result.unwrap();
            assert_eq!(result.filename, "Studio-0008.ORF");
            assert_eq!(result.next_sequence, Some(9));
            assert_eq!(std::fs::read(directory.path().join(result.filename)).unwrap(), raw);
            assert_eq!(std::fs::read(existing).unwrap(), b"original RAW");
            assert_eq!(directory.path().read_dir().unwrap().count(), 2);
        }
    }

    #[test]
    fn names_follow_the_camera_file_type() {
        let naming = CaptureNaming { pattern: "Studio-{seq}".into(), sequence: 1 };
        assert_eq!(naming.filenames("NEF").next().unwrap().0, "Studio-0001.NEF");
        assert_eq!(staging_suffix("NEF"), ".nef.part");
    }

    #[test]
    fn one_shutter_publishes_only_the_new_raw() {
        simulated_shot(false, false);
    }

    #[test]
    fn multiple_new_raws_publish_nothing() {
        simulated_shot(true, false);
    }

    #[test]
    fn overlapping_camera_requests_return_busy() {
        let _simulation = TEST_LOCK.lock().unwrap();
        let held = CameraUse::acquire().unwrap();
        assert!(matches!(CameraUse::acquire(), Err("busy")));
        drop(held);
        assert!(CameraUse::acquire().is_ok());
    }

    #[test]
    fn jpeg_only_does_not_fire() {
        simulated_shot(false, true);
    }

    #[test]
    fn wifi_transport_rejects_hostile_lengths_and_malformed_events() {
        use std::net::TcpListener;
        use std::thread;

        // parse_ptpip_event: short body rejected, 6-byte defaults param1=0, 10-byte parses param1
        assert_eq!(parse_ptpip_event(&[1, 2, 3, 4, 5]).unwrap_err().kind(), io::ErrorKind::InvalidData);
        let ev6 = parse_ptpip_event(&[0x02, 0xC1, 1, 0, 0, 0]).unwrap();
        assert_eq!(ev6, PtpEvent { code: 0xC102, param1: 0 });
        let ev10 = parse_ptpip_event(&[0x02, 0xC1, 1, 0, 0, 0, 0x2A, 0, 0, 0]).unwrap();
        assert_eq!(ev10, PtpEvent { code: 0xC102, param1: 42 });

        let handshake = |listener: &TcpListener| -> (Channel, Channel) {
            let (cmd_sock, _) = listener.accept().unwrap();
            let mut cmd = Channel { socket: cmd_sock.try_clone().unwrap(), deadline: Instant::now() + Duration::from_secs(5), idle_timeout: Duration::from_secs(5) };
            let _ = cmd.expect(1).unwrap();
            let mut ack = 1u32.to_le_bytes().to_vec();
            ack.extend([0u8; 22]);
            cmd.send(2, &ack).unwrap();
            let (evt_sock, _) = listener.accept().unwrap();
            let mut evt = Channel { socket: evt_sock, deadline: Instant::now() + Duration::from_secs(5), idle_timeout: Duration::from_secs(5) };
            let _ = evt.expect(3).unwrap();
            evt.send(4, &[]).unwrap();
            let _ = cmd_sock.set_nodelay(true);
            (cmd, evt)
        };

        // 1) Hostile packet header length < 8 (4 bytes)
        {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            let server = thread::spawn(move || {
                let (mut cmd, _evt) = handshake(&listener);
                let _ = cmd.expect(6).unwrap();
                let mut raw = 4u32.to_le_bytes().to_vec();
                raw.extend(7u32.to_le_bytes());
                cmd.socket.write_all(&raw).unwrap();
            });
            let mut t = WifiTransport::connect(addr, "test", [0; 16], Instant::now() + Duration::from_secs(5)).unwrap();
            let err = t.exchange(0x1002, &[], None, io::sink(), 1024, Instant::now() + Duration::from_secs(5)).unwrap_err();
            assert_eq!(err.kind(), io::ErrorKind::InvalidData);
            server.join().unwrap();
        }

        // 2) Hostile packet header length > MAX_PACKET
        {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            let server = thread::spawn(move || {
                let (mut cmd, _evt) = handshake(&listener);
                let _ = cmd.expect(6).unwrap();
                let mut raw = ((MAX_PACKET as u32) + 16).to_le_bytes().to_vec();
                raw.extend(7u32.to_le_bytes());
                cmd.socket.write_all(&raw).unwrap();
            });
            let mut t = WifiTransport::connect(addr, "test", [0; 16], Instant::now() + Duration::from_secs(5)).unwrap();
            let err = t.exchange(0x1002, &[], None, io::sink(), 1024, Instant::now() + Duration::from_secs(5)).unwrap_err();
            assert_eq!(err.kind(), io::ErrorKind::InvalidData);
            server.join().unwrap();
        }

        // 3) Hostile StartData (kind 9) announced size exceeding limit
        {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            let server = thread::spawn(move || {
                let (mut cmd, _evt) = handshake(&listener);
                let req = cmd.expect(6).unwrap();
                let id = le32(&req, 6).unwrap();
                let mut start = id.to_le_bytes().to_vec();
                start.extend(2048u64.to_le_bytes());
                cmd.send(9, &start).unwrap();
            });
            let mut t = WifiTransport::connect(addr, "test", [0; 16], Instant::now() + Duration::from_secs(5)).unwrap();
            let err = t.exchange(0x1008, &[], None, io::sink(), 1024, Instant::now() + Duration::from_secs(5)).unwrap_err();
            assert_eq!(err.kind(), io::ErrorKind::InvalidData);
            server.join().unwrap();
        }

        // 4) Hostile EndData (kind 12) shorter than announced size
        {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            let server = thread::spawn(move || {
                let (mut cmd, _evt) = handshake(&listener);
                let req = cmd.expect(6).unwrap();
                let id = le32(&req, 6).unwrap();
                let mut start = id.to_le_bytes().to_vec();
                start.extend(16u64.to_le_bytes());
                cmd.send(9, &start).unwrap();
                let mut end = id.to_le_bytes().to_vec();
                end.extend([0xAAu8; 4]);
                cmd.send(12, &end).unwrap();
            });
            let mut t = WifiTransport::connect(addr, "test", [0; 16], Instant::now() + Duration::from_secs(5)).unwrap();
            let err = t.exchange(0x1008, &[], None, io::sink(), 1024, Instant::now() + Duration::from_secs(5)).unwrap_err();
            assert_eq!(err.kind(), io::ErrorKind::InvalidData);
            server.join().unwrap();
        }

        // 5) Hostile EndData (kind 12) longer than announced size
        {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            let server = thread::spawn(move || {
                let (mut cmd, _evt) = handshake(&listener);
                let req = cmd.expect(6).unwrap();
                let id = le32(&req, 6).unwrap();
                let mut start = id.to_le_bytes().to_vec();
                start.extend(4u64.to_le_bytes());
                cmd.send(9, &start).unwrap();
                let mut end = id.to_le_bytes().to_vec();
                end.extend([0xBBu8; 10]);
                cmd.send(12, &end).unwrap();
            });
            let mut t = WifiTransport::connect(addr, "test", [0; 16], Instant::now() + Duration::from_secs(5)).unwrap();
            let err = t.exchange(0x1008, &[], None, io::sink(), 1024, Instant::now() + Duration::from_secs(5)).unwrap_err();
            assert_eq!(err.kind(), io::ErrorKind::InvalidData);
            server.join().unwrap();
        }
    }
}
