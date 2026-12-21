// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// External raster masks (`rasterfile.c`): displays the current mask source
// (.dtdata sidecar entry, legacy folder file, or none) and lets the user
// import a PNG/PFM file into the photo's .dtdata sidecar or clear it.
import { useEffect, useRef, useState } from "react";
import { commands, type RasterfileInfo } from "./commands";
import type { AdvancedState } from "./session";
import { formatNumber, t } from "./i18n";

function shortHash(entry: string): string {
  const dash = entry.indexOf("-");
  const body = dash >= 0 ? entry.slice(dash + 1) : entry;
  return body.slice(0, 8);
}

function statusText(info: RasterfileInfo | null): { text: string; warn: boolean } {
  if (!info || !info.has_source) {
    return { text: t("fields.rasterfile.none"), warn: false };
  }
  if (info.kind === "entry") {
    const hash = shortHash(info.entry);
    const mask = info.width > 0 && info.height > 0 && info.bpc > 0
      ? t("fields.rasterfile.entry", {
          hash,
          width: formatNumber(info.width),
          height: formatNumber(info.height),
          bpc: formatNumber(info.bpc),
        })
      : t("fields.rasterfile.entrySimple", { hash });
    if (!info.present) {
      return { text: t("fields.rasterfile.missing", { mask }), warn: true };
    }
    return { text: mask, warn: false };
  }
  if (info.kind === "folder") {
    return { text: t("fields.rasterfile.folder", { file: info.folder_file }), warn: false };
  }
  return { text: t("fields.rasterfile.none"), warn: false };
}

export function ModuleRasterFile({ priority, photo, revision, state, disabled, settle, onSettled }: {
  priority: number;
  photo: object | null;
  revision: number;
  state: AdvancedState;
  disabled: boolean;
  settle?: () => Promise<void>;
  onSettled?: () => void;
}) {
  const [info, setInfo] = useState<RasterfileInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const settleRef = useRef(settle);
  settleRef.current = settle;
  const reqId = useRef(0);

  useEffect(() => {
    let live = true;
    const id = ++reqId.current;
    void (async () => {
      try {
        await settleRef.current?.();
        if (!live || reqId.current !== id) return;
        const r = await commands.rasterfileInfo(priority);
        if (live && reqId.current === id) {
          setInfo(r);
          setProblem("");
        }
      } catch (e) {
        if (live && reqId.current === id) {
          setInfo(null);
          setProblem(String(e).replace(/^Error: /, ""));
        }
      }
    })();
    return () => { live = false; };
  }, [priority, photo, revision, state.params, state.enabled]);

  const onImport = async () => {
    const id = ++reqId.current;
    setBusy(true);
    setProblem("");
    try {
      const r = await commands.rasterfileImport(priority);
      if (r && reqId.current === id) {
        setInfo(r);
        onSettled?.();
      }
    } catch (e) {
      if (reqId.current === id) setProblem(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const onClear = async () => {
    const id = ++reqId.current;
    setBusy(true);
    setProblem("");
    try {
      const r = await commands.rasterfileClear(priority);
      if (reqId.current === id) {
        setInfo(r);
        onSettled?.();
      }
    } catch (e) {
      if (reqId.current === id) setProblem(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const status = statusText(info);

  return (
    <div className="module-rasterfile" data-control-id="adv:rasterfile">
      <div className={`module-rasterfile-status${status.warn ? " warn" : ""}`}
           data-raster-kind={info?.kind ?? "none"}
           data-raster-present={info?.present ? "true" : "false"}>
        {status.text}
      </div>
      <div className="module-rasterfile-actions">
        <button type="button" className="btn small" data-control-id="adv:rasterfile-import"
                disabled={disabled || busy} title={t("fields.rasterfile.importHint")}
                onClick={() => void onImport()}>
          {t("fields.rasterfile.import")}
        </button>
        {info?.has_source && (
          <button type="button" className="btn small" data-control-id="adv:rasterfile-clear"
                  disabled={disabled || busy} title={t("fields.rasterfile.clearHint")}
                  onClick={() => void onClear()}>
            {t("fields.rasterfile.clear")}
          </button>
        )}
      </div>
      {problem && <div className="note module-file-note" role="status">{problem}</div>}
    </div>
  );
}
