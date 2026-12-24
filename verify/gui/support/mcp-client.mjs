// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// A minimal MCP client over the stdio of one `immage mcp` child, for the cases
// that check the assistant editing the open window (specs/assistant-window.mjs).
// It speaks newline-delimited JSON-RPC (one of the two framings the server
// accepts) and reads nothing but the server's stdout. The child is started by
// the runner (run.mjs `t.spawnMcp`) with the test app's own isolated XDG
// folders, so the only window it can find is the test app's window.json.
// This is not UI automation: it is the assistant's side of the link, the way a
// user's AI client would drive it.

// The result of a tool call, as the cases read it:
//   isError, content   what the server sent
//   texts              the text items in order (a note about the mode comes first)
//   notes              the text items before the last one
//   text               the last text item (a tool's own reply)
//   json               `text` parsed, or null when it is not JSON
//   image              the image item (render), or null
export function shapeResult(result) {
  const content = Array.isArray(result?.content) ? result.content : [];
  const texts = content.filter(c => c?.type === 'text' && typeof c.text === 'string').map(c => c.text);
  const text = texts.at(-1) ?? '';
  let json = null;
  try { const v = JSON.parse(text); if (v && typeof v === 'object') json = v; } catch { /* plain text */ }
  return { isError: !!result?.isError, content, texts, notes: texts.slice(0, -1), text, json,
    image: content.find(c => c?.type === 'image') ?? null };
}

export class McpClient {
  // child: a spawned process with piped stdin and stdout (and stderr)
  constructor(child, { name = 'immage-gui-test', version = '0', now = () => Date.now() } = {}) {
    this.child = child;
    this.client = { name, version };
    this.now = now;
    this.nextId = 0;
    this.pending = new Map();
    this.stderr = '';
    this.exited = null;
    this.buffer = '';
    child.stdout.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout.on('data', chunk => this.#data(chunk));
    child.stderr?.on('data', chunk => { this.stderr = (this.stderr + chunk).slice(-20000); });
    const ended = (code, signal) => {
      this.exited ??= { code, signal };
      for (const [, p] of this.pending) p.reject(Error(`immage mcp ended (${code ?? signal}) with a request pending: ${this.stderr.trim()}`));
      this.pending.clear();
    };
    child.once('exit', ended);
    child.once('error', error => ended(error.message, null));
  }

  #data(chunk) {
    this.buffer += chunk;
    for (let at = this.buffer.indexOf('\n'); at >= 0; at = this.buffer.indexOf('\n')) {
      const line = this.buffer.slice(0, at).trim();
      this.buffer = this.buffer.slice(at + 1);
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); } catch { this.stray = (this.stray ?? 0) + 1; continue; }
      const p = this.pending.get(message.id);
      if (!p) continue;
      this.pending.delete(message.id);
      p.resolve(message);
    }
  }

  send(message) {
    if (this.exited) throw Error(`immage mcp has ended (${this.exited.code ?? this.exited.signal})`);
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  }

  // a request; the promise carries the whole JSON-RPC reply (result or error)
  request(method, params) {
    const id = ++this.nextId;
    const reply = new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
    this.send({ id, method, ...(params === undefined ? {} : { params }) });
    return { id, reply };
  }

  async initialize() {
    const { reply } = this.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: this.client });
    const r = await reply;
    if (!r.result) throw Error(`initialize failed: ${JSON.stringify(r)}`);
    this.send({ method: 'notifications/initialized' });
    return r.result;
  }

  // a tool call started now. `done` resolves with the shaped result and the
  // time it took; `cancel()` sends MCP's cancellation for this request
  start(name, args = {}) {
    const began = this.now();
    const { id, reply } = this.request('tools/call', { name, arguments: args });
    const done = reply.then(r => {
      if (!r.result) throw Error(`${name}: ${JSON.stringify(r.error ?? r)}`);
      return { ...shapeResult(r.result), ms: this.now() - began };
    });
    // a call that nobody awaits (its case ended) must not end the run
    done.catch(() => {});
    return { id, done, cancel: () => this.send({ method: 'notifications/cancelled', params: { requestId: id } }) };
  }

  call(name, args = {}) { return this.start(name, args).done; }

  // closes the input as an assistant that quits would; the child ends by itself
  async close(timeout = 10000) {
    if (this.exited) return this.exited;
    try { this.child.stdin.end(); } catch { /* already closed */ }
    const gone = new Promise(resolve => this.child.once('exit', (code, signal) => resolve({ code, signal })));
    let timer;
    const late = new Promise(resolve => { timer = setTimeout(() => resolve(null), timeout); });
    const result = await Promise.race([gone, late]);
    clearTimeout(timer);
    if (!result) { try { this.child.kill('SIGTERM'); } catch { /* ended */ } }
    return result ?? { code: null, signal: 'SIGTERM' };
  }
}
