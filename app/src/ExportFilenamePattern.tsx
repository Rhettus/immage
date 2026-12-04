// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { useId, useLayoutEffect, useRef, useState } from "react";
import { TOKENS } from "./exportTokens";

export function ExportFilenamePattern({ value, onChange, label, suggestionsLabel, tokenNames }: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  suggestionsLabel: string;
  tokenNames: Record<string, string>;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const activeOption = useRef<HTMLLIElement>(null);
  const nextCaret = useRef<number | null>(null);
  const [completion, setCompletion] = useState<{ caret: number; index: number } | null>(null);
  const caret = completion?.caret ?? 0;
  const fragment = completion && /\{(\w*)$/.exec(value.slice(0, caret));
  const matches = fragment ? TOKENS.filter((token) => token.startsWith(fragment[1].toLowerCase())) : [];
  const active = matches[completion?.index ?? 0];

  useLayoutEffect(() => {
    if (nextCaret.current === null) return;
    input.current?.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = null;
  });
  useLayoutEffect(() => {
    activeOption.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);

  const insert = (token: string) => {
    if (!fragment) return;
    const suffix = value.slice(caret);
    const formatted = /^\w*(?=:[^}]+\})/.exec(suffix);
    const closed = /^\w*\}/.exec(suffix);
    const replacement = formatted ? `{${token}` : `{${token}}`;
    nextCaret.current = fragment.index + replacement.length;
    setCompletion(null);
    onChange(value.slice(0, fragment.index) + replacement + suffix.slice((formatted ?? closed)?.[0].length ?? 0));
  };

  return (
    <div className="export-filename-pattern">
      <input ref={input} className="field" value={value} spellCheck={false} autoComplete="off"
             role="combobox" aria-label={label} aria-autocomplete="list" aria-expanded={!!active}
             aria-controls={active ? id : undefined} aria-activedescendant={active ? `${id}-${active}` : undefined}
             onChange={(e) => {
               const { value, selectionStart, selectionEnd } = e.currentTarget;
               setCompletion(selectionStart !== null && selectionStart === selectionEnd
                 ? { caret: selectionStart, index: 0 } : null);
               onChange(value);
             }}
             onSelect={(e) => {
               const { selectionStart, selectionEnd } = e.currentTarget;
               setCompletion((current) => current?.caret === selectionStart && selectionStart === selectionEnd ? current : null);
             }}
             onBlur={() => setCompletion(null)}
             onKeyDown={(e) => {
               if (!active || !completion || e.nativeEvent.isComposing) return;
               if (e.code === "ArrowDown" || e.code === "ArrowUp") {
                 const step = e.code === "ArrowDown" ? 1 : -1;
                 setCompletion({ caret, index: (completion.index + step + matches.length) % matches.length });
               } else if (e.code === "Escape") {
                 setCompletion(null);
               } else if (e.code === "Enter" || e.code === "NumpadEnter" || (e.code === "Tab" && !e.shiftKey)) {
                 insert(active);
               } else {
                 return;
               }
               e.preventDefault();
               e.stopPropagation();
             }} />
      {active && (
        <ul id={id} className="export-token-suggestions" role="listbox" aria-label={suggestionsLabel}>
          {matches.map((token) => (
            <li key={token} id={`${id}-${token}`} ref={token === active ? activeOption : undefined}
                role="option" aria-selected={token === active}
                onMouseDown={(e) => e.preventDefault()} onClick={() => insert(token)}>
              <code>{`{${token}}`}</code>
              <span>{tokenNames[token]}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
