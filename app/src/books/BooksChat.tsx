// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Chat in Books: a drawer on the right of the Books view where the user asks
// for a book in plain words, for people who want their photos to stay on their
// computer. A local model (Ollama, llama.cpp, LM Studio) answers through
// `immage mcp`'s book tools (books_chat.rs); each tool call shows as one line.
// Cloud assistants connect through Preferences > General > AI assistant. It
// stays mounted while hidden, so a reply goes on while the user looks at the
// book it changes.
import { useEffect, useRef, useState } from "react";
import { Send, Square, X } from "lucide-react";
import { commands, type ChatSetup } from "../commands";
import { formatNumber, t } from "../i18n";
import { isLocal, loadSetup, onChatEvent, PRESETS, presetOf, storeSetup, type ChatEvent, type PresetId, type ToolSummary } from "./chatModel";

type Item =
  | { kind: "user"; text: string }
  | { kind: "assistant"; text: string }
  | { kind: "tool"; name: string; args: string; done: { error: boolean; summary: ToolSummary } | null }
  | { kind: "note"; text: string; error?: boolean };

function summaryText(s: ToolSummary, error: boolean): string {
  if (error) return t("books.chat.failed", { error: s.detail ?? "" });
  const parts: string[] = [];
  if (s.title !== null) parts.push(`“${s.title}”`);
  if (s.pages !== null) parts.push(t("books.pageCount", { n: s.pages, count: formatNumber(s.pages) }));
  if (s.count !== null && s.noun) parts.push(t(`books.chat.count.${s.noun}`, { n: s.count, count: formatNumber(s.count) }));
  if (s.pictures) parts.push(t("books.chat.pictures", { n: s.pictures, count: formatNumber(s.pictures) }));
  if (!parts.length && s.detail) parts.push(s.detail);
  return parts.join(", ");
}

/** books_chat.rs `MAX_CALLS` */
const MAX_CALLS = 25;
const NOTES = { stopped: "books.chat.stopped", limit: "books.chat.limit", cut: "books.chat.cut" } as const;

export function BooksChat({ open, onClose, onOpenBook }: {
  open: boolean;
  onClose: () => void;
  onOpenBook: (id: string) => void;
}) {
  const [setup, setSetup] = useState<ChatSetup>(loadSetup);
  const [showSetup, setShowSetup] = useState(false);
  const [models, setModels] = useState<string[] | null>(null);
  const [noServer, setNoServer] = useState(false);
  const [library, setLibrary] = useState<boolean | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [turn, setTurn] = useState<number | null>(null);
  const [text, setText] = useState("");
  const turnRef = useRef<number | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const preset = presetOf(setup.preset);
  const local = isLocal(setup.baseUrl);

  const change = (next: Partial<ChatSetup>) => setSetup((s) => { const v = { ...s, ...next }; storeSetup(v); return v; });
  const say = (text: string) => setItems((p) => [...p, { kind: "note", text, error: true }]);

  useEffect(() => { if (open) void commands.assistantLibrary().then((l) => setLibrary(l.on)).catch(() => setLibrary(false)); }, [open]);
  // the server's models, a moment after its address stops changing
  useEffect(() => {
    if (!open || !local) return;
    let live = true;
    const timer = setTimeout(() => {
      void commands.booksChatModels(setup.baseUrl).then((m) => { if (live) { setModels(m); setNoServer(false); } })
        .catch(() => { if (live) { setModels(null); setNoServer(true); } });
    }, 400);
    return () => { live = false; clearTimeout(timer); };
  }, [open, local, setup.baseUrl]);
  // a model to start with: the first the server has, when none is chosen
  useEffect(() => { if (models?.length && !setup.model) change({ model: models[0] }); }, [models]); // eslint-disable-line react-hooks/exhaustive-deps

  // events that come before booksChatSend has said its turn number: a turn that fails at
  // once (the tools would not start) reports before the reply reaches the page
  const sending = useRef(false);
  const early = useRef<ChatEvent[]>([]);
  const apply = useRef<(e: ChatEvent) => void>(() => {});
  // the book this turn made: opened when the turn ends, so the user sees it whatever the
  // model does next (a small model often fumbles the id it was given)
  const made = useRef<string | null>(null);
  apply.current = (e: ChatEvent) => {
    if (e.kind === "toolDone" && !e.error && e.summary.book) made.current = e.summary.book;
    if ((e.kind === "done" || e.kind === "error") && made.current) { const id = made.current; made.current = null; onOpenBook(id); }
    setItems((prev) => {
      switch (e.kind) {
        case "text": return [...prev, { kind: "assistant", text: e.text }];
        case "tool": return [...prev, { kind: "tool", name: e.name, args: e.args, done: null }];
        case "toolDone": {
          const at = prev.map((it) => it.kind === "tool" && it.name === e.name && !it.done).lastIndexOf(true);
          if (at < 0) return prev;
          const next = prev.slice();
          next[at] = { ...(prev[at] as Extract<Item, { kind: "tool" }>), done: { error: e.error, summary: e.summary } };
          return next;
        }
        case "done": return e.note ? [...prev, { kind: "note", text: t(NOTES[e.note], { count: formatNumber(MAX_CALLS) }) }] : prev;
        case "error": return [...prev, { kind: "note", text: t("books.chat.error", { error: e.message }), error: true }];
      }
    });
    if (e.kind === "done" || e.kind === "error") { turnRef.current = null; setTurn(null); }
  };
  useEffect(() => onChatEvent((e: ChatEvent) => {
    if (sending.current && turnRef.current === null) { early.current.push(e); return; }
    if (e.turn !== turnRef.current) return;
    apply.current(e);
  }), []);
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight }); }, [items]);

  const choose = (id: PresetId) => {
    const p = presetOf(id);
    void commands.booksChatReset();
    setItems([]);
    setModels(null);
    change({ preset: p.id, baseUrl: p.base, model: p.model });
  };
  const send = () => {
    const words = text.trim();
    if (!words || turn !== null) return;
    if (!local) { setShowSetup(true); say(t("books.chat.notLocal")); return; }
    if (!setup.model.trim()) { setShowSetup(true); say(t("books.chat.needModel")); return; }
    setText("");
    setItems((p) => [...p, { kind: "user", text: words }]);
    sending.current = true;
    early.current = [];
    made.current = null;
    void commands.booksChatSend(setup, words).then((n) => {
      sending.current = false;
      turnRef.current = n;
      setTurn(n);
      for (const e of early.current.splice(0)) if (e.turn === n && turnRef.current === n) apply.current(e);
    }).catch((e) => {
      sending.current = false;
      if (String(e) === "library-off") { setLibrary(false); return; }
      say(t("books.chat.error", { error: String(e) }));
    });
  };

  return (
    <aside className="bk-chat" aria-label={t("books.chat.title")} hidden={!open}>
      <header className="bk-chat-head">
        <h2>{t("books.chat.title")}</h2>
        <span className="bk-gap" />
        <button type="button" className="bk-tbtn" aria-expanded={showSetup} onClick={() => setShowSetup((v) => !v)}>{t("books.chat.settings")}</button>
        <button type="button" className="bk-tbtn" disabled={turn !== null || !items.length} onClick={() => { void commands.booksChatReset(); setItems([]); }}>{t("books.chat.newChat")}</button>
        <button type="button" className="bk-chat-x" aria-label={t("books.chat.close")} title={t("books.chat.close")} onClick={onClose}><X size={16} /></button>
      </header>
      <button type="button" className="bk-chat-using" onClick={() => setShowSetup((v) => !v)}>
        {t(`books.chat.preset.${preset.id}`)}{setup.model ? ` · ${setup.model}` : ""}
      </button>
      {showSetup && (
        <div className="bk-chat-setup">
          <label className="bk-chat-field"><span>{t("books.chat.provider")}</span>
            <select value={preset.id} disabled={turn !== null} onChange={(e) => choose(e.currentTarget.value as PresetId)}>
              {PRESETS.map((p) => <option key={p.id} value={p.id}>{t(`books.chat.preset.${p.id}`)}</option>)}
            </select></label>
          <p className="bk-chat-hint">{t("books.chat.localHint")}</p>
          <label className="bk-chat-field"><span>{t("books.chat.server")}</span>
            <input value={setup.baseUrl} spellCheck={false} aria-invalid={!local} onChange={(e) => change({ baseUrl: e.currentTarget.value })} /></label>
          {!local && <p className="bk-chat-hint warn" role="alert">{t("books.chat.notLocal")}</p>}
          <label className="bk-chat-field"><span>{t("books.chat.model")}</span>
            <input value={setup.model} list="bk-chat-models" spellCheck={false} placeholder={t("books.chat.modelPlaceholder")} onChange={(e) => change({ model: e.currentTarget.value })} />
            <datalist id="bk-chat-models">{(models ?? []).map((m) => <option key={m} value={m} />)}</datalist></label>
          {noServer && local && <p className="bk-chat-hint warn">{t("books.chat.noServer")}</p>}
          <label className="bk-chat-check"><input type="checkbox" checked={setup.seesPictures} onChange={(e) => change({ seesPictures: e.currentTarget.checked })} />
            <span>{t("books.chat.seesPictures")}<br /><span className="bk-chat-hint">{t("books.chat.seesPicturesHint")}</span></span></label>
          <p className="bk-chat-hint">{t("books.chat.localWeaker")}</p>
        </div>
      )}
      <div className="bk-chat-list" ref={list} role="log" aria-live="polite">
        {library === false && (
          <div className="bk-chat-library">
            <p>{t("books.chat.libraryOff")}</p>
            <button type="button" className="bk-tbtn primary" onClick={() => void commands.assistantLibrarySet(true).then((l) => setLibrary(l.on))}>{t("books.chat.libraryOn")}</button>
          </div>
        )}
        {!items.length && library !== false && <p className="bk-chat-hint bk-chat-empty">{t("books.chat.empty")} {t("books.chat.localHint")}</p>}
        {items.map((it, i) => {
          if (it.kind === "user") return <div key={i} className="bk-chat-msg user">{it.text}</div>;
          if (it.kind === "assistant") return <div key={i} className="bk-chat-msg assistant">{it.text}</div>;
          if (it.kind === "note") return <div key={i} className={`bk-chat-note${it.error ? " error" : ""}`} role={it.error ? "alert" : undefined}>{it.text}</div>;
          const book = it.done?.summary.book;
          return (
            <div key={i} className={`bk-chat-step${it.done?.error ? " error" : ""}${it.done ? "" : " running"}`}>
              <span className="bk-chat-step-text">▸ <b>{it.name}</b>{it.args ? ` (${it.args})` : ""}{it.done ? `: ${summaryText(it.done.summary, it.done.error)}` : "…"}</span>
              {book && <button type="button" className="bk-tbtn small" onClick={() => onOpenBook(book)}>{t("books.chat.open")}</button>}
            </div>
          );
        })}
        {turn !== null && <div className="bk-chat-note" role="status">{t("books.chat.working")}</div>}
      </div>
      <div className="bk-chat-compose">
        <textarea value={text} rows={3} placeholder={t("books.chat.placeholder")} disabled={library === false}
                  onChange={(e) => setText(e.currentTarget.value)}
                  onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} />
        {turn !== null
          ? <button type="button" className="bk-tbtn" onClick={() => void commands.booksChatStop()}><Square size={13} />{t("books.chat.stop")}</button>
          : <button type="button" className="bk-tbtn primary" disabled={!text.trim() || library === false} onClick={send}><Send size={13} />{t("books.chat.send")}</button>}
      </div>
    </aside>
  );
}
