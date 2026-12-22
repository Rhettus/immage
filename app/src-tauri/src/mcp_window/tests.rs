// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The router against a fake window built with assistant_link's server side,
//! and a fake private copy that records what it was asked.

use super::*;
use crate::assistant_link::{read_hello, Conn, Listener, Owner, Stopper, WRITE_BYE, WRITE_REPLY};
use crate::mcp::handle;
use std::cell::RefCell;
use std::collections::VecDeque;
use std::path::Path;
use std::rc::Rc;
use std::sync::mpsc::channel;
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

type Log = Arc<Mutex<Vec<String>>>;

fn runtime(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("immage-mw-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

// ----------------------------------------------------------------- the private copy

#[derive(Default)]
struct Seen {
    calls: Vec<String>,
    app_open: Option<bool>,
}

struct FakeHeadless {
    seen: Arc<Mutex<Seen>>,
    photo: bool,
}

impl Headless for FakeHeadless {
    fn call(&mut self, name: &str, _args: &Value) -> Option<Result<Vec<Value>, String>> {
        let mut seen = self.seen.lock().unwrap();
        if seen.calls.is_empty() {
            seen.calls.push("start".into());
        }
        seen.calls.push(name.to_string());
        match name {
            "open_photo" => self.photo = true,
            "close_photo" => self.photo = false,
            _ => {}
        }
        Some(Ok(vec![tool_text(format!("headless {name}"))]))
    }

    fn has_photo(&self) -> bool {
        self.photo
    }

    fn gone(&self) -> bool {
        false
    }

    fn app_open(&mut self, open: bool) {
        self.seen.lock().unwrap().app_open = Some(open);
    }
}

// ----------------------------------------------------------------- the fake window

struct Call {
    tool: String,
    args: Value,
}

enum Act {
    Reply(Vec<Value>),
    Error(String),
    /// Answers nothing until the client's cancel, then says "cancelled".
    WaitCancel,
    /// As `WaitCancel`, but the reply to the cancel comes after a pause.
    WaitCancelSlow,
    /// The call's error reply, then `bye`, then the end, as a stop does.
    ErrorThenBye(&'static str, &'static str),
    /// The reply, then `bye` and the end, with nothing running.
    ReplyThenBye(Vec<Value>, &'static str),
    /// The end of the connection with no word.
    Close,
}

type Handler = Box<dyn FnMut(&Call) -> Act + Send>;

enum Plan {
    Refuse(Reason),
    Serve(Handler),
}

struct Fake {
    log: Log,
    stopper: Stopper,
    thread: Option<JoinHandle<()>>,
}

impl Fake {
    /// Serves connection after connection by `plans`; one more than given is refused `starting`.
    fn start(rt: &Path, plans: Vec<Plan>) -> Fake {
        let owner = Owner::take(rt).unwrap();
        let mut listener = Listener::bind(&owner, rt, "0.53.0").unwrap();
        let log: Log = Arc::default();
        let plans = Arc::new(Mutex::new(plans.into_iter().collect::<VecDeque<_>>()));
        let stopper = listener.stopper();
        let l = log.clone();
        let thread = std::thread::spawn(move || {
            while let Ok(Some(conn)) = listener.accept() {
                let plan = plans.lock().unwrap().pop_front().unwrap_or(Plan::Refuse(Reason::Starting));
                serve(conn, plan, listener.token().to_string(), &l, &owner);
            }
        });
        Fake { log, stopper, thread: Some(thread) }
    }

    fn log(&self) -> Vec<String> {
        self.log.lock().unwrap().clone()
    }

    // until the log holds a line that starts like `prefix`
    fn wait_for(&self, prefix: &str) {
        for _ in 0..500 {
            if self.log().iter().any(|l| l.starts_with(prefix)) {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("the window never logged {prefix}: {:?}", self.log());
    }
}

impl Drop for Fake {
    fn drop(&mut self) {
        // not joined: the thread may be serving a connection whose client (the router
        // under test) is dropped after the window; it ends when that closes
        self.stopper.stop();
        self.thread.take();
    }
}

fn serve(mut conn: Conn, plan: Plan, token: String, log: &Log, owner: &Owner) {
    let push = |s: String| log.lock().unwrap().push(s);
    let hello = match read_hello(&mut conn.reader, &token) {
        Ok(h) => h,
        Err(e) => {
            if let Some(r) = e.reason() {
                let _ = conn.writer.write_line(&HelloReply::Refused(r).line(), WRITE_BYE);
            }
            push(format!("hello-refused:{:?}", e.reason()));
            conn.closer.close();
            return;
        }
    };
    push(format!("hello:{}", hello.client_name));
    let mut handler = match plan {
        Plan::Refuse(r) => {
            let _ = conn.writer.write_line(&HelloReply::Refused(r).line(), WRITE_BYE);
            conn.closer.close();
            return;
        }
        Plan::Serve(h) => h,
    };
    let _ = conn.writer.write_line(&HelloReply::Ok { immage: "0.53.0".into() }.line(), WRITE_BYE);
    let reply = |conn: &mut Conn, id: u64, content: Vec<Value>, err: bool| {
        let _ = conn.writer.write_line(&json!({ "id": id, "content": content, "isError": err }).to_string(), WRITE_REPLY);
    };
    while let Ok(Some(line)) = conn.reader.read_line(None) {
        let v: Value = serde_json::from_str(&line).unwrap();
        if let Some(c) = v.get("cancel") {
            push(format!("cancel:{c}"));
            continue;
        }
        let id = v["id"].as_u64().unwrap();
        let call = Call { tool: v["tool"].as_str().unwrap().to_string(), args: v["args"].clone() };
        push(format!("call:{}", call.tool));
        let act = handler(&call);
        let slow = matches!(act, Act::WaitCancelSlow);
        match act {
            Act::Reply(c) => reply(&mut conn, id, c, false),
            Act::Error(e) => reply(&mut conn, id, vec![tool_text(e)], true),
            Act::WaitCancel | Act::WaitCancelSlow => {
                while let Ok(Some(l)) = conn.reader.read_line(None) {
                    let v: Value = serde_json::from_str(&l).unwrap();
                    if v.get("cancel").and_then(Value::as_u64) == Some(id) {
                        push(format!("cancel:{id}"));
                        if slow {
                            std::thread::sleep(Duration::from_millis(400));
                        }
                        reply(&mut conn, id, vec![tool_text("cancelled")], true);
                        break;
                    }
                }
            }
            Act::ErrorThenBye(word, text) => {
                owner.remove_discovery();
                reply(&mut conn, id, vec![tool_text(text)], true);
                let _ = conn.writer.write_line(&json!({ "bye": word }).to_string(), WRITE_BYE);
                conn.closer.close();
                return;
            }
            Act::ReplyThenBye(c, word) => {
                owner.remove_discovery();
                reply(&mut conn, id, c, false);
                let _ = conn.writer.write_line(&json!({ "bye": word }).to_string(), WRITE_BYE);
                conn.closer.close();
                return;
            }
            Act::Close => {
                owner.remove_discovery();
                conn.closer.close();
                return;
            }
        }
    }
    conn.closer.close();
}

fn say(s: &str) -> Vec<Value> {
    vec![tool_text(s)]
}

fn serving(f: impl FnMut(&Call) -> Act + Send + 'static) -> Plan {
    Plan::Serve(Box::new(f))
}

/// A window that answers every call with its tool's name.
fn echo() -> Plan {
    serving(|c| Act::Reply(say(&format!("window {}", c.tool))))
}

// ----------------------------------------------------------------- the router

#[derive(Clone)]
struct Sink(Rc<RefCell<Vec<u8>>>);

impl Write for Sink {
    fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
        self.0.borrow_mut().extend_from_slice(b);
        Ok(b.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

struct Rig {
    r: Router<FakeHeadless>,
    tx: Sender<Event>,
    out: Sink,
    seen: Arc<Mutex<Seen>>,
    rt: PathBuf,
}

fn fast() -> Timing {
    Timing { starting: Duration::from_millis(600), retry: Duration::from_millis(50), missing: Duration::ZERO, cancel: Duration::from_secs(5), ..Timing::default() }
}

fn rig(name: &str, timing: Timing) -> Rig {
    let rt = runtime(name);
    let (tx, rx) = channel();
    let seen: Arc<Mutex<Seen>> = Arc::default();
    let out = Sink(Rc::default());
    let mut r = Router::new(FakeHeadless { seen: seen.clone(), photo: false }, rt.clone(), Box::new(out.clone()), tx.clone(), rx, timing);
    handle(&json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize", "params": { "clientInfo": { "name": "test-agent", "version": "7" } } }).to_string(), &mut r);
    Rig { r, tx, out, seen, rt }
}

impl Rig {
    fn call(&mut self, name: &str, args: Value) -> Option<Value> {
        let msg = json!({ "jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": { "name": name, "arguments": args } });
        handle(&msg.to_string(), &mut self.r).body.map(|b| b["result"].clone())
    }

    fn ok(&mut self, name: &str, args: Value) -> Vec<String> {
        let r = self.call(name, args).expect("answered");
        assert_eq!(r["isError"], json!(false), "{r}");
        texts(&r)
    }

    fn err(&mut self, name: &str, args: Value) -> String {
        let r = self.call(name, args).expect("answered");
        assert_eq!(r["isError"], json!(true), "{r}");
        texts(&r).join("\n")
    }

    fn headless_calls(&self) -> Vec<String> {
        self.seen.lock().unwrap().calls.clone()
    }

    // sent from another thread once the window has logged `line`
    fn send_when(&self, f: &Fake, line: &'static str, events: Vec<Event>) -> JoinHandle<()> {
        let (tx, log) = (self.tx.clone(), f.log.clone());
        std::thread::spawn(move || {
            let mut waited = 0;
            while !log.lock().unwrap().iter().any(|l| l == line) {
                waited += 1;
                if waited > 500 {
                    // ends the call under test, then fails the test at its join
                    tx.send(Event::StdinEnd).unwrap();
                    panic!("the window never logged {line}");
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            for e in events {
                tx.send(e).unwrap();
                std::thread::sleep(Duration::from_millis(30));
            }
        })
    }

    // until an idle `bye` or end has been handled
    fn until_unlinked(&mut self) {
        for _ in 0..500 {
            self.r.pump_ready();
            if self.r.link.is_none() {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("the link never ended");
    }

    fn output(&self) -> String {
        String::from_utf8_lossy(&self.out.0.borrow()).into_owned()
    }
}

impl Drop for Rig {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.rt);
    }
}

fn texts(result: &Value) -> Vec<String> {
    result["content"].as_array().unwrap().iter().filter_map(|c| c["text"].as_str().map(str::to_string)).collect()
}

fn cancel_event() -> Event {
    Event::Stdin(json!({ "jsonrpc": "2.0", "method": "notifications/cancelled", "params": { "requestId": 5 } }).to_string(), false)
}

#[test]
fn no_window_json_goes_headless_and_says_nothing() {
    let mut g = rig("none", fast());
    assert_eq!(g.ok("photo_info", json!({})), ["headless photo_info"]);
    assert_eq!(g.headless_calls(), ["start", "photo_info"]);
    // the app is not open: nothing to tell, and the copy was told so, to size itself
    assert_eq!(g.seen.lock().unwrap().app_open, Some(false));
}

#[test]
fn a_window_call_is_forwarded_and_never_starts_the_private_engine() {
    let mut g = rig("fwd", fast());
    let f = Fake::start(&g.rt, vec![serving(|c| if c.tool == "set_adjustments" { Act::Reply(say(&c.args.to_string())) } else { Act::Reply(say("x")) })]);
    let t = g.ok("set_adjustments", json!({ "values": { "exposure": 0.5 } }));
    assert_eq!(t, ["Now editing the photo open in the Immage window.", r#"{"values":{"exposure":0.5}}"#]);
    // the note is told once; the mode is the same on the next call
    assert_eq!(g.ok("list_presets", json!({})), ["x"]);
    assert!(g.headless_calls().is_empty());
    assert_eq!(f.log(), ["hello:test-agent", "call:set_adjustments", "call:list_presets"]);
}

#[test]
fn a_window_error_reply_is_a_tool_error_and_the_mode_stays() {
    let mut g = rig("err", fast());
    let _f = Fake::start(&g.rt, vec![serving(|c| if c.tool == "auto" { Act::Error("Immage's window reloaded during this call".into()) } else { Act::Reply(say("ok")) })]);
    let e = g.err("auto", json!({ "tool": "tone" }));
    assert!(e.ends_with("Immage's window reloaded during this call"), "{e}");
    assert_eq!(g.ok("get_adjustments", json!({})), ["ok"]);
}

#[test]
fn the_switch_off_with_immage_open_says_where_to_turn_it_on_once() {
    let mut g = rig("off", fast());
    // the app holds the data folder
    let _app = crate::instance_lock::shared(&g.rt).unwrap();
    let t = g.ok("list_presets", json!({}));
    assert_eq!(t.len(), 2);
    assert!(t[0].contains("Preferences > General > AI assistant") && t[0].contains("private copy"), "{t:?}");
    assert_eq!(t[1], "headless list_presets");
    assert_eq!(g.seen.lock().unwrap().app_open, Some(true));
    // not told again
    assert_eq!(g.ok("list_presets", json!({})), ["headless list_presets"]);
}

#[test]
fn starting_then_ok_within_ten_seconds() {
    let mut g = rig("starting", Timing { retry: Duration::from_millis(100), missing: Duration::ZERO, ..Timing::default() });
    let f = Fake::start(&g.rt, vec![Plan::Refuse(Reason::Starting), Plan::Refuse(Reason::Starting), echo()]);
    let t = g.ok("get_adjustments", json!({}));
    assert_eq!(t, ["Now editing the photo open in the Immage window.", "window get_adjustments"]);
    assert!(g.headless_calls().is_empty());
    assert_eq!(f.log().iter().filter(|l| l.starts_with("hello:")).count(), 3);
}

#[test]
fn starting_for_too_long_is_an_error_not_headless() {
    // the budget is shortened from ten seconds; the rule is the same
    let mut g = rig("late", fast());
    let _f = Fake::start(&g.rt, vec![]);
    let e = g.err("get_adjustments", json!({}));
    assert!(e.contains("Immage is starting; try again in a moment"), "{e}");
    assert!(g.headless_calls().is_empty());
    assert_eq!(Timing::default().starting, Duration::from_secs(10));
}

#[test]
fn a_cancel_or_the_end_of_stdin_ends_the_starting_retry_at_once() {
    let mut g = rig("startcancel", Timing { retry: Duration::from_millis(100), missing: Duration::ZERO, ..Timing::default() });
    let _f = Fake::start(&g.rt, vec![]);
    let tx = g.tx.clone();
    let t = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(300));
        tx.send(cancel_event()).unwrap();
    });
    let began = Instant::now();
    assert!(g.call("get_adjustments", json!({})).is_none(), "a cancelled call is not answered");
    assert!(began.elapsed() < Duration::from_secs(5));
    t.join().unwrap();
    // the end of the input
    let tx = g.tx.clone();
    let t = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(300));
        tx.send(Event::StdinEnd).unwrap();
    });
    let began = Instant::now();
    g.call("get_adjustments", json!({}));
    assert!(began.elapsed() < Duration::from_secs(5));
    t.join().unwrap();
    assert!(g.r.next_message().is_none());
    assert!(g.headless_calls().is_empty());
}

#[test]
fn another_assistant_means_headless_with_a_note() {
    let mut g = rig("busy", fast());
    let _f = Fake::start(&g.rt, vec![Plan::Refuse(Reason::Busy)]);
    let t = g.ok("list_presets", json!({}));
    assert!(t[0].starts_with("Another assistant is controlling the Immage window"), "{t:?}");
    assert_eq!(t[1], "headless list_presets");
}

#[test]
fn a_wrong_token_or_protocol_is_headless_with_its_own_note() {
    let mut g = rig("token", fast());
    let f = Fake::start(&g.rt, vec![]);
    // window.json with a token the window does not know
    let path = g.rt.join("assistant/window.json");
    let good: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    let mut wrong = good.clone();
    wrong["token"] = json!("0".repeat(64));
    std::fs::write(&path, wrong.to_string()).unwrap();
    let t = g.ok("list_presets", json!({}));
    assert!(t[0].starts_with("Cannot connect to Immage's window"), "{t:?}");
    // the window logs after it has written its answer
    f.wait_for("hello-refused:Some(Token)");
    // another protocol number is not tried at all
    let mut other = good;
    other["protocol"] = json!(99);
    std::fs::write(&path, other.to_string()).unwrap();
    let t = g.ok("list_presets", json!({}));
    assert!(t[0].contains("different version"), "{t:?}");
}

#[test]
fn a_cancel_is_forwarded_and_the_call_is_not_answered() {
    let mut g = rig("cancel", fast());
    let f = Fake::start(&g.rt, vec![serving(|c| if c.tool == "auto" { Act::WaitCancel } else { Act::Reply(say("next")) })]);
    let t = g.send_when(&f, "call:auto", vec![cancel_event()]);
    assert!(g.call("auto", json!({ "tool": "tone" })).is_none());
    t.join().unwrap();
    assert!(f.log().contains(&"cancel:1".to_string()), "{:?}", f.log());
    // the link stands: the window's "cancelled" reply was taken, and the next call is its own
    // the note that belonged to the unanswered call comes with the next reply
    assert_eq!(g.ok("get_adjustments", json!({})), ["Now editing the photo open in the Immage window.", "next"]);
}

#[test]
fn messages_during_a_cancelled_call_are_still_taken() {
    let mut g = rig("aftercancel", fast());
    let f = Fake::start(&g.rt, vec![serving(|_| Act::WaitCancelSlow)]);
    let t = g.send_when(&f, "call:auto", vec![
        cancel_event(),
        Event::Stdin(json!({ "jsonrpc": "2.0", "id": 9, "method": "ping" }).to_string(), false),
        Event::Stdin(json!({ "jsonrpc": "2.0", "id": 10, "method": "tools/list" }).to_string(), false),
    ]);
    assert!(g.call("auto", json!({ "tool": "tone" })).is_none());
    t.join().unwrap();
    // the ping was answered while the window was still answering the cancel
    assert!(g.output().contains(r#""id":9"#), "{}", g.output());
    let (text, _) = g.r.next_message().unwrap();
    assert!(text.contains("tools/list"));
}

#[test]
fn a_ping_during_a_call_is_answered_at_once_and_other_requests_wait() {
    let mut g = rig("ping", fast());
    let f = Fake::start(&g.rt, vec![serving(|_| Act::WaitCancel)]);
    let t = g.send_when(&f, "call:auto", vec![
        Event::Stdin(json!({ "jsonrpc": "2.0", "id": 9, "method": "ping" }).to_string(), false),
        Event::Stdin(json!({ "jsonrpc": "2.0", "id": 10, "method": "tools/list" }).to_string(), false),
        cancel_event(),
    ]);
    assert!(g.call("auto", json!({ "tool": "tone" })).is_none());
    t.join().unwrap();
    assert!(g.output().contains(r#""id":9"#), "{}", g.output());
    // the list request waits its turn, in order
    let (text, _) = g.r.next_message().unwrap();
    assert!(text.contains("tools/list"));
}

#[test]
fn the_end_of_stdin_during_a_window_call_cancels_it_and_ends_the_server() {
    let mut g = rig("eof", fast());
    let f = Fake::start(&g.rt, vec![serving(|_| Act::WaitCancel)]);
    let t = g.send_when(&f, "call:auto", vec![Event::StdinEnd]);
    let began = Instant::now();
    assert!(g.call("auto", json!({ "tool": "tone" })).is_none(), "nothing is written to a closed input's client");
    t.join().unwrap();
    assert!(began.elapsed() < Duration::from_secs(5));
    assert!(g.r.next_message().is_none());
    f.wait_for("cancel:");
    assert!(g.r.link.is_none(), "the socket is closed");
}

#[test]
fn bye_off_during_a_call_is_an_error_and_the_next_call_works_privately() {
    let mut g = rig("byeoff", fast());
    let _f = Fake::start(&g.rt, vec![serving(|_| Act::ErrorThenBye("off", "the user turned assistant control off; what it applied before that is saved as usual"))]);
    let e = g.err("set_adjustments", json!({ "values": { "exposure": 1 } }));
    assert!(e.contains("the user turned assistant control off"), "{e}");
    g.until_unlinked();
    let t = g.ok("list_presets", json!({}));
    // the bye that followed the error is told, with the mode the call now has
    assert_eq!(t[0], format!("The user turned assistant control off in Immage. {PRIVATE_COPY}"));
    assert_eq!(t[1], "headless list_presets");
}

#[test]
fn bye_quit_and_a_plain_end_say_immage_was_closed() {
    let mut g = rig("byequit", fast());
    let f = Fake::start(&g.rt, vec![serving(|_| Act::ErrorThenBye("quit", "Immage is closing; what it applied before that is saved as usual"))]);
    let e = g.err("auto", json!({ "tool": "tone" }));
    assert!(e.contains("Immage is closing"), "{e}");
    drop(f);
    let mut g = rig("closed", fast());
    let _f = Fake::start(&g.rt, vec![serving(|_| Act::Close)]);
    let e = g.err("auto", json!({ "tool": "tone" }));
    assert!(e.contains("Immage was closed"), "{e}");
    assert_eq!(g.ok("list_presets", json!({})), ["Working on a private copy: call open_photo.", "headless list_presets"]);
}

#[test]
fn a_bye_between_calls_is_told_with_the_next_call() {
    for (word, said) in [("off", "The user turned assistant control off in Immage."), ("quit", "Immage was closed.")] {
        let mut g = rig(&format!("idle{word}"), fast());
        let _f = Fake::start(&g.rt, vec![serving(move |_| Act::ReplyThenBye(say("done"), word))]);
        assert_eq!(g.ok("get_adjustments", json!({})), ["Now editing the photo open in the Immage window.", "done"]);
        g.until_unlinked();
        let t = g.ok("list_presets", json!({}));
        assert_eq!(t, [format!("{said} {PRIVATE_COPY}"), "headless list_presets".to_string()]);
    }
}

#[test]
fn the_window_chooses_the_photo_and_edits_are_not_closed_or_exported() {
    let mut g = rig("refuse", fast());
    let photo = g.rt.join("mine.orf");
    let other = g.rt.join("other.orf");
    std::fs::write(&photo, "x").unwrap();
    std::fs::write(&other, "x").unwrap();
    let shown = photo.canonicalize().unwrap();
    let f = Fake::start(&g.rt, vec![serving(move |c| match c.tool.as_str() {
        "photo_info" => Act::Reply(say(&json!({ "open": true, "path": shown }).to_string())),
        _ => Act::Reply(say("forwarded")),
    })]);
    // another photo: refused, after the window is asked which photo it shows
    let e = g.err("open_photo", json!({ "path": other }));
    assert!(e.contains("In the window the user chooses the photo; ask them to open it in Immage."), "{e}");
    // the window's photo is photo_info, with the mode
    // the earlier refusal carried the note about the mode
    let t = g.ok("open_photo", json!({ "path": photo }));
    let info: Value = serde_json::from_str(&t[0]).unwrap();
    assert_eq!((info["mode"].clone(), info["open"].clone()), (json!("window"), json!(true)));
    assert!(g.err("open_photo", json!({ "path": "relative.orf" })).contains("full path"));
    assert!(g.err("open_photo", json!({ "path": g.rt.join("missing.orf") })).contains("cannot read"));
    for tool in ["close_photo", "reset_edits"] {
        assert!(g.err(tool, json!({})).contains("every change is in the window's History"));
    }
    assert!(g.err("export", json!({ "out": g.rt.join("a.jpg") })).contains("Ask the user to export from the window."));
    // none of those but the two path checks reached the window, and none started the private copy
    assert!(f.log().iter().all(|l| l == "hello:test-agent" || l == "call:photo_info"), "{:?}", f.log());
    assert!(g.headless_calls().is_empty());
}

#[test]
fn photo_info_in_the_window_says_so() {
    let mut g = rig("info", fast());
    let _f = Fake::start(&g.rt, vec![serving(|_| Act::Reply(say(r#"{"open":true,"path":"/x/a.orf"}"#)))]);
    let t = g.ok("photo_info", json!({}));
    let info: Value = serde_json::from_str(&t[1]).unwrap();
    assert_eq!(info["mode"], json!("window"));
}

#[test]
fn save_edits_in_the_window_is_automatic() {
    let mut g = rig("save", fast());
    let f = Fake::start(&g.rt, vec![serving(|_| Act::Reply(say("whatever the page said")))]);
    let t = g.ok("save_edits", json!({}));
    assert_eq!(serde_json::from_str::<Value>(&t[1]).unwrap(), json!({ "saved": "automatic" }));
    assert!(f.log().contains(&"call:save_edits".to_string()));
}

#[test]
fn a_render_above_2048_is_refused_and_2048_is_not() {
    let mut g = rig("size", fast());
    let f = Fake::start(&g.rt, vec![echo()]);
    for tool in ["render", "image_stats"] {
        let e = g.err(tool, json!({ "size": 2049 }));
        assert!(e.contains("in the window, size is a whole number from 16 to 2048"), "{e}");
    }
    assert_eq!(g.ok("render", json!({ "size": 2048 }))[0], "window render");
    assert_eq!(g.ok("image_stats", json!({}))[0], "window image_stats");
    let calls: Vec<_> = f.log().into_iter().filter(|l| l.starts_with("call:")).collect();
    assert_eq!(calls, ["call:render", "call:image_stats"]);
}

#[test]
fn a_huge_reply_line_is_read_whole() {
    let mut g = rig("huge", fast());
    let _f = Fake::start(&g.rt, vec![serving(|_| Act::Reply(say(&"a".repeat(20 << 20))))]);
    let t = g.ok("get_adjustments", json!({}));
    assert_eq!(t[1].len(), 20 << 20);
}

#[test]
fn a_headless_photo_stays_headless_until_it_is_closed() {
    let mut g = rig("sticky", fast());
    assert_eq!(g.ok("open_photo", json!({ "path": "/x/a.orf" })), ["headless open_photo"]);
    // a window comes up: offered once, not used
    let f = Fake::start(&g.rt, vec![echo()]);
    let t = g.ok("get_adjustments", json!({}));
    assert_eq!(t.len(), 2);
    assert!(t[0].contains("Call close_photo to edit there instead."), "{t:?}");
    assert_eq!(t[1], "headless get_adjustments");
    assert_eq!(g.ok("get_adjustments", json!({})), ["headless get_adjustments"]);
    // the window was never connected to
    assert!(f.log().is_empty(), "{:?}", f.log());
    // closing the photo ends the stickiness, and the next call is in the window, with a note
    assert_eq!(g.ok("close_photo", json!({})), ["headless close_photo"]);
    assert_eq!(g.ok("get_adjustments", json!({})), ["Now editing the photo open in the Immage window.", "window get_adjustments"]);
}

#[test]
fn the_tool_list_is_the_same_in_both_modes() {
    let mut g = rig("list", fast());
    let list = |g: &mut Rig| handle(&json!({ "id": 1, "method": "tools/list" }).to_string(), &mut g.r).body.unwrap();
    let before = list(&mut g);
    let _f = Fake::start(&g.rt, vec![echo()]);
    g.ok("get_adjustments", json!({}));
    assert_eq!(before, list(&mut g));
    // the render tools say what the window allows
    let render = before["result"]["tools"].as_array().unwrap().iter().find(|t| t["name"] == "render").unwrap().clone();
    assert!(render["description"].as_str().unwrap().contains("at most 2048"));
}

#[test]
fn initialize_explains_the_two_modes() {
    let mut g = rig("init", fast());
    let r = handle(&json!({ "id": 1, "method": "initialize", "params": {} }).to_string(), &mut g.r).body.unwrap();
    let text = r["result"]["instructions"].as_str().unwrap();
    assert!(text.contains("Window mode") && text.contains("Headless mode") && text.contains("mode: window or headless"));
    assert_eq!(r["result"]["capabilities"]["tools"]["listChanged"], json!(false));
}

// the main loop as `run` has it, over what is already queued
fn drain(g: &mut Rig) {
    while let Some((text, framed)) = g.r.next_message() {
        let reply = handle(&text, &mut g.r);
        if let Some(body) = reply.body {
            g.r.write(&body, framed).unwrap();
        }
        if reply.stop {
            break;
        }
    }
}

fn call_line(id: i64, tool: &str) -> Event {
    Event::Stdin(json!({ "jsonrpc": "2.0", "id": id, "method": "tools/call", "params": { "name": tool, "arguments": {} } }).to_string(), false)
}

#[test]
fn requests_queued_before_the_end_of_stdin_are_all_answered() {
    // headless
    let mut g = rig("queued-h", fast());
    for id in 1..=3 {
        g.tx.send(call_line(id, "list_presets")).unwrap();
    }
    g.tx.send(Event::StdinEnd).unwrap();
    drain(&mut g);
    assert_eq!(g.output().matches("headless list_presets").count(), 3, "{}", g.output());
    // window: the first request is read, the rest and the end are already queued
    let mut g = rig("queued-w", fast());
    let _f = Fake::start(&g.rt, vec![echo()]);
    for id in 1..=3 {
        g.tx.send(call_line(id, "list_presets")).unwrap();
    }
    g.tx.send(Event::StdinEnd).unwrap();
    drain(&mut g);
    assert_eq!(g.output().matches("window list_presets").count(), 3, "{}", g.output());
    assert!(g.headless_calls().is_empty());
}

#[test]
fn a_note_for_a_call_that_was_not_answered_is_kept() {
    let mut g = rig("keepnote", fast());
    let f = Fake::start(&g.rt, vec![serving(|c| if c.tool == "auto" { Act::WaitCancel } else { Act::Reply(say("x")) })]);
    let t = g.send_when(&f, "call:auto", vec![Event::StdinEnd]);
    assert!(g.call("auto", json!({ "tool": "tone" })).is_none());
    t.join().unwrap();
    assert_eq!(g.r.notes, [NOW_WINDOW]);
}

#[test]
fn turn_off_with_immage_open_gives_one_note_not_two() {
    let mut g = rig("onenote", fast());
    let _f = Fake::start(&g.rt, vec![serving(|_| Act::ReplyThenBye(say("done"), "off"))]);
    g.ok("get_adjustments", json!({}));
    g.until_unlinked();
    // the app is still open, with the switch now off
    let _app = crate::instance_lock::shared(&g.rt).unwrap();
    let t = g.ok("list_presets", json!({}));
    assert_eq!(t, [format!("The user turned assistant control off in Immage. {PRIVATE_COPY}"), "headless list_presets".to_string()]);
    assert_eq!(g.ok("list_presets", json!({})), ["headless list_presets"]);
}

#[test]
fn an_offer_that_led_nowhere_is_answered_with_the_private_copy() {
    let mut g = rig("offer", fast());
    g.ok("open_photo", json!({ "path": "/x/a.orf" }));
    let f = Fake::start(&g.rt, vec![]);
    let t = g.ok("get_adjustments", json!({}));
    assert!(t[0].contains("Call close_photo to edit there instead."), "{t:?}");
    // the window goes away; the photo is closed
    drop(f);
    for _ in 0..500 {
        if !g.rt.join("assistant/window.json").exists() {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    g.ok("close_photo", json!({}));
    assert_eq!(g.ok("list_presets", json!({})), [PRIVATE_COPY, "headless list_presets"]);
}
