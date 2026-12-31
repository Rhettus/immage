// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the supervisor and its threads on the real link, with a fake page: a test
// double for the emits and the engine

use super::*;
use crate::assistant_link::{client_hello, connect, discover, Conn};
use std::sync::atomic::AtomicI64;
use std::sync::mpsc::Receiver;

const WAIT: Duration = Duration::from_secs(10);

#[derive(Debug)]
enum Ev {
    Call(u64, String, Value),
    Cancel(u64),
    State(AssistantInfo),
}

struct Fake {
    events: Mutex<Sender<Ev>>,
    // what the engine's preview says
    preview_imgid: AtomicI64,
    preview_error: Mutex<Option<String>>,
    // the last switch written
    stored: Mutex<Option<bool>>,
    // the settings cannot be written
    store_error: Mutex<Option<String>>,
}

impl Host for Fake {
    fn emit_call(&self, id: u64, tool: &str, args: &Value) {
        let _ = self.events.lock().unwrap().send(Ev::Call(id, tool.to_string(), args.clone()));
    }
    fn emit_cancel(&self, id: u64) {
        let _ = self.events.lock().unwrap().send(Ev::Cancel(id));
    }
    fn emit_state(&self, info: &AssistantInfo) {
        let _ = self.events.lock().unwrap().send(Ev::State(info.clone()));
    }
    fn preview(&self, size: i64, epoch: u64, mask: Option<(&str, bool)>) -> Result<Preview, String> {
        if let Some(e) = self.preview_error.lock().unwrap().clone() {
            return Err(e);
        }
        assert_eq!(epoch, 3);
        let (width, height) = (size as usize / 8, size as usize / 16);
        let rgba = (0..width * height).flat_map(|i| [(i % 251) as u8, 128, 40, 255]).collect();
        let map = mask.map(|_| vec![255; width * height]);
        Ok(Preview { width, height, imgid: self.preview_imgid.load(Ordering::SeqCst), rgba, map })
    }
    fn store(&self, on: bool) -> Result<(), String> {
        // a slow write, so a race between two sets would show
        thread::sleep(Duration::from_millis(2));
        if let Some(e) = self.store_error.lock().unwrap().clone() {
            return Err(e);
        }
        *self.stored.lock().unwrap() = Some(on);
        Ok(())
    }
    fn looks(&self) -> Result<Vec<(String, String, String)>, String> {
        Ok(vec![("Warm".into(), "Film".into(), "/looks/warm.look".into())])
    }
}

struct Rig {
    a: Assistant,
    rt: PathBuf,
    host: Arc<Fake>,
    events: Receiver<Ev>,
}

fn timing() -> Timing {
    Timing { call: Duration::from_secs(30), retry: Duration::from_secs(60), ack: Duration::from_secs(5) }
}

fn rig_with(name: &str, on: bool, timing: Timing) -> Rig {
    let rt = std::env::temp_dir().join(format!("immage-aw-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&rt);
    std::fs::create_dir_all(&rt).unwrap();
    let (tx, events) = channel();
    let host = Arc::new(Fake { events: Mutex::new(tx), preview_imgid: AtomicI64::new(7), preview_error: Mutex::new(None), stored: Mutex::new(None), store_error: Mutex::new(None) });
    let a = Assistant::with_host(host.clone(), rt.clone(), "0.53.0".into(), timing, on);
    a.ready(true);
    Rig { a, rt, host, events }
}

fn rig(name: &str) -> Rig {
    rig_with(name, false, timing())
}

impl Rig {
    fn finish(self) {
        self.a.quit();
        let rt = self.rt.clone();
        drop(self);
        let _ = std::fs::remove_dir_all(rt);
    }

    // the next event the page would get, skipping state events
    fn call(&self) -> (u64, String, Value) {
        loop {
            match self.events.recv_timeout(WAIT).expect("the page was called") {
                Ev::Call(id, tool, args) => return (id, tool, args),
                Ev::State(_) => {}
                other => panic!("expected a call, got {other:?}"),
            }
        }
    }

    fn next_cancel(&self) -> u64 {
        loop {
            match self.events.recv_timeout(WAIT).expect("the page was told to cancel") {
                Ev::Cancel(id) => return id,
                Ev::State(_) => {}
                Ev::Call(..) => panic!("unexpected call"),
            }
        }
    }

    fn no_more_calls(&self) {
        while let Ok(ev) = self.events.recv_timeout(Duration::from_millis(100)) {
            assert!(matches!(ev, Ev::State(_)), "unexpected {ev:?}");
        }
    }

    fn client(&self) -> (Conn, HelloReply) {
        let info = discover(&self.rt).expect("window.json");
        let mut conn = connect(&info).expect("connects");
        let reply = client_hello(&mut conn, &info.token, "test assistant", "1.0").unwrap();
        (conn, reply)
    }

    fn serving(&self) -> Conn {
        let (conn, reply) = self.client();
        assert_eq!(reply, HelloReply::Ok { immage: "0.53.0".into() });
        conn
    }

    fn json_exists(&self) -> bool {
        self.rt.join("assistant/window.json").exists()
    }
}

fn say(conn: &mut Conn, v: Value) {
    conn.writer.write_line(&v.to_string(), Duration::from_secs(5)).unwrap();
}

fn hear(conn: &mut Conn) -> Option<Value> {
    conn.reader.read_line(Some(WAIT)).unwrap().map(|l| serde_json::from_str(&l).unwrap())
}

fn text_of(v: &Value) -> String {
    v["content"][0]["text"].as_str().unwrap_or_default().to_string()
}

#[test]
fn start_serves_and_stop_takes_everything_away_then_start_again_is_not_held() {
    let r = rig("cycle");
    assert_eq!(r.a.info().status, LinkStatus::Off);
    let info = r.a.set(true).unwrap();
    assert!(info.on && info.status == LinkStatus::Serving);
    assert!(r.json_exists());
    let info = r.a.set(false).unwrap();
    assert!(!info.on && info.status == LinkStatus::Off);
    assert!(!r.json_exists());
    assert!(!r.rt.join("assistant/window.sock").exists());
    // the lock is free at once
    drop(Owner::take(&r.rt).expect("the lock is released"));
    for _ in 0..3 {
        assert_eq!(r.a.set(true).unwrap().status, LinkStatus::Serving);
        assert_eq!(r.a.set(false).unwrap().status, LinkStatus::Off);
    }
    assert_eq!(r.a.set(true).unwrap().status, LinkStatus::Serving);
    assert!(r.json_exists());
    r.finish();
}

#[test]
fn the_switch_read_at_startup_starts_the_link() {
    let r = rig_with("startup", true, timing());
    // the supervisor binds on its own thread
    let end = Instant::now() + WAIT;
    while r.a.info().status != LinkStatus::Serving && Instant::now() < end {
        thread::sleep(Duration::from_millis(10));
    }
    assert!(r.json_exists());
    r.finish();
}

#[test]
fn concurrent_sets_leave_the_stored_switch_equal_to_the_live_state() {
    let r = rig("toggles");
    for round in 0..12 {
        let mut threads = Vec::new();
        for t in 0..4 {
            let shared = r.a.shared.clone();
            threads.push(thread::spawn(move || {
                for i in 0..6 {
                    // the whole path: the supervisor acts, stores, and acks
                    shared.set((i + t + round) % 2 == 0).unwrap();
                }
            }));
        }
        for t in threads {
            t.join().unwrap();
        }
        let info = r.a.info();
        assert_eq!(*r.host.stored.lock().unwrap(), Some(info.on), "round {round}: stored and live differ");
        assert_eq!(r.json_exists(), info.on, "round {round}");
        assert_eq!(info.status, if info.on { LinkStatus::Serving } else { LinkStatus::Off });
    }
    let off = r.a.set(false).unwrap();
    assert_eq!(off.status, LinkStatus::Off);
    assert_eq!(*r.host.stored.lock().unwrap(), Some(false));
    assert!(!r.json_exists());
    drop(Owner::take(&r.rt).expect("the lock is free"));
    r.finish();
}

#[test]
fn the_setup_command_names_the_program_the_user_can_run() {
    let p = |s: &str| Some(PathBuf::from(s));
    let of = |exe: &str, image, dir| program_path(PathBuf::from(exe), image, dir, false);
    assert_eq!(of("/usr/bin/immage", None, None), p("/usr/bin/immage"));
    assert_eq!(of("/tmp/.mount_Im1/usr/bin/immage", p("/home/a/Immage.AppImage"), p("/tmp/.mount_Im1")), p("/home/a/Immage.AppImage"));
    assert_eq!(of("/usr/bin/immage", p("/home/a/Terminal.AppImage"), p("/tmp/.mount_Te1")), p("/usr/bin/immage"), "another program's AppImage");
    assert_eq!(of("/private/var/folders/x/AppTranslocation/1/d/Immage.app/Contents/MacOS/immage", None, None), None);
    assert_eq!(program_path(PathBuf::from("/apps/Immage/immage.exe"), None, None, true), p("/apps/Immage/immage-cli.exe"));

    assert_eq!(quoted("/usr/bin/immage", false).unwrap(), "/usr/bin/immage");
    assert_eq!(quoted("/home/a/My Apps/Immage.AppImage", false).unwrap(), "'/home/a/My Apps/Immage.AppImage'");
    assert_eq!(quoted("/home/a/it's $HOME/i", false).unwrap(), r"'/home/a/it'\''s $HOME/i'");
    assert_eq!(quoted(r"C:\Program Files\Immage\immage-cli.exe", true).unwrap(), r#""C:\Program Files\Immage\immage-cli.exe""#);
    assert_eq!(quoted(r"C:\$apps\immage-cli.exe", true), None);
    assert_eq!(quoted("/a\nb", false), None);
}

#[test]
fn a_switch_that_cannot_be_written_acts_and_says_so_until_one_is() {
    let r = rig("unsaved");
    r.a.set(true).unwrap();
    let _conn = r.serving();
    *r.host.store_error.lock().unwrap() = Some("disk full".into());
    let off = r.a.set(false).unwrap();
    assert_eq!((off.on, off.status, off.unsaved.as_deref()), (false, LinkStatus::Off, Some("disk full")));
    assert!(!r.json_exists(), "the link is down all the same");
    assert_eq!(*r.host.stored.lock().unwrap(), Some(true), "the next start would serve again");
    assert_eq!(r.a.info(), off, "a page that reads later is told too");
    let mut last = None;
    while let Ok(ev) = r.events.recv_timeout(Duration::from_millis(100)) {
        if let Ev::State(info) = ev {
            last = Some(info);
        }
    }
    assert_eq!(last, Some(off));
    // Turn off again, now that it can be written
    *r.host.store_error.lock().unwrap() = None;
    assert_eq!(r.a.set(false).unwrap().unsaved, None);
    assert_eq!(*r.host.stored.lock().unwrap(), Some(false));
    r.finish();
}

#[test]
fn the_switch_is_stored_by_set_and_not_by_startup_or_quit() {
    let r = rig_with("store", true, timing());
    let end = Instant::now() + WAIT;
    while r.a.info().status != LinkStatus::Serving && Instant::now() < end {
        thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(*r.host.stored.lock().unwrap(), None);
    r.a.set(true).unwrap();
    assert_eq!(*r.host.stored.lock().unwrap(), Some(true));
    // another window's lock: the wish is stored all the same
    r.a.set(false).unwrap();
    let other = Owner::take(&r.rt).unwrap();
    assert_eq!(r.a.set(true).unwrap().status, LinkStatus::OtherWindow);
    assert_eq!(*r.host.stored.lock().unwrap(), Some(true));
    drop(other);
    r.a.quit();
    assert_eq!(*r.host.stored.lock().unwrap(), Some(true));
    let rt = r.rt.clone();
    drop(r);
    let _ = std::fs::remove_dir_all(rt);
}

#[test]
fn another_windows_lock_is_other_window_and_retry_takes_over() {
    let r = rig("retry");
    let other = Owner::take(&r.rt).unwrap();
    let info = r.a.set(true).unwrap();
    assert_eq!((info.on, info.status), (true, LinkStatus::OtherWindow));
    assert!(!r.json_exists());
    // still held: a retry changes nothing
    r.a.retry();
    assert_eq!(r.a.set(true).unwrap().status, LinkStatus::OtherWindow);
    drop(other);
    r.a.retry();
    let end = Instant::now() + WAIT;
    while r.a.info().status != LinkStatus::Serving && Instant::now() < end {
        thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(r.a.info().status, LinkStatus::Serving);
    assert!(r.json_exists());
    r.finish();
}

#[test]
fn the_retry_is_a_timeout_on_the_command_channel() {
    let r = rig_with("retrytimer", false, Timing { retry: Duration::from_millis(100), ..timing() });
    let other = Owner::take(&r.rt).unwrap();
    assert_eq!(r.a.set(true).unwrap().status, LinkStatus::OtherWindow);
    drop(other);
    let end = Instant::now() + WAIT;
    while r.a.info().status != LinkStatus::Serving && Instant::now() < end {
        thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(r.a.info().status, LinkStatus::Serving);
    // off cancels the wish: no later retry serves
    r.a.set(false).unwrap();
    thread::sleep(Duration::from_millis(300));
    assert_eq!(r.a.info().status, LinkStatus::Off);
    assert!(!r.json_exists());
    r.finish();
}

#[test]
fn a_call_goes_to_the_page_and_its_reply_comes_back_with_the_clients_id() {
    let r = rig("call");
    r.a.set(true).unwrap();
    let mut c = r.serving();
    assert_eq!(r.a.info().client.as_deref(), Some("test assistant"));
    say(&mut c, json!({ "id": 5, "tool": "photo_info", "args": { "x": 1 } }));
    let (id, tool, args) = r.call();
    assert_eq!((tool.as_str(), args), ("photo_info", json!({ "x": 1 })));
    assert!(r.a.info().running);
    r.a.reply(id, json!({ "content": [{ "type": "text", "text": "hi" }], "isError": false }));
    let reply = hear(&mut c).unwrap();
    assert_eq!((reply["id"].clone(), reply["isError"].clone(), text_of(&reply)), (json!(5), json!(false), "hi".to_string()));
    assert!(!r.a.info().running);
    // a late answer is dropped
    r.a.reply(id, json!({ "content": [], "isError": false }));
    drop(c);
    r.finish();
}

#[test]
fn a_second_client_is_answered_busy_and_the_first_goes_on() {
    let r = rig("busy");
    r.a.set(true).unwrap();
    let mut first = r.serving();
    let (_second, reply) = r.client();
    assert_eq!(reply, HelloReply::Refused(Reason::Busy));
    // the first still works, and after it leaves a new client is served
    say(&mut first, json!({ "id": 1, "tool": "photo_info", "args": {} }));
    let (id, ..) = r.call();
    r.a.reply(id, json!({ "content": [], "isError": false }));
    assert_eq!(hear(&mut first).unwrap()["id"], json!(1));
    drop(first);
    let end = Instant::now() + WAIT;
    loop {
        let (_c, reply) = r.client();
        if reply == (HelloReply::Ok { immage: "0.53.0".into() }) {
            break;
        }
        assert!(Instant::now() < end, "the slot did not come free: {reply:?}");
        thread::sleep(Duration::from_millis(20));
    }
    r.finish();
}

#[test]
fn of_six_extra_clients_four_are_answered_busy_and_two_are_closed_unanswered() {
    let r = rig("flood");
    r.a.set(true).unwrap();
    let _first = r.serving();
    let info = discover(&r.rt).unwrap();
    // six that say nothing yet: each refuse thread waits for its hello, so four
    // are held, and the fifth and sixth find the cap reached
    let mut extra: Vec<Conn> = (0..6).map(|_| connect(&info).unwrap()).collect();
    thread::sleep(Duration::from_millis(300));
    // the supervisor is not stuck behind them
    assert_eq!(r.a.set(true).unwrap().status, LinkStatus::Serving);
    let (mut busy, mut closed) = (0, 0);
    for c in extra.iter_mut() {
        match c.reader.read_line(Some(Duration::from_secs(5))).unwrap() {
            Some(l) => {
                assert_eq!(HelloReply::parse(&l), Some(HelloReply::Refused(Reason::Busy)));
                busy += 1;
            }
            None => closed += 1,
        }
    }
    assert_eq!((busy, closed), (4, 2));
    r.finish();
}

#[test]
fn the_page_not_ready_is_starting_and_a_wrong_token_is_refused() {
    let r = rig("starting");
    r.a.set(true).unwrap();
    r.a.ready(false);
    let (_c, reply) = r.client();
    assert_eq!(reply, HelloReply::Refused(Reason::Starting));
    r.a.ready(true);
    let info = discover(&r.rt).unwrap();
    let mut conn = connect(&info).unwrap();
    assert_eq!(client_hello(&mut conn, "nope", "x", "1").unwrap(), HelloReply::Refused(Reason::Token));
    r.finish();
}

#[test]
fn a_reload_fails_the_waiting_call_at_once() {
    let r = rig("reload");
    r.a.set(true).unwrap();
    let mut c = r.serving();
    say(&mut c, json!({ "id": 2, "tool": "set_adjustments", "args": {} }));
    let _ = r.call();
    r.a.ready(true);
    let reply = hear(&mut c).unwrap();
    assert_eq!(reply["isError"], json!(true));
    assert!(text_of(&reply).contains("reloaded"));
    // the page was not told to cancel a call it no longer holds
    r.no_more_calls();
    // and the next call works
    say(&mut c, json!({ "id": 3, "tool": "photo_info", "args": {} }));
    let (id, ..) = r.call();
    r.a.reply(id, json!({ "content": [text("ok")], "isError": false }));
    assert_eq!(hear(&mut c).unwrap()["id"], json!(3));
    r.finish();
}

#[test]
fn no_answer_in_time_is_an_error_and_a_cancel_for_the_page() {
    let r = rig_with("timeout", false, Timing { call: Duration::from_millis(200), ..timing() });
    r.a.set(true).unwrap();
    let mut c = r.serving();
    say(&mut c, json!({ "id": 4, "tool": "auto", "args": {} }));
    let (id, ..) = r.call();
    let reply = hear(&mut c).unwrap();
    assert_eq!(reply["isError"], json!(true));
    assert_eq!(r.next_cancel(), id);
    // a late answer finds no entry
    r.a.reply(id, json!({ "content": [], "isError": false }));
    r.finish();
}

#[test]
fn the_clients_cancel_and_its_leaving_mid_call_cancel_the_page_call() {
    let r = rig("cancel");
    r.a.set(true).unwrap();
    let mut c = r.serving();
    say(&mut c, json!({ "id": 9, "tool": "auto", "args": {} }));
    let (id, ..) = r.call();
    say(&mut c, json!({ "cancel": 9 }));
    assert_eq!(r.next_cancel(), id);
    let reply = hear(&mut c).unwrap();
    assert_eq!((reply["id"].clone(), reply["isError"].clone()), (json!(9), json!(true)));
    // leaving mid-call
    say(&mut c, json!({ "id": 10, "tool": "auto", "args": {} }));
    let (id, ..) = r.call();
    drop(c);
    assert_eq!(r.next_cancel(), id);
    let end = Instant::now() + WAIT;
    while r.a.info().client.is_some() && Instant::now() < end {
        thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(r.a.info().client, None);
    assert!(!r.a.info().running);
    r.finish();
}

#[test]
fn a_stop_during_a_call_gives_one_error_reply_then_bye_then_the_end() {
    let r = rig("stopcall");
    r.a.set(true).unwrap();
    let mut c = r.serving();
    say(&mut c, json!({ "id": 11, "tool": "auto", "args": {} }));
    let (id, ..) = r.call();
    // an answer written while the stop is under way must not interleave: the
    // connection thread is the only writer
    let a = r.a.shared.clone();
    let late = thread::spawn(move || {
        let sh = Assistant { shared: a };
        sh.reply(id, json!({ "content": [text("late")], "isError": false }));
        std::mem::forget(sh);
    });
    let _ = r.a.set(false).unwrap();
    late.join().unwrap();
    let first = hear(&mut c).unwrap();
    let second = hear(&mut c);
    // either the page's answer won the race and then the call is over, or the
    // stop did; in both, every line is whole and `bye` is last
    let mut lines = vec![first];
    lines.extend(second);
    let mut rest = Vec::new();
    while let Some(v) = hear(&mut c) {
        rest.push(v);
    }
    lines.extend(rest);
    assert_eq!(lines.last().unwrap(), &json!({ "bye": "off" }), "{lines:?}");
    assert_eq!(lines.iter().filter(|l| l.get("bye").is_some()).count(), 1);
    assert_eq!(lines.iter().filter(|l| l.get("id") == Some(&json!(11))).count(), 1);
    assert!(!r.json_exists());
    r.finish();
}

#[test]
fn a_stop_with_no_page_answer_tells_the_call_it_was_turned_off() {
    let r = rig("stopoff");
    r.a.set(true).unwrap();
    let mut c = r.serving();
    say(&mut c, json!({ "id": 12, "tool": "auto", "args": {} }));
    let (id, ..) = r.call();
    r.a.set(false).unwrap();
    let reply = hear(&mut c).unwrap();
    assert_eq!(reply["id"], json!(12));
    assert!(text_of(&reply).contains("turned assistant control off"));
    assert_eq!(hear(&mut c).unwrap(), json!({ "bye": "off" }));
    assert_eq!(hear(&mut c), None);
    assert_eq!(r.next_cancel(), id);
    r.finish();
}

#[test]
fn an_idle_stop_says_bye_and_a_quit_says_quit() {
    let r = rig("bye");
    r.a.set(true).unwrap();
    let mut c = r.serving();
    r.a.quit();
    assert_eq!(hear(&mut c).unwrap(), json!({ "bye": "quit" }));
    assert_eq!(hear(&mut c), None);
    assert!(!r.json_exists());
    let rt = r.rt.clone();
    drop(r);
    let _ = std::fs::remove_dir_all(rt);
}

#[test]
fn a_quit_against_a_client_that_never_reads_is_done_within_its_bound() {
    let r = rig("quitstuck");
    r.a.set(true).unwrap();
    let mut c = r.serving();
    say(&mut c, json!({ "id": 1, "tool": "photo_info", "args": {} }));
    let (id, ..) = r.call();
    // a reply far larger than a socket buffer, to a client that reads nothing
    r.a.reply(id, json!({ "content": [text("x".repeat(24 << 20))], "isError": false }));
    thread::sleep(Duration::from_millis(300));
    let began = Instant::now();
    r.a.quit();
    // quit() waits for the ack 500 ms at most, so 900 ms is that bound with
    // room for a loaded machine; the stuck write itself would take 30 s
    assert!(began.elapsed() < Duration::from_millis(900), "quit took {:?}", began.elapsed());
    assert!(!r.json_exists());
    drop(c);
    let rt = r.rt.clone();
    drop(r);
    let _ = std::fs::remove_dir_all(rt);
}

#[test]
fn render_settles_in_the_page_then_renders_in_its_epoch_and_the_photo_must_match() {
    let r = rig("render");
    r.a.set(true).unwrap();
    let mut c = r.serving();
    say(&mut c, json!({ "id": 1, "tool": "render", "args": { "size": 512 } }));
    let (id, tool, _) = r.call();
    assert_eq!(tool, "settle");
    r.a.reply(id, json!({ "imgid": 7, "epoch": 3 }));
    let reply = hear(&mut c).unwrap();
    assert_eq!(reply["isError"], json!(false), "{reply}");
    assert_eq!(reply["content"][0]["type"], json!("image"));
    assert_eq!(reply["content"][0]["mimeType"], json!("image/jpeg"));
    assert_eq!(text_of(&json!({ "content": [reply["content"][1].clone()] })), "64x32");

    // another photo in the window than the one the page settled
    r.host.preview_imgid.store(8, Ordering::SeqCst);
    say(&mut c, json!({ "id": 2, "tool": "image_stats", "args": {} }));
    let (id, ..) = r.call();
    r.a.reply(id, json!({ "imgid": 7, "epoch": 3 }));
    let reply = hear(&mut c).unwrap();
    assert_eq!(reply["isError"], json!(true));
    assert_eq!(text_of(&reply), "the photo in the window changed; call photo_info");

    // the page's own refusal passes through
    say(&mut c, json!({ "id": 3, "tool": "render", "args": {} }));
    let (id, ..) = r.call();
    r.a.reply(id, json!({ "content": [text("no photo is open")], "isError": true }));
    let reply = hear(&mut c).unwrap();
    assert_eq!((reply["isError"].clone(), text_of(&reply)), (json!(true), "no photo is open".to_string()));

    // a restarted engine
    *r.host.preview_error.lock().unwrap() = Some("engine restarted".into());
    say(&mut c, json!({ "id": 4, "tool": "image_stats", "args": {} }));
    let (id, ..) = r.call();
    r.a.reply(id, json!({ "imgid": 7, "epoch": 3 }));
    assert_eq!(text_of(&hear(&mut c).unwrap()), "engine restarted; try again");
    r.finish();
}

#[test]
fn render_with_a_mask_asks_the_page_for_it_and_draws_it() {
    let r = rig("overlay");
    r.a.set(true).unwrap();
    let mut c = r.serving();
    say(&mut c, json!({ "id": 1, "tool": "render", "args": { "size": 512, "mask": "Sky" } }));
    let (id, tool, args) = r.call();
    assert_eq!((tool.as_str(), args), ("settle", json!({ "mask": "Sky" })));
    r.a.reply(id, json!({ "imgid": 7, "epoch": 3, "mask": { "name": "Sky", "invert": false } }));
    let reply = hear(&mut c).unwrap();
    assert_eq!(reply["isError"], json!(false), "{reply}");
    assert_eq!(reply["content"][0]["type"], json!("image"));

    say(&mut c, json!({ "id": 2, "tool": "render", "args": { "mask": 3 } }));
    let reply = hear(&mut c).unwrap();
    assert_eq!(reply["isError"], json!(true), "{reply}");
    r.no_more_calls();

    // the page does not know the mask: its error is the reply, not a plain picture
    say(&mut c, json!({ "id": 3, "tool": "render", "args": { "mask": "Nope" } }));
    let (id, ..) = r.call();
    r.a.reply(id, json!({ "content": [text("no mask \"Nope\"")], "isError": true }));
    let reply = hear(&mut c).unwrap();
    assert_eq!((reply["isError"].clone(), text_of(&reply)), (json!(true), "no mask \"Nope\"".to_string()));
    r.finish();
}

#[test]
fn a_size_above_the_window_limit_is_refused_before_the_page_is_asked() {
    let r = rig("size");
    r.a.set(true).unwrap();
    let mut c = r.serving();
    say(&mut c, json!({ "id": 1, "tool": "render", "args": { "size": 2049 } }));
    let reply = hear(&mut c).unwrap();
    assert_eq!(reply["isError"], json!(true));
    assert!(text_of(&reply).contains("2048"), "{reply}");
    r.no_more_calls();
    say(&mut c, json!({ "id": 2, "tool": "image_stats", "args": { "size": 2048 } }));
    let (_, tool, _) = r.call();
    assert_eq!(tool, "settle");
    r.finish();
}

#[test]
fn looks_are_listed_and_resolved_in_rust_before_the_page_applies_one() {
    let r = rig("looks");
    r.a.set(true).unwrap();
    let mut c = r.serving();
    say(&mut c, json!({ "id": 1, "tool": "list_looks", "args": {} }));
    let reply = hear(&mut c).unwrap();
    assert!(text_of(&reply).contains("Warm"));
    r.no_more_calls();
    say(&mut c, json!({ "id": 2, "tool": "apply_look", "args": { "name": "film/warm", "amount": 50 } }));
    let (id, tool, args) = r.call();
    assert_eq!(tool, "apply_look");
    assert_eq!((args["name"].clone(), args["path"].clone(), args["amount"].clone()), (json!("Warm"), json!("/looks/warm.look"), json!(50)));
    r.a.reply(id, json!({ "content": [text("done")], "isError": false }));
    assert_eq!(text_of(&hear(&mut c).unwrap()), "done");
    say(&mut c, json!({ "id": 3, "tool": "apply_look", "args": { "name": "nothing" } }));
    let reply = hear(&mut c).unwrap();
    assert_eq!(reply["isError"], json!(true));
    r.finish();
}

#[test]
fn state_events_follow_connect_call_and_disconnect() {
    let r = rig("states");
    r.a.set(true).unwrap();
    let mut seen = Vec::new();
    let mut c = r.serving();
    say(&mut c, json!({ "id": 1, "tool": "photo_info", "args": {} }));
    let id = loop {
        match r.events.recv_timeout(WAIT).unwrap() {
            Ev::State(i) => seen.push((i.status, i.client.is_some(), i.running)),
            Ev::Call(id, ..) => break id,
            other => panic!("{other:?}"),
        }
    };
    r.a.reply(id, json!({ "content": [], "isError": false }));
    hear(&mut c).unwrap();
    drop(c);
    let end = Instant::now() + WAIT;
    while r.a.info().client.is_some() && Instant::now() < end {
        thread::sleep(Duration::from_millis(10));
    }
    while let Ok(ev) = r.events.recv_timeout(Duration::from_millis(200)) {
        if let Ev::State(i) = ev {
            seen.push((i.status, i.client.is_some(), i.running));
        }
    }
    assert!(seen.contains(&(LinkStatus::Serving, true, false)), "{seen:?}");
    assert!(seen.contains(&(LinkStatus::Serving, true, true)), "{seen:?}");
    assert_eq!(seen.last(), Some(&(LinkStatus::Serving, false, false)));
    r.finish();
}

#[test]
fn only_the_listed_tools_reach_the_page_and_settle_is_never_a_clients() {
    let r = rig("allow");
    r.a.set(true).unwrap();
    let mut c = r.serving();
    for (id, tool) in [(1, "settle"), (2, "format_disk")] {
        say(&mut c, json!({ "id": id, "tool": tool, "args": {} }));
        let reply = hear(&mut c).unwrap();
        assert_eq!(reply["isError"], json!(true));
        assert_eq!(text_of(&reply), format!("unknown tool {tool}"));
    }
    r.no_more_calls();
    // a listed one goes through
    say(&mut c, json!({ "id": 3, "tool": "get_adjustments", "args": {} }));
    let (_, tool, _) = r.call();
    assert_eq!(tool, "get_adjustments");
    r.finish();
}

#[test]
fn a_cancel_for_a_queued_call_removes_it_and_the_page_never_hears_of_it() {
    let r = rig("queuedcancel");
    r.a.set(true).unwrap();
    let mut c = r.serving();
    say(&mut c, json!({ "id": 1, "tool": "auto", "args": {} }));
    let (first, ..) = r.call();
    say(&mut c, json!({ "id": 2, "tool": "set_adjustments", "args": {} }));
    say(&mut c, json!({ "cancel": 2 }));
    thread::sleep(Duration::from_millis(150));
    r.a.reply(first, json!({ "content": [text("one")], "isError": false }));
    assert_eq!(hear(&mut c).unwrap()["id"], json!(1));
    let second = hear(&mut c).unwrap();
    assert_eq!((second["id"].clone(), second["isError"].clone(), text_of(&second)), (json!(2), json!(true), "cancelled".to_string()));
    r.no_more_calls();
    r.finish();
}

#[test]
fn a_stop_during_the_hello_still_says_bye() {
    let r = rig("stophello");
    r.a.set(true).unwrap();
    let info = discover(&r.rt).unwrap();
    let mut conn = connect(&info).unwrap();
    thread::sleep(Duration::from_millis(100));
    r.a.set(false).unwrap();
    assert_eq!(hear(&mut conn).unwrap(), json!({ "bye": "off" }));
    assert_eq!(hear(&mut conn), None);
    r.finish();
}

#[test]
fn the_next_client_is_served_while_the_last_connection_is_still_ending() {
    let r = rig("quickswap");
    r.a.set(true).unwrap();
    for _ in 0..20 {
        let c = r.serving();
        drop(c);
    }
    r.finish();
}

#[test]
fn a_replaced_program_is_found_at_its_path() {
    let dir = tempfile::tempdir().unwrap();
    let exe = dir.path().join("immage");
    std::fs::write(&exe, b"").unwrap();
    assert_eq!(undeleted(PathBuf::from(format!("{} (deleted)", exe.display()))), exe);
    assert_eq!(undeleted(exe.clone()), exe);
}
