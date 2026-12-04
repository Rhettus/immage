// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Native media engines need ordinary HTTP range semantics, including HEAD.
//! The listener is loopback-only. An opaque capability names exactly one video.
use reqwest::blocking::Client;
use reqwest::header::{ACCEPT_ENCODING, CONTENT_RANGE, CONTENT_TYPE, RANGE};
use std::collections::VecDeque;
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use uuid::Uuid;

const MAX_REQUEST: usize = 16 * 1024;
const MAX_CONNECTIONS: usize = 8;
const MAX_LEASES: usize = 8;
const LEASE_AGE: Duration = Duration::from_secs(12 * 60 * 60);
const IO_TIMEOUT: Duration = Duration::from_secs(5);
const CHUNK: usize = 64 * 1024;

pub(crate) enum Source {
    Mounted(PathBuf),
    Immich { http: Client, url: String },
}

struct Lease {
    source: Source,
    created: Instant,
    revoked: AtomicBool,
}

impl Lease {
    fn active(&self) -> bool {
        !self.revoked.load(Ordering::Acquire) && self.created.elapsed() < LEASE_AGE
    }
}

struct Server {
    host: String,
    leases: Mutex<VecDeque<(String, Arc<Lease>)>>,
    connections: AtomicUsize,
}

static SERVER: OnceLock<Result<Arc<Server>, String>> = OnceLock::new();

fn start() -> Result<Arc<Server>, String> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|e| e.to_string())?;
    let host = listener
        .local_addr()
        .map_err(|e| e.to_string())?
        .to_string();
    let server = Arc::new(Server {
        host,
        leases: Mutex::new(VecDeque::new()),
        connections: AtomicUsize::new(0),
    });
    let receiver = Arc::clone(&server);
    std::thread::Builder::new()
        .name("video-listener".into())
        .spawn(move || receiver.listen(listener))
        .map_err(|e| e.to_string())?;
    Ok(server)
}

pub(crate) fn open(source: Source) -> Result<String, String> {
    let server = SERVER.get_or_init(start).as_ref().map_err(Clone::clone)?;
    let token = Uuid::new_v4().simple().to_string();
    let lease = Arc::new(Lease {
        source,
        created: Instant::now(),
        revoked: AtomicBool::new(false),
    });
    let evicted = {
        let mut leases = server.leases.lock().unwrap();
        let evicted = if leases.len() == MAX_LEASES {
            leases.pop_front()
        } else {
            None
        };
        leases.push_back((token.clone(), lease));
        evicted
    };
    if let Some((_, old)) = evicted {
        old.revoked.store(true, Ordering::Release);
    }
    Ok(format!("http://{}/video/{token}", server.host))
}

pub(crate) fn close(url: &str) {
    let Some(Ok(server)) = SERVER.get() else {
        return;
    };
    let Some(token) = url.strip_prefix(&format!("http://{}/video/", server.host)) else {
        return;
    };
    let removed = {
        let mut leases = server.leases.lock().unwrap();
        leases
            .iter()
            .position(|(key, _)| key == token)
            .and_then(|i| leases.remove(i))
    };
    if let Some((_, lease)) = removed {
        lease.revoked.store(true, Ordering::Release);
    }
}

impl Server {
    fn listen(self: Arc<Self>, listener: TcpListener) {
        for client in listener.incoming() {
            let Ok(stream) = client else { break };
            if self.connections.fetch_add(1, Ordering::AcqRel) >= MAX_CONNECTIONS {
                self.connections.fetch_sub(1, Ordering::AcqRel);
                continue;
            }
            let server = Arc::clone(&self);
            if std::thread::Builder::new()
                .name("video-response".into())
                .spawn(move || {
                    let _permit = Connection(&server.connections);
                    let _ = server.serve(stream);
                })
                .is_err()
            {
                self.connections.fetch_sub(1, Ordering::AcqRel);
            }
        }
    }

    fn serve(&self, mut stream: TcpStream) -> io::Result<()> {
        stream.set_write_timeout(Some(IO_TIMEOUT))?;
        let Some(bytes) = read_request(&mut stream)? else {
            return failure(&mut stream, "400 Bad Request", None);
        };
        let mut headers = [httparse::EMPTY_HEADER; 32];
        let mut request = httparse::Request::new(&mut headers);
        if !request.parse(&bytes).is_ok_and(|p| p.is_complete()) {
            return failure(&mut stream, "400 Bad Request", None);
        }
        let Some(token) = request.path.and_then(|p| p.strip_prefix("/video/")) else {
            return failure(&mut stream, "404 Not Found", None);
        };
        if token.len() != 32 || !token.bytes().all(|c| c.is_ascii_hexdigit()) {
            return failure(&mut stream, "404 Not Found", None);
        }
        let mut host = None;
        let mut range = None;
        for header in request.headers {
            if header.name.eq_ignore_ascii_case("Host") {
                if host.replace(header.value).is_some() {
                    return failure(&mut stream, "400 Bad Request", None);
                }
            } else if header.name.eq_ignore_ascii_case("Range") {
                let parsed = std::str::from_utf8(header.value)
                    .ok()
                    .and_then(ByteRange::parse);
                if range.is_some() || parsed.is_none() {
                    return failure(&mut stream, "416 Range Not Satisfiable", None);
                }
                range = parsed;
            } else if header.name.eq_ignore_ascii_case("Origin")
                && !matches!(
                    header.value,
                    b"null"
                        | b"tauri://localhost"
                        | b"http://tauri.localhost"
                        | b"https://tauri.localhost"
                        | b"http://localhost:1430"
                )
            {
                return failure(&mut stream, "403 Forbidden", None);
            }
        }
        if host != Some(self.host.as_bytes()) {
            return failure(&mut stream, "403 Forbidden", None);
        }
        let head = match request.method {
            Some("HEAD") => true,
            Some("GET") => false,
            _ => {
                return failure(
                    &mut stream,
                    "405 Method Not Allowed",
                    Some("Allow: GET, HEAD\r\n"),
                )
            }
        };
        let lease = self
            .leases
            .lock()
            .unwrap()
            .iter()
            .find(|(key, _)| key == token)
            .map(|(_, lease)| Arc::clone(lease));
        let Some(lease) = lease.filter(|lease| lease.active()) else {
            return failure(&mut stream, "404 Not Found", None);
        };
        match &lease.source {
            Source::Mounted(path) => serve_local(&mut stream, &lease, path, range, head),
            Source::Immich { http, url } => {
                serve_immich(&mut stream, &lease, http, url, range, head)
            }
        }
    }
}

struct Connection<'a>(&'a AtomicUsize);
impl Drop for Connection<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

fn read_request(stream: &mut TcpStream) -> io::Result<Option<Vec<u8>>> {
    let start = Instant::now();
    let mut bytes = Vec::new();
    let mut buffer = [0; 1024];
    while bytes.len() < MAX_REQUEST {
        let remaining = IO_TIMEOUT.saturating_sub(start.elapsed());
        if remaining.is_zero() {
            return Ok(None);
        }
        stream.set_read_timeout(Some(remaining))?;
        let len = stream.read(&mut buffer)?;
        if len == 0 {
            return Ok(None);
        }
        bytes.extend_from_slice(&buffer[..len]);
        if bytes.windows(4).any(|slice| slice == b"\r\n\r\n") {
            return Ok((bytes.len() <= MAX_REQUEST).then_some(bytes));
        }
    }
    Ok(None)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ByteRange {
    From(u64, Option<u64>),
    Suffix(u64),
}
impl ByteRange {
    fn parse(value: &str) -> Option<Self> {
        let (start, end) = value.strip_prefix("bytes=")?.split_once('-')?;
        let parse = |text: &str| {
            if text.is_empty() || !text.bytes().all(|c| c.is_ascii_digit()) {
                return None;
            }
            text.parse::<u64>().ok()
        };
        if start.is_empty() {
            return parse(end).filter(|n| *n != 0).map(Self::Suffix);
        }
        let start = parse(start)?;
        let end = if end.is_empty() {
            None
        } else {
            Some(parse(end).filter(|n| *n >= start)?)
        };
        Some(Self::From(start, end))
    }

    fn bounds(self, total: u64) -> Option<(u64, u64)> {
        let last = total.checked_sub(1)?;
        match self {
            Self::From(start, end) if start < total => Some((start, end.unwrap_or(last).min(last))),
            Self::From(..) => None,
            Self::Suffix(len) => Some((total.saturating_sub(len), last)),
        }
    }

    fn header(self) -> String {
        match self {
            Self::From(start, Some(end)) => format!("bytes={start}-{end}"),
            Self::From(start, None) => format!("bytes={start}-"),
            Self::Suffix(end) => format!("bytes=-{end}"),
        }
    }
}

pub(crate) fn video_mime(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "mp4" | "m4v" => Some("video/mp4"),
        "mov" => Some("video/quicktime"),
        "webm" => Some("video/webm"),
        "mkv" => Some("video/x-matroska"),
        "avi" => Some("video/x-msvideo"),
        "mts" | "m2ts" => Some("video/mp2t"),
        _ => None,
    }
}

fn local_file(path: &Path) -> io::Result<File> {
    if !path.is_absolute() || video_mime(path).is_none() || !crate::volumes::answering(path) {
        return Err(io::ErrorKind::NotFound.into());
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(not(unix))]
    if !std::fs::symlink_metadata(path)?.file_type().is_file() {
        return Err(io::ErrorKind::NotFound.into());
    }
    let file = options.open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::ErrorKind::NotFound.into());
    }
    Ok(file)
}

pub(crate) fn local_available(path: &Path) -> bool {
    local_file(path).is_ok()
}

fn serve_local(
    stream: &mut TcpStream,
    lease: &Lease,
    path: &Path,
    range: Option<ByteRange>,
    head: bool,
) -> io::Result<()> {
    let (Some(mime), Ok(mut file)) = (video_mime(path), local_file(path)) else {
        return failure(stream, "404 Not Found", None);
    };
    let total = file.metadata()?.len();
    let part = if let Some(range) = range {
        let Some((start, end)) = range.bounds(total) else {
            return failure(
                stream,
                "416 Range Not Satisfiable",
                Some(&format!("Content-Range: bytes */{total}\r\n")),
            );
        };
        file.seek(SeekFrom::Start(start))?;
        Some((start, end, total))
    } else {
        None
    };
    let len = part.map_or(total, |(start, end, _)| end - start + 1);
    respond(stream, lease, file, mime, len, part, head)
}

fn parse_content_range(value: &str) -> Option<(u64, u64, u64)> {
    let (pair, size) = value.strip_prefix("bytes ")?.split_once('/')?;
    let (start, end) = pair.split_once('-')?;
    let (start, end, size) = (start.parse().ok()?, end.parse().ok()?, size.parse().ok()?);
    (start <= end && end < size).then_some((start, end, size))
}

fn serve_immich(
    stream: &mut TcpStream,
    lease: &Lease,
    http: &Client,
    url: &str,
    range: Option<ByteRange>,
    head: bool,
) -> io::Result<()> {
    let mut request =
        if head { http.head(url) } else { http.get(url) }.header(ACCEPT_ENCODING, "identity");
    if let Some(range) = range {
        request = request.header(RANGE, range.header());
    }
    let Ok(response) = request.send() else {
        return failure(stream, "502 Bad Gateway", None);
    };
    if response.status().as_u16() == 416 {
        let total = response
            .headers()
            .get(CONTENT_RANGE)
            .and_then(|s| s.to_str().ok())
            .and_then(|s| s.strip_prefix("bytes */"))
            .and_then(|s| s.parse::<u64>().ok());
        let header = total.map(|size| format!("Content-Range: bytes */{size}\r\n"));
        return failure(stream, "416 Range Not Satisfiable", header.as_deref());
    }
    let response_range = response
        .headers()
        .get(CONTENT_RANGE)
        .and_then(|value| parse_content_range(value.to_str().ok()?));
    let part = match (response.status().as_u16(), range, response_range) {
        (200, None, None) => None,
        (206, Some(wanted), Some((start, end, total)))
            if wanted.bounds(total) == Some((start, end)) =>
        {
            response_range
        }
        (401 | 403, _, _) => return failure(stream, "403 Forbidden", None),
        (404, _, _) => return failure(stream, "404 Not Found", None),
        _ => return failure(stream, "502 Bad Gateway", None),
    };
    let mime = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|x| x.to_str().ok())
        .and_then(|kind| kind.split(';').next())
        .filter(|kind| kind.starts_with("video/") || *kind == "application/octet-stream")
        .map(str::to_owned);
    let length = response
        .headers()
        .get(reqwest::header::CONTENT_LENGTH)
        .and_then(|n| n.to_str().ok())
        .and_then(|n| n.parse::<u64>().ok());
    let (Some(mime), Some(len)) = (mime, length) else {
        return failure(stream, "502 Bad Gateway", None);
    };
    if part.is_some_and(|(start, end, _)| end - start + 1 != len) {
        return failure(stream, "502 Bad Gateway", None);
    }
    respond(stream, lease, response, &mime, len, part, head)
}

fn respond(
    stream: &mut TcpStream,
    lease: &Lease,
    mut body: impl Read,
    mime: &str,
    len: u64,
    range: Option<(u64, u64, u64)>,
    head: bool,
) -> io::Result<()> {
    if !lease.active() {
        return failure(stream, "404 Not Found", None);
    }
    let status = if range.is_some() {
        "206 Partial Content"
    } else {
        "200 OK"
    };
    headers(stream, status, len)?;
    write!(stream, "Content-Type: {mime}\r\nAccept-Ranges: bytes\r\n")?;
    if let Some((start, end, total)) = range {
        write!(stream, "Content-Range: bytes {start}-{end}/{total}\r\n")?;
    }
    stream.write_all(b"\r\n")?;
    if !head {
        let mut remaining = len;
        let mut buffer = [0; CHUNK];
        while remaining > 0 && lease.active() {
            let size = remaining.min(CHUNK as u64) as usize;
            let read = body.read(&mut buffer[..size])?;
            if read == 0 || !lease.active() {
                break;
            }
            stream.write_all(&buffer[..read])?;
            remaining -= read as u64;
        }
    }
    Ok(())
}

fn headers(stream: &mut TcpStream, status: &str, len: u64) -> io::Result<()> {
    write!(stream, "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {len}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n")
}
fn failure(stream: &mut TcpStream, status: &str, extra: Option<&str>) -> io::Result<()> {
    headers(stream, status, 0)?;
    write!(stream, "{}\r\n", extra.unwrap_or(""))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn range_forms_and_bounds() {
        assert_eq!(
            ByteRange::parse("bytes=2-4").unwrap().bounds(8),
            Some((2, 4))
        );
        assert_eq!(
            ByteRange::parse("bytes=2-").unwrap().bounds(8),
            Some((2, 7))
        );
        assert_eq!(
            ByteRange::parse("bytes=-30").unwrap().bounds(8),
            Some((0, 7))
        );
        assert_eq!(ByteRange::parse("bytes=8-").unwrap().bounds(8), None);
        assert_eq!(ByteRange::parse("bytes=0-").unwrap().bounds(0), None);
        for invalid in ["bytes=-0", "bytes=3-2", "items=0-1", "bytes=0-1,4-8"] {
            assert_eq!(ByteRange::parse(invalid), None);
        }
        assert_eq!(parse_content_range("bytes 4-7/8"), Some((4, 7, 8)));
        assert_eq!(parse_content_range("bytes 4-8/8"), None);
    }

    fn request(url: &str, method: &str, headers: &str) -> (String, Vec<u8>) {
        let (host, token) = url
            .strip_prefix("http://")
            .unwrap()
            .split_once('/')
            .unwrap();
        let mut client = TcpStream::connect(host).unwrap();
        client.set_read_timeout(Some(IO_TIMEOUT)).unwrap();
        write!(
            client,
            "{method} /{token} HTTP/1.1\r\nHost: {host}\r\n{headers}\r\n"
        )
        .unwrap();
        let mut bytes = Vec::new();
        client.read_to_end(&mut bytes).unwrap();
        let end = bytes
            .windows(4)
            .position(|part| part == b"\r\n\r\n")
            .unwrap();
        (
            String::from_utf8(bytes[..end].to_vec()).unwrap(),
            bytes[end + 4..].to_vec(),
        )
    }

    #[test]
    fn immich_proxy_forwards_ranges_and_validates_the_response() {
        let mut server = mockito::Server::new();
        let mock = server
            .mock("GET", "/api/assets/abc/video/playback")
            .match_header("range", "bytes=2-4")
            .match_header("x-api-key", "fixture-key")
            .with_status(206)
            .with_header("content-type", "video/mp4")
            .with_header("content-range", "bytes 2-4/8")
            .with_body("cde")
            .create();
        let mut headers = reqwest::header::HeaderMap::new();
        headers.insert(
            "x-api-key",
            reqwest::header::HeaderValue::from_static("fixture-key"),
        );
        let http = Client::builder()
            .default_headers(headers)
            .timeout(IO_TIMEOUT)
            .build()
            .unwrap();
        let url = open(Source::Immich {
            http,
            url: format!("{}/api/assets/abc/video/playback", server.url()),
        })
        .unwrap();
        let (head, contents) = request(&url, "GET", "Range: bytes=2-4\r\n");
        assert!(head.starts_with("HTTP/1.1 206"));
        assert!(head.contains("Content-Range: bytes 2-4/8"));
        assert_eq!(contents, b"cde");
        close(&url);
        mock.assert();
    }

    #[test]
    fn local_leases_stream_only_the_requested_bytes_and_can_be_revoked() {
        let dir = tempfile::tempdir().unwrap();
        let clip = dir.path().join("clip.MP4");
        std::fs::write(&clip, b"abcdefgh").unwrap();
        let url = open(Source::Mounted(clip)).unwrap();
        let (head, contents) = request(&url, "GET", "Range: bytes=2-4\r\n");
        assert!(head.starts_with("HTTP/1.1 206"));
        assert!(head.contains("Content-Range: bytes 2-4/8"));
        assert_eq!(contents, b"cde");
        let (head, contents) = request(&url, "HEAD", "");
        assert!(head.starts_with("HTTP/1.1 200"));
        assert!(head.contains("Content-Length: 8"));
        assert!(contents.is_empty());
        assert!(request(&url, "GET", "Range: bytes=8-\r\n")
            .0
            .starts_with("HTTP/1.1 416"));
        assert!(request(&url, "GET", "Origin: https://unrelated.test\r\n")
            .0
            .starts_with("HTTP/1.1 403"));
        close(&url);
        assert!(request(&url, "GET", "").0.starts_with("HTTP/1.1 404"));
    }
}
