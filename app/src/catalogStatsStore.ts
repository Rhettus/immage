// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The Catalog tab's data: one `catalogStats` call (through StatsApi, so the harness runs on fixtures), kept while
// the next runs, refetched at most once per 2 s when a catalog, metadata, thumbnail or faces event arrives, and
// polled every 2 s only while a job runs. It never starts a scan and never reads a file.
import { useCallback, useEffect, useRef, useState } from "react";
import type { CatalogStats } from "./bindings";
import type { StatsApi } from "./statsApi";
import { shouldPoll, throttle } from "./statsCatalog";

export const REFETCH_MS = 2000;

export interface CatalogData {
  /** the last good answer, kept (and shown) while a newer one is on the way or failed */
  stats: CatalogStats | null;
  loading: boolean;
  /** the last request failed: shown inline with a retry; old numbers stay */
  error: string | null;
  reload(): void;
}

/** `enabled` is false while another tab is showing: nothing is asked, listened to or polled until the Catalog tab is open */
export function useCatalogStats(api: StatsApi, enabled = true): CatalogData {
  const [stats, setStats] = useState<CatalogStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  const fetchRef = useRef<() => void>(() => {});

  const run = useCallback(() => {
    const mine = ++seq.current;
    api.catalog().then((s) => {
      if (mine !== seq.current) return;
      setStats(s); setError(null); setLoading(false);
    }).catch((e) => {
      if (mine !== seq.current) return;
      setError(String(e instanceof Error ? e.message : e)); setLoading(false);
    });
  }, [api]);
  fetchRef.current = run;

  useEffect(() => {
    if (!enabled) return;
    const gate = throttle(() => fetchRef.current(), REFETCH_MS);
    gate.poke();
    const off = api.onCatalogEvent(() => gate.poke());
    return () => { off(); gate.cancel(); seq.current++; };
  }, [api, enabled]);

  // jobs running: the counts move between events too
  const polling = enabled && shouldPoll(stats);
  useEffect(() => {
    if (!polling) return;
    const timer = setInterval(() => fetchRef.current(), REFETCH_MS);
    return () => clearInterval(timer);
  }, [polling]);

  const reload = useCallback(() => { setLoading(true); setError(null); fetchRef.current(); }, []);
  return { stats, loading, error, reload };
}
