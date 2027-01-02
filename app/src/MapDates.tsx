// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the Map panel's dates: Find's own Captured row, over the same filter, so the
// map, the grid and Find always say the same
import { useState } from "react";
import { FilterEditor } from "./FindEditors";
import { categoryTitle, FilterRow, summarize } from "./FindFilters";
import { clearCategory, reach, searchIn, serverPickers, type FindState } from "./findModel";
import type { ImageEntry } from "./library";
import { useLibraryFacets } from "./libraryFacets";
import { useFaceSetsVersion } from "./useFaceSets";

const NONE = { people: [], tags: [], albums: [] };

export function MapDates({ state, onChange, images, immichAvailable }: {
  state: FindState;
  onChange(next: FindState, now?: boolean): void;
  /** the photos before the filters, which the years and months are counted in */
  images: ImageEntry[];
  immichAvailable: boolean;
}) {
  const [open, setOpen] = useState(false);
  const r = reach(state.search, immichAvailable), server = serverPickers(state.search, immichAvailable);
  const library = useLibraryFacets(searchIn(state.search) === "library" && r.local, open ? "taken" : null, state.filter, state.search, useFaceSetsVersion());
  return (
    <div className="map-dates">
      <FilterRow cat="taken" place="map" title={categoryTitle("taken")} summary={summarize("taken", state, server, NONE)} open={open}
                 onToggle={() => setOpen(!open)} onClear={() => onChange(clearCategory(state, "taken"), true)}>
        <FilterEditor cat="taken" state={state} send={(next, now = true) => onChange(next, now)} images={images} local={r.local} server={server} immich={r.immich} {...NONE}
                      library={library.lists} busy={library.busy} />
      </FilterRow>
    </div>
  );
}
