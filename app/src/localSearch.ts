// SPDX-License-Identifier: GPL-3.0-or-later
import { commands } from "./commands";
import { nativeSearchArgs, type ImmichSearch } from "./immich";
import type { Filter } from "./filter";
import type { ImageEntry } from "./library";
// the prefix of the error the engine side returns when the index is written
// during a scan or a cursor is stale (INDEX_CHANGED in local_search.rs)
export const INDEX_CHANGED = "index-changed";
export const indexChanged = (error: unknown) => String(error).includes(INDEX_CHANGED);
// a Show more like this search whose photo has no embedding to rank by
// (SIMILAR_UNAVAILABLE in local_search.rs)
export const SIMILAR_UNAVAILABLE = "similar-unavailable";
export const similarUnavailable = (error: unknown) => String(error).includes(SIMILAR_UNAVAILABLE);
let requestId = 0;
// ids of requests the Rust side tracks for cancelling; Find's lists share the counter
export const nextRequestId = () => ++requestId;
// the photo a Show more like this search ranks by: its local index variant, its
// path on this computer and its Immich asset, whichever the photo has. Each
// source ranks by the part it understands
export type SimilarSeed = { imageVariant?: string; path?: string; immichAsset?: string };
export async function localSearch(q: ImmichSearch, filters: Filter, folder: string, recursive: boolean,
                                  next: string | null, signal: AbortSignal, seed?: SimilarSeed, pendingMetadata?: Promise<unknown>[]) {
  if (pendingMetadata?.length) await Promise.allSettled(pendingMetadata);
  if (signal.aborted) throw new Error("Search cancelled");
  const id = nextRequestId();
  const cancel = () => { void commands.localSearchCancel(id).catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const similar = !!(seed?.imageVariant || seed?.path || seed?.immichAsset);
    const page = await commands.localSearch({ text: similar ? "" : q.text, mode: similar ? "smart" : q.mode,
      imageVariant: seed?.imageVariant, seedPath: seed?.path ?? null, seedImmichAsset: seed?.immichAsset ?? null, subject: "edited", scope: q.scope, folder: folder || null, recursive,
      filters, remote: nativeSearchArgs(q, null), next, size: 250, immichSearched: q.source === "both" }, id);
    if (signal.aborted) throw new Error("Search cancelled");
    return {
      items: page.items.map(hit => ({
        ...hit.image,
        localIndex: hit.asset_id && hit.variant_id
          ? { assetId: hit.asset_id, variantId: hit.variant_id, subject: hit.subject }
          : undefined,
        ...(hit.index_only ? { indexOnly: true } : {}),
      } satisfies ImageEntry)),
      next: page.next,
    };
  } finally { signal.removeEventListener("abort", cancel); }
}

export function similarSearch(form: ImmichSearch): ImmichSearch {
  return { ...form, source: "local", scope: "library", mode: "smart", text: "" };
}
