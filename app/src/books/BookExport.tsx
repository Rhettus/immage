// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Send to a printer: the print files each printer asks for (books_export.rs),
// which printers take the book as it is, and what each may not like.
import { useEffect, useState } from "react";
import { formatNumber, t } from "../i18n";
import { useDialogFocus } from "../useDialogFocus";
import settings from "../settings";
import type { BookExportTarget, BookExportProblem, BookExportWarning, BookExportResult } from "../commands";
import type { BooksApi } from "./booksApi";

const FOLDER_KEY = "immage.books.exportFolder";
const mm = (v: number) => formatNumber(v, { maximumFractionDigits: 1 });
const pageList = (pages: number[]) => pages.map((p) => (p === 0 ? t("books.export.backCover") : formatNumber(p))).slice(0, 8).join(", ") + (pages.length > 8 ? "…" : "");

/** A trim as its printer names it: in inches when both sides are whole or half inches. */
function trimLabel(w: number, h: number): string {
  const half = (v: number) => Math.abs(v / 25.4 * 2 - Math.round(v / 25.4 * 2)) < 0.01;
  return half(w) && half(h) ? t("books.size.inches", { w: mm(w / 25.4), h: mm(h / 25.4) }) : t("books.size.mm", { w: mm(w), h: mm(h) });
}

function problemText(p: BookExportProblem): string {
  switch (p.kind) {
    case "size": return t("books.export.problem.size", { sizes: p.trims.map(([w, h]) => trimLabel(w, h)).join(", ") });
    case "binding": return t("books.export.problem.binding", { bindings: p.bindings.map((b) => t(`books.binding.${b}.name`)).join(", ") });
    case "pages": return t("books.export.problem.pages", { min: formatNumber(p.min), max: formatNumber(p.max), have: formatNumber(p.have) });
    case "paper": return t("books.export.problem.paper", { papers: p.papers.map(paperName).join(", ") });
  }
}

/** A printer's paper by the name its own site gives it. */
export const paperName = (id: string) => t(`books.paper.${id.replaceAll("-", "_")}`);

export function warningText(w: BookExportWarning): string {
  switch (w.kind) {
    case "safe": return t("books.export.warn.safe", { mm: mm(w.safe_mm), pages: pageList(w.pages) });
    case "sharpness": return t("books.export.warn.sharpness", { pages: pageList(w.pages) });
    case "bleed": return t("books.export.warn.bleed", { want: mm(w.want_mm), have: mm(w.have_mm) });
    case "no_spine_text": return t("books.export.warn.noSpineText");
    case "cover_in_printer_tool": return t("books.export.warn.coverTool");
    case "id_marks": return t("books.export.warn.idMarks", { pages: pageList(w.pages) });
    case "blank_added": return t("books.export.warn.blankAdded");
    case "left_out": return t("books.export.warn.leftOut", { pages: pageList(w.pages) });
  }
}

export function BookExportDialog({ api, id, paper, onPaper, onClose }: {
  api: Required<Pick<BooksApi, "exportTargets" | "exportBook" | "pickFolder" | "onExportProgress">>; id: string;
  /** the book's paper, and a change to it (the targets are asked again after it) */
  paper: string; onPaper: (paper: string) => Promise<boolean>; onClose: () => void;
}) {
  const [targets, setTargets] = useState<BookExportTarget[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  // the folder used last time, so a second book goes beside the first
  const [folder, setFolder] = useState<string | null>(() => settings.get(FOLDER_KEY));
  const [progress, setProgress] = useState<{ done: number; of: number } | null>(null);
  const [result, setResult] = useState<BookExportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const working = progress !== null && result === null && error === null;
  const box = useDialogFocus<HTMLDivElement>(() => { if (!working) onClose(); });

  useEffect(() => {
    let live = true;
    void api.exportTargets(id).then((ts) => {
      if (!live) return;
      setTargets(ts);
      // the first printer that takes the book as it is
      setChosen((c) => c ?? ts.find((x) => !x.problems.length && x.printer)?.id ?? ts.find((x) => !x.problems.length)?.id ?? null);
    }).catch((e) => setError(String(e)));
    return () => { live = false; };
  }, [api, id, paper]);
  useEffect(() => api.onExportProgress(setProgress), [api]);

  const target = targets?.find((x) => x.id === chosen) ?? null;
  const make = async () => {
    if (!target || !folder) return;
    setResult(null); setError(null); setProgress({ done: 0, of: 1 });
    try { setResult(await api.exportBook(id, target.id, folder)); } catch (e) { setError(String(e)); }
  };
  const choose = async () => { const f = await api.pickFolder(folder ?? ""); if (f) { setFolder(f); settings.set(FOLDER_KEY, f); } };

  return (
    <div className="modal-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget && !working) onClose(); }}
         onKeyDown={(e) => { if (e.key === "Escape" && !working) { e.stopPropagation(); onClose(); } }}>
      <div ref={box} className="modal bk-export" role="dialog" aria-modal="true" aria-labelledby="bk-export-title">
        <div className="modal-head"><h2 id="bk-export-title">{t("books.export.title")}</h2></div>
        <div className="modal-body">
          <p className="bk-hint">{t("books.export.intro")}</p>
          <div className="bk-export-list" role="radiogroup" aria-label={t("books.export.printer")}>
            {targets === null && !error && <p className="bk-hint">{t("books.export.reading")}</p>}
            {targets?.map((x) => {
              // a printer that only wants another paper can be chosen, to choose its paper
              const off = x.problems.some((p) => p.kind !== "paper");
              return (
                <button key={x.id} type="button" role="radio" aria-checked={chosen === x.id} aria-disabled={off || undefined} disabled={working}
                        className={`bk-export-target${off ? " off" : ""}`} onClick={() => { if (!off) { setChosen(x.id); setResult(null); } }}>
                  <b>{t(`books.export.target.${x.id.replaceAll(".", "_")}.name`)}</b>
                  <span>{t(`books.export.target.${x.id.replaceAll(".", "_")}.say`)}</span>
                  {x.problems.map((p, i) => <span key={i} className="bk-export-problem">{problemText(p)}</span>)}
                </button>
              );
            })}
          </div>
          {target && (
            <div className="bk-export-detail">
              {target.papers.length > 1 && (
                <label className="bk-field">
                  <span>{t("books.paper.label")}</span>
                  <select value={target.papers.includes(target.paper) ? target.paper : ""} disabled={working}
                          onChange={(e) => { setResult(null); void onPaper(e.target.value); }}>
                    {!target.papers.includes(target.paper) && <option value="" disabled>{t("books.paper.choose")}</option>}
                    {target.papers.map((p) => <option key={p} value={p}>{paperName(p)}</option>)}
                  </select>
                  <small className="bk-hint">{t("books.paper.hint")}</small>
                </label>
              )}
              {target.warnings.length > 0 && <ul className="bk-export-warn">{target.warnings.map((w, i) => <li key={i}>{warningText(w)}</li>)}</ul>}
              {target.source && <p className="bk-hint">{t("books.export.source", { printer: target.printer, date: target.checked })} <span className="bk-export-url">{target.source}</span></p>}
              <p className="bk-hint">{t("books.export.check")}</p>
            </div>
          )}
          <div className="bk-field">
            <span>{t("books.export.folder")}</span>
            <div className="bk-export-folder">
              <span className="bk-export-path" title={folder ?? undefined}><bdi>{folder ?? t("books.export.noFolder")}</bdi></span>
              <button type="button" className="btn" disabled={working} onClick={() => void choose()}>{t("books.export.chooseFolder")}</button>
            </div>
          </div>
          <div className="bk-export-status" role="status" aria-live="polite">
            {working && progress && (
              <>
                <progress max={progress.of} value={progress.done} />
                <span className="bk-hint">{t("books.export.progress", { done: formatNumber(progress.done), of: formatNumber(progress.of) })}</span>
              </>
            )}
            {result && (
              <>
                <p>{t("books.export.done", { n: result.files.length, count: formatNumber(result.files.length) })}</p>
                <ul className="bk-export-files">{result.files.map((f) => <li key={f}>{f}</li>)}</ul>
              </>
            )}
            {error && <p className="bk-export-problem">{error}</p>}
          </div>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" disabled={working} onClick={onClose}>{result ? t("books.export.close") : t("books.cancel")}</button>
          <button type="button" className="btn primary" disabled={working || !target || !folder || target.problems.length > 0} onClick={() => void make()}>{t("books.export.make")}</button>
        </div>
      </div>
    </div>
  );
}
