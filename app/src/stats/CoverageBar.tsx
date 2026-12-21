// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// A segmented coverage bar: done, pending, not scanned, failed, skipped on a network, in that fixed order. Each
// segment has its own pattern (solid, stripes, dots, cross-hatch, hatch) as well as its colour, and the counts
// are printed beside the bar, so colour is never the only cue. The track has a fixed height and the segments only
// change their flex share, so a refresh moves nothing around it.
import { t } from "../i18n";
import { SEGMENTS, type Segment, type SegmentId } from "../statsCatalog";
import { nf } from "../statsFormat";

export function CoverageBar({ parts, label, unknown }: { parts: Segment[]; label: string; unknown?: boolean }) {
  const any = parts.some((p) => p.n > 0);
  return (
    <div className={`st-cbar${unknown ? " unknown" : ""}`} role="img" aria-label={label}>
      {unknown || !any ? null : parts.filter((p) => p.n > 0).map((p) => (
        <i key={p.id} className={`st-cs-${p.id}`} style={{ flexGrow: p.share }} title={t(`stats.cat.seg.count.${p.id}`, { count: nf(p.n) })} />
      ))}
    </div>
  );
}

/** the five swatches, always all drawn, so the legend never changes with the data */
export function CoverageLegend() {
  return (
    <ul className="st-clegend" aria-label={t("stats.cat.legend")}>
      {SEGMENTS.map((id: SegmentId) => <li key={id}><i className={`st-cs-${id}`} aria-hidden="true" />{t(`stats.cat.seg.${id}`)}</li>)}
    </ul>
  );
}
