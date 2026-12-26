// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the Film Simulation panel's Film Packs section: films from outside
// darktable's data. it opens the site that makes packs, installs one, and
// chooses which pack new edits use (filmPacksModel.ts)
import { useEffect, useRef, useState } from "react";
import { ask, open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { commands, type FilmPackIdentity, type FilmPacks } from "./commands";
import { chosenPack, missingStocks, packErrorKey, packSiteUrl, photoPack, storeFilmPack } from "./filmPacksModel";
import { formatNumber, t } from "./i18n";

export function FilmPacksSection({ refresh, disabled, on, photoDir, photoStocks, onChanged, onUseInPhoto }: {
  // changes when a download may have added a pack
  refresh: string;
  disabled: boolean; on: boolean;
  // the pack the open photo's edit renders with, and its film and paper
  photoDir?: string; photoStocks: (string | undefined)[];
  onChanged: () => void;
  onUseInPhoto: (pack: FilmPackIdentity) => void;
}) {
  const [list, setList] = useState<FilmPacks | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; warn?: boolean } | null>(null);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const failed = (e: unknown) => {
    if (live.current) setNote({ text: t(packErrorKey(e), { message: `${e}` }), warn: true });
  };
  useEffect(() => {
    let current = true;
    commands.filmPacks(null).then((l) => { if (current) setList(l); }, (e) => { if (current) failed(e); });
    return () => { current = false; };
  }, [refresh]); // eslint-disable-line react-hooks/exhaustive-deps

  // `work` gives the packs as it left them; the panel's lists follow
  const run = async (work: () => Promise<{ list: FilmPacks; text?: string } | null>) => {
    if (busy) return;
    setBusy(true);
    setNote(null);
    try {
      const done = await work();
      if (!done) return;
      storeFilmPack(done.list.chosen);
      onChanged();
      if (!live.current) return;
      setList(done.list);
      if (done.text) setNote({ text: done.text });
    } catch (e) { failed(e); }
    finally { if (live.current) setBusy(false); }
  };
  const choose = (id: string) => run(async () => ({ list: await commands.filmPacks(id) }));
  const install = () => run(async () => {
    const path = await open({ multiple: false, title: t("fields.filmPacks.install"),
                              filters: [{ name: t("fields.filmPacks.file"), extensions: ["zip", "json"] }] });
    if (typeof path !== "string") return null;
    const next = await commands.filmPacks(await commands.filmPackInstall(path));
    const n = next.packs.find((p) => p.current)?.stocks.length ?? 0;
    return { list: next, text: t("fields.filmPacks.installed", { n }) };
  });
  const remove = (id: string) => run(async () => {
    const ok = await ask(t("fields.filmPacks.removeBody"), { title: t("fields.filmPacks.removeTitle"), kind: "warning",
                         okLabel: t("fields.filmPacks.remove"), cancelLabel: t("app.action.cancel") });
    return ok ? { list: await commands.filmPackRemove(id), text: t("fields.filmPacks.removed") } : null;
  });

  const extras = list?.packs.filter((p) => p.extra) ?? [];
  const chosen = list ? chosenPack(list) : undefined;
  const missing = list && chosen ? missingStocks(list, chosen).length : 0;
  const photo = list && on ? photoPack(list, photoDir, photoStocks) : "same";
  return (
    <section className="film-packs">
      <div className="neg-sub">{t("fields.filmPacks.title")}</div>
      {list && extras.length > 0 && (
        <label className="film-pack-choice">
          <span>{t("fields.filmPacks.newEdits")}</span>
          <select className="field" data-action="film-pack" value={chosen?.id ?? ""} disabled={busy}
                  onChange={(e) => void choose(e.target.value)}>
            <option value="" disabled={!list.packs.some((p) => !p.extra)}>{t("fields.filmPacks.darktable")}</option>
            {extras.map((p) => <option key={p.id} value={p.id}>
              {t("fields.filmPacks.pack", { id: p.id, n: formatNumber(p.stocks.length) })}</option>)}
          </select>
        </label>
      )}
      {missing > 0 && <p className="note-plain warn">{t("fields.filmPacks.missing", { n: missing })}</p>}
      {photo === "lacks" && <p className="note-plain">{t("fields.filmPacks.photoLacks")}</p>}
      {photo === "canUse" && (
        <>
          <p className="note-plain">{t("fields.filmPacks.photoOther")}</p>
          <div className="neg-step">
            <button type="button" className="btn small" data-action="film-pack-photo" disabled={disabled || busy}
                    onClick={() => onUseInPhoto(list!.current!)}>{t("fields.filmPacks.useInPhoto")}</button>
          </div>
        </>
      )}
      <div className="neg-step">
        <button type="button" className="btn small" data-action="film-pack-site"
                onClick={() => void openUrl(packSiteUrl(list)).catch(failed)}>{t("fields.filmPacks.getMore")}</button>
        <button type="button" className="btn small" data-action="film-pack-install" disabled={busy}
                onClick={() => void install()}>{t("fields.filmPacks.install")}</button>
        {chosen?.added && (
          <button type="button" className="btn small" data-action="film-pack-remove" disabled={busy}
                  onClick={() => void remove(chosen.id)}>{t("fields.filmPacks.removeButton")}</button>
        )}
      </div>
      {note && <p className={`note-plain${note.warn ? " warn" : ""}`} role="status">{note.text}</p>}
    </section>
  );
}
