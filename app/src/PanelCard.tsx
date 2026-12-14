// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// a side card: its title row, the buttons on that row, the chevron, and the
// body easing open and shut. every card in the side panels is drawn by these,
// so they fold, look and take the keyboard the same way
import { useId, type HTMLAttributes, type MouseEvent, type ReactNode } from "react";
import { Chevron, Collapse } from "./Collapse";

// a click on the row folds the card, except one on a control in it
const onControl = (e: MouseEvent<HTMLElement>, label: HTMLElement | null) => {
  const hit = (e.target as HTMLElement).closest("button, a, input, select, textarea, label, [role=button], [role=menu]");
  return !!hit && hit !== label && e.currentTarget.contains(hit);
};

// The title row. With onToggle it folds: the whole row is the click target,
// and the title is a button so Tab reaches it and Enter or Space folds it.
// Alt-click passes alt, which folds the other cards as the panels expect.
export function PanelHead({ title, open, onToggle, controls, className, children }: {
  title: ReactNode;
  open?: boolean;
  onToggle?: (alt: boolean) => void;
  controls?: string;
  className?: string;
  children?: ReactNode;
}) {
  const foldable = !!onToggle;
  return (
    <div className={`panel-title${open ? " open" : ""}${foldable ? " foldable" : ""}${className ? ` ${className}` : ""}`}
         onClick={foldable ? (e) => {
           const label = e.currentTarget.querySelector<HTMLElement>(":scope > .panel-title-label");
           if (!onControl(e, label)) onToggle!(e.altKey);
         } : undefined}>
      {foldable
        ? <button type="button" className="panel-title-label" aria-expanded={!!open} aria-controls={open ? controls : undefined}>{title}</button>
        : <span className="panel-title-label">{title}</span>}
      {children}
      {foldable && <Chevron open={!!open} />}
    </div>
  );
}

// An icon button on a title row. label names it for screen readers and is
// the tooltip unless a longer hint is given.
export function PanelAction({ label, hint, onClick, disabled, on, className, children }: {
  label: string;
  hint?: string;
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
  disabled?: boolean;
  on?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button type="button" className={`panel-action${on ? " on" : ""}${className ? ` ${className}` : ""}`}
            title={hint ?? label} aria-label={label} aria-pressed={on} disabled={disabled}
            onClick={(e) => { e.stopPropagation(); onClick(e); }}>{children}</button>
  );
}

// A whole card: the head, its actions, and a body that eases open and shut.
// keepMounted keeps the body's state while folded, for forms.
export function PanelCard({ title, open, onToggle, actions, headClassName, bodyClassName, keepMounted, children, className, ...rest }: {
  title: ReactNode;
  open: boolean;
  onToggle: (alt: boolean) => void;
  actions?: ReactNode;
  headClassName?: string;
  bodyClassName?: string;
  keepMounted?: boolean;
  children: ReactNode;
} & Omit<HTMLAttributes<HTMLElement>, "title" | "children" | "onToggle">) {
  const id = useId();
  return (
    <section className={`panel${className ? ` ${className}` : ""}`} {...rest}>
      <PanelHead title={title} open={open} onToggle={onToggle} controls={id} className={headClassName}>{actions}</PanelHead>
      <Collapse open={open} keepMounted={keepMounted}>
        <div id={id} className={bodyClassName} inert={keepMounted && !open ? true : undefined}>{children}</div>
      </Collapse>
    </section>
  );
}
