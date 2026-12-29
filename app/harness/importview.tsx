// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Dev-only harness for the import screen: ImportView with the real importer
// (immporter/) over a scripted card.
//
//   /harness/importview.html?theme=dark&lang=fr
//
//   theme  a built-in theme id
//   lang   an interface language
//
// window.__h: `emit(event, payload)` sends the importer an event, `items` is
// the card, `calls` every command the importer sent. Pictures are asked for
// under /harness-img/ (thumb/<key>, preview/<gen>/<id>); the driver answers
// them (verify/import-lightbox.test.mjs, with Playwright).
type Payload = Record<string, unknown>;
const listeners = new Map<number, string>();
const callbacks = new Map<number, (e: unknown) => void>();
const calls: [string, Payload][] = [];
let nextId = 1;

const NAMES: [string, "raw" | "jpeg" | "video", string[]][] = [["ORF", "raw", ["ORF", "JPG"]], ["ORF", "raw", ["ORF"]], ["JPG", "jpeg", ["JPG"]]];
const STATUS = ["new", "new", "new", "in_destination", "new", "deleted", "new", "in_immich", "new", "new", "manually_imported", "new"];
const items = Array.from({ length: 48 }, (_, id) => {
  const [, kind, exts] = NAMES[id % NAMES.length];
  const stem = `PC16${String(631 + id).padStart(4, "0")}`;
  const status = STATUS[id % STATUS.length];
  return {
    id, name: `${stem}.${exts[0]}`, dir: "DCIM/100OMSYS", size: 21_400_000 + id * 13_000,
    files: exts.map((e) => ({ name: `${stem}.${e}`, size: 11_000_000, kind: e === "JPG" ? "jpeg" : "raw", status, existing: null, immich: null })),
    capture: `2026-12-${id < 26 ? "16" : "17"}T0${7 + (id % 3)}:${String(id).padStart(2, "0")}:00`, fileTime: null, dateSource: "exif", camera: "OM-1 Mark II",
    thumb: `t${id}`, thumbFailed: false, status, kind, durationSecs: null, width: null, height: null,
    flag: id === 2 ? "pick" : id === 4 ? "reject" : null, rating: id === 1 ? 3 : id === 6 ? 5 : 0,
  };
});
const GB = 1024 ** 3;
const answers: Record<string, (a: Payload) => unknown> = {
  list_volumes: () => [
    { name: "OM SYSTEM", mountPoint: "/media/OM", total: 128 * GB, available: 71 * GB, removable: true, fileSystem: "exfat", hasDcim: true },
    { name: "Photos", mountPoint: "/media/photos", total: 4000 * GB, available: 1210 * GB, removable: false, fileSystem: "ext4", hasDcim: false },
  ],
  list_folders: (a) => a.path === "/media/OM" ? [{ name: "DCIM", path: "/media/OM/DCIM", photos: 0, hasChildren: true }]
    : a.path === "/media/OM/DCIM" ? [{ name: "100OMSYS", path: "/media/OM/DCIM/100OMSYS", photos: 48, hasChildren: false }] : [],
  scan_source: (a) => ({ gen: 1, root: a.path, items }),
  get_settings: () => ({ destRoot: "/media/photos/Library", backupEnabled: true, backupRoot: "/media/photos/Backup" }),
  list_granted_destinations: () => ["/media/photos/Library", "/media/photos/Backup"],
  example_path: () => ({ path: "2026/December/PC160631.ORF", fromItem: true }),
  test_immich: () => ({ ok: true, version: "3.2.0", keyName: "import", hasAssetRead: true, samplePath: null, error: null }),
  get_immich_settings: () => ({ enabled: true, url: "https://photos.example", acceptInvalidCerts: false, matchPath: false, pathPrefix: "", hasKey: true, requiredPermission: "asset.read" }),
};
const w = window as unknown as Record<string, unknown>;
w.__TAURI_INTERNALS__ = {
  convertFileSrc: (path: string, protocol: string) => `/harness-img/${protocol}/${path}`,
  transformCallback: (cb: (e: unknown) => void) => { callbacks.set(nextId, cb); return nextId++; },
  metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
  invoke: async (cmd: string, a: Payload = {}) => {
    if (cmd === "plugin:event|listen") { listeners.set(a.handler as number, a.event as string); return a.handler; }
    if (cmd.startsWith("plugin:event|")) return null;
    const own = cmd.replace("plugin:immporter|", "");
    if (own === cmd) throw new Error("harness: no Tauri");
    calls.push([own, a]);
    return answers[own]?.(a) ?? null;
  },
};
w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
const emit = (event: string, payload: unknown) => {
  for (const [id, name] of listeners) if (name.endsWith(event)) callbacks.get(id)?.({ event: name, id, payload });
};
w.__h = { emit, items, calls };

const { ready, settings } = await import("../src/settings");
await ready;
const q = new URLSearchParams(location.search);
if (q.get("lang")) settings.set("immage.language", q.get("lang")!);
const { runImport } = await import("./importviewApp");
await runImport(q);
export {};
