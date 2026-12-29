// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The Photos tab of a person's page: the app's own Filmstrip in grid mode (virtualised, the same cells, ratings and
// thumbnail loader), fed with the photos faces_person_photos lists, a page at a time as the end scrolls into view.
// Their folders are not read, so their cells are the read-only "known" cells; opening one hands its path to the app.
// Thumbnails come as fetchListedThumb finds them: the Accelerator's for the photos it serves.
import { useEffect, useMemo, useRef, useState } from "react";
import { Filmstrip } from "./Filmstrip";
import { ThumbLoader, fetchListedThumb, knownKey, type ImageEntry, type Known } from "./library";
import { t } from "./i18n";
import { peopleApi, type PersonPhoto } from "./peopleStore";

const PAGE = 400;
const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;
const known = (path: string): Known => ({
  path, filename: baseName(path), rating: 0, rejected: false, labels: 0, edited: false, width: 0, height: 0, version: 0,
  exif: { maker: "", model: "", lens: "", exposure: 0, aperture: 0, iso: 0, focal_length: 0, exposure_bias: 0, focus_distance: 0, datetime: "" },
} as unknown as Known);

export function PersonPhotos({ person, onOpen, size = 180 }: { person: number; onOpen: (path: string) => void; size?: number }) {
  const [photos, setPhotos] = useState<PersonPhoto[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [error, setError] = useState("");
  const asking = useRef(false);
  const listed = useRef(new Map<string, ImageEntry>());
  const loader = useMemo(() => new ThumbLoader(() => undefined, () => 128 * 1024 * 1024, undefined, async (key) => {
    const entry = listed.current.get(key);
    return entry ? fetchListedThumb(entry) : null;
  }), []);
  const partners = useMemo(() => new Map<number, ImageEntry[]>(), []);
  const noBadges = useMemo(() => new Map(), []);
  const ask = (offset: number) => {
    if (asking.current) return;
    asking.current = true;
    peopleApi().personPhotos(person, offset, PAGE).then((r) => {
      for (const p of r.photos) {
        const entry: ImageEntry = { ...known(p.path), imgid: p.imgid, morfphotoPreview: p.served };
        listed.current.set(knownKey(entry), entry);
      }
      setPhotos((p) => {
        if (offset === 0) return r.photos;
        const have = new Set(p.map((x) => x.path));
        return [...p, ...r.photos.filter((x) => !have.has(x.path))];
      });
      setTotal(r.total);
    }, (e) => setError(String(e))).finally(() => { asking.current = false; });
  };
  useEffect(() => { setPhotos([]); setTotal(null); setError(""); asking.current = false; ask(0); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [person]);
  const entries = useMemo(() => photos.map((p) => known(p.path)), [photos]);
  return (
    <div className="person-photos" aria-label={t("people.page.photos")}>
      {error ? <p className="people-state-line">{error}</p> : (
        <Filmstrip images={entries} stackBadges={noBadges} markPartners={partners} onMark={() => {}} pending={[]} empty={total === null ? t("people.state.loading") : t("people.page.noPhotos")} current={null}
                   gridViewKey={`person:${person}`} gridFolderKey={null} restoreSavedGrid={false} readingGrid={false}
                   loader={loader} height={150} grid gridSize={size} selection={new Set<number>()} candidate={null}
                   onPick={() => {}} onDouble={() => {}} onOpenKnown={(k) => onOpen(k.path)} onMenu={() => {}} onMeta={() => {}} onBackMenu={() => {}}
                   more={total !== null && photos.length < total ? () => ask(photos.length) : undefined} />
      )}
    </div>
  );
}
