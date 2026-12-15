// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

export type PresetMetadata = {
  title?: string;
  description?: string;
  creator?: string;
  rights?: string;
  lens_override?: string;
  rating?: number;
  labels?: number;
  location?: { latitude: number; longitude: number } | null;
  captureTime?: string;
};

export type PresetMetadataField = keyof PresetMetadata;
