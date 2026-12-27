// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { AGX_USER_FIRST, type Control, type CurveChannel, DELETE_PRESET, editedValue, editorText, LOAD_PRESET, type ModuleChoice, localMapOf, mapOf, moduleName, moduleOpFor, parametricOf, pointsOf, preferredChoice, profileLabel } from "./manifest";
import { type CurveMark, CurveMarkView } from "./PointCurve";
import { DELETE_AGX_PRESET_EVENT, importedProfiles, LOAD_AGX_PRESET_EVENT, useAgxProfiles } from "./agxProfiles";
import { type Histogram, histogramPath } from "./histogram";
import { ModuleSwitch } from "./ModuleSwitch";
import { type Probe, invert, lightness, polyline } from "./probe";
import { channelCurve, curve, monotone, curve as paramCurve } from "./tonecurve";
import { cmd, keys } from "./keys";
import { loadSliderScroll, loadSliderScrollStep } from "./Preferences";
import { FINE_DRAG_SCALE, slowDragPosition } from "./sliderDrag";
import { type ButtonHTMLAttributes, memo, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { perf } from "./perf";
import { usePickButton } from "./modulePicking";
import { t } from "./i18n";
import { fieldText } from "./fieldText";
import { SegmentedControl } from "./SegmentedControl";
import { onStep, ownValue, shownControl, shownRange, useFilledSliders } from "./filledSliders";

// what ⌥-dragging a slider shows over the photo
export type OptionPreview = { kind: "mask"; op: string } | { kind: "gray" };

export type ControlProps = {
  control: Control; value: number; neutral: number; disabled: boolean; onChange: (v: number) => void;
  values: Record<string, number>;
  rawOnly?: boolean;   // disabled for needing a raw
  onOption?: (on: boolean) => void;   // ⌥ held while dragging, or let go
  glow?: number;   // how much the photo under the pointer belongs to this control's color band, 0-1
  // the module choice this row carries the switch for (ModuleSwitch), its module and the pick
  moduleChoice?: ModuleChoice; moduleValue?: number; onModule?: (value: number) => void;
  moduleAdjusted?: number[];   // the tool's modules that hold edits
  moduleScope?: "global" | "masks";
  onJump?: () => void;
  // the row's picker or auto button (RowAction), before the value; a menu choice takes one too
  action?: ReactNode;
  // the Look pad's share of this control, in its units (lookPadModel.ts): a bar
  // from the value to where the pad takes it, or, with Filled sliders on
  // (filledSliders.ts), part of the value the knob stands at
  layer?: number;
};

// a picker or auto button on the row it sets; a picker is lit while it waits for the photo
export function RowAction({ label, title = label, onClick, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  const { on, press } = usePickButton();
  return <button {...props} type="button" className={`row-action${on ? " on" : ""}`} title={title} aria-label={label}
                 aria-pressed={on || undefined} onClick={(e) => press(() => onClick?.(e))} />;
}

const inAction = (e: React.SyntheticEvent) => !!(e.target as Element).closest?.(".row-action");

// about one mouse notch of a wheel event's deltaY on macOS
export const WHEEL_NOTCH = 40;

export function Slider({ values, onChange, onOption, onModule, onJump, ...props }: ControlProps) {
  const callbacks = useRef({ onChange, onOption, onModule, onJump });
  useLayoutEffect(() => { callbacks.current = { onChange, onOption, onModule, onJump }; });
  const module = useCallback((value: number) => callbacks.current.onModule?.(value), []);
  const change = useCallback((value: number) => callbacks.current.onChange(value), []);
  const option = useCallback((on: boolean) => callbacks.current.onOption?.(on), []);
  const jump = useCallback(() => callbacks.current.onJump?.(), []);
  const track = typeof props.control.track === "function" ? props.control.track(values) : props.control.track;
  const moduleOp = moduleOpFor(props.control.id, values, props.moduleScope ?? "global");
  return <SliderWidget {...props} track={track} moduleOp={moduleOp} onChange={change} onOption={onOption ? option : undefined}
                       onModule={onModule ? module : undefined} onJump={onJump ? jump : undefined} />;
}

export const SliderWidget = memo(function SliderWidget({ control: c, value, neutral, disabled, onChange, track, moduleOp, glow = 0, rawOnly, onOption, moduleChoice, moduleValue, moduleAdjusted, moduleScope = "global", onModule, onJump, action, layer: share = 0 }:
  Omit<ControlProps, "values"> & { track?: string; moduleOp?: string }) {
  perf.count("react.sliderRenderAttempts");
  const s = c.slider;
  // with Filled sliders on, the Look pad's share is part of the value the
  // knob, the readout and the value editor hold (`layer`), so the knob moves
  // as a plain slider's does; what is sent is the slider's own. off, `layer`
  // is 0: the knob is the slider's own value and the share is only drawn
  const filled = useFilledSliders();
  const layer = filled ? share : 0;
  const reset = () => !disabled && send(neutral);
  const op = moduleOp ?? mapOf.get(c.id)?.op ?? localMapOf.get(c.id)?.op;
  const [editing, setEditing] = useState(false);
  const cancel = useRef(false);
  // the wheel over a slider moves it, a notch by Preferences' scroll amount
  // of its range; trackpads send small steps, which add up first. a notch
  // is about 40 on macOS but 100 on Windows, so one event is capped at a
  // notch. React's own wheel handler is passive and could not keep the
  // panel from scrolling
  const box = useRef<HTMLDivElement>(null);
  const live = useRef({ value, onChange, disabled, layer });
  live.current = { value, onChange, disabled, layer };
  // React publication can wait until the next display frame. Relative input
  // (wheel steps and Shift anchors) must still see every preceding input.
  const send = (next: number) => { live.current.value = next; onChange(next); };
  // a value on the track (the slider's own plus the pad's) sent as the
  // slider's own, within the slider's range
  const sendShown = (shown: number) => {
    const l = live.current.layer;
    send(l ? Math.min(c.max, Math.max(c.min, ownValue(shown, l))) : shown);
  };
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let acc = 0;
    const onWheel = (e: WheelEvent) => {
      const { value: own, disabled: off, layer: l } = live.current;
      const v = own + l;
      // left to scroll the panel unless Preferences lets the wheel move sliders
      if (off || !loadSliderScroll()) return;
      e.preventDefault();
      acc += Math.max(-WHEEL_NOTCH, Math.min(WHEEL_NOTCH, e.deltaY));
      const notches = Math.trunc(acc / WHEEL_NOTCH);
      if (!notches) return;
      acc -= notches * WHEEL_NOTCH;
      const { lo, hi } = shownRange(c, l), step = s ? s.step : c.step;
      const by = Math.max(step, (s ? hi - lo : c.max - c.min) * loadSliderScrollStep());
      const pos = Math.min(hi, Math.max(lo, (s ? s.toPos(v) : v) - notches * by));
      const snapped = Math.round(pos / step) * step;
      sendShown(s ? s.fromPos(snapped) : snapped);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [c, s]);
  // ⌥ (Alt) held during a drag shows what the slider affects, as in
  // Lightroom; pressing or letting go of it mid-drag counts too
  const optionRef = useRef(onOption);
  optionRef.current = onOption;
  // ⇧ held during a drag moves the slider a tenth as far, from where it
  // was when ⇧ went down; a click on the track with it does not jump.
  // once ⇧ has been used the rest of the drag stays relative, at full
  // speed after it is let go, so the slider does not leap to the pointer.
  // `at` is the track position of the first move after each change
  const fine = useRef<{ from: number; at: number | null; scale: number } | null>(null);
  const cleanupRightDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanupRightDrag.current?.(), []);
  const startFine = (e: React.PointerEvent) => {
    const anchor = (shift: boolean) => {
      const v = live.current.value + live.current.layer;
      fine.current = { from: s ? s.toPos(v) : v, at: null, scale: shift ? FINE_DRAG_SCALE : 1 };
    };
    fine.current = null;
    if (e.shiftKey) anchor(true);
    const onKey = (k: KeyboardEvent) => {
      if (k.key === "Shift" && !k.repeat) anchor(k.type === "keydown");
    };
    const end = () => {
      fine.current = null;
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };
  const startRightDrag = (e: React.PointerEvent<HTMLInputElement>) => {
    cleanupRightDrag.current?.();
    e.preventDefault();
    const el = e.currentTarget;
    const width = el.getBoundingClientRect().width;
    const rtl = typeof getComputedStyle === "function" && getComputedStyle(el).direction === "rtl";
    const { lo, hi } = shownRange(c, live.current.layer), step = s ? s.step : c.step;
    const v0 = live.current.value + live.current.layer;
    const from = s ? s.toPos(v0) : v0;
    const startX = e.clientX;
    let last = from;
    const pointerId = e.pointerId;
    try { el.setPointerCapture?.(pointerId); } catch { /* synthetic or unsupported */ }
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId || live.current.disabled) return;
      const nextPos = slowDragPosition(from, ev.clientX - startX, width, { min: lo, max: hi, step }, rtl);
      if (nextPos === last) return;
      last = nextPos;
      sendShown(s ? s.fromPos(nextPos) : nextPos);
    };
    const suppressMenu = (ev: MouseEvent) => { ev.preventDefault(); };
    let menuTimer = 0;
    const finish = (keepMenuSuppression: boolean) => {
      cleanupRightDrag.current = null;
      try { if (el.hasPointerCapture?.(pointerId)) el.releasePointerCapture(pointerId); } catch { /* ignore */ }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("blur", onBlur);
      if (keepMenuSuppression) {
        menuTimer = window.setTimeout(() => window.removeEventListener("contextmenu", suppressMenu, true), 0);
      } else {
        window.clearTimeout(menuTimer);
        window.removeEventListener("contextmenu", suppressMenu, true);
      }
    };
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      finish(true);
    };
    const onBlur = () => finish(false);
    cleanupRightDrag.current = () => finish(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("blur", onBlur);
    window.addEventListener("contextmenu", suppressMenu, true);
  };
  const startDrag = (e: React.PointerEvent<HTMLInputElement>) => {
    if (live.current.disabled) return;
    if (e.button === 2) {
      startRightDrag(e);
    } else if (e.button === 0) {
      startFine(e);
    } else {
      return;
    }
    if (!optionRef.current) return;
    let shown = false;
    const show = (on: boolean) => {
      if (on !== shown) { shown = on; optionRef.current?.(on); }
    };
    const onKey = (k: KeyboardEvent) => { if (k.key === "Alt") show(k.type === "keydown"); };
    const end = () => {
      show(false);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("blur", end);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("blur", end);
    show(e.altKey);
  };
  // a plain track shares its label's row; a colored one keeps the full
  // width under it, as does a label too long for the row or a wide one
  const compact = !track && !c.wide && c.label.length <= 11;
  // the Look pad's share as the readout writes a change
  const layerText = share ? (share > 0 && !c.format(share).startsWith("+") ? "+" : "") + c.format(share) : "";
  const shown = value + layer;
  // the marks on the track, 0 to 1 along it. filled: 0 wherever the range
  // holds it (at an end too), and a bar from it to the knob for the pad's
  // share. else: a bar from the slider's own value to where the pad takes it
  const { lo, hi } = shownRange(c, layer);
  const at = (v: number) => Math.min(1, Math.max(0, ((s ? s.toPos(v) : v) - lo) / (hi - lo || 1)));
  const zero = filled && c.min <= 0 && c.max >= 0 ? at(0) : null;
  const trackStyle: Record<string, string | number> = {};
  if (track) trackStyle["--track"] = track;
  if (zero !== null) {
    trackStyle["--zero"] = zero;
    if (layer) {
      trackStyle["--layer-from"] = Math.min(zero, at(shown));
      trackStyle["--layer-to"] = Math.max(zero, at(shown));
    }
  } else if (share) {
    const own = at(value), to = at(value + share);
    trackStyle["--layer-from"] = Math.min(own, to);
    trackStyle["--layer-to"] = Math.max(own, to);
    trackStyle["--layer-pos"] = to;
  }
  return (
    <div ref={box} data-control-id={c.id} className={`slider${compact ? " compact" : ""}${disabled ? " disabled" : ""}`
                              + `${glow > 0.1 ? " probed" : ""}${value === neutral ? " at-neutral" : ""}${action ? " has-action" : ""}`}
         style={glow > 0.1 ? { ["--glow" as string]: glow } : undefined}
         onPointerDownCapture={(e) => {
           if (onJump && !disabled && e.button === 0 && cmd(e) && !inAction(e)) {
             e.preventDefault();
             e.stopPropagation();
             onJump();
           }
         }}
         onMouseDownCapture={(e) => {
           if (onJump && !disabled && e.button === 0 && cmd(e) && !inAction(e)) {
             e.preventDefault();
             e.stopPropagation();
           }
         }}
         onClickCapture={(e) => {
           if (onJump && !disabled && e.button === 0 && cmd(e) && !inAction(e)) {
             e.preventDefault();
             e.stopPropagation();
           }
         }}
         title={rawOnly ? t("fields.control.rawOnly")
                : c.note ? (onJump ? `${fieldText(keys(c.note))} · ${keys(t("fields.control.jumpAdvancedHint"))}` : fieldText(keys(c.note)))
                : op ? (onJump ? keys(t("fields.control.darktableModuleJump", { name: fieldText(moduleName(op)) })) : t("fields.control.darktableModule", { name: fieldText(moduleName(op)) })) : ""}>
      {/* double-click resets, as in Lightroom */}
      {moduleChoice && onModule ? (
        <span className="label-line">
          <label onDoubleClick={reset}>{fieldText(c.label)}</label>
          <ModuleSwitch choice={moduleChoice} value={moduleValue ?? preferredChoice(moduleChoice)} scope={moduleScope} adjusted={moduleAdjusted}
                        disabled={disabled} onPick={onModule} />
        </span>
      ) : <label onDoubleClick={reset}>{fieldText(c.label)}</label>}
      {action}
      {editing ? (
        <input className="value-edit" autoFocus defaultValue={editorText(c, shown)}
               onFocus={(e) => e.target.select()}
               onKeyDown={(e) => {
                 e.stopPropagation();
                 if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                 if (e.key === "Escape") { cancel.current = true; (e.target as HTMLInputElement).blur(); }
               }}
               onBlur={(e) => {
                 const v = editedValue(shownControl(c, layer), e.target.defaultValue, e.target.value);
                 if (!cancel.current && v !== null) send(ownValue(v, layer));
                 cancel.current = false;
                 setEditing(false);
               }} />
      ) : (
        // double-click or press Enter/Space on the readout to type a value; Backspace/Delete resets
        <span className={`value${share ? " layered" : ""}`} role="button" tabIndex={disabled ? -1 : 0}
              aria-label={`${fieldText(c.label)}: ${c.format(filled ? shown : value)}${share ? `, ${t("fields.look.layerAria", { value: layerText })}` : ""}`}
              title={t("fields.control.typeValue")}
              onDoubleClick={() => { if (!disabled) setEditing(true); }}
              onKeyDown={(e) => {
                if (disabled) return;
                if (e.code === "Enter" || e.code === "Space") {
                  e.preventDefault();
                  e.stopPropagation();
                  setEditing(true);
                } else if (e.code === "Backspace" || e.code === "Delete") {
                  e.preventDefault();
                  e.stopPropagation();
                  reset();
                }
              }}>{c.format(value + share)}</span>
      )}
      <input type="range" disabled={disabled} onDoubleClick={reset} onPointerDown={startDrag}
             onContextMenu={(e) => e.preventDefault()}
             onKeyDown={(e) => {
               if (disabled) return;
               if (e.code === "Backspace" || e.code === "Delete") {
                 e.preventDefault();
                 e.stopPropagation();
                 reset();
               } else if (e.code === "Enter") {
                 e.preventDefault();
                 e.stopPropagation();
                 setEditing(true);
               }
             }}
             style={Object.keys(trackStyle).length ? trackStyle : undefined}
             className={`${track ? "custom-track" : ""}${zero !== null ? " zeroed" : ""}${share ? " layered" : ""}`.trim()}
             min={lo} max={hi} step={s ? s.step : c.step}
             // a mapped track's position on its own step: WebKit's range ignores
             // End from a position just off one (Temp's 0.99999...), and the
             // arrow keys from a value with the pad's uneven share in it
             value={s ? Math.round(s.toPos(shown) / s.step) * s.step : layer ? onStep(c, shown) : shown}
             onChange={(e) => {
               let n = Number(e.target.value);
               const f = fine.current;
               if (f) {
                 if (f.at === null) f.at = n;
                 const step = s ? s.step : c.step;
                 n = Math.min(hi, Math.max(lo, Math.round((f.from + (n - f.at) * f.scale) / step) * step));
               }
               sendShown(s ? s.fromPos(n) : n);
             }} />
    </div>
  );
});

// a few named values as a segmented control (Color | Black & White)
export function Choice({ control: c, value, disabled, onChange, action }: ControlProps) {
  useAgxProfiles();
  if (c.menu) return (
    <div className="choice-row" data-control-id={c.id}>
      <span title={fieldText(c.note ?? "")}>{fieldText(c.label)}</span>
      <select aria-label={fieldText(c.label)} title={c.note ? fieldText(c.note) : undefined} className="field" value={value} disabled={disabled} onChange={(e) => {
        const v = Number(e.target.value);
        if (c.loadPreset && (v === LOAD_PRESET || v === DELETE_PRESET)) {
          e.target.value = String(value);
          window.dispatchEvent(new Event(v === DELETE_PRESET ? DELETE_AGX_PRESET_EVENT : LOAD_AGX_PRESET_EVENT));
        } else onChange(v);
      }}>
        {c.optionGroups
          ? c.optionGroups.map(([group, opts]) => (
            <optgroup key={group} label={fieldText(group)}>
              {opts.map(([label, v]) => <option key={v} value={v}>{fieldText(label)}</option>)}
            </optgroup>))
          : (c.options ?? []).map(([label, v]) => <option key={v} value={v}>{fieldText(label)}</option>)}
        {c.loadPreset && <>
          {!c.options?.some(([, v]) => v === value) && value >= AGX_USER_FIRST
            && <option hidden value={value}>{profileLabel(value)}</option>}
          <optgroup label="">
            <option value={LOAD_PRESET}>{t("fields.control.loadAgxPreset")}</option>
            <option value={DELETE_PRESET} disabled={!importedProfiles().length}>{t("fields.control.deleteAgxPreset")}</option>
          </optgroup>
        </>}
      </select>
      {action}
    </div>
  );
  const options = (
    <SegmentedControl
      className="choice"
      label={fieldText(c.label)}
      disabled={disabled}
      data={{ "data-control-id": c.id }}
      value={value}
      onChange={onChange}
      options={(c.options ?? []).map(([label, v]) => {
        const Icon = c.optionIcons?.[v];
        const optLabel = fieldText(c.optionLabels?.[v] ?? label);
        return {
          value: v,
          label: <>{Icon && <Icon size={15} strokeWidth={1.8} />}{optLabel}</>,
          title: c.optionLabels?.[v] ? fieldText(label) : undefined,
        };
      })}
    />
  );
  return c.inline ? <div className="choice-row"><span>{fieldText(c.label)}</span>{options}</div> : options;
}

export function Toggle({ control: c, value, disabled, onChange }: ControlProps) {
  const m = mapOf.get(c.id);
  return (
    <label data-control-id={c.id} className={`toggle${disabled ? " disabled" : ""}`}
           title={c.note ? fieldText(c.note) : m ? t("fields.control.darktableModule", { name: fieldText(moduleName(m.op)) }) : ""}>
      <span>{fieldText(c.label)}</span>
      <input type="checkbox" className="switch" checked={value === 1} disabled={disabled}
             onChange={(e) => onChange(e.target.checked ? 1 : 0)} />
    </label>
  );
}

// the parametric curve as it will be written, over the region bands
export function CurveGraph({ values: v, histogram, mark }: {
  values: Record<string, number>; histogram: Histogram | null; mark: CurveMark | null;
}) {
  const W = 260, H = 260;
  const hist = histogramPath(histogram, W, H);
  const pts = curve(parametricOf(v));
  const d = pts.map(([x, y], k) => `${k ? "L" : "M"}${(x * W).toFixed(1)},${((1 - y) * H).toFixed(1)}`).join(" ");
  const splits = [v.tc_split1 ?? 25, v.tc_split2 ?? 50, v.tc_split3 ?? 75];
  return (
    <svg className="curve" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
      {hist && <path d={hist} className="hist" />}
      {[0.25, 0.5, 0.75].map((g) => (
        <g key={g}>
          <line x1={g * W} y1={0} x2={g * W} y2={H} className="grid" />
          <line x1={0} y1={g * H} x2={W} y2={g * H} className="grid" />
        </g>
      ))}
      {splits.map((s, i) => <line key={i} x1={(s / 100) * W} y1={0} x2={(s / 100) * W} y2={H} className="split" />)}
      <line x1={0} y1={H} x2={W} y2={0} className="identity" />
      <path d={d} className="line" />
      {mark && <CurveMarkView mark={mark} W={W} H={H} />}
    </svg>
  );
}

// the photo under the pointer on the curve: the input that, through the
// curve shown, gives the tone on screen. the display pixel is after the
// curve, so the curve is run backwards; modules after it (vignette, grain)
// shift the answer a little
export function markOnCurve(probe: Probe, v: Record<string, number>, pointMode: boolean, channel: CurveChannel): CurveMark {
  const ch = pointMode && channel !== "rgb" ? ({ r: 0, g: 1, b: 2 } as const)[channel] : null;
  const f = !pointMode ? polyline(paramCurve(parametricOf(v)))
    : ch === null ? monotone(pointsOf(v)) : channelCurve(pointsOf(v, channel));
  const x = invert(f, ch === null ? lightness(probe.rgb) : probe.rgb[ch] / 255);
  return { x, y: Math.min(1, Math.max(0, f(x))) };
}
