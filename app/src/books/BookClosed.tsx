// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The closed book as an object on the table, seen from a little above and
// turned three-quarters to its spine: the front cover (the page as it prints,
// title set in the book's type) on its board, the rounded spine with the title
// down it when the printed spine carries one, the block of pages at the head
// with its headband, the back behind and its shadow on the table. Its
// thickness follows the page count and binding. It straightens before it
// opens (`flat`) and settles back when closed. Turned round (`spin`), it shows
// its back board, the fore-edge of its pages and its head.
import type { ReactNode } from "react";
import type { Book, BookBinding } from "../bindings";

/** Paper per leaf and each board, in mm: what a printer's book of that binding measures, near enough. */
const PAPER_MM: Record<BookBinding, number> = { hardcover: 0.16, layflat: 0.7, softcover: 0.12, zine: 0.1 };
const BOARD_MM: Record<BookBinding, number> = { hardcover: 2.6, layflat: 2.6, softcover: 0.35, zine: 0.15 };
/** How far a hard cover's boards stand past the pages, in mm. */
const OVERHANG_MM = 3;

export function closedThickness(binding: BookBinding, pages: number, pxPerMm: number, width: number): number {
  const mm = Math.ceil(pages / 2) * PAPER_MM[binding] + 2 * BOARD_MM[binding];
  // more than true, so a thin book still shows its block of pages at a glance, but not
  // past 12% of its width unless it is that thick: a small page (a half postcard) has
  // many pixels to the mm, and the exaggerated block would stand out of the stage
  const truly = mm * pxPerMm;
  return Math.round(Math.max(width * 0.06, Math.min(truly * 2.4, Math.max(truly, width * 0.12))));
}

/** A spine thinner than this carries no words when printed (0.4 in, as the cover export uses). */
const SPINE_WORDS_MM = 10.16;

/** The angle the book rests at: turned to its spine, seen from a little above. */
export const REST = { yaw: 32, pitch: -8 };

export function BookClosed({ binding, width, height, pages, pxPerMm, flat, front, title, back, spin, spinning }: {
  binding: BookBinding; width: number; height: number; pages: number; pxPerMm: number;
  /** straightened, as it is just before it opens */
  flat: boolean;
  /** the cover page itself, at `width` by `height` */
  front: ReactNode;
  /** the title down the spine; none for the back */
  title?: string;
  /** what the back board shows, seen from behind */
  back?: ReactNode;
  /** turned round by hand, in degrees (`REST` when not) */
  spin?: { yaw: number; pitch: number };
  /** followed the pointer: no easing */
  spinning?: boolean;
}) {
  const hard = binding === "hardcover" || binding === "layflat";
  const t = closedThickness(binding, pages, pxPerMm, width);
  const board = hard ? Math.max(3, Math.round(t * 0.16)) : 1;
  const over = hard ? Math.max(2, Math.round(OVERHANG_MM * pxPerMm)) : 0;
  // a hard cover's spine is wide enough for words at any count (its boards alone are near 0.4 in);
  // a soft cover's only once the pages make it so
  const words = !!title?.trim() && (hard || Math.ceil(pages / 2) * PAPER_MM[binding] + 2 * BOARD_MM[binding] >= SPINE_WORDS_MM);
  return (
    <div className={`bk-closed ${hard ? "hard" : "soft"} ${binding}${flat ? " flat" : ""}${spinning ? " spinning" : ""}`}
         style={{ width, height, ["--t" as string]: `${t}px`, ["--board" as string]: `${board}px`, ["--over" as string]: `${over}px`,
                  ["--yaw" as string]: `${(spin ?? REST).yaw}deg`, ["--pitch" as string]: `${(spin ?? REST).pitch}deg`,
                  // the shadow behind the book belongs to the side facing us: it fades as the book turns away
                  ["--floor" as string]: `${Math.max(0, Math.cos((((spin ?? REST).yaw - REST.yaw) * Math.PI) / 180))}` }}>
      <div className="bk-closed-floor" aria-hidden="true" />
      <div className="bk-closed-back" aria-hidden="true">{back}</div>
      <div className="bk-closed-spine" aria-hidden="true">{words && <span className="bk-closed-spine-title">{title}</span>}</div>
      <div className="bk-closed-fore" aria-hidden="true"><div className="bk-closed-block" /></div>
      <div className="bk-closed-head" aria-hidden="true"><div className="bk-closed-block" /></div>
      <div className="bk-closed-front">
        {front}
        <div className="bk-closed-light" aria-hidden="true" />
      </div>
    </div>
  );
}

/** The outside of the back board: the cover's cloth (or a soft cover's card) with the title small at its foot. */
export function BackCover({ book }: { book: Book }) {
  return (
    <div className={`bk-backcover ${book.binding}`}>
      <span className="bk-backcover-title">{book.title}</span>
    </div>
  );
}
