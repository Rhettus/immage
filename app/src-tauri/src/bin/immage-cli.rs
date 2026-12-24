// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Windows: Immage's command line in a console. immage.exe is a windowed
//! program, which a console neither waits for nor shows the output of. This
//! one runs it, copies what it prints, and ends with its exit code. The output
//! goes through pipes: a program outside the console cannot be relied on to
//! write to it, and this one's own writes come out right in any code page.

use std::io::{Read, Write};
use std::process::{Command, Stdio};

// chunks as they come and flushed at once: an agent's protocol messages end
// in no newline that a line buffer would wait for
fn pass(from: &mut impl Read, to: &mut impl Write) {
    let mut buf = [0u8; 8192];
    while let Ok(n) = from.read(&mut buf) {
        if n == 0 || to.write_all(&buf[..n]).and_then(|()| to.flush()).is_err() { break; }
    }
}

fn main() {
    let mut args: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
    if args.is_empty() {
        args.push("--help".into());
    }
    // `mcp` is served on stdin and stdout; the rest read nothing
    let serving = args.first().is_some_and(|a| a.to_str() == Some("mcp"));
    let child = std::env::current_exe().and_then(|me| {
        Command::new(me.with_file_name(format!("immage{}", std::env::consts::EXE_SUFFIX)))
            // an argument that is not a command would open the app's window
            .env("IMMAGE_CLI", "1")
            .args(args)
            .stdin(if serving { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
    });
    let status = child.and_then(|mut child| {
        let (mut out, mut err) = (child.stdout.take().unwrap(), child.stderr.take().unwrap());
        let errors = std::thread::spawn(move || pass(&mut err, &mut std::io::stderr()));
        // dropped when this program's own input ends, which the server reads as its end
        if let Some(mut to_child) = child.stdin.take() {
            std::thread::spawn(move || pass(&mut std::io::stdin(), &mut to_child));
        }
        pass(&mut out, &mut std::io::stdout());
        // a closed console must not leave the app writing to a full pipe
        drop(out);
        let status = child.wait();
        let _ = errors.join();
        status
    });
    match status {
        Ok(status) => std::process::exit(status.code().unwrap_or(1)),
        Err(e) => {
            eprintln!("immage-cli: cannot run immage: {e}");
            std::process::exit(1);
        }
    }
}
