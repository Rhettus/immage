// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { useId } from "react";
import { fieldText } from "./fieldText";

const width = 256;
const height = 112;
const samples = 128;

export function ColorBalanceRangeGraph({ shadows, highlights, fulcrum }: {
  shadows: number; highlights: number; fulcrum: number;
}) {
  const axis = useId();
  // The pinned Color Balance RGB graph plots opacity_masks in perceptual Y.
  const shadowWeight = 2 + 2 * shadows;
  const highlightWeight = 2 + 2 * highlights;
  const denominator = shadowWeight ** 2 + highlightWeight ** 2;
  const midtoneWeight = denominator ? shadowWeight ** 2 * highlightWeight ** 2 / denominator : 0;
  const gray = Math.max(fulcrum ** 0.4101205819200422, Number.EPSILON);
  const points = Array.from({ length: samples + 1 }, (_, index) => {
    const offset = index / samples - gray;
    const shadow = 1 / (1 + Math.exp(offset / gray * shadowWeight));
    const highlight = 1 / (1 + Math.exp(-offset / gray * highlightWeight));
    const midtone = Math.exp(-(offset ** 2) * midtoneWeight / 4) * (1 - shadow) ** 2 * (1 - highlight) ** 2 * 8;
    return [shadow, midtone, highlight];
  });

  return <svg className="curve color-balance-range-graph" viewBox="0 0 256 122"
              data-curve="colorbalancergb" role="img" aria-label={fieldText("Luminance ranges")}>
    <defs>
      <linearGradient id={axis}>
        <stop stopColor="black" />
        <stop offset="1" stopColor="white" />
      </linearGradient>
    </defs>
    <path className="grid" d="M0 28H256 M0 56H256 M0 84H256 M64 0V112 M128 0V112 M192 0V112" />
    {[0.5, 0.75, 1].map((opacity, channel) => (
      <polyline key={channel} data-range={channel} fill="none" stroke="var(--text)" strokeWidth="2"
                opacity={opacity} points={points.map((point, index) =>
                  `${index * width / samples},${height * (1 - Math.min(point[channel], 1))}`).join(" ")} />
    ))}
    <rect y="116" width={width} height="6" fill={`url(#${axis})`} />
  </svg>;
}
