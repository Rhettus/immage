// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// how the Map view draws the world: MapLibre styles over the tiles map_tiles.rs
// serves. they name no address and no font file: the page asks Rust for tiles
// (tripScene.ts), and with no `glyphs` MapLibre draws the names in the app's own
// font, so nothing but tiles comes from a server
import type { LayerSpecification, SourceSpecification, StyleSpecification } from "maplibre-gl";

export type MapLook = "dark" | "light" | "satellite";
export type MapProjection = "globe" | "mercator";
export const MAP_LOOKS: readonly MapLook[] = ["dark", "light", "satellite"];

/** the scheme of every map request, answered by `serveTiles` in tripScene.ts */
export const MAP_SCHEME = "immage-map";

interface Colors { land: string; water: string; green: string; ice: string; border: string; road: string; name: string; halo: string; sky: number }
const COLORS: Record<MapLook, Colors> = {
  dark: { land: "#2b2e35", water: "#13151a", green: "#2f343a", ice: "#3a3e47", border: "#565b66", road: "#3c404a", name: "#b4b8c1", halo: "#13151a", sky: 1 },
  light: { land: "#f3f2ee", water: "#c3d0d9", green: "#e4ebdc", ice: "#ffffff", border: "#a9a6a0", road: "#ffffff", name: "#4a4d54", halo: "#ffffff", sky: 0.5 },
  satellite: { land: "#0b1a30", water: "#0b1a30", green: "#0b1a30", ice: "#0b1a30", border: "#ffffff", road: "#ffffff", name: "#ffffff", halo: "#000000", sky: 1 },
};

const OSM = "© OpenStreetMap contributors";
const CREDITS: Record<MapLook, string> = {
  dark: `OpenFreeMap © OpenMapTiles ${OSM}`,
  light: `OpenFreeMap © OpenMapTiles ${OSM}`,
  satellite: `Sentinel-2 cloudless by EOX (Copernicus Sentinel data 2016 & 2017) · OpenFreeMap © OpenMapTiles ${OSM}`,
};
/** what must be readable on the map and in every video of it: the licenses ask for it */
export const mapCredit = (look: MapLook) => CREDITS[look];

// the family as the app loads it, and no "Poppins Medium" before it for a heavier weight: Linux finds a stand-in for a
// font it does not know, and the web view then never comes to the second name
export const FONT = ["Poppins"];

export function mapStyle(look: MapLook, projection: MapProjection, language: string): StyleSpecification {
  const c = COLORS[look], photo = look === "satellite";
  const sources: Record<string, SourceSpecification> = {
    world: { type: "vector", tiles: [`${MAP_SCHEME}://vector/{z}/{x}/{y}`], maxzoom: 14 },
  };
  // the interface's language, then Latin letters, then whatever the place has
  const text = ["coalesce", ["get", `name:${language.split("-")[0]}`], ["get", "name:latin"], ["get", "name"]] as unknown as string;
  const names = (id: string, from: string, filter: unknown, size: unknown, extra: Record<string, unknown> = {}): LayerSpecification => ({
    id, type: "symbol", source: "world", "source-layer": from, filter, ...extra,
    layout: { "text-field": text, "text-font": FONT, "text-size": size, "text-max-width": 8, "text-padding": 3,
              // on its place, or beside it where a pin is: below first, further down for a large one (the pins keep their room, `-room` in tripScene.ts)
              "text-variable-anchor-offset": ["center", [0, 0], "top", [0, 1.65], "top", [0, 2.4], "top", [0, 3.3], "bottom", [0, -1.65], "left", [1.7, 0], "right", [-1.7, 0]],
              "symbol-sort-key": ["coalesce", ["get", "rank"], 99] },
    paint: { "text-color": c.name, "text-halo-color": c.halo, "text-halo-width": 1.2, "text-halo-blur": 0.4 },
  }) as LayerSpecification;
  const layers: LayerSpecification[] = [{ id: "land", type: "background", paint: { "background-color": c.land } }];
  if (photo) {
    sources.satellite = { type: "raster", tiles: [`${MAP_SCHEME}://satellite/{z}/{x}/{y}`], tileSize: 256, maxzoom: 14 };
    layers.push({ id: "satellite", type: "raster", source: "satellite",
                  // sand and not bright yellow for deserts, which the pictures have overexposed.
                  // no fade: under a stopped clock, as when a video is made, it would never end
                  paint: { "raster-fade-duration": 0, "raster-hue-rotate": -10, "raster-saturation": -0.36, "raster-brightness-max": 0.8 } });
  } else {
    layers.push(
      { id: "green", type: "fill", source: "world", "source-layer": "landcover", filter: ["in", ["get", "class"], ["literal", ["wood", "grass", "farmland"]]],
        paint: { "fill-color": c.green, "fill-opacity": ["interpolate", ["linear"], ["zoom"], 4, 0, 8, 1] } },
      { id: "ice", type: "fill", source: "world", "source-layer": "landcover", filter: ["==", ["get", "class"], "ice"], paint: { "fill-color": c.ice } },
      { id: "water", type: "fill", source: "world", "source-layer": "water", filter: ["!=", ["get", "brunnel"], "tunnel"], paint: { "fill-color": c.water } },
      { id: "river", type: "line", source: "world", "source-layer": "waterway", minzoom: 8, paint: { "line-color": c.water, "line-width": 1 } },
      { id: "road", type: "line", source: "world", "source-layer": "transportation", minzoom: 7,
        filter: ["in", ["get", "class"], ["literal", ["motorway", "trunk", "primary", "secondary", "tertiary", "minor"]]],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": c.road, "line-width": ["interpolate", ["exponential", 1.5], ["zoom"], 7, 0.5, 14, ["match", ["get", "class"], ["motorway", "trunk", "primary"], 5, 2]] } },
      { id: "building", type: "fill", source: "world", "source-layer": "building", minzoom: 14, paint: { "fill-color": c.road, "fill-opacity": 0.6 } });
  }
  const border = (id: string, level: unknown, width: number, opacity: number, minzoom: number): LayerSpecification => ({
    id, type: "line", source: "world", "source-layer": "boundary", minzoom,
    filter: ["all", ["==", ["get", "admin_level"], level], ["!=", ["get", "maritime"], 1]],
    paint: { "line-color": c.border, "line-width": width, "line-opacity": opacity },
  }) as LayerSpecification;
  layers.push(border("region", 4, 0.5, photo ? 0.25 : 0.5, 4), border("country", 2, 0.9, photo ? 0.5 : 1, 0));
  const place = (...of: string[]) => ["in", ["get", "class"], ["literal", of]];
  layers.push(
    names("name-village", "place", place("village", "suburb", "neighbourhood"), 11, { minzoom: 11.5 }),
    names("name-town", "place", place("town"), 12, { minzoom: 8 }),
    names("name-city", "place", ["all", place("city"), ["<=", ["coalesce", ["get", "rank"], 99], ["step", ["zoom"], 3, 5, 6, 7, 99]]],
          ["interpolate", ["linear"], ["zoom"], 4, 11, 10, 15], { minzoom: 3.5 }),
    names("name-country", "place", ["all", place("country"), ["<=", ["coalesce", ["get", "rank"], 99], ["step", ["zoom"], 2, 1.5, 3, 3, 99]]],
          ["interpolate", ["linear"], ["zoom"], 1, 10, 6, 14], { maxzoom: 7 }));
  return {
    version: 8, sources, layers, projection: { type: projection },
    // the glow of the air around the globe, gone by the time the map is close
    sky: { "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, c.sky, 5, c.sky * 0.9, 7, 0] },
  };
}
