// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Telling the user an Auto Cull ended while Immage is in the background: the
// taskbar entry asks for attention (flash, dock bounce) and the system shows a
// notification with the result. Nothing happens while the window is focused.
// The window and the notifier are reached through `NotifyApi`, so the logic
// runs under node tests. This is the only file that knows the notification
// plugin: dropping the feature is removing it, its call in background.ts,
// `tauri-plugin-notification` in Cargo.toml and main.rs, and the capability.

// the system is told only when the run ended in a background window
export const wantsAttention = (focused: boolean) => !focused;

export type NotifyApi = {
  isFocused: () => Promise<boolean>;
  requestAttention: () => Promise<void>;
  // whether notifications may be shown (always on Windows and Linux; macOS asks once)
  permitted: () => Promise<boolean>;
  send: (title: string, body: string, icon?: string) => Promise<void>;
  // an absolute path to the app icon where the system needs one (Linux: a dev run or an
  // AppImage has no installed icon to find by name); undefined leaves it to the system
  icon?: () => Promise<string | undefined>;
};

// returns whether the system was told; never throws (no window, denied, no daemon)
export async function notifyCullEnded(api: NotifyApi, title: string, body: string): Promise<boolean> {
  try {
    if (!wantsAttention(await api.isFocused())) return false;
  } catch { return false; }
  let told = false;
  try { await api.requestAttention(); told = true; } catch { /* the notification may still work */ }
  try {
    if (await api.permitted()) {
      let icon: string | undefined;
      try { icon = await api.icon?.(); } catch { /* the system's own icon lookup remains */ }
      await api.send(title, body, icon); told = true;
    }
  } catch { /* denied or no notification service: the flash and the card remain */ }
  return told;
}

// the real thing; macOS asks for permission here, where the user is looking (a run starting)
export async function askNotifyPermission(): Promise<void> {
  try {
    const n = await import("@tauri-apps/plugin-notification");
    if (!(await n.isPermissionGranted())) await n.requestPermission();
  } catch { /* the notification is skipped at the end */ }
}
