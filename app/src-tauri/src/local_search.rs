// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
//! Exact bounded-memory retrieval over disposable, model-versioned vectors.
use crate::{
    immich_search::SearchArgs,
    catalog_index::CatalogIndex,
    search_filters::{self, GridFilter},
    typed_library::LibraryImage,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    cmp::Ordering,
    collections::{BTreeMap, BinaryHeap},
    path::{Path, PathBuf},
};
pub const ANALYSIS_VERSION: i64 = 1;
/// Prefix of the error a search returns when the index changed under it. The
/// page matches this marker (`INDEX_CHANGED` in localSearch.ts), not the text.
pub const INDEX_CHANGED: &str = "index-changed";
/// Prefix of the error a "Show more like this" search returns when no source
/// can rank by the photo: it has no embedding (locally or on the Immage
/// Accelerator), the server is too old to rank by one, and Immich does not know
/// the photo. The page matches this marker
/// (`SIMILAR_UNAVAILABLE` in localSearch.ts), not the text.
pub const SIMILAR_UNAVAILABLE: &str = "similar-unavailable";
pub const MODEL_VERSION: &str = crate::clip_models::REVISION;
#[derive(Clone, Serialize, Deserialize, specta::Type)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct LocalSearchArgs {
    pub text: String,
    pub mode: String,
    pub image_variant: Option<String>,
    /// Absolute local path of the photo "Show more like this" was asked for:
    /// left out of the results, and where the seed's embedding is looked for on
    /// the Immage Accelerator or Immich when the local index has none.
    pub seed_path: Option<String>,
    /// The Immich asset id of the photo, when it was found by an Immich search.
    pub seed_immich_asset: Option<String>,
    pub subject: String,
    pub scope: String,
    pub folder: Option<String>,
    pub recursive: bool,
    pub filters: GridFilter,
    pub remote: SearchArgs,
    pub next: Option<String>,
    pub size: u32,
    /// Set by Find's "Both" mode when Immich is already queried in parallel,
    /// so `local_search` does not issue a duplicate Immich request.
    pub immich_searched: bool,
}
impl Default for LocalSearchArgs {
    fn default() -> Self {
        Self {
            text: String::new(),
            mode: "smart".into(),
            image_variant: None,
            seed_path: None,
            seed_immich_asset: None,
            subject: "edited".into(),
            scope: "library".into(),
            folder: None,
            recursive: false,
            filters: GridFilter::default(),
            remote: SearchArgs::default(),
            next: None,
            size: 100,
            immich_searched: false,
        }
    }
}
impl LocalSearchArgs {
    /// A "Show more like this" search: ranked by a photo, not by text.
    pub fn seeded(&self) -> bool {
        self.image_variant.is_some() || self.seed_path.is_some() || self.seed_immich_asset.is_some()
    }
    pub fn validate(&self) -> Result<(), String> {
        if self.text.len() > 65536
            || !matches!(self.mode.as_str(), "smart" | "filename")
            || !matches!(self.subject.as_str(), "original" | "edited")
            || !matches!(self.scope.as_str(), "folder" | "library")
            || self.size == 0
            || self.size > 250
            || self.next.as_ref().is_some_and(|s| s.len() > 2048)
        {
            return Err("Invalid local search request".into());
        }
        if self.scope == "folder"
            && self
                .folder
                .as_ref()
                .is_none_or(|s| !Path::new(s).is_absolute())
        {
            return Err("Choose a current folder for local search".into());
        }
        if self.seeded() && (!self.text.trim().is_empty() || self.mode != "smart") {
            return Err("Choose text or an image query".into());
        }
        if self.seed_path.as_ref().is_some_and(|p| !Path::new(p).is_absolute() || p.len() > 4096)
            || self
                .seed_immich_asset
                .as_deref()
                .is_some_and(|id| crate::immich_search::safe_id(id).is_err())
        {
            return Err("Invalid photo to compare with".into());
        }
        search_filters::validate(&self.filters, &self.remote)
    }
}
#[derive(Serialize, specta::Type)]
pub struct LocalHit {
    pub asset_id: Option<String>,
    pub variant_id: Option<String>,
    pub subject: String,
    pub score: f64,
    pub image: LibraryImage,
    /// Known from the Library Index alone (index_query.rs): never read by
    /// Immage, and its drive may be away. An Immich result of the same photo is
    /// the one to show.
    pub index_only: bool,
}
#[derive(Serialize, specta::Type)]
pub struct LocalPage {
    pub items: Vec<LocalHit>,
    pub next: Option<String>,
    pub revision: String,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Cursor {
    signature: String,
    revision: String,
    score: f64,
    variant_id: i64,
    /// Where a page that ended in the local morfPhoto copy resumes, by server
    /// path and version; `variant_id` then names no cache row.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    mirror: Option<crate::mirror_query::After>,
}
/// Ids of rows read from the local morfPhoto copy, below every provider and
/// cache id, so they rank first and keep their server path order.
const MIRROR_BASE: i64 = -(1 << 40);
/// Ids of the Library Index's rows, above every cache id, so they follow the
/// photos the cache has read; the index's own row id is the rest.
const INDEX_BASE: i64 = 1 << 40;
struct Ranked {
    score: f64,
    id: i64,
    hit: LocalHit,
}
impl PartialEq for Ranked {
    fn eq(&self, o: &Self) -> bool {
        self.score.to_bits() == o.score.to_bits() && self.id == o.id
    }
}
impl Eq for Ranked {}
impl PartialOrd for Ranked {
    fn partial_cmp(&self, o: &Self) -> Option<Ordering> {
        Some(self.cmp(o))
    }
}
impl Ord for Ranked {
    fn cmp(&self, o: &Self) -> Ordering {
        o.score.total_cmp(&self.score).then(self.id.cmp(&o.id))
    }
}
pub fn decode(bytes: &[u8]) -> Result<Vec<f32>, String> {
    if bytes.len() != 512 * 4 {
        return Err("Invalid cached embedding dimensions".into());
    }
    let values: Vec<f32> = bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| f32::from_le_bytes(*b))
        .collect();
    validate_vector(&values)?;
    Ok(values)
}
pub(crate) fn validate_vector(values: &[f32]) -> Result<(), String> {
    if values.len() != 512 || values.iter().any(|v| !v.is_finite()) {
        return Err("Invalid embedding values".into());
    }
    let norm = values
        .iter()
        .map(|&v| f64::from(v) * f64::from(v))
        .sum::<f64>();
    if (norm - 1.0).abs() > 1e-4 {
        return Err("Embedding is not normalized".into());
    }
    Ok(())
}
fn score_embedding(query: &[f32], bytes: &[u8]) -> Option<f64> {
    if bytes.len() != 512 * 4 || query.len() != 512 {
        return None;
    }
    let mut norm = 0.0f64;
    let mut dot = 0.0f64;
    for (chunk, &q) in bytes.as_chunks::<4>().0.iter().zip(query.iter()) {
        let v = f32::from_le_bytes(*chunk);
        if !v.is_finite() {
            return None;
        }
        let vf = f64::from(v);
        norm += vf * vf;
        dot += f64::from(q) * vf;
    }
    if (norm - 1.0).abs() > 1e-4 {
        return None;
    }
    Some(dot.clamp(-1.0, 1.0))
}

/// `raw`, kept for the photo at `path`. The path inside it is where the photo was when it was
/// read: its drive can be mounted somewhere else since, or its source relinked.
pub(crate) fn cached_image(raw: &str, path: &str, version: u32) -> Option<LibraryImage> {
    let mut image = LibraryImage::from_cached_json(raw).ok()?;
    image.imgid = 0;
    image.path = path.into();
    (image.version == version
        && Path::new(path).file_name().and_then(|p| p.to_str()) == Some(image.filename.as_str()))
        .then_some(image)
}

pub(crate) fn in_scope(path: &Path, args: &LocalSearchArgs, roots: &[PathBuf], hidden: &[PathBuf]) -> bool {
    if hidden.iter().any(|p| path.starts_with(p)) || !roots.iter().any(|p| path.starts_with(p)) {
        return false;
    }
    if args.scope == "library" {
        return true;
    }
    let folder = Path::new(args.folder.as_deref().unwrap_or(""));
    if args.recursive {
        path.starts_with(folder)
    } else {
        path.parent() == Some(folder)
    }
}
/// Complete morfPhoto scopes replace their local metadata candidates for one
/// query. Local cache IDs and embeddings still belong to the local index.
/// `excluded_vector_scopes` lists subtrees handled by higher-precedence remote
/// CLIP providers (morfPhoto / Immich) for the current semantic query.
#[derive(Default)]
pub struct ProviderMetadata {
    /// Find's People filter, resolved against faces.sqlite for this search (None when Faces is off or unused).
    pub people: Option<crate::faces_store::PathSets>,
    scopes: Vec<(PathBuf, bool)>,
    images: BTreeMap<(String, u32), LibraryImage>,
    excluded_vector_scopes: Vec<PathBuf>,
    /// The local copy of a mapped catalog, read by SQL rather than loaded:
    /// metadata queries only (a vector query needs its images by path).
    mirror: Option<crate::mirror_query::Source>,
    /// The Library Index: the photos the cache has not read, metadata queries only.
    pub(crate) index: Option<crate::index_query::Source>,
}
impl ProviderMetadata {
    pub fn add_mirror(&mut self, source: crate::mirror_query::Source) {
        self.scopes.extend(source.scopes.iter().cloned());
        self.mirror = Some(source);
    }

    pub fn add(&mut self, scope: PathBuf, recursive: bool, images: Vec<LibraryImage>) {
        self.scopes.push((scope, recursive));
        for image in images {
            self.images.insert((image.path.clone(), image.version), image);
        }
    }

    pub fn exclude_vector_scopes(&mut self, scopes: Vec<PathBuf>) {
        self.excluded_vector_scopes = scopes;
        self.excluded_vector_scopes.sort();
        self.excluded_vector_scopes.dedup();
    }

    fn covers(&self, path: &Path) -> bool {
        self.scopes.iter().any(|(scope, recursive)| {
            if *recursive {
                path.starts_with(scope)
            } else {
                path.parent() == Some(scope.as_path())
            }
        })
    }

    // Locally ranked text queries can omit subtrees already searched remotely.
    pub(crate) fn includes_in_local_query(&self, path: &Path, rank_by_vector: bool) -> bool {
        !rank_by_vector || !self.excluded_vector_scopes.iter().any(|scope| path.starts_with(scope))
    }

    fn hash(&self, hash: &mut Sha256, cancelled: &impl Fn() -> bool) -> Result<(), String> {
        hash.update(serde_json::to_vec(&self.scopes).map_err(|e| e.to_string())?);
        // a page cursor is valid only while the faces it was made from have not changed
        if let Some(p) = &self.people {
            hash.update(p.allow.as_ref().map_or(u64::MAX, |a| a.len() as u64).to_le_bytes());
            hash.update((p.deny.len() as u64).to_le_bytes());
        }
        hash.update(serde_json::to_vec(&self.excluded_vector_scopes).map_err(|e| e.to_string())?);
        for image in self.images.values() {
            if cancelled() {
                return Err("Search cancelled".into());
            }
            hash.update(serde_json::to_vec(image).map_err(|e| e.to_string())?);
        }
        Ok(())
    }
}

#[cfg(test)]
pub(crate) fn retrieve(
    cache: &CatalogIndex,
    args: &LocalSearchArgs,
    roots: &[PathBuf],
    hidden: &[PathBuf],
    text_vector: Option<Vec<f32>>,
    cancelled: impl Fn() -> bool,
) -> Result<LocalPage, String> {
    retrieve_with_provider(cache, args, roots, hidden, text_vector, &ProviderMetadata::default(), cancelled)
}

pub fn retrieve_with_provider(
    cache: &CatalogIndex,
    args: &LocalSearchArgs,
    roots: &[PathBuf],
    hidden: &[PathBuf],
    text_vector: Option<Vec<f32>>,
    provider: &ProviderMetadata,
    cancelled: impl Fn() -> bool,
) -> Result<LocalPage, String> {
    args.validate()?;
    let revision = cache.revision()?;
    let (vector, exclude) = if let Some(id) = &args.image_variant {
        let id = id
            .parse::<i64>()
            .ok()
            .filter(|v| *v > 0)
            .ok_or("Invalid indexed photo identity")?;
        let (asset, bytes) = cache
            .image_query(id, &args.subject, ANALYSIS_VERSION, MODEL_VERSION)?
            .ok_or_else(|| {
                format!("{SIMILAR_UNAVAILABLE}: this photo has no current local embedding")
            })?;
        (Some(decode(&bytes)?), Some(asset))
    } else if args.mode == "smart" && (!args.text.trim().is_empty() || args.seeded()) {
        (text_vector, None)
    } else {
        (None, None)
    };
    if let Some(v) = &vector {
        validate_vector(v)?;
    }
    if args.mode == "smart" && !args.text.trim().is_empty() && vector.is_none() {
        return Err("Local text analysis is unavailable".into());
    }
    if args.seeded() && vector.is_none() {
        return Err(format!("{SIMILAR_UNAVAILABLE}: this photo has no local embedding"));
    }
    let mut parameters = serde_json::to_value(args).map_err(|e| e.to_string())?;
    parameters.as_object_mut().unwrap().remove("next");
    let mut hash = Sha256::new();
    hash.update(
        serde_json::to_vec(&(parameters, roots, hidden, MODEL_VERSION, ANALYSIS_VERSION))
            .map_err(|e| e.to_string())?,
    );
    provider.hash(&mut hash, &cancelled)?;
    if let Some(v) = &vector {
        for n in v {
            hash.update(n.to_le_bytes());
        }
    }
    let signature = format!("{:x}", hash.finalize());
    let cursor = args
        .next
        .as_ref()
        .map(|s| serde_json::from_str::<Cursor>(s).map_err(|_| "Invalid local search cursor"))
        .transpose()?;
    if cursor.as_ref().is_some_and(|c| {
        c.signature != signature
            || c.revision != revision
            || !c.score.is_finite()
            || c.variant_id == 0
    }) {
        return Err(format!("{INDEX_CHANGED}: local index or query changed; restart the search"));
    }
    let mut heap = BinaryHeap::new();
    let needed = args.size as usize + 1;
    let filename_query = (args.mode == "filename").then(|| args.text.to_lowercase());
    // chosen cameras and lenses in either spelling match the one every source is
    // mapped to
    let filters = args.filters.canonical();
    let matches = |image: &LibraryImage, capture: Option<&str>| {
        search_filters::passes(image, capture, &filters, &args.remote)
            && provider.people.as_ref().is_none_or(|p| p.passes(&image.path))
            && filename_query
                .as_ref()
                .is_none_or(|needle| image.filename.to_lowercase().contains(needle))
    };
    let follows = |score: f64, id: i64| {
        cursor.as_ref().is_none_or(|c| score < c.score || (score == c.score && id > c.variant_id))
    };
    // The local copy of a mapped catalog answers by SQL, reading only the rows
    // that match, in server path order, from where the last page stopped. A
    // cursor from a later source means the copy was read to its end.
    let mut mirror_keys: std::collections::HashMap<i64, crate::mirror_query::After> =
        std::collections::HashMap::new();
    if let (None, Some(source)) = (&vector, &provider.mirror) {
        let resume = match &cursor {
            None => Some(None),
            Some(c) => c.mirror.clone().map(Some),
        };
        if let Some(resume) = resume {
            // the SQL knows nothing of faces, so who is in a photo is asked here: left to the
            // page, a first page without the person would show nothing and never ask for more
            let accept = |image: &LibraryImage| {
                provider.people.as_ref().is_none_or(|p| p.passes(&image.path))
                    && in_scope(Path::new(&image.path), args, roots, hidden)
                    && filename_query
                        .as_ref()
                        .is_none_or(|needle| image.filename.to_lowercase().contains(needle))
            };
            let rows = source.page(
                &filters,
                &args.remote,
                hidden,
                filename_query.as_deref(),
                resume.as_ref(),
                needed,
                &accept,
                &cancelled,
            )?;
            for (offset, (key, image)) in rows.into_iter().enumerate() {
                debug_assert!(search_filters::passes(&image, None, &filters, &args.remote));
                let id = MIRROR_BASE + offset as i64;
                mirror_keys.insert(id, key);
                heap.push(Ranked {
                    score: 0.0,
                    id,
                    hit: LocalHit {
                        asset_id: None,
                        variant_id: None,
                        subject: args.subject.clone(),
                        score: 0.0,
                        image,
                        index_only: false,
                    },
                });
            }
        }
    }
    // Metadata-only API rows sort before positive SQLite IDs, in path/version
    // order. These cursor keys never escape as local embedding identities.
    if vector.is_none() && heap.len() < needed {
        let first_id = -(provider.images.len() as i64);
        for (offset, image) in provider.images.values().enumerate() {
            if cancelled() {
                return Err("Search cancelled".into());
            }
            let id = first_id + offset as i64;
            if !follows(0.0, id) || !in_scope(Path::new(&image.path), args, roots, hidden)
                || !matches(image, None)
            {
                continue;
            }
            heap.push(Ranked {
                score: 0.0,
                id,
                hit: LocalHit {
                    asset_id: None,
                    variant_id: None,
                    subject: args.subject.clone(),
                    score: 0.0,
                    image: image.clone(),
                    index_only: false,
                },
            });
            if heap.len() == needed {
                break;
            }
        }
    }
    // Metadata ranks tie at zero and SQL returns stable ascending IDs. Resume
    // after the last ID and stop once one complete page plus lookahead matches.
    let mut after = if vector.is_none() {
        cursor.as_ref().map_or(0, |c| c.variant_id.max(0))
    } else {
        0
    };
    'scan: while vector.is_some() || heap.len() < needed {
        if cancelled() {
            return Err("Search cancelled".into());
        }
        if cache.revision() != Ok(revision.clone()) {
            return Err(format!("{INDEX_CHANGED}: local index changed; restart the search"));
        }
        let batch = cache.candidates(
            after,
            &args.subject,
            ANALYSIS_VERSION,
            MODEL_VERSION,
            vector.is_some(),
        )?;
        if batch.is_empty() {
            break;
        }
        for row in batch {
            after = row.variant_id;
            if cancelled() {
                return Err("Search cancelled".into());
            }
            if (vector.is_some()
                && (row.embedding.is_none() || crate::typed_library::video_candidate(Path::new(&row.path))))
                || exclude == Some(row.asset_id)
                || args.seed_path.as_deref() == Some(row.path.as_str())
                || !in_scope(Path::new(&row.path), args, roots, hidden)
                || !provider.includes_in_local_query(Path::new(&row.path), vector.is_some())
            {
                continue;
            }
            // Score and prune against the top-K heap before parsing metadata JSON.
            let score = if let Some(q) = &vector {
                let Some(bytes) = row.embedding.as_deref() else {
                    continue;
                };
                let Some(score) = score_embedding(q, bytes) else {
                    continue;
                };
                if !follows(score, row.variant_id) {
                    continue;
                }
                if heap.len() == needed {
                    if let Some(worst) = heap.peek() {
                        if worst.score.total_cmp(&score).then(row.variant_id.cmp(&worst.id)) != Ordering::Less {
                            continue;
                        }
                    }
                }
                score
            } else {
                0.0
            };
            let row_version = if row.copy_key.is_empty() {
                Some(0)
            } else {
                row.copy_key.strip_prefix("version:").and_then(|s| s.parse::<u32>().ok())
            };
            let Some(version) = row_version else { continue };
            let cached = || row.metadata.as_deref().and_then(|raw| cached_image(raw, &row.path, version));
            let (image, capture) = if provider.covers(Path::new(&row.path)) {
                if vector.is_none() {
                    continue;
                }
                let Some(mut image) = provider.images.get(&(row.path.clone(), version)).cloned() else {
                    continue;
                };
                if let Some(cached) = cached() {
                    crate::library_cmds::supplement_morf_metadata(&mut image, &cached);
                }
                (image, None)
            } else {
                let Some(image) = cached() else { continue };
                (image, row.capture_raw.as_deref())
            };
            if !matches(&image, capture) {
                continue;
            }
            if vector.is_none() && !follows(score, row.variant_id) {
                continue;
            }
            heap.push(Ranked {
                score,
                id: row.variant_id,
                hit: LocalHit {
                    asset_id: Some(row.asset_id.to_string()),
                    variant_id: Some(row.variant_id.to_string()),
                    subject: args.subject.clone(),
                    score,
                    image,
                    index_only: false,
                },
            });
            if vector.is_none() && heap.len() == needed { break 'scan; }
            if heap.len() > needed {
                heap.pop();
            }
        }
    }
    // The Library Index has the photos the cache never read. They come after
    // its rows, so a page that ended there resumes without them.
    if let (None, Some(index), true) = (&vector, &provider.index, heap.len() < needed) {
        let after = cursor.as_ref().map_or(0, |c| (c.variant_id - INDEX_BASE).max(0));
        let narrow = Some((&filters, filename_query.as_deref()));
        let judge = crate::index_query::Judge::new(&filters, &args.remote);
        index.rows(args, narrow, after, Some(cache), &cancelled, &mut |row| {
            let path = Path::new(&row.image.path);
            if in_scope(path, args, roots, hidden)
                && !provider.covers(path)
                && judge.passes(&row)
                && matches(&row.image, None)
            {
                heap.push(Ranked {
                    score: 0.0,
                    id: INDEX_BASE + row.id,
                    hit: LocalHit {
                        asset_id: None,
                        variant_id: None,
                        subject: args.subject.clone(),
                        score: 0.0,
                        image: row.image,
                        index_only: true,
                    },
                });
            }
            heap.len() < needed
        })?;
    }
    if cancelled() {
        return Err("Search cancelled".into());
    }
    let mut sorted = heap.into_vec();
    sorted.sort_by(|a, b| b.score.total_cmp(&a.score).then(a.id.cmp(&b.id)));
    let more = sorted.len() > args.size as usize;
    sorted.truncate(args.size as usize);
    let next = if more {
        sorted
            .last()
            .map(|last| {
                serde_json::to_string(&Cursor {
                    signature,
                    revision: revision.clone(),
                    score: last.score,
                    variant_id: last.id,
                    mirror: mirror_keys.get(&last.id).cloned(),
                })
                .map_err(|e| e.to_string())
            })
            .transpose()?
    } else {
        None
    };
    let by_equivalent = filters.focal35 && (filters.min_focal > 0.0 || filters.max_focal > 0.0);
    for ranked in &mut sorted {
        if ranked.id > 0 {
            continue;
        }
        if cancelled() {
            return Err("Search cancelled".into());
        }
        let image = &mut ranked.hit.image;
        let key = if image.version == 0 { String::new() } else { format!("version:{}", image.version) };
        if let Some(variant) = cache.variant(&image.path, &key)? {
            if let Some(cached) = cache.metadata(variant.id)?
                .as_deref()
                .and_then(|raw| cached_image(raw, &image.path, image.version))
            {
                // a 35 mm range matched this photo without the crop factor only the
                // cache knows; the page checks the range again, and must agree
                let matched = image.exif.crop_factor.clone();
                crate::library_cmds::supplement_morf_metadata(image, &cached);
                if by_equivalent {
                    image.exif.crop_factor = matched;
                }
            }
            ranked.hit.asset_id = Some(variant.asset_id.to_string());
            ranked.hit.variant_id = Some(variant.id.to_string());
        }
    }
    if cache.revision() != Ok(revision.clone()) {
        return Err(format!("{INDEX_CHANGED}: local index changed; restart the search"));
    }
    Ok(LocalPage {
        items: sorted.into_iter().map(|r| r.hit).collect(),
        next,
        revision,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog_index::Variant;

    // the page asks for more only once something is shown: the people's photos must fill the
    // first page however far into the catalog they are
    #[test]
    fn the_people_filter_reaches_the_local_copy_of_the_accelerator_catalog() {
        let (source, dir) = crate::mirror_query::tests::fixture_without_reference(
            crate::mirror_query::tests::photos(400, 7));
        let roots = vec![PathBuf::from("/mnt/photos")];
        let args = LocalSearchArgs { mode: "filename".into(), scope: "library".into(), size: 5, ..Default::default() };
        let cache = CatalogIndex::open(&dir.path().join("cache.sqlite")).unwrap();
        let mut provider = ProviderMetadata::default();
        provider.add_mirror(source);
        let search = |provider: &ProviderMetadata, size: u32, next: Option<String>| {
            let args = LocalSearchArgs { size, next, ..args.clone() };
            retrieve_with_provider(&cache, &args, &roots, &[], None, provider, || false).unwrap()
        };
        let mut paths: Vec<String> = search(&provider, 250, None).items.into_iter().map(|h| h.image.path).collect();
        paths.dedup();
        let wanted: std::collections::HashSet<String> = paths[paths.len() - 3..].iter().cloned().collect();
        let first = paths[0].clone();
        let named = |allow, deny| Some(crate::faces_store::PathSets { allow, deny });

        provider.people = named(Some(wanted.clone()), Default::default());
        let (mut found, mut next) = (std::collections::HashSet::new(), None);
        loop {
            let page = search(&provider, 1, next);
            assert_eq!(page.items.len(), 1, "a page is never empty while photos remain");
            found.extend(page.items.into_iter().map(|h| h.image.path));
            next = page.next;
            if next.is_none() { break; }
        }
        assert_eq!(found, wanted);

        provider.people = named(None, [first.clone()].into());
        assert!(search(&provider, 250, None).items.iter().all(|h| h.image.path != first), "an excluded person's photo");
        provider.people = named(Some(Default::default()), Default::default());
        assert!(search(&provider, 250, None).items.is_empty());
    }

    #[test]
    fn a_seed_is_a_smart_image_query_without_text() {
        let seeded = |text: &str, mode: &str, seed: &str| LocalSearchArgs {
            text: text.into(),
            mode: mode.into(),
            seed_path: Some(seed.into()),
            ..Default::default()
        };
        assert!(seeded("", "smart", "/nas/a.jpg").validate().is_ok());
        assert!(seeded("cat", "smart", "/nas/a.jpg").validate().is_err());
        assert!(seeded("", "filename", "/nas/a.jpg").validate().is_err());
        assert!(seeded("", "smart", "").validate().is_err());
        assert!(seeded("", "smart", "relative/a.jpg").validate().is_err());
        let asset = |id: &str, text: &str| LocalSearchArgs {
            text: text.into(),
            seed_immich_asset: Some(id.into()),
            ..Default::default()
        };
        assert!(asset("11111111-2222-3333-4444-555555555555", "").validate().is_ok());
        assert!(asset("11111111-2222-3333-4444-555555555555", "cat").validate().is_err());
        assert!(asset("", "").validate().is_err());
        assert!(asset("../etc", "").validate().is_err());
    }

    #[test]
    fn a_path_seed_ranks_by_its_vector_and_leaves_the_photo_out() {
        let f = fixture();
        // the vector came from the Accelerator, so no variant is given
        let a = f.roots[0].join("a.jpg");
        let args = LocalSearchArgs {
            seed_path: Some(a.to_string_lossy().into()),
            ..Default::default()
        };
        let page = run(&f, &args).unwrap();
        let paths: Vec<_> = page.items.iter().map(|i| i.image.path.clone()).collect();
        // neither a.jpg nor its virtual copy; b (same direction) before nested/c
        assert_eq!(
            paths,
            vec![
                f.roots[0].join("b.jpg").to_string_lossy().to_string(),
                f.roots[0].join("nested/c.jpg").to_string_lossy().to_string(),
                f.roots[1].join("e.jpg").to_string_lossy().to_string(),
            ]
        );
        assert!(page.items[0].score > page.items[1].score);
        // no vector to rank by: unavailable, never a metadata listing
        let error = retrieve(&f.cache, &args, &f.roots, &f.hidden, None, || false).err().unwrap();
        assert!(error.starts_with(SIMILAR_UNAVAILABLE), "{error}");
    }

    #[test]
    fn remote_coverage_excludes_only_whole_subtrees_from_vector_queries() {
        let share = Path::new("/library/share");
        let remote = share.join("remote");
        let mut provider = ProviderMetadata::default();
        assert!(provider.includes_in_local_query(&remote, true));
        provider.exclude_vector_scopes(vec![remote.clone()]);

        assert!(!provider.includes_in_local_query(&remote, true));
        assert!(!provider.includes_in_local_query(&remote.join("sub/photo.jpg"), true));
        assert!(provider.includes_in_local_query(share, true));
        assert!(provider.includes_in_local_query(&share.join("remote-other"), true));
        assert!(provider.includes_in_local_query(&remote, false));
        assert!(provider.includes_in_local_query(&remote.join("sub/photo.jpg"), false));
    }

    fn unit(x: f32, y: f32) -> Vec<f32> {
        let mut v = vec![0.0; 512];
        v[0] = x;
        v[1] = y;
        v
    }
    fn seed(cache: &CatalogIndex, path: &Path, version: u32, vector: &[f32]) -> Variant {
        let edit = format!("edit-{version}");
        let variant = cache
            .upsert_variant(
                &path.to_string_lossy(),
                &(if version==0 { String::new() } else { format!("version:{version}") }),
                "source",
                &edit,
                None,
                None,
                None,
            )
            .unwrap();
        let fixtures: serde_json::Value =
            serde_json::from_str(include_str!("../tests/engine-replies/import.json")).unwrap();
        let mut image = fixtures
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|v| v["reply"]["images"].as_array().into_iter().flatten())
            .next()
            .unwrap()
            .clone();
        image.as_object_mut().unwrap().remove("imgid");
        image["path"] = serde_json::json!(path);
        image["filename"] = serde_json::json!(path.file_name().unwrap().to_str().unwrap());
        image["version"] = serde_json::json!(version);
        image["copy"] = serde_json::json!(version > 0);
        image["rating"] = serde_json::json!(4);
        image["rejected"] = serde_json::json!(false);
        image["labels"] = serde_json::json!(1);
        image["keywords"] = serde_json::json!(["Places|Beach"]);
        image["exif"]["datetime"] = serde_json::json!("2025:04:03 12:00:00");
        cache
            .store_metadata(variant.id, &image.to_string())
            .unwrap();
        let bytes: Vec<_> = vector.iter().flat_map(|v| v.to_le_bytes()).collect();
        cache
            .put_analysis(
                variant.id,
                "edited",
                &edit,
                ANALYSIS_VERSION,
                MODEL_VERSION,
                &bytes,
            )
            .unwrap();
        variant
    }
    struct Fixture {
        _dir: tempfile::TempDir,
        cache: CatalogIndex,
        roots: Vec<PathBuf>,
        hidden: Vec<PathBuf>,
        a: Variant,
        copy: Variant,
    }
    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let cache = CatalogIndex::open(&dir.path().join("cache.sqlite")).unwrap();
        let root = dir.path().join("photos");
        let other = dir.path().join("other");
        let a = seed(&cache, &root.join("a.jpg"), 0, &unit(1.0, 0.0));
        seed(&cache, &root.join("b.jpg"), 0, &unit(1.0, 0.0));
        seed(&cache, &root.join("nested/c.jpg"), 0, &unit(0.6, 0.8));
        seed(
            &cache,
            &dir.path().join("photos-other/outside.jpg"),
            0,
            &unit(1.0, 0.0),
        );
        seed(&cache, &root.join("hidden/d.jpg"), 0, &unit(1.0, 0.0));
        seed(&cache, &other.join("e.jpg"), 0, &unit(0.0, 1.0));
        let copy = seed(&cache, &root.join("a.jpg"), 1, &unit(1.0, 0.0));
        Fixture {
            _dir: dir,
            cache,
            roots: vec![root.clone(), other],
            hidden: vec![root.join("hidden")],
            a,
            copy,
        }
    }
    fn run(f: &Fixture, args: &LocalSearchArgs) -> Result<LocalPage, String> {
        retrieve(
            &f.cache,
            args,
            &f.roots,
            &f.hidden,
            Some(unit(1.0, 0.0)),
            || false,
        )
    }
    fn provider_image(f: &Fixture, path: &Path, rating: u8) -> LibraryImage {
        let mut image: serde_json::Value =
            serde_json::from_str(&f.cache.metadata(f.a.id).unwrap().unwrap()).unwrap();
        image["imgid"] = serde_json::json!(0);
        image["path"] = serde_json::json!(path);
        image["filename"] = serde_json::json!(path.file_name().unwrap().to_str().unwrap());
        image["rating"] = serde_json::json!(rating);
        serde_json::from_value(image).unwrap()
    }

    #[test]
    fn provider_scope_replaces_stale_metadata_and_paginates_with_local_results() {
        let f = fixture();
        let mut provider = ProviderMetadata::default();
        provider.add(
            f.roots[0].clone(),
            true,
            vec![
                provider_image(&f, &f.roots[0].join("a.jpg"), 1),
                provider_image(&f, &f.roots[0].join("new.jpg"), 5),
                provider_image(&f, &f.hidden[0].join("hidden.jpg"), 5),
            ],
        );
        let mut args = LocalSearchArgs { size: 1, ..Default::default() };
        args.filters.min_rating = 4;
        let run = |args: &LocalSearchArgs, provider: &ProviderMetadata| {
            retrieve_with_provider(&f.cache, args, &f.roots, &f.hidden, None, provider, || false)
        };
        let first = run(&args, &provider).unwrap();
        assert_eq!(first.items[0].image.filename, "new.jpg");
        assert!(first.items[0].variant_id.is_none());
        args.next = first.next;
        let second = run(&args, &provider).unwrap();
        assert_eq!(second.items[0].image.filename, "e.jpg");
        assert!(second.next.is_none());

        let mut changed = ProviderMetadata::default();
        changed.add(f.roots[0].clone(), true, Vec::new());
        assert!(run(&args, &changed).err().unwrap().contains(INDEX_CHANGED));
        assert!(run(&args, &ProviderMetadata::default()).err().unwrap().contains(INDEX_CHANGED));
        args.next = None;
        assert_eq!(run(&args, &changed).unwrap().items[0].image.filename, "e.jpg");
    }

    // the Accelerator knows no equivalent for a.jpg, the cache does
    #[test]
    fn a_35mm_range_and_the_page_agree_on_a_crop_factor_only_the_cache_knows() {
        let f = fixture();
        let number = |v: f64| serde_json::Number::from_f64(v).unwrap();
        let mut cached: serde_json::Value =
            serde_json::from_str(&f.cache.metadata(f.a.id).unwrap().unwrap()).unwrap();
        cached["exif"]["crop_factor"] = serde_json::json!(1.6);
        f.cache.store_metadata(f.a.id, &cached.to_string()).unwrap();
        let mut image = provider_image(&f, &f.roots[0].join("a.jpg"), 4);
        image.exif.focal_length = number(50.0);
        image.exif.crop_factor = number(0.0);
        let mut provider = ProviderMetadata::default();
        provider.add(f.roots[0].clone(), true, vec![image]);
        let mut args = LocalSearchArgs::default();
        let found = |args: &LocalSearchArgs| {
            let page = retrieve_with_provider(&f.cache, args, &f.roots, &f.hidden, None, &provider, || false).unwrap();
            page.items.into_iter().map(|hit| hit.image).find(|i| i.filename == "a.jpg")
        };
        assert_eq!(found(&args).unwrap().exif.crop_factor.as_f64(), Some(1.6));
        (args.filters.min_focal, args.filters.max_focal, args.filters.focal35) = (50.0, 50.0, true);
        let hit = found(&args).unwrap();
        assert!(search_filters::passes(&hit, None, &args.filters, &args.remote));
        (args.filters.min_focal, args.filters.max_focal) = (80.0, 80.0);
        assert!(found(&args).is_none());
    }

    #[test]
    fn provider_filters_rank_existing_embeddings_by_path_and_version() {
        let f = fixture();
        let mut provider = ProviderMetadata::default();
        provider.add(
            f.roots[0].clone(),
            true,
            vec![
                provider_image(&f, &f.roots[0].join("a.jpg"), 5),
                provider_image(&f, &f.roots[0].join("b.jpg"), 1),
                provider_image(&f, &f.roots[0].join("new.jpg"), 5),
            ],
        );
        let mut args = LocalSearchArgs { text: "subject".into(), ..Default::default() };
        args.filters.min_rating = 5;
        let page = retrieve_with_provider(
            &f.cache, &args, &f.roots, &f.hidden, Some(unit(1.0, 0.0)), &provider, || false,
        ).unwrap();
        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0].variant_id, Some(f.a.id.to_string()));
        assert_eq!(page.items[0].image.rating, 5);
    }

    /// Synthetic vectors isolate retrieval; this does not measure CLIP inference.
    #[test]
    #[ignore = "manual retrieval benchmark"]
    fn benchmark_cached_retrieval() {
        let f = fixture();
        let count = std::env::var("IMMAGE_SEARCH_BENCH_ROWS").ok().and_then(|s|s.parse::<usize>().ok()).unwrap_or(10_000).clamp(100,100_000);
        for n in 0..count {
            let angle = (n % 1000) as f32 / 1000.0;
            seed(&f.cache, &f.roots[0].join(format!("bench-{n:06}.jpg")), 0, &unit(angle, (1.0-angle*angle).sqrt()));
        }
        for (label,args) in [
            ("metadata",LocalSearchArgs{mode:"filename".into(),size:250,..Default::default()}),
            ("vector",LocalSearchArgs{text:"synthetic query".into(),size:250,..Default::default()}),
        ] {
            let mut samples=Vec::new();
            for _ in 0..6 { let start=std::time::Instant::now(); let page=run(&f,&args).unwrap();assert_eq!(page.items.len(),250);samples.push(start.elapsed().as_secs_f64()*1000.0); }
            let first=samples.remove(0);samples.sort_by(f64::total_cmp);
            eprintln!("SEARCH_BENCH rows={} mode={} first_ms={:.3} warm_median_ms={:.3} warm_samples_ms={:?} debug={}",count+7,label,first,samples[2],samples,cfg!(debug_assertions));
        }
    }

    #[test]
    fn metadata_pages_scan_only_until_filtered_page_and_lookahead_are_full() {
        let f=fixture();
        for n in 0..300 {
            let name=if n%3==0 {format!("match-{n:03}.jpg")} else {format!("other-{n:03}.jpg")};
            seed(&f.cache,&f.roots[0].join(name),0,&unit(1.0,0.0));
        }
        let mut args=LocalSearchArgs{mode:"filename".into(),text:"match".into(),size:20,..Default::default()};
        let mut seen=std::collections::HashSet::new();
        for _ in 0..5 {
            let checks=std::cell::Cell::new(0);
            let page=retrieve(&f.cache,&args,&f.roots,&f.hidden,None,||{checks.set(checks.get()+1);false}).unwrap();
            assert_eq!(page.items.len(),20);
            assert!(checks.get()<100,"metadata page scanned unrelated tail: {}",checks.get());
            for hit in page.items {assert!(seen.insert(hit.variant_id),"duplicate across metadata pages");}
            args.next=page.next;
        }
        assert_eq!(seen.len(),100);assert!(args.next.is_none());
    }

    #[test]
    fn ranks_with_stable_ties_paginates_and_enforces_component_scopes() {
        let f = fixture();
        let mut args = LocalSearchArgs {
            text: "cat".into(),
            size: 2,
            ..Default::default()
        };
        let first = run(&f, &args).unwrap();
        assert_eq!(
            first
                .items
                .iter()
                .map(|i| i.image.filename.as_str())
                .collect::<Vec<_>>(),
            vec!["a.jpg", "b.jpg"]
        );
        args.next = first.next;
        let second = run(&f, &args).unwrap();
        assert_eq!(second.items[0].variant_id, Some(f.copy.id.to_string()));
        assert_eq!(second.items[1].image.filename, "c.jpg");
        args.next = second.next;
        let third = run(&f, &args).unwrap();
        assert_eq!(third.items.len(), 1);
        assert_eq!(third.items[0].image.filename, "e.jpg");
        assert!(third.next.is_none());
        args.next = None;
        args.size = 100;
        args.scope = "folder".into();
        args.folder = Some(f.roots[0].to_string_lossy().into_owned());
        assert_eq!(run(&f, &args).unwrap().items.len(), 3);
        args.recursive = true;
        assert_eq!(run(&f, &args).unwrap().items.len(), 4);
    }
    #[test]
    fn indexed_image_excludes_original_and_all_copies_and_rejects_stale_versions() {
        let f = fixture();
        let args = LocalSearchArgs {
            image_variant: Some(f.a.id.to_string()),
            ..Default::default()
        };
        let page = run(&f, &args).unwrap();
        assert_eq!(page.items.len(), 3);
        assert!(page
            .items
            .iter()
            .all(|i| i.asset_id != Some(f.a.asset_id.to_string())));
        f.cache
            .invalidate_edited(&f.roots[0].join("a.jpg").to_string_lossy(), "")
            .unwrap();
        assert!(run(&f, &args).err().unwrap().contains("no current"));
    }
    #[test]
    fn cursor_rejects_filter_query_and_index_changes() {
        let f = fixture();
        let mut args = LocalSearchArgs {
            text: "cat".into(),
            size: 1,
            ..Default::default()
        };
        let first = run(&f, &args).unwrap();
        args.next = first.next;
        args.filters.min_rating = 5;
        assert!(run(&f, &args).is_err());
        args.filters.min_rating = 0;
        args.text = "dog".into();
        assert!(run(&f, &args).is_err());
        args.text = "cat".into();
        f.cache
            .invalidate_edited(&f.roots[0].join("b.jpg").to_string_lossy(), "")
            .unwrap();
        assert!(run(&f, &args).is_err());
    }
    #[test]
    fn metadata_listing_needs_no_model_and_unknown_selected_filters_exclude() {
        let f = fixture();
        let mut args = LocalSearchArgs {
            mode: "filename".into(),
            text: "a.jpg".into(),
            ..Default::default()
        };
        let search = |a: &LocalSearchArgs| {
            retrieve(&f.cache, a, &f.roots, &f.hidden, None, || false).unwrap()
        };
        assert_eq!(search(&args).items.len(), 2);
        args.remote.favorites = true;
        assert!(search(&args).items.is_empty());
        args.remote.favorites = false;
        args.remote.person_ids.push("server-person".into());
        assert!(search(&args).items.is_empty());
        args.remote.person_ids.clear();
        args.remote.country = Some("US".into());
        assert!(search(&args).items.is_empty());
        args.remote.country = None;
        args.filters.keywords.push("Places".into());
        assert_eq!(search(&args).items.len(), 2);
        args.filters.min_rating = 5;
        assert!(search(&args).items.is_empty());
    }
    #[test]
    fn original_analysis_is_shared_and_missing_or_corrupt_embeddings_are_skipped() {
        let f = fixture();
        let args = LocalSearchArgs {
            text: "cat".into(),
            subject: "original".into(),
            ..Default::default()
        };
        assert!(run(&f, &args).unwrap().items.is_empty());
        let bytes: Vec<_> = unit(1.0, 0.0)
            .iter()
            .flat_map(|v| v.to_le_bytes())
            .collect();
        f.cache
            .put_analysis(
                f.a.id,
                "original",
                "source",
                ANALYSIS_VERSION,
                MODEL_VERSION,
                &bytes,
            )
            .unwrap();
        assert_eq!(run(&f, &args).unwrap().items.len(), 2);
        f.cache
            .put_analysis(
                f.a.id,
                "original",
                "source",
                ANALYSIS_VERSION,
                MODEL_VERSION,
                b"broken",
            )
            .unwrap();
        assert!(run(&f, &args).unwrap().items.is_empty());
        assert!(decode(&vec![0; 512 * 4]).is_err());
        let nan: Vec<_> = vec![f32::NAN; 512]
            .iter()
            .flat_map(|v| v.to_le_bytes())
            .collect();
        assert!(decode(&nan).is_err());
    }
    #[test]
    fn cancellation_and_mid_scan_mutation_never_publish_a_page() {
        let f = fixture();
        let args = LocalSearchArgs::default();
        assert!(retrieve(&f.cache, &args, &f.roots, &f.hidden, None, || true).is_err());
        let calls = std::cell::Cell::new(0);
        let result = retrieve(&f.cache, &args, &f.roots, &f.hidden, None, || {
            calls.set(calls.get() + 1);
            if calls.get() == 2 {
                f.cache
                    .invalidate_edited(&f.roots[0].join("b.jpg").to_string_lossy(), "")
                    .unwrap();
            }
            false
        });
        assert!(result.is_err());
    }
    #[test]
    fn crosses_candidate_batches_and_detects_a_change_between_pages() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("cache.sqlite");
        let cache = CatalogIndex::open(&path).unwrap();
        let root = dir.path().join("photos");
        for n in 0..270 {
            seed(
                &cache,
                &root.join(format!("{n:03}.jpg")),
                0,
                &unit(1.0, 0.0),
            );
        }
        let mut args = LocalSearchArgs {
            text: "cat".into(),
            size: 250,
            ..Default::default()
        };
        let first = retrieve(
            &cache,
            &args,
            std::slice::from_ref(&root),
            &[],
            Some(unit(1.0, 0.0)),
            || false,
        )
        .unwrap();
        assert_eq!(first.items.len(), 250);
        args.next = first.next;
        let second = retrieve(
            &cache,
            &args,
            std::slice::from_ref(&root),
            &[],
            Some(unit(1.0, 0.0)),
            || false,
        )
        .unwrap();
        assert_eq!(second.items.len(), 20);
        assert!(second.next.is_none());
        assert!(first
            .items
            .iter()
            .all(|a| second.items.iter().all(|b| a.variant_id != b.variant_id)));
        // the catalog's lock makes this handle its only writer
        seed(&cache, &root.join("later.jpg"), 0, &unit(1.0, 0.0));
        assert!(retrieve(
            &cache,
            &args,
            std::slice::from_ref(&root),
            &[],
            Some(unit(1.0, 0.0)),
            || false
        )
        .is_err());
    }
    #[test]
    fn date_filters_require_capture_data_and_honor_precise_raw_local_date() {
        let f = fixture();
        let path = f.roots[0].join("a.jpg");
        let mut metadata: serde_json::Value =
            serde_json::from_str(&f.cache.metadata(f.a.id).unwrap().unwrap()).unwrap();
        metadata["exif"]["datetime"] = serde_json::json!("");
        metadata["exif"]["file_datetime"] = serde_json::json!("2025:04:03 12:00:00");
        f.cache
            .store_metadata(f.a.id, &metadata.to_string())
            .unwrap();
        let mut args = LocalSearchArgs {
            mode: "filename".into(),
            text: "a.jpg".into(),
            ..Default::default()
        };
        args.filters.taken_from = "2025-01-01".into();
        let page = retrieve(&f.cache, &args, &f.roots, &f.hidden, None, || false).unwrap();
        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0].variant_id, Some(f.copy.id.to_string()));
        f.cache
            .upsert_variant(
                &path.to_string_lossy(),
                "",
                "source",
                "edit-0",
                None,
                Some("2024-12-31T23:59:59.999999999-08:00"),
                Some(-28800),
            )
            .unwrap();
        args.filters.taken_from = "2024-12-31".into();
        args.filters.taken_to = "2024-12-31".into();
        let page = retrieve(&f.cache, &args, &f.roots, &f.hidden, None, || false).unwrap();
        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0].variant_id, Some(f.a.id.to_string()));
    }

    #[test]
    fn photos_of_a_drive_mounted_elsewhere_are_still_found() {
        let f = fixture();
        let old = f._dir.path().to_string_lossy().into_owned();
        let new = "/media/elsewhere";
        rusqlite::Connection::open(f._dir.path().join("cache.sqlite")).unwrap()
            .execute("UPDATE sources SET mount_path=replace(mount_path,?1,?2)", [old.as_str(), new]).unwrap();
        let roots: Vec<_> = f.roots.iter().map(|r| Path::new(new).join(r.strip_prefix(&old).unwrap())).collect();
        let args = LocalSearchArgs { mode: "filename".into(), text: "a.jpg".into(), ..Default::default() };
        let page = retrieve(&f.cache, &args, &roots, &[], None, || false).unwrap();
        let paths: Vec<_> = page.items.iter().map(|i| i.image.path.as_str()).collect();
        assert_eq!(paths, ["/media/elsewhere/photos/a.jpg", "/media/elsewhere/photos/a.jpg"]);
    }

    #[test]
    fn a_cached_image_takes_the_path_of_its_row() {
        let f = fixture();
        let raw = f.cache.metadata(f.a.id).unwrap().unwrap();
        assert_eq!(cached_image(&raw, "/new/a.jpg", 0).unwrap().path, "/new/a.jpg");
        assert!(cached_image(&raw, "/new/b.jpg", 0).is_none());
        assert!(cached_image(&raw, "/new/a.jpg", 1).is_none());
    }

    #[test]
    #[ignore]
    fn bench_local_search_json_and_score() {
        let f = fixture();
        let raw = f.cache.metadata(f.a.id).unwrap().unwrap();

        // 1. cached_image x5000: old Value+insert+from_value vs new direct from_cached_json
        let t0 = std::time::Instant::now();
        for _ in 0..5_000 {
            let mut value: serde_json::Value = serde_json::from_str(&raw).unwrap();
            value.as_object_mut().unwrap().insert("imgid".into(), serde_json::json!(0));
            let img: LibraryImage = serde_json::from_value(value).unwrap();
            std::hint::black_box(img);
        }
        let before_cached_ms = t0.elapsed().as_secs_f64() * 1000.0;

        let t0 = std::time::Instant::now();
        for _ in 0..5_000 {
            let img = cached_image(&raw, "/new/a.jpg", 0).unwrap();
            std::hint::black_box(img);
        }
        let after_cached_ms = t0.elapsed().as_secs_f64() * 1000.0;

        // 2. validate_cached_folder_metadata JSON step x5000: old Value+clone+from_value vs new from_cached_json+to_value
        let t0 = std::time::Instant::now();
        for _ in 0..5_000 {
            let image: serde_json::Value = serde_json::from_str(&raw).unwrap();
            let mut typed = image.clone();
            typed["imgid"] = serde_json::json!(1);
            let parsed: LibraryImage = serde_json::from_value(typed).unwrap();
            std::hint::black_box((parsed.version, image));
        }
        let before_val_ms = t0.elapsed().as_secs_f64() * 1000.0;

        let t0 = std::time::Instant::now();
        for _ in 0..5_000 {
            let parsed = LibraryImage::from_cached_json(&raw).unwrap();
            let image: serde_json::Value = serde_json::from_str(&raw).unwrap();
            std::hint::black_box((parsed.version, image));
        }
        let after_val_ms = t0.elapsed().as_secs_f64() * 1000.0;

        // 3. Vector scoring x20,000: old decode(Vec<f32>)+dot vs new zero-alloc score_embedding
        let q = vec![1.0f32 / (512.0f32).sqrt(); 512];
        let emb_bytes: Vec<u8> = q.iter().flat_map(|v| v.to_le_bytes()).collect();
        let t0 = std::time::Instant::now();
        for _ in 0..20_000 {
            let v = decode(&emb_bytes).unwrap();
            let s: f64 = q.iter().zip(v.iter()).map(|(a, b)| f64::from(*a) * f64::from(*b)).sum::<f64>().clamp(-1.0, 1.0);
            std::hint::black_box(s);
        }
        let before_score_ms = t0.elapsed().as_secs_f64() * 1000.0;

        let t0 = std::time::Instant::now();
        for _ in 0..20_000 {
            let s = score_embedding(&q, &emb_bytes).unwrap();
            std::hint::black_box(s);
        }
        let after_score_ms = t0.elapsed().as_secs_f64() * 1000.0;

        eprintln!(
            "LocalSearch JSON & score bench:\n  cached_image x5000:    {before_cached_ms:.2} ms -> {after_cached_ms:.2} ms ({:.2}x)\n  folder_validate x5000: {before_val_ms:.2} ms -> {after_val_ms:.2} ms ({:.2}x)\n  score_embedding x20k:  {before_score_ms:.2} ms -> {after_score_ms:.2} ms ({:.2}x)",
            before_cached_ms / after_cached_ms.max(0.001),
            before_val_ms / after_val_ms.max(0.001),
            before_score_ms / after_score_ms.max(0.001),
        );
    }
}
