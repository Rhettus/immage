// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useCardMenu } from "./cardMenu";
import { formatNumber, t } from "./i18n";
import { RawOverexposedIcon } from "./icons";
import { keys } from "./keys";
import { SecondaryClickGuard } from "./secondaryClick";
import { SegmentedControl } from "./SegmentedControl";
import { settings } from "./settings";

export type RawOverexposedMode = 0 | 1 | 2;
export type RawOverexposedColor = 0 | 1 | 2 | 3;

export type RawOverexposedState = {
  enabled: boolean;
  mode: RawOverexposedMode;
  colorscheme: RawOverexposedColor;
  threshold: number;
};

const STORAGE_KEY = "immage.rawOverexposed";

export const DEFAULT_RAW_OVEREXPOSED: RawOverexposedState = {
  enabled: false,
  mode: 0,
  colorscheme: 0,
  threshold: 1.0,
};

export function loadRawOverexposedSettings(): RawOverexposedState {
  try {
    const raw = JSON.parse(settings.get(STORAGE_KEY) ?? "{}");
    const mode = raw.mode === 0 || raw.mode === 1 || raw.mode === 2 ? raw.mode : DEFAULT_RAW_OVEREXPOSED.mode;
    const colorscheme =
      raw.colorscheme === 0 || raw.colorscheme === 1 || raw.colorscheme === 2 || raw.colorscheme === 3
        ? raw.colorscheme
        : DEFAULT_RAW_OVEREXPOSED.colorscheme;
    const thr = typeof raw.threshold === "number" && Number.isFinite(raw.threshold)
      ? Math.min(2, Math.max(0, Math.round(raw.threshold * 100) / 100))
      : DEFAULT_RAW_OVEREXPOSED.threshold;
    return { enabled: false, mode, colorscheme, threshold: thr };
  } catch {
    return DEFAULT_RAW_OVEREXPOSED;
  }
}

export function saveRawOverexposedSettings(s: RawOverexposedState) {
  try {
    settings.set(STORAGE_KEY, JSON.stringify({
      mode: s.mode,
      colorscheme: s.colorscheme,
      threshold: s.threshold,
    }));
  } catch {
    /* not kept */
  }
}

export function RawOverexposedButton({
  state,
  disabled,
  onToggle,
  onChange,
}: {
  state: RawOverexposedState;
  disabled: boolean;
  onToggle: () => void;
  onChange: (patch: Partial<Omit<RawOverexposedState, "enabled">>) => void;
}) {
  const { at, close, toggle, box, menu } = useCardMenu(state.mode);
  const trigger = useRef<HTMLButtonElement>(null);
  const clickGuard = useRef(new SecondaryClickGuard());
  const menuOpen = !!at && !disabled;

  useEffect(() => {
    if (disabled && at) close();
  }, [disabled, at, close]);

  return (
    <span ref={box} className="raw-overexposed-box">
      <button
        ref={trigger}
        type="button"
        className={`tool view${state.enabled ? " on" : ""}`}
        data-action="raw-overexposed"
        disabled={disabled}
        aria-pressed={state.enabled}
        aria-haspopup="dialog"
        aria-expanded={menuOpen}
        aria-label={t("app.rawOverexposed.label")}
        title={keys(t(disabled ? "app.rawOverexposed.tooltipDisabled" : "app.rawOverexposed.tooltip"))}
        onPointerDown={(e) => {
          clickGuard.current.pointerDown(e.button);
        }}
        onClick={(e) => {
          if (clickGuard.current.click(e.detail)) return;
          close();
          onToggle();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          clickGuard.current.contextMenu(e.button);
          if (!disabled) toggle(e, false);
        }}
        onKeyDown={(e) => {
          if (e.code === "Enter" || e.code === "Space") clickGuard.current.pointerDown(0);
          if (disabled) return;
          if (e.code !== "ContextMenu" && !(e.shiftKey && e.code === "F10")) return;
          e.preventDefault();
          toggle(e as unknown as React.MouseEvent<HTMLElement>, false);
        }}
      >
        <RawOverexposedIcon />
      </button>
      {menuOpen && createPortal(
        <div
          ref={menu}
          className="tile-menu raw-overexposed-menu"
          role="dialog"
          aria-label={t("app.rawOverexposed.options")}
          style={{ position: "fixed", left: at.x, top: at.y }}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.preventDefault();
            e.stopPropagation();
            close();
            trigger.current?.focus({ preventScroll: true });
          }}
        >
          <span className="tool-kind">{t("app.rawOverexposed.mode")}</span>
          <SegmentedControl<RawOverexposedMode>
            size="small"
            label={t("app.rawOverexposed.mode")}
            value={state.mode}
            onChange={(mode) => onChange({ mode })}
            options={[
              { value: 0, label: t("app.rawOverexposed.mode.cfa") },
              { value: 1, label: t("app.rawOverexposed.mode.solid") },
              { value: 2, label: t("app.rawOverexposed.mode.falseColor") },
            ]}
          />
          <span className="tool-kind">{t("app.rawOverexposed.color")}</span>
          <SegmentedControl<RawOverexposedColor>
            size="small"
            label={t("app.rawOverexposed.color")}
            value={state.colorscheme}
            disabled={state.mode !== 1}
            onChange={(colorscheme) => onChange({ colorscheme })}
            options={[
              { value: 0, label: t("app.rawOverexposed.color.red") },
              { value: 1, label: t("app.rawOverexposed.color.green") },
              { value: 2, label: t("app.rawOverexposed.color.blue") },
              { value: 3, label: t("app.rawOverexposed.color.black") },
            ]}
          />
          <label className="raw-overexposed-threshold">
            <span className="raw-overexposed-threshold-head">
              <span className="tool-kind">{t("app.rawOverexposed.threshold")}</span>
              <output>{formatNumber(state.threshold, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</output>
            </span>
            <input
              type="range"
              min={0}
              max={2}
              step={0.01}
              value={state.threshold}
              aria-label={t("app.rawOverexposed.threshold")}
              onDoubleClick={() => onChange({ threshold: 1.0 })}
              onChange={(e) => onChange({ threshold: Number(e.target.value) })}
            />
          </label>
        </div>,
        document.body,
      )}
    </span>
  );
}
