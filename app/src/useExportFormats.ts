// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// which export formats and bit depths this engine can write: asked once, when
// the Export dialog first opens (the engine probes on that first call and
// keeps the answer). The dialog paints with every format until it arrives
import { useEffect, useState } from "react";
import { commands } from "./commands";
import type { FormatSupport } from "./exportSettings";

let asked: Promise<FormatSupport> | null = null;

// null when the engine could not say: today's lists stay
export const exportSupport = (): Promise<FormatSupport> =>
  asked ??= commands.exportFormats().then((r) => r.formats as FormatSupport).catch(() => { asked = null; return null; });

export function useExportFormats(): FormatSupport {
  const [support, setSupport] = useState<FormatSupport>(null);
  useEffect(() => {
    let live = true;
    void exportSupport().then((r) => { if (live) setSupport(r); });
    return () => { live = false; };
  }, []);
  return support;
}
