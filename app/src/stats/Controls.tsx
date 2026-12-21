// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { SegmentedControl } from "../SegmentedControl";

export function Seg<T extends string>({ value, options, onChange, label, disabled }: {
  value: T; options: { id: T; label: string; disabled?: boolean }[]; onChange(v: T): void; label: string; disabled?: boolean;
}) {
  return (
    <SegmentedControl
      inline
      className="st-seg"
      label={label}
      value={value}
      disabled={disabled}
      onChange={onChange}
      options={options.map((o) => ({ value: o.id, label: o.label, disabled: o.disabled }))}
    />
  );
}
