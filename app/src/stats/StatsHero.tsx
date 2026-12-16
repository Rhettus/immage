// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { t } from "../i18n";
import { useThumb } from "../statsThumbs";
import { nf, richParts, stars } from "../statsFormat";
import type { PhotoRef, StatsResponse } from "../statsTypes";
import { Bold } from "./Section";

function Fig({ photo, src }: { photo: PhotoRef | null; src: string | null }) {
  return (
    <figure>
      {src && <img src={src} alt="" draggable={false} />}
      {photo && photo.rating > 0 && src && <span className="st-pill amber st-star">{stars(photo.rating)}</span>}
    </figure>
  );
}

/** Up to three of the best frames from the gear rows: the page's picture of what the numbers are about. */
export function heroPhotos(r: StatsResponse | null): (PhotoRef | null)[] {
  const out: PhotoRef[] = [];
  const seen = new Set<string>();
  for (const p of [...(r?.cameras?.bodies ?? []).map((b) => b.cover), ...(r?.lenses?.lenses ?? []).map((l) => l.cover)]) {
    if (p && !seen.has(p.path)) { seen.add(p.path); out.push(p); }
    if (out.length === 3) break;
  }
  return [out[0] ?? null, out[1] ?? null, out[2] ?? null];
}

/** The page's headline, a sentence about the library, and a mosaic. Its height does not depend on the data. */
export function StatsHero({ response, loading, firstRun, catalog }: {
  response: StatsResponse | null; loading: boolean; firstRun?: boolean;
  /** the Library Index tab's words in the same hero: `body` is null while the numbers are not in (the skeleton lines) */
  catalog?: { eyebrow: string; title: string; titleEm: string; body: string | null };
}) {
  const o = response?.overview;
  const first = o?.firstYear, last = o?.lastYear;
  const years = first != null && last != null ? Math.max(1, last - first + 1) : 0;
  const body = o && !firstRun
    ? t("stats.hero.body", { photos: t("stats.hero.nPhotos", { n: o.photos, count: nf(o.photos) }), folders: t("stats.hero.nFolders", { n: o.folders, count: nf(o.folders) }),
        bodies: t("stats.hero.nBodies", { n: o.gear.bodies, count: nf(o.gear.bodies) }), lenses: t("stats.hero.nLenses", { n: o.gear.lenses, count: nf(o.gear.lenses) }),
        years: t("stats.hero.nYears", { n: Math.max(years, 1), count: nf(Math.max(years, 1)) }), top: t("stats.hero.nTop", { n: o.matches.top, count: nf(o.matches.top) }) })
    : "";
  const photos = heroPhotos(response);
  const pictures = [useThumb(photos[0]), useThumb(photos[1]), useThumb(photos[2])];
  const bare = pictures.every((p) => !p);
  return (
    <header className={`st-hero${catalog ? " st-hero-cat" : ""}`} id="st-top">
      <div className="st-hero-text">
        <div className="st-eyebrow">{catalog ? catalog.eyebrow : firstRun || !o ? t("stats.hero.eyebrowEmpty") : t("stats.hero.eyebrow", { n: o.photos, count: nf(o.photos) })}</div>
        <h1>{catalog ? catalog.title : t("stats.hero.title")} <em>{catalog ? catalog.titleEm : t("stats.hero.titleEm")}</em></h1>
        <p className="st-hero-body">
          {catalog ? (catalog.body === null ? <><i className="st-sk st-sk-line" /><i className="st-sk st-sk-line" /><i className="st-sk st-sk-line short" /></> : <Bold parts={richParts(catalog.body)} />)
            : firstRun ? t("stats.hero.bodyEmpty")
            : loading || !o ? <><i className="st-sk st-sk-line" /><i className="st-sk st-sk-line" /><i className="st-sk st-sk-line" /><i className="st-sk st-sk-line short" /></>
            : <Bold parts={richParts(body)} />}
        </p>
      </div>
      <div className={`st-mosaic${bare ? " bare" : ""}`} aria-hidden={bare}>
        {photos.map((p, i) => <Fig key={i} photo={p} src={pictures[i]} />)}
      </div>
    </header>
  );
}
