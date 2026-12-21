// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// darktable's color zones (colorzones) curves: a page each for lightness,
// chroma and hue, drawn over the "select by" axis, with a color band under it
// and the interpolation of the shown page
import { useState } from "react";
import { PointCurve } from "./PointCurve";
import { CZ_DEFAULT_RADIUS, CZ_HUE, CZ_MIN_X, CZ_PAGES, CZ_V1, czBandGradient, czCurveFn, czDefaultPoints, czEditByArea, czMinNodes, type CzPage } from "./colorzones";
import { czPointValues, czPointsOf, type Values } from "./manifest";
import { INTERPOLATIONS } from "./advancedLayout";
import { fieldText } from "./fieldText";
import { SegmentedControl } from "./SegmentedControl";
import { Toggle } from "./Controls";
import { PipetteIcon } from "./icons";
import type { PickedCurveSample } from "./ModuleCurves";
import { formatNumber, t } from "./i18n";
import type { Point } from "./tonecurve";

export function ColorZonesCurve({ values, disabled, enabled = true, picked = null, onPick, renderMask, onChange }: {
  values: Values; disabled: boolean; enabled?: boolean;
  picked?: PickedCurveSample | null;
  onPick?: () => void;
  renderMask?: (page: CzPage) => React.ReactNode;
  onChange: (entries: [string, number][]) => void;
}) {
  const [page, setPage] = useState<CzPage>(2);
  const [editByArea, setEditByArea] = useState(false);
  const [radius, setRadius] = useState(CZ_DEFAULT_RADIUS);
  const [showMask, setShowMask] = useState(false);
  const version = values.cz_version ?? 1;
  const selectBy = values.cz_channel ?? CZ_HUE;
  const periodic = selectBy === CZ_HUE;
  const points = czPointsOf(values, page);
  const type = values[`cz${page}t`] ?? 1;
  const v1 = version === CZ_V1;
  const put = (pts: Point[], withType?: number) => onChange(Object.entries(czPointValues(pts, page, withType)));
  // V1 keeps the ends mirrored on the hue axis, as colorzones.c moves them together
  const edit = (pts: Point[]) => {
    if (v1 && periodic && pts.length === points.length && pts.length > 1) {
      const last = pts.length - 1;
      if (pts[0][0] !== points[0][0] || pts[0][1] !== points[0][1]) pts[last] = [1 - pts[0][0], pts[0][1]];
      else if (pts[last][0] !== points[last][0] || pts[last][1] !== points[last][1]) pts[0] = [1 - pts[last][0], pts[last][1]];
    }
    put(pts);
  };
  const name = fieldText(CZ_PAGES[page]);
  const pickedRange: [number, number, number] | null = picked
    ? [picked.mean[selectBy], picked.min[selectBy], picked.max[selectBy]]
    : null;
  return <div className="contrast-equalizer color-zones">
    <div className="module-curve-bar">
      <SegmentedControl
        role="tablist"
        size="small"
        className="module-card-tabs"
        label={t("fields.colorZones.pages")}
        value={page}
        onChange={(v) => setPage(v as CzPage)}
        options={CZ_PAGES.map((label, i) => ({
          value: i,
          label: fieldText(label),
          ariaControls: `color-zones-tab-${i}`,
        }))}
      />
      {onPick && (
        <div className="module-curve-pickers">
          <button
            type="button"
            className="btn ch-pick-btn"
            data-control-id="adv:pick-colorzones"
            disabled={!enabled}
            title={t("darktable.pick.gui.color.from.image.ctrl.click.or.right.click.to.select.an..d6c0b74189")}
            aria-label={t("darktable.pick.color.from.image.c2b9529ae8")}
            onClick={onPick}
          >
            <PipetteIcon />
          </button>
        </div>
      )}
    </div>
    <PointCurve key={`${page}-${selectBy}-${version}`} points={points} disabled={disabled} histogram={null} guide="flat"
                pickedRange={pickedRange}
                areaEdit={editByArea ? {
                  radius,
                  onRadiusChange: setRadius,
                  apply: (pts, mx, my, r) => czEditByArea(pts, v1, periodic, mx, my, r),
                } : null}
                edit={v1 ? "free" : periodic ? "periodic" : "free"} minNodes={czMinNodes(version)} keepEnds={v1} gap={CZ_MIN_X}
                draw={(pts) => czCurveFn(type, pts, version, periodic)}
                label={t("fields.colorZones.graph", { page: name })} onChange={edit} />
    <div className={`color-zones-band${periodic ? " hue" : ""}`} aria-hidden="true"
         style={{ backgroundImage: czBandGradient(selectBy) }} />
    <Toggle
      control={{
        id: "adv:colorzones-edit-by-area",
        label: t("darktable.edit.by.area.d714b4633c"),
        note: t("darktable.edit.the.curve.nodes.by.area.710384631d"),
        min: 0, max: 1, step: 1, format: formatNumber,
      }}
      value={Number(editByArea)}
      neutral={0}
      disabled={disabled}
      values={values}
      onChange={(v) => setEditByArea(v === 1)}
    />
    {renderMask && (
      <>
        <Toggle
          control={{
            id: "adv:colorzones-mask-preview",
            label: t("darktable.display.selection.6946d1c90e"),
            min: 0, max: 1, step: 1, format: formatNumber,
          }}
          value={Number(showMask)}
          neutral={0}
          disabled={!enabled}
          values={values}
          onChange={(v) => setShowMask(v === 1)}
        />
        {showMask && enabled && renderMask(page)}
      </>
    )}
    <div className="choice-row">
      <span>{t("fields.moduleCurve.interpolation")}</span>
      <select className="field" value={type} disabled={disabled}
              onChange={(e) => put(points, Number(e.target.value))}>
        {INTERPOLATIONS.map(([label, v]) => <option key={v} value={v}>{fieldText(label)}</option>)}
      </select>
    </div>
    <div className="equalizer-heading"><span className="equalizer-hint">{t("fields.colorZones.hint")}{" "}{t("fields.curve.pointHint")}</span>
      <button disabled={disabled} onClick={() => put(czDefaultPoints(version, periodic), 1)}>{t("fields.colorZones.resetPage", { page: name })}</button></div>
  </div>;
}
