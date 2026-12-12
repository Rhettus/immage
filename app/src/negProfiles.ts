// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the profiles the Negative panel's menus list. negadoctor takes the log of
// the working space's values, so a curved working space bends the film
// densities, and HDR (PQ, HLG), Lab, XYZ, infrared and test profiles do not
// describe a scan. Advanced mode's color input card lists every profile.
// The engine's ids (`_profile_id`, session.c) are the profile type + 1 for a
// built-in profile and 256 + a hash of the file name for an ICC file; 0 is
// "Default for Photo"

// dt_colorspaces_color_profile_type_t (darktable/src/common/colorspaces.h)
const T = {
  FILE: 0, XYZ: 5, LAB: 6, INFRARED: 7, STANDARD_MATRIX: 11, ENHANCED_MATRIX: 12, BRG: 15,
  LIN_REC709: 3, LIN_REC2020: 4, PROPHOTO_RGB: 21,
  PQ_REC2020: 22, HLG_REC2020: 23, PQ_P3: 24, HLG_P3: 25,
} as const;

export type ProfileRole = "input" | "working";

// what a conversion sets when no profile was ever chosen in the menus:
// linear Rec2020 as working profile, and as input profile for camera raws. A camera matrix as input leaves camera scans of
// color negatives with a cast that Temp and Tint cannot reach
export const NEG_DEFAULT_PROFILE = T.LIN_REC2020 + 1;
export type ProfileOption = [string, number];

// the darktable profile type of a menu id, or null for Default for Photo
export function profileType(id: number): number | null {
  if (id === 0) return null;
  return id < 256 ? id - 1 : T.FILE;
}

const INPUT_HIDDEN: Set<number> = new Set([
  T.LAB, T.XYZ, T.INFRARED, T.BRG, T.PQ_REC2020, T.HLG_REC2020, T.PQ_P3, T.HLG_P3,
]);
const CAMERA_MATRICES: Set<number> = new Set([T.STANDARD_MATRIX, T.ENHANCED_MATRIX]);
const WORKING_SHOWN: Set<number> = new Set([T.LIN_REC709, T.LIN_REC2020, T.PROPHOTO_RGB, T.FILE]);

// whether the menu lists a profile. Default for Photo and the photo's current
// profile always stay, so nothing changes under the user
export function negativeProfileShown(role: ProfileRole, id: number, raw: boolean, current?: number): boolean {
  const type = profileType(id);
  if (type === null || id === current) return true;
  if (role === "working") return WORKING_SHOWN.has(type);
  return !INPUT_HIDDEN.has(type) && (raw || !CAMERA_MATRICES.has(type));
}

export function negativeProfiles(role: ProfileRole, list: ProfileOption[], raw: boolean, current?: number): ProfileOption[] {
  return list.filter(([, id]) => negativeProfileShown(role, id, raw, current));
}

// the menu with "Default for Photo" (id 0) renamed by `label` to say which
// profile it resolves to; unchanged when the list does not hold that profile
export function nameDefaultProfile(list: ProfileOption[], defaultId: number | undefined,
                                   label: (profile: string) => string): ProfileOption[] {
  const target = defaultId ? list.find(([, v]) => v === defaultId)?.[0] : undefined;
  return target === undefined ? list : list.map(([name, id]): ProfileOption => id === 0 ? [label(target), 0] : [name, id]);
}
