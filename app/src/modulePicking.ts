// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// which card button's picker is waiting for the photo. App starts and ends
// every pick in one place (setWbPicking) but is not told which button asked:
// the button marks its press here, and a pick that starts during the press is
// its own. A pick started any other way lights no button
import { useCallback, useId, useSyncExternalStore } from "react";

let pressed: string | null = null;
let active: string | null = null;
let cancel: (() => void) | null = null;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const set = (id: string | null, stop: (() => void) | null) => {
  cancel = stop;
  if (active === id) return;
  active = id;
  for (const fn of listeners) fn();
};

export const pickStarted = (stop: () => void) => set(pressed, stop);
export const pickEnded = () => set(null, null);

// a button that may start a pick: whether its pick is waiting, and the press
// around its own handler. pressing it again ends the pick
export function usePickButton() {
  const id = useId();
  const on = useSyncExternalStore(subscribe, () => active === id);
  const press = useCallback((run: () => void) => {
    if (active === id) { cancel?.(); return; }
    pressed = id;
    try { run(); } finally { pressed = null; }
  }, [id]);
  return { on, press };
}
