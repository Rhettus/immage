// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the stars a photo shows and exports: a rejected photo keeps its stars in the library (the engine reports them) but shows
// none, so every display, export and click on the stars reads them through this
export const shownRating = (photo: { rating: number; rejected: boolean }): number => (photo.rejected ? 0 : photo.rating);

// the change a click on star `n` makes: the star again clears the stars, and any star un-rejects
export const starMeta = (photo: { rating: number; rejected: boolean }, n: number): { rating: number; rejected: false } =>
  ({ rating: shownRating(photo) === n ? 0 : n, rejected: false });

export const LABEL_COLORS = ["#e5484d", "#f5c518", "#46a758", "#3e7bfa", "#9b5de5"];
