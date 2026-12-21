// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Standard segmented button selector: a recessed, bordered tray with a raised
// active pill. Uses radiogroup/radio semantics with roving tabindex and
// RTL-aware arrow-key navigation by default, or tablist/tab when switching
// panels (role="tablist").
import type { KeyboardEvent, ReactNode } from "react";

export type SegmentedOption<T extends string | number> = {
  value: T;
  label: ReactNode;
  disabled?: boolean;
  /** Focusable but non-selectable (e.g. a gated option whose tooltip/description stays reachable by keyboard). */
  blocked?: boolean;
  title?: string;
  ariaLabel?: string;
  ariaDescribedBy?: string;
  ariaControls?: string;
  id?: string;
  className?: string;
  /** Extra data-* attributes on the option button (e.g. { "data-genre": "quick" }). */
  data?: Record<string, string | undefined>;
};

export type SegmentedControlProps<T extends string | number> = {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  /** Accessible name for the group (use either label or labelledBy). */
  label?: string;
  labelledBy?: string;
  title?: string;
  /** "small" uses compact micro typography; "default" matches the Folder and Culling selectors. */
  size?: "default" | "small";
  /** Allow options to wrap onto multiple rows. */
  wrap?: boolean;
  /** Disable the whole control. */
  disabled?: boolean;
  /** Semantic role: "radiogroup" (default) for value selection, "tablist" for panel tabs, "group" for action/zoom strips. */
  role?: "radiogroup" | "tablist" | "group";
  /** Render as a <span> with inline-flex when placed inline (e.g. Navigator zoom strip). */
  inline?: boolean;
  className?: string;
  id?: string;
  /** Extra data-* attributes on the container (e.g. { "data-export-field": "bpp" }). */
  data?: Record<string, string | undefined>;
};

export function SegmentedControl<T extends string | number>({
  options,
  value,
  onChange,
  label,
  labelledBy,
  title,
  size = "default",
  wrap = false,
  disabled = false,
  role = "radiogroup",
  inline = false,
  className,
  id,
  data,
}: SegmentedControlProps<T>) {
  const isTabs = role === "tablist";
  const isGroup = role === "group";
  const itemRole = isTabs ? "tab" : isGroup ? undefined : "radio";
  const hasActive = options.some((o) => o.value === value);

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const step =
      e.code === "ArrowDown" ? 1
      : e.code === "ArrowUp" ? -1
      : e.code === "ArrowRight" ? (rtl ? -1 : 1)
      : e.code === "ArrowLeft" ? (rtl ? 1 : -1)
      : e.code === "Home" ? "home"
      : e.code === "End" ? "end"
      : 0;
    if (!step) return;
    const selector = itemRole ? `button[role="${itemRole}"]:not(:disabled)` : "button:not(:disabled)";
    const btns = [...e.currentTarget.querySelectorAll<HTMLButtonElement>(selector)];
    if (btns.length === 0) return;
    const at = btns.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    e.preventDefault();
    e.stopPropagation();
    const next =
      step === "home" ? btns[0]
      : step === "end" ? btns[btns.length - 1]
      : btns[(at + step + btns.length) % btns.length];
    next.focus();
    if (!isGroup && next.getAttribute("aria-disabled") !== "true") next.click();
  };

  const cls = [
    "segmented",
    size === "small" ? "small" : "",
    wrap ? "wrap" : "",
    inline ? "inline" : "",
    disabled ? "disabled" : "",
    className ?? "",
  ].filter(Boolean).join(" ");

  const items = options.map((opt, idx) => {
    const active = opt.value === value;
    const isBlocked = !!opt.blocked;
    const isDisabled = disabled || !!opt.disabled;
    const btnCls = [active ? "active" : "", isBlocked ? "blocked" : "", opt.className ?? ""].filter(Boolean).join(" ") || undefined;
    const tabIndex = isGroup ? undefined : (active || (!hasActive && idx === 0) ? 0 : -1);
    const itemAria = isTabs
      ? { "aria-selected": active, "aria-controls": opt.ariaControls }
      : isGroup
        ? { "aria-pressed": hasActive ? active : undefined }
        : { "aria-checked": active };

    return (
      <button
        key={String(opt.value)}
        id={opt.id}
        type="button"
        role={itemRole}
        {...itemAria}
        aria-label={opt.ariaLabel}
        aria-disabled={isBlocked ? true : undefined}
        aria-describedby={opt.ariaDescribedBy}
        disabled={isDisabled}
        tabIndex={tabIndex}
        title={opt.title}
        className={btnCls}
        data-value={String(opt.value)}
        {...opt.data}
        onClick={() => {
          if (!isDisabled && !isBlocked) onChange(opt.value);
        }}
      >
        {opt.label}
      </button>
    );
  });

  const Tag = inline ? "span" : "div";
  return (
    <Tag
      id={id}
      className={cls}
      role={role}
      aria-label={label}
      aria-labelledby={labelledBy}
      aria-disabled={disabled || undefined}
      title={title}
      onKeyDown={onKeyDown}
      {...data}
    >
      {items}
    </Tag>
  );
}
