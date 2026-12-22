// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// an AI command run with its model installed, downloaded on first use. a
// model whose unpack was cut short keeps its config.json, so it passes
// ai_model_ensure and never loads; the engine's "cannot load the '<id>'
// model" then downloads it again, once, and the command runs again
import { commands } from "./commands";

// Face masks' model (engine/facemask.c), and the error when it is missing
export const FACE_MODEL = "mask-face-parsing";
export const FACE_MODEL_MISSING = "face-model-missing";

// a model Immage downloads only with the user's consent in Preferences (Face
// masks): it is never fetched here. `missing` is the error when it is not
// installed
export async function withInstalledModel<T>(id: string, missing: string, run: () => Promise<T>): Promise<T> {
  if (!(await commands.aiModelStatus(id)).installed) throw Error(missing);
  return run();
}

export async function withModel<T>(id: string, run: () => Promise<T>): Promise<T> {
  await commands.aiModelEnsure(id);
  try {
    return await run();
  } catch (e) {
    if (!String(e).includes(`cannot load the '${id}' model`)) throw e;
    await commands.aiModelReinstall(id);
    return run();
  }
}
