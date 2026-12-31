// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

/** Whether a failed place search only needs the user's Geoapify key (map_search.rs has the message). */
export const needsPlaceKey = (message: string): boolean =>
  /(?:missing|required|add).*(?:geoapify|api.?key)|(?:geoapify|api.?key).*(?:missing|required|settings)/i.test(message);
