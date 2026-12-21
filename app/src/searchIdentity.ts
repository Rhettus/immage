// SPDX-License-Identifier: GPL-3.0-or-later
import type { ImageEntry } from "./library";
import type { Filter } from "./filter";
// Native Immich mapping canonicalizes an existing file inside its mapped root.
// Merge only an exact indexed path, and keep virtual copies separate. This is
// identity of a local path, not proof that server and local bytes are equal.
// A photo known from the Library Index alone can be on a drive that is away,
// where no file proves the mapping: it merges by the path Immich's folder maps
// to (`indexed:`), which only such results have, as theirs is the one given up.
export function searchIdentity(source: "local" | "immich", image: ImageEntry): string | string[] | null {
  if (source === "immich") {
    if (!image.remote) return null;
    const { localPath, mappedPath, assetId } = image.remote;
    const id = localPath ? `path:${localPath}` : `immich:${assetId}`;
    return mappedPath ? [id, `indexed:${mappedPath}`] : id;
  }
  if (image.indexOnly) return [`path:${image.path}`, `indexed:${image.path}`];
  if (!image.localIndex) return image.morfphotoPreview && !image.copy ? `path:${image.path}` : null;
  return image.copy ? `variant:${image.localIndex.variantId}` : `path:${image.path}`;
}
// Immich has a thumbnail of the photo and can open it with the drive away
export const preferSearchEntry = (shown: ImageEntry, next: ImageEntry) => !!shown.indexOnly && !!next.remote;
// The entries of a search's results. An index result gives way to Immich's,
// but not once the user has opened, selected or marked its cell: a later page
// of Immich's must not change the photo under them.
export function searchEntries(results: { item: ImageEntry; replaced?: ImageEntry }[], current: ImageEntry[],
                              inUse: (cell: ImageEntry) => boolean): ImageEntry[] {
  const cells = new Map(current.map(i => [i.imgid, i]));
  return results.map(({ item, replaced }) => {
    const cell = replaced && cells.get(replaced.imgid);
    return cell && (cell !== replaced || inUse(cell)) ? cell : item;
  });
}
export function remoteFieldsKnown(f: Filter): boolean {
  return !f.unrated && !f.noKeywords && !f.noMetadataText && f.rejected === "all" && f.edited === "all" && f.labels === 0 && !f.unlabeled
    && f.bodies.length === 0 && f.keywords.length === 0;
}

// Source pagination must preserve a cell already opened/resolved or edited in
// this query. Starting a new query publishes an empty list first, clearing it.
export function preserveSearchEntries(incoming: ImageEntry[], current: ImageEntry[]): ImageEntry[] {
  const key=(i:ImageEntry)=>i.localIndex ? `local:${i.localIndex.variantId}`
    : i.remote ? `immich:${i.remote.assetId}` : `session:${i.imgid}`;
  const known=new Map(current.map(i=>[key(i),i]));
  return incoming.map(i=>known.get(key(i)) ?? i);
}
