// SPDX-License-Identifier: GPL-3.0-or-later
import { useId, type ReactNode } from "react";
import { Chevron, Collapse } from "./Collapse";

export type TetheringSection = "session" | "camera" | "capture" | "film";

export function TetheringCard({ title, open, onToggle, children }: {
  title: string;
  open: boolean;
  onToggle: (alt: boolean) => void;
  children: ReactNode;
}) {
  const id = useId();
  return <section className="panel tethering-card" aria-labelledby={id + "-title"}>
    <button id={id + "-title"} type="button" className="panel-title"
      aria-expanded={open} aria-controls={id} onClick={event => onToggle(event.altKey)}>
      {title}<Chevron open={open} />
    </button>
    <Collapse open={open} keepMounted>
      <div id={id} className="panel-body" inert={!open}>{children}</div>
    </Collapse>
  </section>;
}
