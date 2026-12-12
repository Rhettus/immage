// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// What a cull command's error says. The Rust side names the refusals it makes itself by a key (`cull.error.*`), so
// they read in the user's language; any other error (the engine's, the disk's) is shown as sent.
import { t } from "./i18n";

export const errorText = (e: unknown): string => {
  const text = String(e);
  return /^cull\.error\.[A-Za-z]+$/.test(text) ? t(text) : text;
};
