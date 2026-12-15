// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// a group inside a card, folding under its heading: gray, with the disclosure
// arrow on its start side (› shut, ⌄ open) where the card's title has its
// chevron at the end, and an optional count. the adjustment panels' sections,
// the masks' sections, Collections and the preset lists all fold with this
import type { HTMLAttributes, MouseEvent, ReactNode } from "react";
import { Chevron } from "./Collapse";
import { formatNumber } from "./i18n";

export function GroupHeading({ label, open, onToggle, count, extra, controls, className, ...rest }: {
  label: ReactNode;
  open: boolean;
  onToggle: (alt: boolean, e: MouseEvent<HTMLButtonElement>) => void;
  count?: number;
  extra?: ReactNode;
  controls?: string;
  className?: string;
} & Omit<HTMLAttributes<HTMLHeadingElement>, "onToggle" | "children">) {
  return (
    <h3 className={`group-heading${className ? ` ${className}` : ""}`} {...rest}>
      <button type="button" aria-expanded={open} aria-controls={open ? controls : undefined}
              onClick={(e) => onToggle(e.altKey, e)}>
        <Chevron open={open} />
        <span className="group-heading-label">{label}</span>
        {extra}
        {count !== undefined && <span className="count">{formatNumber(count)}</span>}
      </button>
    </h3>
  );
}
