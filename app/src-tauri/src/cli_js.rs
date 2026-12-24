// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The command line's script: the page's own preset and new-photo code
//! (`app/src/cli/main.ts`, bundled by `npm run build` and embedded through
//! build.rs), run in QuickJS against `immage process`'s private engine, so a
//! preset does to a photo what it does in the app.
//!
//! The script reaches nothing but what is given to it here (cli/host.ts): one
//! engine request at a time, the two files that engine writes its previews to,
//! and the app's settings, presets and export presets as read at the start. It cannot write a
//! setting. Its timers run on a clock of its own (cli/prelude.ts): when no
//! other job is left the next one runs at once.

use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::rc::{Rc, Weak};

use rquickjs::promise::PromiseState;
use rquickjs::{ArrayBuffer, CatchResultExt, Context, Ctx, Function, IntoJs, Object, Promise, Runtime};
use serde_json::{json, Value};

use crate::engine::Engine;
use crate::settings::Settings;

pub(crate) struct Script {
    _runtime: Runtime, // kept alive with the context
    context: Context,
    // given by attach(), once the engine runs. weak: the run owns the engine,
    // which stops before its private folder goes (cli_process.rs)
    engine: Rc<RefCell<Option<Weak<RefCell<Engine>>>>>,
    dir: Rc<RefCell<Option<PathBuf>>>,
    models: Rc<RefCell<Option<PathBuf>>>,
}

// the files the engine writes the frames the script asks for to, in its folder
const FILES: [(&str, &str); 2] = [("preview", "preview.rgba"), ("range", "range.bin")];

// its heap: the page's code with one photo's preview frames
const MEMORY: usize = 512 << 20;
// timers one call may run (drive)
const MAX_TIMERS: usize = 1_000_000;

impl Script {
    /// `runtime` is the app's folder, read once for its settings and presets.
    /// Until attach() gives it an engine, only what needs none works (presets
    /// list, find).
    pub(crate) fn new(runtime: &Path) -> Result<Script, String> {
        let source = source()?;
        let settings = serde_json::to_string(&Settings::read_only(runtime)?.all()).map_err(|e| e.to_string())?;
        let presets = match std::fs::read_to_string(runtime.join("presets.json")) {
            Ok(text) => text,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
            Err(e) => return Err(format!("presets: {e}")),
        };
        let export_presets = match std::fs::read_to_string(runtime.join("export-presets.json")) {
            Ok(text) => text,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
            Err(e) => return Err(format!("export presets: {e}")),
        };
        let engine: Rc<RefCell<Option<Weak<RefCell<Engine>>>>> = Rc::default();
        let dir: Rc<RefCell<Option<PathBuf>>> = Rc::default();
        let models: Rc<RefCell<Option<PathBuf>>> = Rc::default();
        let rt = Runtime::new().map_err(|e| e.to_string())?;
        rt.set_memory_limit(MEMORY);
        let context = Context::full(&rt).map_err(|e| e.to_string())?;
        context.with(|ctx| -> Result<(), String> {
            let g = ctx.globals();
            let fail = |e: rquickjs::Error| e.to_string();
            let to = engine.clone();
            g.set("__engine", Function::new(ctx.clone(), move |line: String| send(&to.borrow(), &line)).map_err(fail)?).map_err(fail)?;
            let at = dir.clone();
            g.set("__read", Function::new(ctx.clone(), move |name: String| -> rquickjs::Result<Bytes> {
                let missing = |what: String| rquickjs::Error::Io(std::io::Error::other(what));
                let file = FILES.iter().find(|(n, _)| *n == name).map(|(_, f)| *f).ok_or_else(|| missing(format!("no file called {name}")))?;
                let dir = at.borrow().clone().ok_or_else(|| missing("no engine is running".into()))?;
                Ok(Bytes(std::fs::read(dir.join(file))?))
            }).map_err(fail)?).map_err(fail)?;
            let of = models.clone();
            g.set("__model_installed", Function::new(ctx.clone(), move |id: String| {
                of.borrow().as_deref().is_some_and(|m| crate::ai_cmds::installed(m, &id))
            }).map_err(fail)?).map_err(fail)?;
            g.set("__settings", Function::new(ctx.clone(), move || settings.clone()).map_err(fail)?).map_err(fail)?;
            g.set("__presets", Function::new(ctx.clone(), move || presets.clone()).map_err(fail)?).map_err(fail)?;
            g.set("__exportPresets", Function::new(ctx.clone(), move || export_presets.clone()).map_err(fail)?).map_err(fail)?;
            ctx.eval::<(), _>(source).catch(&ctx).map_err(|e| format!("the command line's script: {e}"))
        })?;
        let script = Script { _runtime: rt, context, engine, dir, models };
        script.settle()?;
        Ok(script)
    }

    /// Where the engine's AI models are, for the script to ask which are there.
    pub(crate) fn models(&self, dir: &Path) {
        *self.models.borrow_mut() = Some(dir.to_path_buf());
    }

    /// The engine the script's requests go to, and its folder.
    pub(crate) fn attach(&self, engine: &Rc<RefCell<Engine>>, dir: &Path) -> Result<(), String> {
        *self.engine.borrow_mut() = Some(Rc::downgrade(engine));
        *self.dir.borrow_mut() = Some(dir.to_path_buf());
        self.context.with(|ctx| -> rquickjs::Result<()> {
            let shown = Object::new(ctx.clone())?;
            for (name, file) in FILES { shown.set(name, dir.join(file).to_string_lossy().into_owned())?; }
            ctx.globals().set("__files", shown)
        }).map_err(|e| e.to_string())
    }

    /// `immageCli[name](arg)`, as JSON text, once its promise settles.
    pub(crate) fn call(&self, name: &str, arg: &Value) -> Result<Value, String> {
        self.call_in("immageCli", name, arg)
    }

    /// The same for another global the bundle sets (`immageMcp`, cli/mcp.ts).
    pub(crate) fn call_in(&self, global: &str, name: &str, arg: &Value) -> Result<Value, String> {
        let arg = arg.to_string();
        self.context.with(|ctx| -> Result<(), String> {
            let api: Object = ctx.globals().get(global).catch(&ctx).map_err(|e| e.to_string())?;
            let f: Function = api.get(name).catch(&ctx).map_err(|e| e.to_string())?;
            let p: Promise = f.call((arg,)).catch(&ctx).map_err(|e| e.to_string())?;
            ctx.globals().set("__pending", p).map_err(|e| e.to_string())
        })?;
        // a call's timers end with it: one left behind (a debounce, a poll)
        // would otherwise run in the next photo's call, against this photo
        let result = self.drive(name);
        self.context.with(|ctx| -> Result<(), String> {
            let clear: Function = ctx.globals().get("__clearTimers").map_err(|e| e.to_string())?;
            clear.call::<_, ()>(()).catch(&ctx).map_err(|e| e.to_string())
        })?;
        result
    }

    fn drive(&self, name: &str) -> Result<Value, String> {
        // the virtual clock never waits, so a timer that rearms itself until
        // something happens would spin; no paste comes near this many
        for _ in 0..MAX_TIMERS {
            self.settle()?;
            let done = self.context.with(|ctx| -> Result<Option<Result<String, String>>, String> {
                let p: Promise = ctx.globals().get("__pending").map_err(|e| e.to_string())?;
                Ok(match p.state() {
                    PromiseState::Pending => None,
                    PromiseState::Resolved => Some(p.result::<String>().unwrap_or(Ok(String::new())).map_err(|e| e.to_string())),
                    PromiseState::Rejected => Some(Err(match p.result::<Value_>() {
                        Some(r) => r.catch(&ctx).err().map(|e| message(&e.to_string())).unwrap_or_else(|| "failed".into()),
                        None => "failed".into(),
                    })),
                })
            })?;
            match done {
                Some(Ok(text)) => return serde_json::from_str(&text).map_err(|e| format!("the command line's script: {e}")),
                Some(Err(e)) => return Err(e),
                None => {}
            }
            let more = self.context.with(|ctx| -> Result<bool, String> {
                let next: Function = ctx.globals().get("__nextTimer").map_err(|e| e.to_string())?;
                next.call(()).catch(&ctx).map_err(|e| e.to_string())
            })?;
            if !more {
                return Err(format!("the command line's script stopped in {name} with nothing left to wait for"));
            }
        }
        Err(format!("the command line's script did not finish {name}"))
    }

    // every job queued, as a browser runs them before its next timer
    fn settle(&self) -> Result<(), String> {
        self.context
            .with(|ctx| ctx.drain_jobs())
            .map_err(|e| format!("the command line's script: {e}"))
    }
}

type Value_<'js> = rquickjs::Value<'js>;

// a file's bytes, given to the script as an ArrayBuffer
struct Bytes(Vec<u8>);

impl<'js> IntoJs<'js> for Bytes {
    fn into_js(self, ctx: &Ctx<'js>) -> rquickjs::Result<rquickjs::Value<'js>> {
        ArrayBuffer::new(ctx.clone(), self.0)?.into_js(ctx)
    }
}

// "Error: message\n    at ..." as the message alone
fn message(caught: &str) -> String {
    let first = caught.lines().next().unwrap_or_default();
    first.strip_prefix("Error: ").unwrap_or(first).to_string()
}

// one request line, and its reply as the engine's own JSON line would be
fn send(engine: &Option<Weak<RefCell<Engine>>>, line: &str) -> String {
    let reply = serde_json::from_str::<Value>(line).map_err(|e| e.to_string()).and_then(|req| match engine.as_ref().and_then(Weak::upgrade) {
        Some(engine) => engine.borrow_mut().request(req),
        None => Err("no engine is running".into()),
    });
    match reply {
        Ok(mut r) => {
            if r.is_object() && r.get("ok").is_none() { r["ok"] = json!(true); }
            r.to_string()
        }
        Err(e) => json!({ "ok": false, "error": e }).to_string(),
    }
}

#[cfg(cli_script)]
fn source() -> Result<&'static str, String> {
    Ok(include_str!(env!("IMMAGE_CLI_SCRIPT")))
}

#[cfg(not(cli_script))]
fn source() -> Result<&'static str, String> {
    Err("this build of Immage has no presets on the command line (built without npm run build)".into())
}

#[cfg(test)]
mod tests {
    use super::message;

    #[test]
    fn a_rejection_reads_as_its_message() {
        assert_eq!(message("Error: no preset is called X\n    at edit (eval_script:1:2)"), "no preset is called X");
        assert_eq!(message("TypeError: x is undefined"), "TypeError: x is undefined");
    }
}
