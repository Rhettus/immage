// SPDX-License-Identifier: GPL-3.0-or-later
import type { ReactNode } from "react";
import { PanelCard } from "./PanelCard";

export type TetheringSection = "session" | "camera" | "film";

export function TetheringCard({ title, open, onToggle, children }: {
  title: string;
  open: boolean;
  onToggle: (alt: boolean) => void;
  children: ReactNode;
}) {
  return <PanelCard title={title} open={open} onToggle={onToggle} keepMounted
    className="tethering-card" bodyClassName="panel-body">{children}</PanelCard>;
}
