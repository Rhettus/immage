// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Dev-only harness for the Map panel: the real MapPanel over made-up photos.
//
//   /harness/map.html?trip=world&theme=dark&tiles=net
//
//   trip   world (default) | city | one | undated | none | pacific (over the date line)
//   tiles  none (default: every tile fails, as offline) | net (from the map servers) | names (the trip's places as cities, and nothing else)
//   look   dark (default) | light | satellite        theme  a built-in theme id
// `window.trip` is the panel's state store, for a test to read the pick.
import "./tauriShim";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/poppins/400.css";
import "@fontsource/poppins/500.css";
import "@fontsource/poppins/600.css";
import "../src/styles.css";
import { stopJob, useJobs } from "../src/background";
import { MapPanel, type Thumbs } from "../src/MapPanel";
import type { ImageEntry } from "../src/library";
import { BUILTIN_THEMES, THEME_TOKENS } from "../src/themes";
import { setTrip, tripState, useTrip } from "../src/tripStore";
import type { MapLook } from "../src/mapStyles";

const q = new URLSearchParams(location.search);
const theme = BUILTIN_THEMES.find((t) => t.id === q.get("theme")) ?? BUILTIN_THEMES[0];
for (const token of THEME_TOKENS) document.documentElement.style.setProperty(`--${token}`, theme.colors[token]);
document.documentElement.style.colorScheme = theme.colorScheme;
document.body.style.cssText = "margin:0;background:var(--window);color:var(--text)";

const TRIPS: Record<string, [string, string, number, number, number, number][]> = {   // name, country, lat, lng, first day, photos
  world: [["Lisbon", "PT", 38.72, -9.14, 3, 48], ["Marrakech", "MA", 31.63, -7.99, 7, 112], ["Cairo", "EG", 30.04, 31.24, 12, 67], ["Reykjavík", "IS", 64.15, -21.94, 18, 205]],
  city: [["Alfama", "PT", 38.712, -9.13, 3, 9], ["Belém", "PT", 38.697, -9.206, 4, 12], ["Parque das Nações", "PT", 38.768, -9.094, 5, 5]],
  one: [["Lisbon", "PT", 38.72, -9.14, 3, 3]],
  pacific: [["Suva", "FJ", -18.14, 178.44, 3, 5], ["Apia", "WS", -13.83, -171.77, 6, 7], ["Papeete", "PF", -17.54, -149.57, 9, 4]],
  none: [],
};
const name = q.get("trip") ?? "world";
const trip = TRIPS[name === "undated" ? "world" : name];
let id = 0;
const images = trip.flatMap(([, , latitude, longitude, day, count]) => Array.from({ length: count }, (_, n) => ({
  imgid: ++id, path: `/p/${id}.ORF`, filename: `${id}.ORF`, rating: n === 1 ? 5 : 0, rejected: false, labels: 0, edited: false, width: 6000, height: 4000,
  location: { latitude: latitude + Math.sin(n) * 0.0008, longitude: longitude + Math.cos(n * 2) * 0.0008 },
  exif: { datetime: name === "undated" ? "" : `2026:05:${String(day + Math.floor(n / 60)).padStart(2, "0")} ${String(8 + Math.floor((n % 60) / 6)).padStart(2, "0")}:${String((n % 6) * 10).padStart(2, "0")}:00` },
}) as unknown as ImageEntry));
images.push({ ...images[0], imgid: ++id, location: null, exif: {} } as unknown as ImageEntry);

// a vector tile (Mapbox Vector Tile 2) with one layer, `place`: a city for each place of the trip that is in it
function cities(z: number, x: number, y: number): ArrayBuffer {
  const num = (n: number): number[] => n < 128 ? [n] : [n % 128 + 128, ...num(Math.floor(n / 128))];
  const part = (field: number, body: number[]) => [...num(field * 8 + 2), ...num(body.length), ...body], text = (s: string) => [...new TextEncoder().encode(s)];
  const inside = trip.flatMap(([city, , lat, lng]) => {
    const r = lat * Math.PI / 180, px = ((lng + 180) / 360 * 2 ** z - x) * 4096, py = ((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2 * 2 ** z - y) * 4096;
    return px >= 0 && px < 4096 && py >= 0 && py < 4096 ? [{ city, px: Math.floor(px), py: Math.floor(py) }] : [];
  });
  return new Uint8Array(part(3, [...part(1, text("place")),
    ...inside.flatMap(({ px, py }, i) => part(2, [...part(2, [0, 0, 1, i + 1, 2, inside.length + 1]), 24, 1, ...part(4, [9, ...num(px * 2), ...num(py * 2)])])),
    ...part(3, text("class")), ...part(3, text("name")), ...part(3, text("rank")), ...part(4, part(1, text("city"))), ...inside.flatMap(({ city }) => part(4, part(1, text(city)))), ...part(4, [40, 1]),
    40, ...num(4096), 120, 2])).buffer;
}

const VERSION = fetch("https://tiles.openfreemap.org/planet").then((r) => r.json()).then((d) => d.tiles[0] as string);
VERSION.catch(() => {});
(window as unknown as { __TAURI_INTERNALS__: { invoke: unknown } }).__TAURI_INTERNALS__.invoke = async (cmd: string, a: Record<string, never>) => {
  if (cmd.startsWith("plugin:event|")) return 1;
  if (cmd === "place_names") return (a.points as [number, number][]).map(([lat, lng]) => {
    const t = trip.find((p) => Math.hypot(p[2] - lat, p[3] - lng) < 0.05);
    return { name: t?.[0] ?? null, country: t?.[1] ?? null };
  });
  if (cmd === "map_source_tile" && q.get("tiles") === "net") {
    const { source, z, x, y } = a as unknown as Record<string, string>;
    const url = source === "satellite" ? `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/${z}/${y}/${x}.jpg`
      : (await VERSION).replace("{z}", z).replace("{x}", x).replace("{y}", y);
    const r = await fetch(url);
    if (!r.ok) throw new Error(String(r.status));
    return r.arrayBuffer();
  }
  if (cmd === "map_source_tile" && q.get("tiles") === "names" && String(a.source) === "vector") return cities(Number(a.z), Number(a.x), Number(a.y));
  // a video: its frames are kept on the window, for a test to look at
  const w = window as unknown as { frames: string[]; finished: boolean; canceled: boolean };
  if (cmd === "trip_export_begin") { w.frames = []; w.finished = w.canceled = false; return { id: 1, path: "/v/Spring.mp4" }; }
  if (cmd === "trip_export_frame") { if (Number(a.n) !== w.frames.length) throw new Error("out of order"); w.frames.push(a.jpeg); if (q.has("hang")) await new Promise(() => {}); return null; }
  if (cmd === "trip_export_finish") { w.finished = true; return null; }
  if (cmd === "trip_export_cancel") { w.canceled = true; return null; }
  throw new Error("harness: no Tauri");
};

const pictures = new Map<number, ImageBitmap>(), watching = new Map<number, Set<() => void>>();
const thumbs: Thumbs = {
  get: (i) => pictures.get(i),
  request: (ids) => ids.forEach((i) => {
    if (pictures.has(i)) return;
    const c = new OffscreenCanvas(480, 320), x = c.getContext("2d")!, sky = x.createLinearGradient(0, 0, 0, 320);
    sky.addColorStop(0, `hsl(${i * 37} 60% 45%)`); sky.addColorStop(1, `hsl(${i * 37 + 40} 70% 75%)`);
    x.fillStyle = sky; x.fillRect(0, 0, 480, 320);
    x.fillStyle = `hsl(${i * 37} 30% 20%)`; x.beginPath(); x.moveTo(0, 320); x.lineTo(150, 150); x.lineTo(260, 260); x.lineTo(360, 180); x.lineTo(480, 320); x.fill();
    pictures.set(i, c.transferToImageBitmap());
    queueMicrotask(() => watching.get(i)?.forEach((on) => on()));
  }),
  watch: (i, on) => { const s = watching.get(i) ?? new Set(); s.add(on); watching.set(i, s); return () => { s.delete(on); }; },
};

setTrip({ look: (q.get("look") as MapLook) ?? "dark", projection: "globe", pick: null, large: false });
Object.assign(window, { trip: { state: tripState, set: setTrip }, images });
function Page() {
  const [list, setList] = useState(images);
  Object.assign(window, { drop: (from: number, to: number) => setList((l) => l.filter((_, at) => at < from || at >= to)), rate: (n: number) => setList((l) => l.map((i, at) => (at === n ? { ...i, rating: 4 } : { ...i }))) });
  const [slot, setSlot] = useState<HTMLElement | null>(null), { large } = useTrip(), jobs = useJobs();
  Object.assign(window, { stopVideo: () => jobs.forEach(stopJob) });
  return (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 340px", gap: 8, height: "100vh", padding: 8, boxSizing: "border-box" }}>
      <section className="center" id="center">{large && <div className="map-large" ref={setSlot} />}</section>
      <aside className="right" id="panel" style={{ width: 340, overflow: "auto" }}><div className="panel-head"><h1>Map</h1></div>
        <div className="panel-body" style={{ padding: "0 12px" }}><MapPanel images={list} thumbs={thumbs} largeSlot={slot} folder="Spring" /></div></aside>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<StrictMode><Page /></StrictMode>);
