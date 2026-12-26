// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// A file of the user's presets, written over only after it was read: when a
// load fails the list on screen is empty, and saving it would drop every
// preset the file holds. Only the owner of the list calls `load`; a reader
// that keeps no list of its own reads the file without it.
export function presetFile<T>(read: () => Promise<T>, write: (list: T) => Promise<unknown>) {
  // why the file may not be written; null once a load succeeded
  let failure: string | null = "";
  return {
    failure: () => failure,
    async load(): Promise<T> {
      failure = "";
      try {
        const list = await read();
        failure = null;
        return list;
      } catch (e) {
        failure = e instanceof Error ? e.message : String(e);
        throw e;
      }
    },
    save: (list: T): Promise<unknown> => failure === null ? write(list) : Promise.reject(new Error(failure)),
  };
}
