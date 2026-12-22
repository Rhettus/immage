// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

use super::*;
use std::collections::VecDeque;
use std::thread;

fn runtime(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("immage-link-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

// a stream played from a script: chunks, then a timeout, then the end
enum Step {
    Chunk(Vec<u8>),
    Timeout,
}

struct Script(VecDeque<Step>);

fn script(steps: Vec<Step>) -> Script {
    Script(steps.into())
}

fn chunk(s: &str) -> Step {
    Step::Chunk(s.as_bytes().to_vec())
}

impl Source for Script {
    fn read_some(&mut self, buf: &mut [u8], _: Option<Duration>) -> io::Result<usize> {
        match self.0.pop_front() {
            None => Ok(0),
            Some(Step::Timeout) => Err(timed_out()),
            Some(Step::Chunk(mut c)) => {
                let n = c.len().min(buf.len());
                buf[..n].copy_from_slice(&c[..n]);
                if n < c.len() {
                    self.0.push_front(Step::Chunk(c.split_off(n)));
                }
                Ok(n)
            }
        }
    }
}

// never has anything: waits the whole time it is given
struct Silent;

impl Source for Silent {
    fn read_some(&mut self, _: &mut [u8], within: Option<Duration>) -> io::Result<usize> {
        thread::sleep(within.unwrap_or(Duration::from_secs(5)));
        Err(timed_out())
    }
}

struct Bytes(Vec<u8>);

impl Sink for Bytes {
    fn write_some(&mut self, buf: &[u8], _: Duration) -> io::Result<usize> {
        self.0.extend_from_slice(buf);
        Ok(buf.len())
    }
}

fn reader(steps: Vec<Step>, cap: usize) -> LineReader<Script> {
    LineReader::new(script(steps), cap)
}

fn hello_line(token: &str) -> String {
    format!("{}\n", json!({"hello": 1, "token": token, "client": {"name": "Claude\u{7}Code", "version": "1.2"}}))
}

// ------------------------------------------------------------------ ownership and files

#[test]
fn a_second_owner_is_refused_and_a_free_lock_means_leftovers_are_stale() {
    let rt = runtime("owner");
    let first = Owner::take(&rt).unwrap();
    assert_eq!(Owner::take(&rt).unwrap_err(), OwnerError::Held);
    // the holder's own files are not touched by a refused try
    std::fs::write(first.dir().join(INFO), "mine").unwrap();
    assert_eq!(Owner::take(&rt).unwrap_err(), OwnerError::Held);
    assert_eq!(std::fs::read_to_string(first.dir().join(INFO)).unwrap(), "mine");
    drop(first);

    // a dead instance's leftovers: a pointer file, a half-written one, and
    // something in the socket's place
    let dir = rt.join(DIR);
    std::fs::write(dir.join(INFO), "{\"stale\":true}").unwrap();
    std::fs::write(dir.join(format!("{INFO}.tmp")), "half").unwrap();
    let owner = Owner::take(&rt).unwrap();
    assert!(!dir.join(INFO).exists());
    assert!(!dir.join(format!("{INFO}.tmp")).exists());
    #[cfg(unix)]
    std::fs::write(dir.join("window.sock"), "leftover").unwrap();
    let listener = Listener::bind(&owner, &rt, "9.9.9").unwrap();
    assert_eq!(discover(&rt).unwrap(), *listener.discovery());
    drop(listener);
    assert_eq!(discover(&rt), Err(DiscoverError::Missing));
    drop(owner);
    std::fs::remove_dir_all(rt).unwrap();
}

#[test]
fn window_json_is_private_atomic_and_gone_with_the_listener() {
    let rt = runtime("json");
    let owner = Owner::take(&rt).unwrap();
    let listener = Listener::bind(&owner, &rt, "0.53.0").unwrap();
    let info = listener.discovery();
    assert_eq!(info.protocol, PROTOCOL);
    assert_eq!(info.immage, "0.53.0");
    assert_eq!(info.pid, std::process::id());
    assert_eq!(info.token.len(), 64);
    assert!(info.token.bytes().all(|b| b.is_ascii_hexdigit()));
    assert_eq!(&discover(&rt).unwrap(), info);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = |p: PathBuf| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(rt.join(DIR).join(INFO)), 0o600);
        assert_eq!(mode(rt.join(DIR)), 0o700);
        assert_eq!(mode(PathBuf::from(&info.endpoint)), 0o600);
    }
    // written through a temporary that is renamed: none is left, and a crashed
    // one's bytes do not leak into the next file
    let tmp = rt.join(DIR).join(format!("{INFO}.tmp"));
    assert!(!tmp.exists());
    std::fs::write(&tmp, "x".repeat(10_000)).unwrap();
    // the leftover has the umask's mode (0644 here): the published file must not
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o666)).unwrap();
    }
    let again = Discovery { token: new_token(), ..info.clone() };
    write_discovery(owner.dir(), &again).unwrap();
    assert!(!tmp.exists());
    assert_eq!(discover(&rt).unwrap(), again);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(rt.join(DIR).join(INFO)).unwrap().permissions().mode() & 0o777, 0o600);
    }
    // a symlink left at the temporary's name is not followed
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let target = rt.join("elsewhere");
        std::fs::write(&target, "keep").unwrap();
        std::os::unix::fs::symlink(&target, &tmp).unwrap();
        write_discovery(owner.dir(), &again).unwrap();
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "keep");
        assert_eq!(std::fs::metadata(rt.join(DIR).join(INFO)).unwrap().permissions().mode() & 0o777, 0o600);
    }
    assert_ne!(again.token, info.token);

    let endpoint = info.endpoint.clone();
    drop(listener);
    assert_eq!(discover(&rt), Err(DiscoverError::Missing));
    #[cfg(unix)]
    assert!(!Path::new(&endpoint).exists());
    let _ = endpoint;
    drop(owner);
    std::fs::remove_dir_all(rt).unwrap();
}

#[test]
fn a_damaged_window_json_is_invalid_not_missing() {
    let rt = runtime("damaged");
    let owner = Owner::take(&rt).unwrap();
    std::fs::write(owner.dir().join(INFO), "not json").unwrap();
    assert!(matches!(discover(&rt), Err(DiscoverError::Invalid(_))));
    drop(owner);
    std::fs::remove_dir_all(rt).unwrap();
}

#[test]
fn tokens_are_random_hex_and_compared_whole() {
    let (a, b) = (new_token(), new_token());
    assert_eq!(a.len(), 64);
    assert_ne!(a, b);
    assert!(tokens_match(&a, &a));
    assert!(!tokens_match(&a, &b));
    assert!(!tokens_match(&a, &a[..63]));
    assert!(!tokens_match("", &a));
    assert!(tokens_match("", ""));
    // the first and the last byte count alike
    let mut first = a.clone().into_bytes();
    first[0] ^= 1;
    let mut last = a.clone().into_bytes();
    last[63] ^= 1;
    assert!(!tokens_match(&a, &String::from_utf8(first).unwrap()));
    assert!(!tokens_match(&a, &String::from_utf8(last).unwrap()));
}

// ------------------------------------------------------------------ framing

#[test]
fn lines_are_read_across_chunks_and_blank_lines_are_skipped() {
    let mut r = reader(vec![chunk("ab"), chunk("c\r\n\n"), chunk("\n{\"x\":1}\nsecond"), chunk("\n")], 100);
    assert_eq!(r.read_line(None).unwrap().as_deref(), Some("abc"));
    assert_eq!(r.read_line(None).unwrap().as_deref(), Some("{\"x\":1}"));
    assert_eq!(r.read_line(None).unwrap().as_deref(), Some("second"));
    assert_eq!(r.read_line(None).unwrap(), None);
    assert_eq!(r.read_line(None).unwrap(), None);
}

#[test]
fn a_timeout_keeps_what_was_read() {
    let mut r = reader(vec![chunk("ab"), Step::Timeout, chunk("c\n")], 100);
    assert_eq!(r.read_line(Some(Duration::from_secs(1))).unwrap_err().kind(), io::ErrorKind::TimedOut);
    assert_eq!(r.read_line(Some(Duration::from_secs(1))).unwrap().as_deref(), Some("abc"));
}

#[test]
fn a_stream_that_ends_inside_a_line_is_an_error() {
    let mut r = reader(vec![chunk("half")], 100);
    assert_eq!(r.read_line(None).unwrap_err().kind(), io::ErrorKind::UnexpectedEof);
    assert!(r.read_line(None).is_err());
}

#[test]
fn a_line_over_the_cap_is_refused_with_or_without_its_newline() {
    // exactly the cap is fine
    let mut r = reader(vec![chunk("0123456789\nnext\n")], 10);
    assert_eq!(r.read_line(None).unwrap().as_deref(), Some("0123456789"));
    assert_eq!(r.read_line(None).unwrap().as_deref(), Some("next"));
    // one over, newline in the same chunk
    let mut r = reader(vec![chunk("01234567890\nnext\n")], 10);
    assert_eq!(r.read_line(None).unwrap_err().kind(), io::ErrorKind::InvalidData);
    // and the reader is spent: it does not resume in the middle of a line
    assert!(r.read_line(None).is_err());
    // one over, no newline yet: refused as soon as it is known
    let mut r = reader(vec![chunk("012345"), chunk("67890"), chunk("1\n")], 10);
    assert_eq!(r.read_line(None).unwrap_err().kind(), io::ErrorKind::InvalidData);
}

#[test]
fn the_caps_are_a_mebibyte_in_and_thirty_two_out() {
    assert_eq!((MAX_IN, MAX_OUT), (1 << 20, 32 << 20));
    let line = |n: usize| format!("{}\n", "a".repeat(n));
    // into the window
    let mut r = reader(vec![Step::Chunk(line(MAX_IN).into_bytes())], MAX_IN);
    assert_eq!(r.read_line(None).unwrap().unwrap().len(), MAX_IN);
    let mut r = reader(vec![Step::Chunk(line(MAX_IN + 1).into_bytes())], MAX_IN);
    assert_eq!(r.read_line(None).unwrap_err().kind(), io::ErrorKind::InvalidData);
    // out of it: the client's reader takes the long one, not a longer one
    let mut r = reader(vec![Step::Chunk(line(MAX_OUT).into_bytes())], MAX_OUT);
    assert_eq!(r.read_line(None).unwrap().unwrap().len(), MAX_OUT);
    let mut r = reader(vec![Step::Chunk(line(MAX_OUT + 1).into_bytes())], MAX_OUT);
    assert_eq!(r.read_line(None).unwrap_err().kind(), io::ErrorKind::InvalidData);
    // the writers refuse before they write anything
    let mut w = LineWriter::new(Bytes(Vec::new()), MAX_OUT);
    assert_eq!(w.write_line(&"a".repeat(MAX_OUT + 1), Duration::from_secs(5)).unwrap_err().kind(), io::ErrorKind::InvalidInput);
    assert!(w.sink.0.is_empty());
    w.write_line(&"a".repeat(MAX_OUT), Duration::from_secs(5)).unwrap();
    assert_eq!(w.sink.0.len(), MAX_OUT + 1);
    let mut w = LineWriter::new(Bytes(Vec::new()), MAX_IN);
    assert!(w.write_line(&"a".repeat(MAX_IN + 1), Duration::from_secs(5)).is_err());
    assert!(w.write_line("two\nlines", Duration::from_secs(5)).is_err());
    assert!(w.sink.0.is_empty());
    // a refusal is not a failure: the writer goes on
    w.write_line("{}", Duration::from_secs(5)).unwrap();
    assert_eq!(w.sink.0, b"{}\n");
}

// ------------------------------------------------------------------ hello

#[test]
fn a_hello_with_the_token_is_accepted_and_its_names_are_plain() {
    let mut r = reader(vec![Step::Chunk(hello_line("secret").into_bytes())], MAX_IN);
    let hello = read_hello_within(&mut r, "secret", Duration::from_secs(1)).unwrap();
    // the bell character is dropped
    assert_eq!(hello, Hello { client_name: "ClaudeCode".into(), client_version: "1.2".into() });
    let long = format!("{}\n", json!({"hello": 1, "token": "t", "client": {"name": "n".repeat(500)}}));
    let mut r = reader(vec![Step::Chunk(long.into_bytes())], MAX_IN);
    let hello = read_hello_within(&mut r, "t", Duration::from_secs(1)).unwrap();
    assert_eq!(hello.client_name.len(), 100);
    assert_eq!(hello.client_version, "");
}

#[test]
fn a_bad_token_or_protocol_is_refused_with_its_reason() {
    let within = Duration::from_secs(1);
    let attempt = |line: &str, token: &str| read_hello_within(&mut reader(vec![chunk(line)], MAX_IN), token, within).unwrap_err();
    assert!(matches!(attempt(&hello_line("wrong"), "secret"), HelloError::Token));
    assert!(matches!(attempt("{\"hello\":1}\n", "secret"), HelloError::Token));
    assert!(matches!(attempt("{\"hello\":1,\"token\":7}\n", "secret"), HelloError::Token));
    assert!(matches!(attempt("{\"hello\":2,\"token\":\"secret\"}\n", "secret"), HelloError::Protocol));
    assert!(matches!(attempt("{\"id\":1,\"tool\":\"photo_info\"}\n", "secret"), HelloError::Protocol));
    assert!(matches!(attempt("not json\n", "secret"), HelloError::Protocol));
    assert_eq!(attempt(&hello_line("wrong"), "secret").reason(), Some(Reason::Token));
    assert_eq!(attempt("not json\n", "secret").reason(), Some(Reason::Protocol));
    // a client that left says nothing to answer
    let gone = read_hello_within(&mut reader(vec![], MAX_IN), "secret", within).unwrap_err();
    assert!(matches!(gone, HelloError::Closed));
    assert_eq!(gone.reason(), None);
    // a line over the cap before the hello is no hello
    let huge = read_hello_within(&mut reader(vec![Step::Chunk(vec![b'a'; MAX_IN + 2])], MAX_IN), "secret", within).unwrap_err();
    assert!(matches!(huge, HelloError::Protocol));
}

#[test]
fn a_silent_client_is_late() {
    let start = Instant::now();
    let mut r = LineReader::new(Silent, MAX_IN);
    let late = read_hello_within(&mut r, "secret", Duration::from_millis(150)).unwrap_err();
    assert!(matches!(late, HelloError::Late));
    assert_eq!(late.reason(), None);
    assert!(start.elapsed() < Duration::from_secs(5));
}

#[test]
fn the_hello_clock_starts_when_the_connection_is_made() {
    let rt = runtime("clock");
    let owner = Owner::take(&rt).unwrap();
    let mut listener = Listener::bind(&owner, &rt, "1").unwrap();
    let info = listener.discovery().clone();
    let client = thread::spawn(move || {
        let conn = connect(&info).unwrap();
        thread::sleep(Duration::from_millis(2500));
        conn
    });
    let mut conn = listener.accept().unwrap().unwrap();
    // the caller took its time before asking; the deadline did not move
    thread::sleep(Duration::from_millis(1700));
    let start = Instant::now();
    assert!(matches!(read_hello(&mut conn.reader, listener.token()), Err(HelloError::Late)));
    // restarting the clock would take the whole 2 s; it has 0.3 s left
    assert!(start.elapsed() < Duration::from_millis(1700), "{:?}", start.elapsed());
    drop(client.join().unwrap());
    drop(conn);
    drop(listener);
    drop(owner);
    std::fs::remove_dir_all(rt).unwrap();
}

#[test]
fn hello_replies_round_trip() {
    for reply in [HelloReply::Ok { immage: "0.53.0".into() }, HelloReply::Refused(Reason::Token), HelloReply::Refused(Reason::Busy), HelloReply::Refused(Reason::Starting), HelloReply::Refused(Reason::Protocol)] {
        assert_eq!(HelloReply::parse(&reply.line()), Some(reply));
    }
    assert_eq!(HelloReply::Ok { immage: "1".into() }.line(), json!({"ok": true, "immage": "1"}).to_string());
    assert_eq!(HelloReply::parse("{\"ok\":false,\"reason\":\"new\"}"), None);
    assert_eq!(HelloReply::parse("{\"bye\":\"off\"}"), None);
}

// ------------------------------------------------------------------ a real connection

struct Pair {
    rt: PathBuf,
    owner: Arc<Owner>,
    listener: Listener,
}

fn serve(name: &str) -> Pair {
    let rt = runtime(name);
    let owner = Owner::take(&rt).unwrap();
    let listener = Listener::bind(&owner, &rt, "0.53.0").unwrap();
    Pair { rt, owner, listener }
}

impl Pair {
    fn finish(self) {
        let rt = self.rt.clone();
        drop(self);
        std::fs::remove_dir_all(rt).unwrap();
    }
}

#[test]
fn a_client_finds_connects_says_hello_and_lines_pass_both_ways() {
    let mut p = serve("round");
    let rt = p.rt.clone();
    let client = thread::spawn(move || {
        let info = discover(&rt).unwrap();
        let mut conn = connect(&info).unwrap();
        assert_eq!(client_hello(&mut conn, &info.token, "test client", "0.1").unwrap(), HelloReply::Ok { immage: "0.53.0".into() });
        conn.writer.write_line(r#"{"id":1,"tool":"photo_info","args":{}}"#, Duration::from_secs(5)).unwrap();
        // the answer is long: the client takes up to 32 MiB
        let reply = conn.reader.read_line(Some(Duration::from_secs(20))).unwrap().unwrap();
        assert_eq!(reply.len(), 3 << 20);
        // the client's own writer holds to 1 MiB
        assert_eq!(conn.writer.write_line(&"a".repeat(MAX_IN + 1), Duration::from_secs(5)).unwrap_err().kind(), io::ErrorKind::InvalidInput);
        assert_eq!(conn.reader.read_line(Some(Duration::from_secs(20))).unwrap().as_deref(), Some(r#"{"bye":"off"}"#));
        assert_eq!(conn.reader.read_line(Some(Duration::from_secs(20))).unwrap(), None);
    });
    let mut conn = p.listener.accept().unwrap().unwrap();
    let hello = read_hello(&mut conn.reader, p.listener.token()).unwrap();
    assert_eq!(hello, Hello { client_name: "test client".into(), client_version: "0.1".into() });
    conn.writer.write_line(&HelloReply::Ok { immage: "0.53.0".into() }.line(), WRITE_REPLY).unwrap();
    let call = conn.reader.read_line(Some(Duration::from_secs(20))).unwrap().unwrap();
    assert!(call.contains("photo_info"));
    conn.writer.write_line(&"b".repeat(3 << 20), WRITE_REPLY).unwrap();
    conn.writer.write_line(r#"{"bye":"off"}"#, WRITE_BYE).unwrap();
    conn.closer.close();
    // on Windows the peer sees the end when the last part is dropped
    drop(conn);
    client.join().unwrap();
    p.finish();
}

#[test]
fn a_wrong_token_is_told_so() {
    let mut p = serve("token");
    let info = p.listener.discovery().clone();
    let client = thread::spawn(move || {
        let mut conn = connect(&info).unwrap();
        client_hello(&mut conn, "not the token", "x", "1").unwrap()
    });
    let mut conn = p.listener.accept().unwrap().unwrap();
    let err = read_hello(&mut conn.reader, p.listener.token()).unwrap_err();
    conn.writer.write_line(&HelloReply::Refused(err.reason().unwrap()).line(), WRITE_BYE).unwrap();
    conn.closer.close();
    assert_eq!(client.join().unwrap(), HelloReply::Refused(Reason::Token));
    drop(conn);
    p.finish();
}

#[test]
fn a_client_that_cannot_be_served_is_answered_busy() {
    let mut p = serve("busy");
    let info = p.listener.discovery().clone();
    let client = thread::spawn(move || {
        let mut conn = connect(&info).unwrap();
        client_hello(&mut conn, &info.token, "x", "1").unwrap()
    });
    let conn = p.listener.accept().unwrap().unwrap();
    conn.refuse(Reason::Busy);
    assert_eq!(client.join().unwrap(), HelloReply::Refused(Reason::Busy));
    p.finish();
}

#[test]
fn connecting_to_nothing_is_missing() {
    let p = serve("gone");
    let info = p.listener.discovery().clone();
    let rt = p.rt.clone();
    drop(p.listener);
    drop(p.owner);
    assert_eq!(connect(&info).err(), Some(ConnectError::Missing));
    std::fs::remove_dir_all(rt).unwrap();
}

#[test]
fn stop_ends_a_pending_accept_now_and_later() {
    let mut p = serve("stop-accept");
    let stopper = p.listener.stopper();
    let waiting = thread::spawn(move || {
        let start = Instant::now();
        let got = p.listener.accept().unwrap();
        assert!(got.is_none());
        (p, start.elapsed())
    });
    thread::sleep(Duration::from_millis(150));
    stopper.stop();
    let (mut p, took) = waiting.join().unwrap();
    assert!(took < Duration::from_secs(5));
    // later accepts end at once, and stopping twice is harmless
    stopper.stop();
    assert!(p.listener.accept().unwrap().is_none());
    // after the listener is gone, the stopper is still safe
    let rt = p.rt.clone();
    drop(p);
    stopper.stop();
    std::fs::remove_dir_all(rt).unwrap();
}

#[test]
fn stop_before_accept_ends_it() {
    let mut p = serve("stop-first");
    p.listener.stopper().stop();
    assert!(p.listener.accept().unwrap().is_none());
    p.finish();
}

#[test]
fn stopping_and_accepting_race_without_a_hang() {
    let rt = runtime("race");
    let owner = Owner::take(&rt).unwrap();
    for i in 0..200u64 {
        let mut listener = Listener::bind(&owner, &rt, "1").unwrap();
        let stopper = listener.stopper();
        let accepting = thread::spawn(move || listener.accept().unwrap().is_none());
        // the stop before, during and after the accept starts
        match i % 3 {
            0 => {}
            1 => thread::yield_now(),
            _ => thread::sleep(Duration::from_millis(1)),
        }
        stopper.stop();
        assert!(accepting.join().unwrap(), "round {i}");
    }
    drop(owner);
    std::fs::remove_dir_all(rt).unwrap();
}

#[test]
fn a_client_that_never_says_hello_is_answered_within_the_deadline() {
    let mut p = serve("refuse-silent");
    let info = p.listener.discovery().clone();
    let (done_tx, done_rx) = std::sync::mpsc::channel::<()>();
    let client = thread::spawn(move || {
        let mut conn = connect(&info).unwrap();
        // says nothing; the window answers anyway when its deadline passes
        let reply = conn.reader.read_line(Some(Duration::from_secs(20))).unwrap();
        done_rx.recv().unwrap();
        reply
    });
    let conn = p.listener.accept().unwrap().unwrap();
    let start = Instant::now();
    conn.refuse(Reason::Busy);
    let took = start.elapsed();
    assert!(took >= Duration::from_millis(1500) && took < Duration::from_secs(10), "{took:?}");
    done_tx.send(()).unwrap();
    assert_eq!(client.join().unwrap().and_then(|l| HelloReply::parse(&l)), Some(HelloReply::Refused(Reason::Busy)));
    p.finish();
}

#[test]
fn a_window_that_never_answers_the_hello_is_given_up_on() {
    let mut p = serve("no-answer");
    let info = p.listener.discovery().clone();
    let client = thread::spawn(move || {
        let mut conn = connect(&info).unwrap();
        let start = Instant::now();
        let err = client_hello(&mut conn, &info.token, "x", "1").unwrap_err();
        (err.kind(), start.elapsed())
    });
    // accepted, never read, never answered
    let conn = p.listener.accept().unwrap().unwrap();
    let (kind, took) = client.join().unwrap();
    assert_eq!(kind, io::ErrorKind::TimedOut);
    assert!(took >= HELLO_REPLY_WAIT - Duration::from_millis(500) && took < HELLO_REPLY_WAIT + Duration::from_secs(10), "{took:?}");
    drop(conn);
    p.finish();
}

#[test]
fn closing_ends_a_pending_read_and_still_delivers_what_was_written() {
    let mut p = serve("stop-read");
    let info = p.listener.discovery().clone();
    let client = thread::spawn(move || {
        let mut conn = connect(&info).unwrap();
        // says nothing; reads what the window wrote before it closed
        let line = conn.reader.read_line(Some(Duration::from_secs(10))).unwrap();
        let end = conn.reader.read_line(Some(Duration::from_secs(10))).unwrap();
        (line, end)
    });
    let Conn { mut reader, mut writer, closer } = p.listener.accept().unwrap().unwrap();
    let waiting = thread::spawn(move || {
        let start = Instant::now();
        let got = reader.read_line(None).unwrap();
        (got, start.elapsed(), reader)
    });
    thread::sleep(Duration::from_millis(150));
    // a reply goes out while the read is pending (the Windows deadlock case)
    writer.write_line(r#"{"id":1,"content":[],"isError":false}"#, Duration::from_secs(5)).unwrap();
    thread::sleep(Duration::from_millis(100));
    closer.close();
    let (got, took, reader) = waiting.join().unwrap();
    assert_eq!(got, None);
    assert!(took < Duration::from_secs(5));
    // on Windows the peer sees the end when the last part is dropped
    drop((reader, writer, closer));
    let (line, end) = client.join().unwrap();
    assert_eq!(line.as_deref(), Some(r#"{"id":1,"content":[],"isError":false}"#));
    assert_eq!(end, None);
    p.finish();
}

#[test]
fn a_write_to_a_peer_that_never_reads_gives_up() {
    let mut p = serve("deadline");
    let info = p.listener.discovery().clone();
    let (hold_tx, hold_rx) = std::sync::mpsc::channel::<()>();
    let client = thread::spawn(move || {
        let conn = connect(&info).unwrap();
        // connected, and never reads
        hold_rx.recv().unwrap();
        drop(conn);
    });
    let mut conn = p.listener.accept().unwrap().unwrap();
    let start = Instant::now();
    let err = conn.writer.write_line(&"x".repeat(16 << 20), Duration::from_millis(300)).unwrap_err();
    assert_eq!(err.kind(), io::ErrorKind::TimedOut);
    assert!(start.elapsed() < Duration::from_secs(10), "{:?}", start.elapsed());
    // half a line is on the wire: the writer will not add to it
    assert!(conn.writer.write_line("{}", Duration::from_secs(1)).is_err());
    conn.closer.close();
    hold_tx.send(()).unwrap();
    client.join().unwrap();
    drop(conn);
    p.finish();
}

// ------------------------------------------------------------------ unix

#[cfg(unix)]
mod unix {
    use super::super::sys::{check_dir, peer_is_us, same_user, socket_path, Bound};
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::net::UnixStream;

    fn euid() -> u32 {
        unsafe { libc::geteuid() }
    }

    fn private(dir: &Path) {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).unwrap();
    }

    #[test]
    fn a_short_path_stays_in_the_runtime_folder() {
        let a = Path::new("/home/u/.local/share/app.immage/assistant");
        assert_eq!(socket_path(a, Path::new("/home/u/.local/share/app.immage"), None).unwrap(), a.join("window.sock"));
        // 100 bytes fit, 101 do not
        let fit = PathBuf::from(format!("/{}", "a".repeat(100 - "/window.sock".len() - 1)));
        assert_eq!(fit.join("window.sock").as_os_str().len(), 100);
        assert!(socket_path(&fit, &fit, None).is_ok());
        let over = PathBuf::from(format!("/{}", "a".repeat(100 - "/window.sock".len())));
        assert!(socket_path(&over, &over, None).is_err());
    }

    #[test]
    fn a_long_path_goes_to_the_fallback_under_a_name_per_runtime() {
        let fb = runtime("fallback");
        private(&fb);
        let long = |n: &str| PathBuf::from(format!("/{}/{n}", "r".repeat(120)));
        let (r1, r2) = (long("one"), long("two"));
        let p1 = socket_path(&r1.join("assistant"), &r1, Some(&fb)).unwrap();
        let p1b = socket_path(&r1.join("assistant"), &r1, Some(&fb)).unwrap();
        let p2 = socket_path(&r2.join("assistant"), &r2, Some(&fb)).unwrap();
        assert_eq!(p1, p1b);
        assert_ne!(p1, p2);
        assert_eq!(p1.parent().unwrap(), fb);
        let name = p1.file_name().unwrap().to_str().unwrap();
        assert!(name.starts_with("immage-assistant-") && name.ends_with(".sock"), "{name}");
        assert_eq!(name.len(), "immage-assistant-".len() + 8 + ".sock".len());
        // no folder for it, or one that is too long: no service
        assert!(socket_path(&r1.join("assistant"), &r1, None).is_err());
        let deep = fb.join("d".repeat(90));
        private(&deep);
        assert!(socket_path(&r1.join("assistant"), &r1, Some(&deep)).is_err());
        std::fs::remove_dir_all(fb).unwrap();
    }

    #[test]
    fn a_fallback_folder_must_be_ours_and_closed_to_others() {
        let fb = runtime("fallback-mode");
        private(&fb);
        assert!(check_dir(&fb).is_ok());
        std::fs::set_permissions(&fb, std::fs::Permissions::from_mode(0o770)).unwrap();
        assert!(check_dir(&fb).is_err());
        std::fs::set_permissions(&fb, std::fs::Permissions::from_mode(0o757)).unwrap();
        assert!(check_dir(&fb).is_err());
        // readable by others is not enough: the socket is born with the umask's
        // mode, and only a folder others cannot enter keeps that moment private
        std::fs::set_permissions(&fb, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(check_dir(&fb).is_err());
        std::fs::set_permissions(&fb, std::fs::Permissions::from_mode(0o700)).unwrap();
        assert!(check_dir(&fb).is_ok());
        // a sticky world-writable folder such as /tmp is no place for it
        assert!(check_dir(Path::new("/tmp")).is_err());
        assert!(check_dir(&fb.join("missing")).is_err());
        let file = fb.join("file");
        std::fs::write(&file, "").unwrap();
        assert!(check_dir(&file).is_err());
        if euid() != 0 {
            // another user's folder
            assert!(check_dir(Path::new("/")).is_err());
        }
        std::fs::remove_dir_all(fb).unwrap();
    }

    #[test]
    fn a_socket_binds_in_the_fallback_when_the_runtime_path_is_long() {
        let fb = runtime("fallback-bind");
        private(&fb);
        let long = PathBuf::from(format!("/{}/rt", "r".repeat(120)));
        let path = socket_path(&long.join("assistant"), &long, Some(&fb)).unwrap();
        let bound = Bound::bind_at_for_test(path.clone()).unwrap();
        assert_eq!(bound.endpoint(), path.to_str().unwrap());
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        UnixStream::connect(&path).unwrap();
        drop(bound);
        std::fs::remove_dir_all(fb).unwrap();
    }

    #[test]
    fn only_this_user_is_a_peer() {
        assert!(same_user(1000, 1000));
        assert!(!same_user(0, 1000));
        assert!(!same_user(1001, 1000));
        let (a, b) = UnixStream::pair().unwrap();
        // our own process, over a real socket: the credentials the kernel gives
        assert!(peer_is_us(&a));
        assert!(peer_is_us(&b));
    }

    #[test]
    fn a_folder_of_another_user_is_not_served_from() {
        if euid() == 0 {
            return;
        }
        // `/` is root's: private_dir on a path that exists and is not ours
        assert!(super::super::sys::private_dir(Path::new("/")).is_err());
        let rt = runtime("loose");
        let dir = rt.join(DIR);
        std::fs::create_dir(&dir).unwrap();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o777)).unwrap();
        let owner = Owner::take(&rt).unwrap();
        // our own folder, left open by something: closed again
        assert_eq!(std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
        drop(owner);
        std::fs::remove_dir_all(rt).unwrap();
    }

    #[test]
    fn a_peer_that_is_not_us_is_dropped_and_the_wait_goes_on() {
        // the check itself is covered above; the accept loop skips a refused
        // peer by `continue`, which a same-user test cannot reach. What it can
        // show is that a connection that closes before anything is said does
        // not end the wait
        let mut p = serve("skips");
        let info = p.listener.discovery().clone();
        let client = thread::spawn(move || {
            drop(UnixStream::connect(&info.endpoint).unwrap());
            thread::sleep(Duration::from_millis(100));
            let mut conn = connect(&info).unwrap();
            client_hello(&mut conn, &info.token, "x", "1").unwrap()
        });
        let mut conn = p.listener.accept().unwrap().unwrap();
        // the first one: a client that left
        let first = read_hello(&mut conn.reader, p.listener.token());
        assert!(matches!(first, Err(HelloError::Closed)));
        let mut conn = p.listener.accept().unwrap().unwrap();
        read_hello(&mut conn.reader, p.listener.token()).unwrap();
        conn.writer.write_line(&HelloReply::Ok { immage: "0.53.0".into() }.line(), WRITE_BYE).unwrap();
        assert_eq!(client.join().unwrap(), HelloReply::Ok { immage: "0.53.0".into() });
        drop(conn);
        p.finish();
    }
}

// ------------------------------------------------------------------ windows

#[cfg(windows)]
mod windows {
    use super::*;

    #[test]
    fn the_pipe_has_a_random_name_and_the_same_user_gets_in() {
        let (a, b) = (serve("pipe-a"), serve("pipe-b"));
        let (ea, eb) = (&a.listener.discovery().endpoint, &b.listener.discovery().endpoint);
        assert!(ea.starts_with(r"\\.\pipe\immage-assistant-"), "{ea}");
        assert_ne!(ea, eb);
        // the descriptor names this user alone; this user connects
        let info = a.listener.discovery().clone();
        let mut a = a;
        let client = thread::spawn(move || connect(&info).map(|_| ()));
        assert!(a.listener.accept().unwrap().is_some());
        assert_eq!(client.join().unwrap(), Ok(()));
        a.finish();
        b.finish();
    }

    #[test]
    fn a_pipe_name_is_all_window_json_may_name() {
        let mut info = Discovery { protocol: 1, immage: "1".into(), pid: 1, endpoint: r"C:\Windows\win.ini".into(), token: new_token() };
        assert!(matches!(connect(&info), Err(ConnectError::Other(_))));
        // another pipe, or one that only starts like ours, is not ours either
        for other in [r"\\.\pipe\immage-assistant-not-there", r"\\.\pipe\other", r"\\.\pipe\immage-assistant-00112233445566778899aabbccddeeff0"] {
            info.endpoint = other.into();
            assert!(matches!(connect(&info), Err(ConnectError::Other(_))), "{other}");
        }
        info.endpoint = r"\\.\pipe\immage-assistant-00112233445566778899aabbccddeeff".into();
        assert_eq!(connect(&info).err(), Some(ConnectError::Missing));
    }

    #[test]
    fn a_reply_is_written_while_a_read_is_pending() {
        let mut p = serve("rw");
        let info = p.listener.discovery().clone();
        let client = thread::spawn(move || {
            let mut conn = connect(&info).unwrap();
            // the reply arrives while the window's reader is still waiting
            let reply = conn.reader.read_line(Some(Duration::from_secs(5))).unwrap();
            conn.writer.write_line("next", Duration::from_secs(5)).unwrap();
            reply
        });
        let Conn { mut reader, mut writer, closer } = p.listener.accept().unwrap().unwrap();
        let waiting = thread::spawn(move || reader.read_line(Some(Duration::from_secs(10))).unwrap());
        thread::sleep(Duration::from_millis(200));
        let start = Instant::now();
        writer.write_line("reply", Duration::from_secs(5)).unwrap();
        assert!(start.elapsed() < Duration::from_secs(5), "the write waited for the read");
        assert_eq!(client.join().unwrap().as_deref(), Some("reply"));
        assert_eq!(waiting.join().unwrap().as_deref(), Some("next"));
        closer.close();
        drop(writer);
        p.finish();
    }

    #[test]
    fn a_second_client_is_answered_busy_and_a_third_finds_the_pipe_busy() {
        let mut p = serve("two");
        let info = p.listener.discovery().clone();
        let first = connect(&info).unwrap();
        let held = p.listener.accept().unwrap().unwrap();
        // the listener made the next instance when the first connected
        let second_info = info.clone();
        let second = thread::spawn(move || {
            let mut conn = connect(&second_info).unwrap();
            let reply = client_hello(&mut conn, &second_info.token, "second", "1").unwrap();
            (reply, conn)
        });
        let refused = p.listener.accept().unwrap().unwrap();
        refused.refuse(Reason::Busy);
        let (reply, second_conn) = second.join().unwrap();
        assert_eq!(reply, HelloReply::Refused(Reason::Busy));
        // both instances are in use while the second connection is open: the
        // third client cannot even open the pipe
        assert_eq!(connect(&info).err(), Some(ConnectError::Busy));
        // when the second is gone, the listener makes an instance again
        drop(second_conn);
        let again = {
            let info = info.clone();
            thread::spawn(move || {
                for _ in 0..50 {
                    if let Ok(c) = connect(&info) {
                        return Some(c);
                    }
                    thread::sleep(Duration::from_millis(100));
                }
                None
            })
        };
        // a refused connection left its instance when it closed
        let _third = p.listener.accept().unwrap().unwrap();
        assert!(again.join().unwrap().is_some());
        drop((first, held));
        p.finish();
    }

    #[test]
    fn stop_cancels_a_pending_read_and_the_handle_outlives_every_part() {
        let mut p = serve("lifetime");
        let info = p.listener.discovery().clone();
        let mut client = connect(&info).unwrap();
        let Conn { mut reader, writer, closer } = p.listener.accept().unwrap().unwrap();
        let again = closer.clone();
        let waiting = thread::spawn(move || {
            let got = reader.read_line(None).unwrap();
            (got, reader)
        });
        thread::sleep(Duration::from_millis(150));
        closer.close();
        let (got, reader) = waiting.join().unwrap();
        assert_eq!(got, None);
        // cancelled, not closed: the peer can still write into the pipe
        client.writer.write_line("still open", Duration::from_secs(2)).unwrap();
        drop(reader);
        drop(writer);
        drop(closer);
        client.writer.write_line("still open", Duration::from_secs(2)).unwrap();
        // the last part going is what closes the handle: the client sees the end
        drop(again);
        assert_eq!(client.reader.read_line(Some(Duration::from_secs(5))).unwrap(), None);
        p.finish();
    }
}

#[test]
fn a_clients_name_has_no_control_or_format_characters() {
    // a right-to-left override, a zero-width space, a tag, a newline and a bell
    let v = json!("Cl\u{202E}au\u{200B}de\u{E0041}\n\u{7} 1");
    assert_eq!(plain(Some(&v)), "Claude 1");
    assert_eq!(plain(Some(&json!("Cl\u{e9}o \u{1F600}"))), "Cl\u{e9}o \u{1F600}");
}
