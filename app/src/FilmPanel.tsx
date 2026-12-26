// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the Film Simulation panel: darktable's spektrafilm, a spectral model of a
// film exposed, developed and printed, or scanned. one stepped panel: while
// the module is off its first step converts the photo, downloading the data
// pack on first use, turning Film Simulation on or starting from a preset;
// the other steps stay locked until then. once on, that step hides and the
// film and paper, the controls most photos need, and the rest of darktable's
// tabs folded under Advanced follow (spektrafilm.ts)
import { useEffect, useState } from "react";
import type { Control } from "./manifest";
import { Chevron, Collapse } from "./Collapse";
import { GuidedSteps, openStep, useStepOpen, type Step } from "./GuidedSteps";
import { Tile } from "./Presets";
import { autoPaper, availablePresets, filmOf, PAPER_AUTO, PAPER_SCAN, paperOf, presetLabel, type FetchStatus,
         DIFFUSION_FILTERS, type Stock, type Stocks } from "./spektrafilm";
import { FilmPacksSection } from "./FilmPacks";
import type { FilmPackIdentity } from "./commands";
import { t } from "./i18n";
import { fieldText } from "./fieldText";

// darktable's tabs, as the folds under Advanced
const ADVANCED: { title: string; ids: string[]; print?: boolean }[] = [
  { title: "Development", ids: ["development_min", "film_gamma_factor", "film_gamma_factor_fast",
                                "film_gamma_factor_slow", "film_developer_exhaustion"] },
  { title: "DIR Couplers", ids: ["couplers_amount", "couplers_inhibition_same", "couplers_inhibition_inter",
                                 "couplers_diffusion_um", "couplers_tail_um", "couplers_tail_weight"] },
  { title: "Lens Diffusion", ids: ["diffusion_scale", "diffusion_warmth"] },
  { title: "Print", print: true, ids: ["print_development_min", "print_gamma_r", "print_gamma_g", "print_gamma_b",
                                       "preflash_exposure", "preflash_m_shift", "preflash_y_shift"] },
  { title: "Print Diffusion", print: true, ids: ["print_diffusion_on", "print_diffusion_filter_family",
    "print_diffusion_strength", "print_diffusion_scale", "print_diffusion_warmth"] },
  { title: "Grain", ids: ["grain_uniformity", "grain_sublayer_scale", "grain_density_min", "grain_blur",
                          "grain_dye_cloud", "grain_usm_sigma", "grain_usm_amount"] },
  { title: "Halation", ids: ["halation_scale", "scatter_amount", "scatter_scale", "boost_ev", "boost_range",
                             "protect_ev"] },
  { title: "Scanner", ids: ["output_scale", "scan_blur", "scan_usm_sigma", "scan_usm_amount", "glare_percent",
                            "scan_black_correction", "scan_black_level", "scan_white_correction",
                            "scan_white_level"] },
  { title: "Color Science", ids: ["adaptation_bandwidth", "adaptation_surface", "gamut_compress"] },
];
const id = (field: string) => `sf_${field}`;

// the steps by what decides which can be opened, for the tiles wanted
const stepLayout = (on: boolean, slide: boolean, scan: boolean) => [
  { id: "convert", hidden: on }, { id: "stock", locked: !on }, { id: "paper", locked: !on, skipped: slide },
  { id: "exposure", locked: !on }, { id: "color", locked: !on, hidden: scan }, { id: "grain", locked: !on },
  { id: "darkroom", locked: !on },
];

// the controls the advanced section renders, for its edited dot; the print
// folds are hidden for a scan
export const filmAdvancedIds = (values: Record<string, number>): string[] =>
  ADVANCED.filter((g) => !g.print || values.sf_scan_film !== 1).flatMap((g) => g.ids.map(id));

// the stocks under headings, as darktable's lists file them
const groups = (stocks: Stock[], printing: boolean): [string, [string, number][]][] => {
  const of = (bw: boolean, positive: boolean) => stocks.filter((s) => s.printing === printing && s.bw === bw
    && (printing || s.positive === positive)).map((s): [string, number] => [s.name, s.hash]);
  const g: [string, [string, number][]][] = printing
    ? [["Color", of(false, false)], ["Black & White", of(true, false)]]
    : [["Color Negative", of(false, false)], ["Color Slide", of(false, true)],
       ["Black & White Negative", of(true, false)], ["Black & White Positive", of(true, true)]];
  return g.filter(([, list]) => list.length);
};

// the keys of the tiles the panel shows, for the preview cache: a film's by
// its hash, a paper's by the film it is printed with and its pick
export const filmTileKey = (hash: number) => `film:${hash}`;
export const paperTileKey = (film: number, pick: number) => `paper:${film}:${pick}`;

export function FilmPanel({ values, disabled, on, stocks, fetch, onDownload, onCancel, onTurnOn, onPreset,
                            checking, onCheck, onUpdate, onFilm, onPaper, renderControl,
                            darkroomChanged, preview, onWant, onHover, onPacks, onUsePack }: {
  // the pack for new edits changed; the open photo takes that pack
  onPacks: () => void; onUsePack: (pack: FilmPackIdentity) => void;
  darkroomChanged: boolean;
  preview: (key: string) => ImageBitmap | undefined;
  onWant: (keys: string[]) => void;
  // a tile under the pointer, previewed over the photo
  onHover: (key: string | null) => void;
  values: Record<string, number>; disabled: boolean; on: boolean;
  stocks: Stocks | null; fetch: FetchStatus | null;
  checking: boolean; onCheck: () => void; onUpdate: () => void;
  onDownload: () => void; onCancel: () => void;
  onTurnOn: () => void; onPreset: (name: string) => void;
  onFilm: (hash: number) => void; onPaper: (pick: number) => void;
  renderControl: (id: string, override?: Partial<Control>, onChange?: (v: number) => void,
                  value?: number) => React.ReactNode;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  // the preset last applied stays shown: a menu that snapped back to its
  // placeholder would, stepped with the arrow keys (each step a change),
  // apply its first preset over and over
  const [preset, setPreset] = useState("");
  const fold = (title: string) => setOpen((o) => {
    const next = new Set(o);
    if (!next.delete(title)) next.add(title);
    return next;
  });
  const [stepOpen, setStepOpen] = useStepOpen("film");
  // only the open step's tiles are rendered
  const allStocks = stocks?.stocks ?? [];
  const scan = values.sf_scan_film === 1;
  const film = filmOf(allStocks, values.sf_film_hash ?? 0, scan);
  const slide = !!film?.positive;
  const stepNow = openStep(stepLayout(on, slide, scan), stepOpen);
  const wanted = !on ? [] : stepNow === "stock" ? allStocks.filter((x) => !x.printing).map((x) => filmTileKey(x.hash))
    : stepNow === "paper" ? [PAPER_AUTO, PAPER_SCAN, ...allStocks.filter((x) => x.printing).map((x) => x.hash)]
        .map((p) => paperTileKey(film?.hash ?? 0, p)) : [];
  const wantedKey = wanted.join(",");
  useEffect(() => { onWant(wanted); }, [wantedKey]);
  useEffect(() => () => { onWant([]); onHover(null); }, []);
  const running = fetch?.state === "running";
  const credit = (
    <p className="note-plain">spektrafilm by Andrea Volpato, in darktable; its film data is under CC BY-SA 4.0 and
      shared with darktable on this computer.</p>
  );
  if (!stocks) return <div className="panel film"><section><p className="note-plain">{t("fields.film.reading")}</p></section></div>;
  const hasPack = stocks.pack && stocks.stocks.length > 0;
  const auto = autoPaper(stocks.stocks, film);
  const paper = paperOf(stocks.stocks, values.sf_paper_hash ?? 0, film);
  const presets = availablePresets(stocks);
  const presetMenu = presets.length > 0 && (
    <div className="choice-row">
      <span>{t("fields.film.preset")}</span>
      <select className="field" data-action="film-preset" value={on ? preset : ""} disabled={disabled}
              onChange={(e) => { setPreset(e.target.value); if (e.target.value) onPreset(e.target.value); }}>
        <option value="">{on ? t("fields.film.applyPreset") : t("fields.film.startPreset")}</option>
        {["Film", "Look", ""].map((group) => {
          const list = presets.filter((p) => presetLabel(p.name).group === group);
          const opts = list.map((p) => <option key={p.name} value={p.name}>
            {group ? fieldText(presetLabel(p.name).label) : fieldText("Default")}</option>);
          return group ? <optgroup key={group} label={t(`fields.film.group.${group.toLowerCase()}`)}>{opts}</optgroup> : opts;
        })}
      </select>
    </div>
  );
  const shown = (field: string) => (scan && ["print_exposure_ev", "print_auto_exposure", "print_contrast",
    "filter_m", "filter_y"].includes(field) ? null : renderControl(id(field)));
  const tile = (key: string, name: string, picked: boolean, click: () => void, title = name) => (
    <button key={key} type="button" className={`tile${picked ? " on" : ""}`} title={title} disabled={disabled}
            data-tile={key} aria-pressed={picked}
            onMouseEnter={() => { if (!disabled) onHover(key); }} onMouseLeave={() => onHover(null)}
            onClick={() => { onHover(null); click(); }}>
      <Tile bitmap={preview(key)} /><span className="tile-name">{name}</span>
    </button>
  );
  const num = (v: number | undefined, d: number) => (v ?? 0).toFixed(d);
  const signed = (v: number | undefined, d: number) => `${(v ?? 0) > 0 ? "+" : ""}${num(v, d)}`;
  const paperPick = scan ? PAPER_SCAN : values.sf_paper_hash ? paper?.hash ?? PAPER_AUTO : PAPER_AUTO;
  const paperName = scan ? t("fields.film.scanned") : paperPick === PAPER_AUTO ? t("fields.film.autoPaper") : paper?.name ?? "";
  const printTile = (pick: number, name: string, title?: string) =>
    tile(paperTileKey(film?.hash ?? 0, pick), name, paperPick === pick, () => onPaper(pick), title);
  const locked = !on;
  const lockNote = hasPack ? t("fields.film.convertFirst") : t("fields.film.downloadFirst");
  const steps: Step[] = [
    { id: "convert", title: t("fields.film.convert"), hidden: on,
      summary: hasPack ? t("fields.film.convertSummary") : t("fields.film.downloadSummary"),
      content: !hasPack ? (
        <>
          <p className="note-plain">{t("fields.film.intro")}</p>
          {running ? (
            <>
              <div className="progress"><div className="bar" style={{ width: `${Math.max(0, fetch.progress) * 100}%` }} /></div>
              <p className="note-plain">{fetch.message}</p>
              <button className="btn small" onClick={onCancel}>{t("fields.film.cancel")}</button>
            </>
          ) : (
            <>
              <button className="btn small" disabled={disabled} onClick={onDownload}>
                {fetch?.state === "failed" ? t("fields.film.tryAgain") : t("fields.film.download")}</button>
              {fetch?.state === "failed" && <p className="note-plain">{t("fields.film.downloadFailed", { message: fetch.message })}</p>}
            </>
          )}
        </>
      ) : (
        <>
          <p className="note-plain">{t("fields.film.description")}</p>
          <div className="neg-step">
            <button className="btn small primary" disabled={disabled} onClick={onTurnOn}>{t("fields.film.convertToFilm")}</button>
          </div>
          {presetMenu}
        </>
      ) },
    { id: "stock", title: t("fields.film.stock"), locked, lockNote, summary: `${film?.name ?? ""} · ${slide ? t("fields.film.scanned") : paperName}`,
      content: (
        <>
          {presetMenu}
          {groups(stocks.stocks, false).map(([title, list]) => (
            <div key={title}>
              <div className="tile-group">{fieldText(title)}</div>
              <div className="tile-grid">
                {list.map(([name, hash]) => tile(filmTileKey(hash), name, film?.hash === hash, () => onFilm(hash)))}
              </div>
            </div>
          ))}
        </>
      ) },
    { id: "paper", title: t("fields.film.paper"), locked, lockNote, skipped: slide,
      summary: slide ? t("fields.film.slideScanned") : scan ? t("fields.film.noneScan")
        : paperPick === PAPER_AUTO ? t("fields.film.autoWith", { name: auto?.name ?? "" }) : paperName,
      content: (
        <>
          <div className="tile-grid">
            {printTile(PAPER_AUTO, auto ? t("fields.film.autoWith", { name: auto.name }) : t("fields.film.auto"))}
            {printTile(PAPER_SCAN, t("fields.film.noneScan"))}
          </div>
          {groups(stocks.stocks, true).map(([title, list]) => (
            <div key={title}>
              <div className="tile-group">{fieldText(title)}</div>
              <div className="tile-grid">{list.map(([name, hash]) => printTile(hash, name))}</div>
            </div>
          ))}
        </>
      ) },
    { id: "exposure", title: t("fields.film.exposure"), locked, lockNote,
      summary: `${t("fields.film.exposure") } ${signed(values.sf_exposure_ev, 1)} · ${t("fields.film.push")} ${signed(values.sf_push_pull_stops, 0)}`,
      content: (
        <>
          {shown("exposure_ev")}
          {shown("push_pull_stops")}
          {shown("print_exposure_ev")}
          {shown("print_auto_exposure")}
          {shown("print_contrast")}
          {shown("output_luminance_boost")}
        </>
      ) },
    { id: "color", title: t("fields.film.color"), hidden: scan, locked, lockNote, summary: `M ${signed(values.sf_filter_m, 0)} · Y ${signed(values.sf_filter_y, 0)}`,
      content: <>{shown("filter_m")}{shown("filter_y")}</> },
    { id: "grain", title: t("fields.film.grainGlow"), locked, lockNote,
      summary: `${values.sf_grain_on === 1 ? `${t("fields.film.grain")} ${num(values.sf_grain_amount, 2)}` : t("fields.film.grainOff")} · `
        + `${values.sf_halation_on === 1 ? `${t("fields.film.halation")} ${num(values.sf_halation_amount, 2)}` : t("fields.film.halationOff")}`
        + (values.sf_diffusion_on === 1
          ? ` · ${fieldText(DIFFUSION_FILTERS.find(([, n]) => n === values.sf_diffusion_filter_family)?.[0] ?? "")} ${num(values.sf_diffusion_strength, 2)}`
          : ""),
      content: (
        <>
          {renderControl(id("grain_on"))}
          {values.sf_grain_on === 1 && renderControl(id("grain_amount"))}
          {values.sf_grain_on === 1 && renderControl(id("grain_granularity"))}
          {renderControl(id("halation_on"))}
          {values.sf_halation_on === 1 && renderControl(id("halation_amount"))}
          {renderControl(id("diffusion_on"))}
          {values.sf_diffusion_on === 1 && renderControl(id("diffusion_filter_family"))}
          {values.sf_diffusion_on === 1 && renderControl(id("diffusion_strength"))}
        </>
      ) },
    { id: "darkroom", title: t("fields.film.darkroom"), locked, lockNote,
      summary: `${t("fields.film.darkroomSummary")}${darkroomChanged ? ` · ${t("fields.film.changed")}` : ""}`,
      content: (
        <div className="section-body">
          {ADVANCED.filter((g) => !g.print || !scan).map((g) => (
            <div key={g.title}>
              <div className="neg-sub fold" onClick={() => fold(g.title)}>{fieldText(g.title)}<Chevron open={open.has(g.title)} /></div>
              <Collapse open={open.has(g.title)}>
                <div>{g.ids.map((f) => renderControl(id(f)))}</div>
              </Collapse>
            </div>
          ))}
        </div>
      ) },
  ];
  return (
    <div className="panel film">
      {on && <div className="film-format">{renderControl(id("film_format_mm"))}</div>}
      <GuidedSteps steps={steps} open={stepOpen} onOpen={setStepOpen} />
      {hasPack && (
        <section>
          {running ? (
            <>
              {!checking && <div className="progress"><div className="bar" style={{ width: `${Math.max(0, fetch.progress) * 100}%` }} /></div>}
              <p className="note-plain" role="status">{checking ? t("fields.film.checkingData") : fetch.message}</p>
              <button className="btn small" onClick={onCancel}>{t("fields.film.cancel")}</button>
            </>
          ) : (
            <>
              <button className="btn small" disabled={disabled}
                      onClick={fetch?.available_version != null ? onUpdate : onCheck}>
                {fetch?.available_version
                  ? t("fields.film.downloadDataVersion", { version: fetch.available_version })
                  : t(fetch?.available_version != null ? "fields.film.downloadUpdate" : "fields.film.checkDataUpdates")}
              </button>
              {fetch?.state === "done" && (fetch.available_version == null || checking) && (
                <p className="note-plain" role="status">
                  {t(!checking ? "fields.film.dataInstalled" : fetch.available_version == null
                    ? "fields.film.dataCurrent" : "fields.film.dataUpdateAvailable")}
                </p>
              )}
              {fetch?.state === "failed" && (
                <p className="note-plain" role="status">
                  {t(checking ? "fields.film.dataCheckFailed" : "fields.film.downloadFailed", { message: fetch.message })}
                </p>
              )}
            </>
          )}
        </section>
      )}
      <FilmPacksSection refresh={`${stocks.pack?.dir}/${fetch?.state}`} disabled={disabled} on={on} photoDir={stocks.pack?.dir}
                        photoStocks={[film?.stock, scan || !values.sf_paper_hash ? undefined : paper?.stock]}
                        onChanged={onPacks} onUseInPhoto={onUsePack} />
      {credit}
    </div>
  );
}
