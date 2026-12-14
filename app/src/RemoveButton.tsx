// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the one way a row in a side card is removed: a small X at the row's end,
// shown while the pointer or the keyboard is on the row, so lists read as
// names and not as a column of crosses
import type { MouseEvent } from "react";
import { X } from "lucide-react";

export function RemoveButton({ label, onClick, disabled, className }: {
  label: string;
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button type="button" className={`remove-button${className ? ` ${className}` : ""}`}
            title={label} aria-label={label} disabled={disabled}
            onClick={(e) => { e.stopPropagation(); onClick(e); }}>
      <X size={14} strokeWidth={2} aria-hidden="true" />
    </button>
  );
}
