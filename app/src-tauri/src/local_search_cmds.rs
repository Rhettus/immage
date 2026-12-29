// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
use crate::{
    clip_providers::{self, ActiveProviders, ClipProvider, ImmichCoverage},
    immich_upload::Immich,
    index_query,
    local_search::{
        self, LocalHit, LocalPage, LocalSearchArgs, ProviderMetadata, INDEX_CHANGED,
        SIMILAR_UNAVAILABLE,
    },
    morf_photo::{self, SeedQuery},
    AppState,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State};

const IMMICH_SMART_TIMEOUT: Duration = Duration::from_secs(22);

#[derive(Default)]
pub struct Requests(Mutex<HashMap<u64, Arc<AtomicBool>>>);
pub(crate) struct Ticket {
    id: u64,
    requests: Arc<Requests>,
    cancelled: Arc<AtomicBool>,
}
impl Requests {
    pub(crate) fn begin(self: &Arc<Self>, id: u64) -> Result<Ticket, String> {
        let mut requests = self.0.lock().map_err(|_| "Search request lock poisoned")?;
        if id == 0 || requests.contains_key(&id) {
            return Err("Invalid or duplicate local search request".into());
        }
        if requests.len() >= 4 {
            return Err("Local search is busy; retry shortly".into());
        }
        let cancelled = Arc::new(AtomicBool::new(false));
        requests.insert(id, cancelled.clone());
        Ok(Ticket {
            id,
            requests: self.clone(),
            cancelled,
        })
    }
    fn cancel(&self, id: u64) {
        if let Ok(requests) = self.0.lock() {
            if let Some(cancelled) = requests.get(&id) {
                cancelled.store(true, Ordering::Release);
            }
        }
    }
    pub fn cancel_all(&self) {
        if let Ok(requests) = self.0.lock() {
            for cancelled in requests.values() {
                cancelled.store(true, Ordering::Release);
            }
        }
    }
}
impl Ticket {
    pub(crate) fn cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Acquire)
    }
    fn publish<T>(&self, publish: impl FnOnce() -> T) -> Option<T> {
        let _guard = self.requests.0.lock().ok()?;
        if self.cancelled() {
            None
        } else {
            Some(publish())
        }
    }
}
impl Drop for Ticket {
    fn drop(&mut self) {
        if let Ok(mut requests) = self.requests.0.lock() {
            requests.remove(&self.id);
        }
    }
}

pub(crate) fn provider_scopes(
    args: &LocalSearchArgs,
    roots: &[PathBuf],
    hidden: &[PathBuf],
    mapped: &Path,
) -> Vec<(PathBuf, bool)> {
    let folder = args.folder.as_deref().map(Path::new);
    let mut scopes = Vec::new();
    for root in roots {
        let (scope, recursive) = match (args.scope.as_str(), folder) {
            ("folder", Some(folder)) if folder.starts_with(root) => (folder, args.recursive),
            ("folder", Some(folder)) if args.recursive && root.starts_with(folder) => {
                (root.as_path(), true)
            }
            ("folder", _) => continue,
            _ => (root.as_path(), true),
        };
        let scope = if scope.starts_with(mapped) {
            scope
        } else if recursive && mapped.starts_with(scope) {
            mapped
        } else {
            continue;
        };
        if !hidden.iter().any(|path| scope.starts_with(path)) {
            scopes.push((scope.to_path_buf(), recursive));
        }
    }
    scopes.sort();
    let mut distinct: Vec<(PathBuf, bool)> = Vec::new();
    for (scope, recursive) in scopes {
        if !distinct
            .iter()
            .any(|(parent, all)| scope == *parent || (*all && scope.starts_with(parent)))
        {
            distinct.push((scope, recursive));
        }
    }
    distinct
}

// `ranges`: the server takes the range filters (megapixels, exposure, focal)
fn supports_morfphoto_filters(args: &LocalSearchArgs, ranges: bool) -> bool {
    let remote = &args.remote;
    let f = &args.filters;
    let ranged = [f.min_megapixels, f.max_megapixels, f.min_iso, f.max_iso, f.min_aperture, f.max_aperture,
        f.min_shutter, f.max_shutter, f.min_focal, f.max_focal].iter().any(|v| *v != 0.0);
    !args.filters.unrated
        && !args.filters.no_keywords
        && !args.filters.no_metadata_text
        // versions with edits are listed among the others, with no way to ask for one kind
        && !matches!(args.filters.edited.as_str(), "edited" | "unedited")
        && matches!(args.filters.gps.as_str(), "" | "any")
        && args.filters.taken_from.len() <= 10
        && args.filters.taken_to.len() <= 10
        && args.filters.text_query.trim().is_empty()
        && args.filters.orientations.is_empty()
        && args.filters.aspect_ratios.is_empty()
        && args.filters.width == 0
        && args.filters.height == 0
        && (ranges || !ranged)
        && remote.taken_from.is_none()
        && remote.taken_to.is_none()
        && !remote.favorites
        && !remote.raw_only
        && remote.make.is_none()
        && remote.model.is_none()
        && remote.lens.is_none()
        && remote.country.is_none()
        && remote.city.is_none()
        && remote.person_ids.is_empty()
        && remote.tag_ids.is_empty()
        && remote.album_ids.is_empty()
}

fn emit_morfphoto_semantic_fallback(app: &AppHandle, reason: &str, fallback: &str) {
    let _ = app.emit(
        "morfphoto-semantic-fallback",
        serde_json::json!({ "reason": reason, "fallback": fallback }),
    );
}

fn emit_immich_semantic_fallback(app: &AppHandle, reason: &str) {
    let _ = app.emit(
        "immich-semantic-fallback",
        serde_json::json!({ "reason": reason }),
    );
}

/// What a "Show more like this" search ranks by, resolved once per request
/// before the scopes run. Each source takes the part it understands; one that
/// has nothing to rank by is skipped, and the search is unavailable only when
/// every source is.
struct Seed {
    /// The photo's embedding, from the local index or the Accelerator: ranks
    /// the local scopes and, when `accelerator` is set, the Accelerator's.
    vector: Option<Vec<f32>>,
    /// The Accelerator takes a query vector made by this build's model.
    accelerator: bool,
    /// The photo's path on the Accelerator's server, to leave out of its results.
    server_path: Option<String>,
    /// The photo's asset in Immich, which ranks the Immich scopes.
    immich_asset: Option<String>,
}

/// Prefix of the internal error of a scope that could not be ranked by the
/// seed (an old server, or no seed for that source). Not a failure of the
/// source, so it is neither recorded as one nor shown.
const SEED_SKIPPED: &str = "seed-skipped";

fn skipped(why: &str) -> String {
    format!("{SEED_SKIPPED}: {why}")
}

fn unavailable() -> String {
    format!("{SIMILAR_UNAVAILABLE}: no source can rank by this photo")
}

/// Whether a scope's error is a seed the source could not take, not a failure
/// of the source: nothing to record or to announce as a fallback.
fn seed_rejected(seed: Option<&Seed>, reason: &str) -> bool {
    reason.starts_with(SEED_SKIPPED) || (seed.is_some() && reason.starts_with("Immich: 400"))
}

/// Find what to rank by: the local embedding of the clicked version, else the
/// Accelerator's stored one (local analysis skips the photos under its root),
/// and the photo's Immich asset. Runs in the foreground job: it calls servers,
/// and takes no lock.
fn resolve_seed(
    app: &AppHandle,
    cache: &crate::catalog_index::CatalogIndex,
    runtime: &Path,
    morf_config: &morf_photo::Config,
    providers: &ActiveProviders,
    args: &mut LocalSearchArgs,
    cancelled: &dyn Fn() -> bool,
) -> Seed {
    let file = args.seed_path.as_deref().map(PathBuf::from);
    let mut vector = args
        .image_variant
        .as_deref()
        .and_then(|id| id.parse::<i64>().ok())
        .filter(|id| *id > 0)
        .and_then(|id| {
            cache
                .image_query(id, &args.subject, local_search::ANALYSIS_VERSION, local_search::MODEL_VERSION)
                .ok()
                .flatten()
        })
        .and_then(|(_, bytes)| local_search::decode(&bytes).ok());
    if vector.is_none() {
        // a stale or missing analysis: the photo is ranked by another source's
        args.image_variant = None;
    }
    let under_accelerator = file.as_deref().filter(|f| morf_config.covers(f));
    let server_path = under_accelerator.and_then(|f| morf_config.server_folder(f).ok());
    let mut accelerator = false;
    if providers.morfphoto_root.is_some() && !cancelled() {
        match morf_config.metrics() {
            Ok(metrics) => {
                accelerator = clip_providers::morf_photo_semantic_vector(&metrics);
                if let (None, Some(file), true) = (&vector, under_accelerator, accelerator) {
                    match morf_config.seed_embedding(file, &metrics) {
                        Ok(found) => vector = found,
                        Err(reason) => eprintln!("Immage Accelerator embedding unavailable: {reason}"),
                    }
                }
            }
            Err(reason) => eprintln!("Immage Accelerator status unavailable for similar photos: {reason}"),
        }
    }
    let mut immich_asset = args.seed_immich_asset.clone();
    if immich_asset.is_none() && !args.immich_searched && args.filters.edited != "edited" && !cancelled() {
        if let (Some(file), Some((client, cov))) =
            (file.as_deref(), immich_client_for(app, runtime, providers, false))
        {
            if cov.covers(file) {
                match client.asset_id_for_path(file, &cov.path_map(), cov.canonical_root.as_deref()) {
                    Ok(found) => immich_asset = found,
                    Err(reason) => eprintln!("Immich asset lookup for similar photos failed: {reason}"),
                }
            }
        }
    }
    Seed { vector, accelerator, server_path, immich_asset }
}

/// One Accelerator page: by text, or by the seed's vector. A seed the server
/// cannot take is `SEED_SKIPPED`, so an old server is never sent an empty text.
fn accelerator_page(
    morf_config: &morf_photo::Config,
    scope: &Path,
    args: &LocalSearchArgs,
    seed: Option<&Seed>,
) -> Result<(LocalPage, usize, usize), String> {
    match seed {
        None => morf_config.semantic(scope, args),
        Some(Seed { vector: Some(vector), accelerator: true, server_path, .. }) => morf_config
            .semantic_seeded(
                scope,
                args,
                &SeedQuery { vector, exclude_path: server_path.as_deref() },
            ),
        Some(_) => Err(skipped("the Immage Accelerator cannot rank by this photo")),
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct MultiCursor {
    sig: String,
    morfphoto: Vec<(String, Option<String>)>,
    immich: Vec<(String, Option<String>)>,
    local: Option<String>,
    // how many photos each source was asked for: a source's own cursor holds
    // only for that number, also once another source has run out
    size: u32,
}

fn multi_signature(
    args: &LocalSearchArgs,
    roots: &[PathBuf],
    hidden: &[PathBuf],
    seed: Option<&Seed>,
) -> Result<String, String> {
    let mut params = serde_json::to_value(args).map_err(|e| e.to_string())?;
    if let Some(obj) = params.as_object_mut() {
        obj.remove("next");
    }
    let mut hasher = Sha256::new();
    hasher.update(serde_json::to_vec(&(params, roots, hidden)).map_err(|e| e.to_string())?);
    if let Some(seed) = seed {
        // a page of another seed vector is not a page of this search
        for n in seed.vector.iter().flatten() {
            hasher.update(n.to_le_bytes());
        }
        hasher.update(seed.immich_asset.as_deref().unwrap_or("").as_bytes());
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// Fuse ordered hit lists across providers using Reciprocal Rank Fusion
/// (`1 / (60 + rank)`). Lists must be passed in precedence order
/// (`Immage Accelerator`, `Immich`, `local`) so higher-precedence hit metadata wins on
/// duplicate `(path, version)` keys.
fn fuse_rrf(lists: Vec<Vec<LocalHit>>) -> Vec<LocalHit> {
    const K: f64 = 60.0;
    let mut entries: Vec<(f64, LocalHit)> = Vec::new();
    let mut index_by_key: HashMap<(String, u32), usize> = HashMap::new();
    for list in lists {
        let mut seen_in_list: HashSet<(String, u32)> = HashSet::new();
        for (rank, hit) in list.into_iter().enumerate() {
            let key = (hit.image.path.clone(), hit.image.version);
            if !seen_in_list.insert(key.clone()) {
                continue;
            }
            let add = 1.0 / (K + (rank + 1) as f64);
            if let Some(&idx) = index_by_key.get(&key) {
                entries[idx].0 += add;
            } else {
                let idx = entries.len();
                index_by_key.insert(key, idx);
                entries.push((add, hit));
            }
        }
    }
    entries.sort_by(|(sa, ha), (sb, hb)| {
        sb.total_cmp(sa)
            .then_with(|| ha.image.path.cmp(&hb.image.path))
            .then_with(|| ha.image.version.cmp(&hb.image.version))
    });
    entries
        .into_iter()
        .map(|(score, mut hit)| {
            hit.score = score;
            hit
        })
        .collect()
}

fn immich_client_for(
    app: &AppHandle,
    runtime: &Path,
    providers: &ActiveProviders,
    allow_fallback_map: bool,
) -> Option<(Immich, ImmichCoverage)> {
    let conn = clip_providers::immich_search_connection(app)?;
    let cov = providers.immich.clone().or_else(|| {
        if !allow_fallback_map {
            return None;
        }
        let map = clip_providers::effective_immich_path_map(app, runtime);
        let local_root = PathBuf::from(map.local.trim());
        if map.immich.trim().is_empty() || !local_root.is_absolute() {
            return None;
        }
        let canonical_root = crate::volumes::answering(&local_root)
            .then(|| std::fs::canonicalize(&local_root).ok())
            .flatten()
            .filter(|c| c != &local_root);
        Some(ImmichCoverage {
            local_root,
            canonical_root,
            server_root: map.immich.trim().to_string(),
        })
    })?;
    let client = Immich::new_with_timeout(&conn, IMMICH_SMART_TIMEOUT).ok()?;
    Some((client, cov))
}

/// Which local photos a filter's People row and Closed eyes flag admit; None when it asks for neither. Search and
/// Find's value lists (`find_facets`) both ask here, so the lists count the photos the search shows. Reads faces.sqlite.
pub(crate) fn people_sets(app: &AppHandle, filters: &crate::search_filters::GridFilter) -> Result<Option<crate::faces_store::PathSets>, String> {
    let Some(ai) = app.try_state::<crate::pack_cmds::AiState>() else { return Ok(None) };
    let mut found = None;
    // Find's People row: this computer's people while People is on. With People off nobody is known here, so a
    // filter that includes people shows no local photo (the rest of it is not asked of this source)
    if let Some(people) = filters.people.as_ref() {
        if ai.faces.enabled() {
            found = Some(ai.people.store()?.filter_paths(people)?);
        } else if !people.include.is_empty() {
            found = Some(crate::faces_store::PathSets { allow: Some(Default::default()), deny: Default::default() });
        }
    }
    // Find's Closed eyes flag: only with the eye model, and it narrows what the People row allows
    if filters.closed_eyes && ai.faces.enabled() && ai.faces.eyes().is_some() {
        let closed = ai.people.store()?.closed_eye_paths(crate::faces_culling::EyeMode::MainSubject)?;
        let sets = found.get_or_insert_with(Default::default);
        sets.allow = Some(match sets.allow.take() {
            Some(allowed) => allowed.intersection(&closed).cloned().collect(),
            None => closed,
        });
    }
    Ok(found)
}

#[allow(clippy::too_many_arguments)]
fn run_local_query(
    app: &AppHandle,
    cache: &crate::catalog_index::CatalogIndex,
    models: &crate::clip_models::Models,
    engine: &crate::engine::Tagged,
    runtime: &Path,
    morf_config: &morf_photo::Config,
    args: &LocalSearchArgs,
    roots: &[PathBuf],
    hidden: &[PathBuf],
    excluded_vector_scopes: Vec<PathBuf>,
    seed: Option<&Seed>,
    cancelled: &(impl Fn() -> bool + Sync),
) -> Result<LocalPage, String> {
    let vector = if let Some(seed) = seed {
        Some(seed.vector.clone().ok_or_else(unavailable)?)
    } else if args.mode == "smart" && !args.text.trim().is_empty() {
        Some(crate::clip_infer::text(models, engine, runtime, &args.text)?)
    } else {
        None
    };
    if cancelled() {
        return Err("Search cancelled".into());
    }
    let mut provider = ProviderMetadata::default();
    provider.people = people_sets(app, &args.filters)?;
    if !excluded_vector_scopes.is_empty() {
        provider.exclude_vector_scopes(excluded_vector_scopes);
    }
    if let Some(mapped) = morf_config.mapped_root() {
        // A metadata query reads a complete local copy of the catalog by SQL, so
        // only the matching rows are loaded; a semantic query needs its images by
        // path and lists each folder as before.
        let metadata_only = vector.is_none();
        let sql = metadata_only && crate::mirror_query::Source::ready(runtime, morf_config);
        let mut from_copy = Vec::new();
        for (scope, recursive) in provider_scopes(args, roots, hidden, &mapped) {
            if !provider.includes_in_local_query(&scope, vector.is_some()) || !morf_config.covers(&scope) {
                continue;
            }
            if sql {
                from_copy.push((scope, recursive));
                continue;
            }
            let result = morf_config.list_cached(Some(runtime), &scope, recursive, cancelled);
            if cancelled() {
                return Err("Search cancelled".into());
            }
            match result {
                Ok((mut images, cache_write)) => {
                    if metadata_only {
                        for image in &mut images {
                            if cancelled() { return Err("Search cancelled".into()); }
                            crate::library_cmds::apply_video_metadata(runtime, image);
                        }
                    }
                    provider.add(scope, recursive, images);
                    if let Some(write) = cache_write {
                        tauri::async_runtime::spawn_blocking(move || write.persist());
                    }
                }
                Err(reason) => {
                    eprintln!("Immage Accelerator catalog listing failed: {reason}");
                    let _ = app.emit("morfphoto-fallback", scope.to_string_lossy().as_ref());
                }
            }
        }
        if !from_copy.is_empty() {
            provider.add_mirror(crate::mirror_query::Source {
                runtime: runtime.to_owned(),
                config: morf_config.clone(),
                scopes: from_copy,
                overrides: crate::library_cmds::with_video_mirror_overrides(
                    runtime, morf_config, app.state::<AppState>().mirror.snapshot()),
            });
            // the copy may be behind the server: ask for a sync, which never
            // blocks this search
            app.state::<AppState>().mirror.kick();
        }
    }
    if vector.is_none() {
        provider.index = index_query::Source::open(runtime, morf_config.configured_root().as_deref());
    }
    let mut page =
        local_search::retrieve_with_provider(cache, args, roots, hidden, vector, &provider, cancelled)?;
    for hit in &mut page.items {
        crate::library_cmds::identify_library_image(engine, &mut hit.image);
    }
    Ok(page)
}

trait SearchBackend {
    fn morfphoto_covers(&self, folder: &Path) -> bool;
    fn morfphoto_page(
        &self,
        scope: &Path,
        args: &LocalSearchArgs,
        seed: Option<&Seed>,
    ) -> Result<(LocalPage, usize, usize), String>;
    fn emit_morfphoto_coverage(&self, indexed: usize, eligible: usize);
    fn record_morfphoto_failure(&self, reason: &str, fallback_to: &str, emit: bool);
    #[allow(clippy::too_many_arguments)]
    fn immich_page(
        &self,
        scope: &Path,
        recursive: bool,
        hidden: &[PathBuf],
        excluded: &[PathBuf],
        args: &LocalSearchArgs,
        seed_asset: Option<&str>,
        allow_cooldown: bool,
        providers: &ActiveProviders,
        cancelled: &(impl Fn() -> bool + Sync),
    ) -> Result<LocalPage, String>;
    fn record_immich_failure(&self, reason: &str);
    fn local_query(
        &self,
        args: &LocalSearchArgs,
        roots: &[PathBuf],
        hidden: &[PathBuf],
        excluded_vector_scopes: Vec<PathBuf>,
        seed: Option<&Seed>,
        cancelled: &(impl Fn() -> bool + Sync),
    ) -> Result<LocalPage, String>;
    fn local_models_installed(&self) -> bool;
    fn tag_hit(&self, hit: &mut LocalHit, version: i64);
}

struct TauriSearchBackend<'a> {
    app: &'a AppHandle,
    cache: &'a crate::catalog_index::CatalogIndex,
    models: &'a crate::clip_models::Models,
    engine: &'a crate::engine::Tagged,
    clip_providers: &'a clip_providers::ProbeCache,
    runtime: &'a Path,
    morf_config: &'a morf_photo::Config,
}

impl SearchBackend for TauriSearchBackend<'_> {
    fn morfphoto_covers(&self, folder: &Path) -> bool {
        self.morf_config.covers(folder)
    }
    fn morfphoto_page(
        &self,
        scope: &Path,
        args: &LocalSearchArgs,
        seed: Option<&Seed>,
    ) -> Result<(LocalPage, usize, usize), String> {
        accelerator_page(self.morf_config, scope, args, seed)
    }
    fn emit_morfphoto_coverage(&self, indexed: usize, eligible: usize) {
        let _ = self.app.emit(
            "morfphoto-coverage",
            serde_json::json!({ "indexed": indexed, "eligible": eligible }),
        );
    }
    fn record_morfphoto_failure(&self, reason: &str, fallback_to: &str, emit: bool) {
        self.clip_providers.record_morfphoto_failure(self.runtime);
        if emit {
            emit_morfphoto_semantic_fallback(self.app, reason, fallback_to);
        }
    }
    fn immich_page(
        &self,
        scope: &Path,
        recursive: bool,
        hidden: &[PathBuf],
        excluded: &[PathBuf],
        args: &LocalSearchArgs,
        seed_asset: Option<&str>,
        allow_cooldown: bool,
        providers: &ActiveProviders,
        cancelled: &(impl Fn() -> bool + Sync),
    ) -> Result<LocalPage, String> {
        let (client, cov) = immich_client_for(self.app, self.runtime, providers, allow_cooldown)
            .ok_or("Immich is unavailable")?;
        client.smart_in_folder(
            scope,
            recursive,
            hidden,
            excluded,
            &cov.path_map(),
            cov.canonical_root.as_deref(),
            args,
            seed_asset,
            self.cache,
            cancelled,
        )
    }
    fn record_immich_failure(&self, reason: &str) {
        self.clip_providers.record_immich_failure(self.app, self.runtime);
        emit_immich_semantic_fallback(self.app, reason);
    }
    fn local_query(
        &self,
        args: &LocalSearchArgs,
        roots: &[PathBuf],
        hidden: &[PathBuf],
        excluded_vector_scopes: Vec<PathBuf>,
        seed: Option<&Seed>,
        cancelled: &(impl Fn() -> bool + Sync),
    ) -> Result<LocalPage, String> {
        run_local_query(
            self.app,
            self.cache,
            self.models,
            self.engine,
            self.runtime,
            self.morf_config,
            args,
            roots,
            hidden,
            excluded_vector_scopes,
            seed,
            cancelled,
        )
    }
    fn local_models_installed(&self) -> bool {
        self.models.installed()
    }
    fn tag_hit(&self, hit: &mut LocalHit, version: i64) {
        hit.image.imgid = self.engine.cached_photo(&hit.image.path, version);
    }
}

#[allow(clippy::too_many_arguments)]
fn run_library_smart_search(
    app: &AppHandle,
    cache: &crate::catalog_index::CatalogIndex,
    models: &crate::clip_models::Models,
    engine: &crate::engine::Tagged,
    clip_providers: &clip_providers::ProbeCache,
    runtime: &Path,
    morf_config: &morf_photo::Config,
    providers: &ActiveProviders,
    args: &LocalSearchArgs,
    seed: Option<&Seed>,
    roots: &[PathBuf],
    hidden: &[PathBuf],
    cancelled: &(impl Fn() -> bool + Sync),
) -> Result<LocalPage, String> {
    let backend = TauriSearchBackend { app, cache, models, engine, clip_providers, runtime, morf_config };
    run_library_smart_search_with(&backend, providers, args, seed, roots, hidden, cancelled)
}

fn run_library_smart_search_with(
    backend: &impl SearchBackend,
    providers: &ActiveProviders,
    args: &LocalSearchArgs,
    seed: Option<&Seed>,
    roots: &[PathBuf],
    hidden: &[PathBuf],
    cancelled: &(impl Fn() -> bool + Sync),
) -> Result<LocalPage, String> {
    // the Accelerator knows nothing of the folders hidden here
    let drop_hidden = |page: &mut LocalPage| {
        page.items.retain(|hit| !hidden.iter().any(|h| Path::new(&hit.image.path).starts_with(h)));
    };
    let sig = multi_signature(args, roots, hidden, seed)?;
    let parsed_multi: Option<MultiCursor> = if let Some(next) = args.next.as_deref() {
        if let Some(raw) = next.strip_prefix("multi:") {
            let cursor: MultiCursor =
                serde_json::from_str(raw).map_err(|_| "Invalid multi-provider search cursor")?;
            if cursor.sig != sig {
                return Err(format!(
                    "{INDEX_CHANGED}: search parameters changed; restart the search"
                ));
            }
            Some(cursor)
        } else {
            None
        }
    } else {
        None
    };

    // Native single-provider pagination cursors bypass planning and go straight to their owner.
    if let Some(next) = args.next.as_deref() {
        if next.starts_with("morfphoto:") {
            let plan = clip_providers::plan_library_scopes(roots, hidden, providers, args.immich_searched);
            let scope = plan
                .morfphoto
                .first()
                .ok_or("Immage Accelerator scope is no longer available")?;
            let mut scope_args = args.clone();
            scope_args.scope = "folder".into();
            scope_args.folder = Some(scope.to_string_lossy().into_owned());
            scope_args.recursive = true;
            let (mut page, indexed, eligible) =
                backend.morfphoto_page(scope, &scope_args, seed)?;
            if cancelled() {
                return Err("Search cancelled".into());
            }
            drop_hidden(&mut page);
            if indexed < eligible {
                backend.emit_morfphoto_coverage(indexed, eligible);
            }
            for hit in &mut page.items {
                backend.tag_hit(hit, 0);
            }
            return Ok(page);
        }
        if next.starts_with("immich:") {
            let plan = clip_providers::plan_library_scopes(roots, hidden, providers, false);
            let (scope, excluded) = plan
                .immich
                .first()
                .ok_or("Immich scope is no longer available")?;
            let mut page = backend.immich_page(
                scope,
                true,
                hidden,
                excluded,
                args,
                seed.and_then(|s| s.immich_asset.as_deref()),
                true,
                providers,
                cancelled,
            )?;
            if cancelled() {
                return Err("Search cancelled".into());
            }
            for hit in &mut page.items {
                let version = i64::from(hit.image.version);
                backend.tag_hit(hit, version);
            }
            return Ok(page);
        }
    }

    // Build scope plan respecting Immage Accelerator -> Immich -> local precedence.
    let edited_only = args.filters.edited == "edited";
    let effective_providers = if edited_only {
        ActiveProviders::default()
    } else if !supports_morfphoto_filters(args, providers.morfphoto_filter_ranges) {
        ActiveProviders {
            morfphoto_root: None,
            immich: providers.immich.clone(),
            ..Default::default()
        }
    } else {
        providers.clone()
    };

    let plan = clip_providers::plan_library_scopes(
        roots,
        hidden,
        &effective_providers,
        args.immich_searched,
    );

    // If neither Immage Accelerator nor Immich covers any root (and no multi-cursor), use pure local path.
    if parsed_multi.is_none() && plan.morfphoto.is_empty() && plan.immich.is_empty() {
        return backend.local_query(args, roots, hidden, plan.local_excluded, seed, cancelled);
    }

    // Build per-scope worklists. On subsequent "multi:" pages, only fetch scopes
    // that still carry a `Some(cursor)`.
    let mut morf_jobs: Vec<(PathBuf, Option<String>)> = match &parsed_multi {
        Some(c) => c
            .morfphoto
            .iter()
            .filter_map(|(p, cur)| cur.as_ref().map(|cur| (PathBuf::from(p), Some(cur.clone()))))
            .collect(),
        None => plan.morfphoto.iter().map(|p| (p.clone(), None)).collect(),
    };
    let mut immich_jobs: Vec<(PathBuf, Vec<PathBuf>, Option<String>)> = match &parsed_multi {
        Some(c) => c
            .immich
            .iter()
            .filter_map(|(p, cur)| {
                cur.as_ref().map(|cur| {
                    let pb = PathBuf::from(p);
                    let ex = plan
                        .immich
                        .iter()
                        .find(|(s, _)| s == &pb)
                        .map(|(_, e)| e.clone())
                        .unwrap_or_default();
                    (pb, ex, Some(cur.clone()))
                })
            })
            .collect(),
        None => plan
            .immich
            .iter()
            .map(|(p, ex)| (p.clone(), ex.clone(), None))
            .collect(),
    };
    let mut local_cursor: Option<String> = parsed_multi.as_ref().and_then(|c| c.local.clone());
    let mut run_local = match &parsed_multi {
        Some(c) => c.local.is_some(),
        None => plan.has_local_scope,
    };
    let mut local_excluded = plan.local_excluded.clone();

    let total_sources = morf_jobs.len() + immich_jobs.len() + usize::from(run_local);
    let single_source_first_page = parsed_multi.is_none() && total_sources == 1;
    let per_source_size = match &parsed_multi {
        Some(c) => c.size.clamp(1, args.size.max(1)),
        None if total_sources <= 1 => args.size,
        None => (args.size / total_sources as u32).max(1),
    };

    let mut hit_lists: Vec<Vec<LocalHit>> = Vec::new();
    let mut next_morf: Vec<(String, Option<String>)> = Vec::new();
    let mut next_immich: Vec<(String, Option<String>)> = Vec::new();
    let mut next_local: Option<String> = None;
    let mut any_remote_succeeded = false;
    // a seeded search runs only if some source took the seed
    let mut attempted = false;

    // 1. Immage Accelerator scopes
    for (scope, cursor) in morf_jobs.drain(..) {
        if cancelled() {
            return Err("Search cancelled".into());
        }
        let mut scope_args = args.clone();
        scope_args.scope = "folder".into();
        scope_args.folder = Some(scope.to_string_lossy().into_owned());
        scope_args.recursive = true;
        scope_args.size = per_source_size;
        scope_args.next = cursor;
        match backend.morfphoto_page(&scope, &scope_args, seed) {
            Ok((mut page, indexed, eligible)) if !cancelled() => {
                attempted = true;
                drop_hidden(&mut page);
                if indexed < eligible {
                    backend.emit_morfphoto_coverage(indexed, eligible);
                }
                for hit in &mut page.items {
                    backend.tag_hit(hit, 0);
                }
                if single_source_first_page {
                    return Ok(page);
                }
                any_remote_succeeded = true;
                next_morf.push((scope.to_string_lossy().into_owned(), page.next));
                hit_lists.push(page.items);
            }
            Ok(_) => return Err("Search cancelled".into()),
            Err(reason) => {
                if cancelled() {
                    return Err("Search cancelled".into());
                }
                let immich_covers = !args.immich_searched
                    && effective_providers
                        .immich
                        .as_ref()
                        .is_some_and(|cov| cov.covers(&scope));
                if seed_rejected(seed, &reason) {
                    eprintln!("similar photos: Immage Accelerator scope skipped: {reason}");
                } else {
                    attempted = true;
                    backend.record_morfphoto_failure(
                        &reason,
                        if immich_covers { "immich" } else { "local" },
                        true,
                    );
                }
                if parsed_multi.is_none() {
                    if immich_covers {
                        // Fall through this scope to Immich: either lift its exclusion
                        // from an existing parent Immich scope or add a new Immich scope.
                        let mut lifted = false;
                        for (im_scope, ex, _) in &mut immich_jobs {
                            if clip_providers::path_within(&scope, im_scope) {
                                ex.retain(|e| e != &scope);
                                lifted = true;
                            }
                        }
                        if !lifted {
                            immich_jobs.push((scope, Vec::new(), None));
                        }
                    } else {
                        // Fall through this scope to local CLIP.
                        local_excluded.retain(|ex| ex != &scope);
                        run_local =
                            clip_providers::roots_have_uncovered_paths(roots, hidden, &local_excluded);
                    }
                }
            }
        }
    }

    // 2. Immich scopes
    if !immich_jobs.is_empty() {
        for (scope, excluded, cursor) in immich_jobs {
            if cancelled() {
                return Err("Search cancelled".into());
            }
            let seed_asset = seed.map(|s| s.immich_asset.as_deref());
            let res = if seed_asset == Some(None) {
                Err(skipped("Immich does not have this photo"))
            } else {
                let mut scope_args = args.clone();
                scope_args.size = per_source_size;
                scope_args.next = cursor;
                backend.immich_page(
                    &scope,
                    true,
                    hidden,
                    &excluded,
                    &scope_args,
                    seed_asset.flatten(),
                    parsed_multi.is_some(),
                    &effective_providers,
                    cancelled,
                )
            };
            match res {
                Ok(mut page) if !cancelled() => {
                    attempted = true;
                    for hit in &mut page.items {
                        let version = i64::from(hit.image.version);
                        backend.tag_hit(hit, version);
                    }
                    if single_source_first_page && hit_lists.is_empty() && !run_local {
                        return Ok(page);
                    }
                    any_remote_succeeded = true;
                    next_immich.push((scope.to_string_lossy().into_owned(), page.next));
                    hit_lists.push(page.items);
                }
                Ok(_) => return Err("Search cancelled".into()),
                Err(reason) => {
                    if cancelled() {
                        return Err("Search cancelled".into());
                    }
                    if seed_rejected(seed, &reason) {
                        eprintln!("similar photos: Immich scope skipped: {reason}");
                    } else {
                        attempted = true;
                        backend.record_immich_failure(&reason);
                    }
                    if parsed_multi.is_none() {
                        local_excluded.retain(|ex| ex != &scope);
                        run_local =
                            clip_providers::roots_have_uncovered_paths(roots, hidden, &local_excluded);
                    }
                }
            }
        }
    }

    // 3. Local CLIP for remaining uncovered scopes
    if run_local && seed.is_some_and(|s| s.vector.is_none()) {
        eprintln!("similar photos: local scopes skipped: the photo has no embedding");
        run_local = false;
    }
    if run_local {
        if cancelled() {
            return Err("Search cancelled".into());
        }
        let mut local_args = args.clone();
        local_args.size = if hit_lists.is_empty() && parsed_multi.is_none() {
            args.size
        } else {
            per_source_size
        };
        local_args.next = local_cursor.take();
        match backend.local_query(&local_args, roots, hidden, local_excluded, seed, cancelled) {
            Ok(page) => {
                attempted = true;
                if hit_lists.is_empty() && parsed_multi.is_none() {
                    return Ok(page);
                }
                next_local = page.next;
                hit_lists.push(page.items);
            }
            Err(err) if any_remote_succeeded && !cancelled() && !backend.local_models_installed() => {
                // Remote providers already produced results; do not fail the whole
                // library search merely because the optional local CLIP model is absent.
                eprintln!("local CLIP skipped for remaining library scopes: {err}");
            }
            Err(err) => return Err(err),
        }
    }

    if seed.is_some() && !attempted {
        return Err(unavailable());
    }
    let items = fuse_rrf(hit_lists);
    let has_more = next_morf.iter().any(|(_, c)| c.is_some())
        || next_immich.iter().any(|(_, c)| c.is_some())
        || next_local.is_some();
    let next = if has_more {
        let encoded = serde_json::to_string(&MultiCursor {
            sig,
            morfphoto: next_morf,
            immich: next_immich,
            local: next_local,
            size: per_source_size,
        })
        .map_err(|e| e.to_string())?;
        Some(format!("multi:{encoded}"))
    } else {
        None
    };

    Ok(LocalPage {
        items,
        next,
        revision: "multi".into(),
    })
}

/// "Show more like this" within one folder: the folder's provider ranks by the
/// photo, falling through Accelerator -> Immich -> local as a text search does.
#[allow(clippy::too_many_arguments)]
fn run_seeded_folder(
    app: &AppHandle,
    cache: &crate::catalog_index::CatalogIndex,
    models: &crate::clip_models::Models,
    engine: &crate::engine::Tagged,
    clip_providers: &clip_providers::ProbeCache,
    runtime: &Path,
    morf_config: &morf_photo::Config,
    providers: &ActiveProviders,
    args: &LocalSearchArgs,
    seed: &Seed,
    roots: &[PathBuf],
    hidden: &[PathBuf],
    cancelled: &(impl Fn() -> bool + Sync),
) -> Result<LocalPage, String> {
    let backend = TauriSearchBackend { app, cache, models, engine, clip_providers, runtime, morf_config };
    run_seeded_folder_with(&backend, providers, args, seed, roots, hidden, cancelled)
}

fn run_seeded_folder_with(
    backend: &impl SearchBackend,
    providers: &ActiveProviders,
    args: &LocalSearchArgs,
    seed: &Seed,
    roots: &[PathBuf],
    hidden: &[PathBuf],
    cancelled: &(impl Fn() -> bool + Sync),
) -> Result<LocalPage, String> {
    let folder = args.folder.as_deref().map(Path::new).ok_or("Choose a current folder")?;
    let in_library = roots.iter().any(|root| folder.starts_with(root))
        && !hidden.iter().any(|root| folder.starts_with(root));
    let mut last_error = None;
    if in_library {
        let morf_cursor = args.next.as_deref().is_some_and(|c| c.starts_with("morfphoto:"));
        let try_morf = supports_morfphoto_filters(args, providers.morfphoto_filter_ranges)
            && backend.morfphoto_covers(folder)
            && !hidden
                .iter()
                .any(|root| folder.starts_with(root) || (args.recursive && root.starts_with(folder)))
            && (morf_cursor || providers.for_path(folder) == ClipProvider::MorfPhoto);
        if try_morf {
            match backend.morfphoto_page(folder, args, Some(seed)) {
                Ok((mut page, indexed, eligible)) if !cancelled() => {
                    if indexed < eligible {
                        backend.emit_morfphoto_coverage(indexed, eligible);
                    }
                    for hit in &mut page.items {
                        backend.tag_hit(hit, 0);
                    }
                    return Ok(page);
                }
                Ok(_) => return Err("Search cancelled".into()),
                Err(reason) => {
                    if cancelled() {
                        return Err("Search cancelled".into());
                    }
                    if seed_rejected(Some(seed), &reason) {
                        eprintln!("similar photos: Immage Accelerator folder skipped: {reason}");
                    } else {
                        backend.record_morfphoto_failure(&reason, "local", !morf_cursor);
                        if morf_cursor {
                            return Err(reason);
                        }
                        last_error = Some(reason);
                    }
                }
            }
        }
        let try_immich = !args.immich_searched
            && args.filters.edited != "edited"
            && providers.immich.as_ref().is_some_and(|cov| cov.covers(folder));
        if try_immich {
            let res = match &seed.immich_asset {
                Some(asset) => backend.immich_page(
                    folder,
                    args.recursive,
                    hidden,
                    &[],
                    args,
                    Some(asset),
                    false,
                    providers,
                    cancelled,
                ),
                None => Err(skipped("Immich does not have this photo")),
            };
            match res {
                Ok(mut page) if !cancelled() => {
                    for hit in &mut page.items {
                        let version = i64::from(hit.image.version);
                        backend.tag_hit(hit, version);
                    }
                    return Ok(page);
                }
                Ok(_) => return Err("Search cancelled".into()),
                Err(reason) => {
                    if cancelled() {
                        return Err("Search cancelled".into());
                    }
                    if seed_rejected(Some(seed), &reason) {
                        eprintln!("similar photos: Immich folder skipped: {reason}");
                    } else {
                        backend.record_immich_failure(&reason);
                        last_error = Some(reason);
                    }
                }
            }
        }
    }
    if seed.vector.is_none() {
        return Err(last_error.unwrap_or_else(unavailable));
    }
    backend.local_query(args, roots, hidden, Vec::new(), Some(seed), cancelled)
}

#[tauri::command]
#[specta::specta]
pub async fn local_search(
    app: AppHandle,
    state: State<'_, AppState>,
    args: LocalSearchArgs,
    request_id: u64,
) -> Result<LocalPage, String> {
    args.validate()?;
    let cache = state
        .catalog_index
        .clone()
        .ok_or("Local metadata cache is unavailable")?;
    let ticket = state.local_search_requests.begin(request_id)?;
    let models = state.clip_models.clone();
    let engine = state.tagged.clone();
    let runtime = state.runtime.clone();
    let clip_providers = state.clip_providers.clone();
    let (send, receive) = tokio::sync::oneshot::channel();
    if !state
        .analysis_queue
        .submit_foreground(format!("local-search:{request_id}"), move |job| {
            let cancelled = || job.cancelled() || ticket.cancelled();
            let mut result: Result<LocalPage, String> = (|| {
                if cancelled() {
                    return Err("Search cancelled".into());
                }
                let (mut roots, hidden) = clip_providers::library_roots(&runtime);
                let morf_config = morf_photo::load(&runtime);
                // Metadata queries read the Library Index, so its folders are
                // searched too, listed in Folders or not. Smart search does not,
                // and must not send them to a server either.
                let smart = args.seeded() || (args.mode == "smart" && !args.text.trim().is_empty());
                let index = if smart {
                    None
                } else {
                    index_query::Source::open(&runtime, morf_config.configured_root().as_deref())
                };
                if let Some(index) = index {
                    index.add_roots(&mut roots);
                }
                if args.seeded() {
                    // Show more like this: every source ranks by the photo
                    let providers = clip_providers.resolve(&app, &runtime);
                    if cancelled() {
                        return Err("Search cancelled".into());
                    }
                    let mut args = args.clone();
                    let seed = resolve_seed(&app, &cache, &runtime, &morf_config, &providers, &mut args, &cancelled);
                    if cancelled() {
                        return Err("Search cancelled".into());
                    }
                    return if args.scope == "folder" {
                        run_seeded_folder(
                            &app, &cache, &models, &engine, &clip_providers, &runtime, &morf_config,
                            &providers, &args, &seed, &roots, &hidden, &cancelled,
                        )
                    } else {
                        run_library_smart_search(
                            &app, &cache, &models, &engine, &clip_providers, &runtime, &morf_config,
                            &providers, &args, Some(&seed), &roots, &hidden, &cancelled,
                        )
                    };
                }
                let is_smart_text = args.mode == "smart" && !args.text.trim().is_empty();

                if is_smart_text {
                    let providers = clip_providers.resolve(&app, &runtime);
                    if cancelled() {
                        return Err("Search cancelled".into());
                    }

                    if args.scope == "folder" {
                        if let Some(folder) = args.folder.as_deref().map(Path::new) {
                            let in_roots = roots.iter().any(|root| folder.starts_with(root));
                            let in_hidden = hidden.iter().any(|root| folder.starts_with(root));
                            if in_roots && !in_hidden {
                                // 1. Immage Accelerator (highest precedence)
                                let morf_cursor = args
                                    .next
                                    .as_deref()
                                    .is_some_and(|c| c.starts_with("morfphoto:"));
                                let try_morf = supports_morfphoto_filters(&args, providers.morfphoto_filter_ranges)
                                    && morf_config.covers(folder)
                                    && !hidden.iter().any(|root| {
                                        folder.starts_with(root)
                                            || (args.recursive && root.starts_with(folder))
                                    })
                                    && (morf_cursor
                                        || providers.for_path(folder) == ClipProvider::MorfPhoto);
                                if try_morf {
                                    match morf_config.semantic(folder, &args) {
                                        Ok((mut page, indexed, eligible)) if !cancelled() => {
                                            if indexed < eligible {
                                                let _ = app.emit(
                                                    "morfphoto-coverage",
                                                    serde_json::json!({
                                                        "indexed": indexed,
                                                        "eligible": eligible
                                                    }),
                                                );
                                            }
                                            for hit in &mut page.items {
                                                hit.image.imgid =
                                                    engine.cached_photo(&hit.image.path, 0);
                                            }
                                            return Ok(page);
                                        }
                                        Ok(_) => return Err("Search cancelled".into()),
                                        Err(reason) => {
                                            if cancelled() {
                                                return Err("Search cancelled".into());
                                            }
                                            clip_providers.record_morfphoto_failure(&runtime);
                                            if morf_cursor {
                                                return Err(reason);
                                            }
                                            let next_fallback = if !args.immich_searched
                                                && args.filters.edited != "edited"
                                                && providers
                                                    .immich
                                                    .as_ref()
                                                    .is_some_and(|cov| cov.covers(folder))
                                            {
                                                "immich"
                                            } else {
                                                "local"
                                            };
                                            emit_morfphoto_semantic_fallback(
                                                &app,
                                                &reason,
                                                next_fallback,
                                            );
                                        }
                                    }
                                }

                                // 2. Immich (second precedence)
                                let immich_cursor = args
                                    .next
                                    .as_deref()
                                    .is_some_and(|c| c.starts_with("immich:"));
                                let try_immich = !args.immich_searched
                                    && args.filters.edited != "edited"
                                    && (immich_cursor
                                        || providers
                                            .immich
                                            .as_ref()
                                            .is_some_and(|cov| cov.covers(folder)));
                                if try_immich {
                                    let res = match immich_client_for(
                                        &app,
                                        &runtime,
                                        &providers,
                                        immich_cursor,
                                    ) {
                                        Some((client, cov)) => client.smart_in_folder(
                                            folder,
                                            args.recursive,
                                            &hidden,
                                            &[],
                                            &cov.path_map(),
                                            cov.canonical_root.as_deref(),
                                            &args,
                                            None,
                                            &cache,
                                            cancelled,
                                        ),
                                        None => Err("Immich is unavailable".into()),
                                    };
                                    match res {
                                        Ok(mut page) if !cancelled() => {
                                            for hit in &mut page.items {
                                                hit.image.imgid = engine.cached_photo(
                                                    &hit.image.path,
                                                    i64::from(hit.image.version),
                                                );
                                            }
                                            return Ok(page);
                                        }
                                        Ok(_) => return Err("Search cancelled".into()),
                                        Err(reason) => {
                                            if cancelled() {
                                                return Err("Search cancelled".into());
                                            }
                                            clip_providers.record_immich_failure(&app, &runtime);
                                            if immich_cursor {
                                                return Err(reason);
                                            }
                                            emit_immich_semantic_fallback(&app, &reason);
                                        }
                                    }
                                }
                            }
                        }
                    } else if args.scope == "library" {
                        return run_library_smart_search(
                            &app,
                            &cache,
                            &models,
                            &engine,
                            &clip_providers,
                            &runtime,
                            &morf_config,
                            &providers,
                            &args,
                            None,
                            &roots,
                            &hidden,
                            &cancelled,
                        );
                    }
                }
                // 3. Local CLIP (third precedence) and all metadata/filename/similar queries
                run_local_query(
                    &app,
                    &cache,
                    &models,
                    &engine,
                    &runtime,
                    &morf_config,
                    &args,
                    &roots,
                    &hidden,
                    Vec::new(),
                    None,
                    &cancelled,
                )
            })();
            if let (Ok(page), false) = (&mut result, cancelled()) {
                crate::mirror_query::mark_served(
                    &runtime,
                    &morf_photo::load(&runtime),
                    &app.state::<AppState>().mirror.snapshot(),
                    page.items.iter_mut().map(|hit| &mut hit.image),
                );
            }
            let _ = job.commit(|| ticket.publish(|| send.send(result)));
        })
    {
        return Err("Background queue is full; retry local search shortly".into());
    }
    receive.await.map_err(|_| "Search cancelled".to_string())?
}

#[tauri::command]
#[specta::specta]
pub fn local_search_cancel(state: State<'_, AppState>, request_id: u64) {
    state.local_search_requests.cancel(request_id);
}

/// Resolve the clicked file version to a cache identity, never an engine ID.
#[tauri::command]
#[specta::specta]
pub async fn local_search_seed(
    state: State<'_, AppState>,
    path: String,
    version: u32,
) -> Result<Option<String>, String> {
    let Some(cache) = state.catalog_index.clone() else {
        return Ok(None);
    };
    tauri::async_runtime::spawn_blocking(move || seed(&cache, &path, version))
        .await
        .map_err(|e| e.to_string())?
}

fn seed(
    cache: &crate::catalog_index::CatalogIndex,
    path: &str,
    version: u32,
) -> Result<Option<String>, String> {
    let key = if version == 0 {
        String::new()
    } else {
        format!("version:{version}")
    };
    Ok(cache
        .path_variants(path)?
        .into_iter()
        .find(|v| v.copy_key == key)
        .map(|v| v.id.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dummy_hit(path: &str, rating: u8) -> LocalHit {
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
        image["imgid"] = serde_json::json!(0);
        image["path"] = serde_json::json!(path);
        image["filename"] = serde_json::json!(
            Path::new(path)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("a.jpg")
        );
        image["rating"] = serde_json::json!(rating);
        image["version"] = serde_json::json!(0);
        image["copy"] = serde_json::json!(false);
        LocalHit {
            asset_id: None,
            variant_id: None,
            subject: "original".into(),
            score: 0.0,
            image: serde_json::from_value(image).unwrap(),
            index_only: false,
        }
    }

    #[test]
    fn smart_search_with_minimum_rating_prefers_accelerator_on_a_shared_root() {
        let root = PathBuf::from("/nas");
        let providers = ActiveProviders {
            morfphoto_root: Some(root.clone()),
            immich: Some(clip_providers::ImmichCoverage {
                local_root: root.clone(),
                canonical_root: None,
                server_root: "/photos".into(),
            }),
            ..Default::default()
        };
        let mut args = LocalSearchArgs {
            text: "mountain".into(),
            ..Default::default()
        };
        // Find sends the rating in both sets of filters.
        args.filters.min_rating = 3;
        args.remote.min_rating = Some(3);

        assert!(supports_morfphoto_filters(&args, false));
        assert!(providers.for_path(&root) == ClipProvider::MorfPhoto);
        let plan = clip_providers::plan_library_scopes(std::slice::from_ref(&root), &[], &providers, false);
        assert_eq!(plan.morfphoto, vec![root]);
        assert!(plan.immich.is_empty());
        assert!(!plan.has_local_scope);
    }

    #[test]
    fn ranges_go_to_the_accelerator_only_when_it_takes_them() {
        for set in [
            |f: &mut crate::search_filters::GridFilter| f.min_megapixels = 20.0,
            |f: &mut crate::search_filters::GridFilter| f.max_iso = 400.0,
            |f: &mut crate::search_filters::GridFilter| f.min_aperture = 2.8,
            |f: &mut crate::search_filters::GridFilter| f.max_shutter = 0.5,
            |f: &mut crate::search_filters::GridFilter| f.min_focal = 35.0,
        ] {
            let mut args = LocalSearchArgs::default();
            set(&mut args.filters);
            assert!(!supports_morfphoto_filters(&args, false));
            assert!(supports_morfphoto_filters(&args, true));
        }
        // the 35 mm switch alone is no range
        let mut args = LocalSearchArgs::default();
        args.filters.focal35 = true;
        assert!(supports_morfphoto_filters(&args, false));
    }

    #[test]
    fn fuse_rrf_merges_ranks_and_prefers_higher_precedence_provider_metadata() {
        let morf = vec![dummy_hit("/nas/shared.jpg", 5), dummy_hit("/nas/only-morf.jpg", 3)];
        let immich = vec![dummy_hit("/nas/shared.jpg", 1), dummy_hit("/immich/a.jpg", 4)];
        let local = vec![dummy_hit("/local/b.jpg", 2)];

        let merged = fuse_rrf(vec![morf, immich, local]);
        assert_eq!(merged.len(), 4);
        // /nas/shared.jpg appeared at rank 1 in two lists -> highest fused score,
        // and keeps Immage Accelerator's rating (5) over Immich's (1).
        assert_eq!(merged[0].image.path, "/nas/shared.jpg");
        assert_eq!(merged[0].image.rating, 5);
        // Remaining rank-1 and rank-2 hits are deterministic and deduplicated.
        assert_eq!(merged[1].image.path, "/local/b.jpg");
        assert_eq!(merged[2].image.path, "/immich/a.jpg");
        assert_eq!(merged[3].image.path, "/nas/only-morf.jpg");
    }

    fn seed(vector: Option<Vec<f32>>, accelerator: bool, immich: Option<&str>) -> Seed {
        Seed {
            vector,
            accelerator,
            server_path: Some("/photos/a.jpg".into()),
            immich_asset: immich.map(str::to_owned),
        }
    }

    #[test]
    fn an_accelerator_that_cannot_take_the_seed_is_skipped_without_a_request() {
        let config = morf_photo::Config::default();
        let args = LocalSearchArgs::default();
        let scope = Path::new("/nas");
        for seed in [
            seed(None, true, None),
            seed(Some(vec![0.0; 512]), false, None),
        ] {
            let reason = accelerator_page(&config, scope, &args, Some(&seed)).err().unwrap();
            assert!(reason.starts_with(SEED_SKIPPED), "{reason}");
            assert!(seed_rejected(Some(&seed), &reason));
        }
    }

    #[test]
    fn immich_400_is_a_rejected_seed_only_for_a_seeded_search() {
        let s = seed(None, false, Some("id"));
        assert!(seed_rejected(Some(&s), "Immich: 400 Bad Request"));
        assert!(!seed_rejected(None, "Immich: 400 Bad Request"));
        assert!(!seed_rejected(Some(&s), "Immich: 500 Internal Server Error"));
        assert!(!seed_rejected(Some(&s), "Immage Accelerator semantic request failed"));
        assert!(unavailable().starts_with(SIMILAR_UNAVAILABLE));
    }

    #[test]
    fn a_page_is_for_one_seed() {
        let args = LocalSearchArgs { seed_path: Some("/nas/a.jpg".into()), ..Default::default() };
        let roots = [PathBuf::from("/nas")];
        let one = seed(Some(vec![1.0; 4]), true, Some("a"));
        let same = multi_signature(&args, &roots, &[], Some(&one)).unwrap();
        assert_eq!(same, multi_signature(&args, &roots, &[], Some(&one)).unwrap());
        for other in [seed(Some(vec![0.5; 4]), true, Some("a")), seed(Some(vec![1.0; 4]), true, Some("b"))] {
            assert_ne!(same, multi_signature(&args, &roots, &[], Some(&other)).unwrap());
        }
    }

    #[test]
    fn similar_hits_from_the_accelerator_and_local_merge_by_rank() {
        // the seed is left out of both lists by its sources; the rest fuse
        let accelerator = vec![dummy_hit("/nas/x.jpg", 3), dummy_hit("/nas/y.jpg", 3)];
        let local = vec![dummy_hit("/local/p.jpg", 3), dummy_hit("/nas/x.jpg", 3)];
        let merged = fuse_rrf(vec![accelerator, local]);
        let paths: Vec<_> = merged.iter().map(|h| h.image.path.as_str()).collect();
        assert_eq!(paths, vec!["/nas/x.jpg", "/local/p.jpg", "/nas/y.jpg"]);
        assert!(!paths.contains(&"/nas/a.jpg"));
    }

    #[test]
    fn provider_scopes_intersect_roots_folders_and_recursion() {
        let path = Path::new("/library/share");
        let roots = vec![
            PathBuf::from("/library"),
            path.join("overlap"),
            path.with_file_name("share-other"),
        ];
        let mut args = LocalSearchArgs::default();
        assert_eq!(
            provider_scopes(&args, &roots, &[], path),
            vec![(path.to_path_buf(), true)]
        );
        args.scope = "folder".into();
        args.folder = Some("/library".into());
        assert!(provider_scopes(&args, &roots, &[], path).is_empty());
        args.recursive = true;
        assert_eq!(
            provider_scopes(&args, &roots, &[], path),
            vec![(path.to_path_buf(), true)]
        );
        assert!(provider_scopes(&args, &roots, &[path.to_path_buf()], path).is_empty());
        args.folder = Some("/library/share/a".into());
        args.recursive = false;
        assert_eq!(
            provider_scopes(&args, &roots, &[], path),
            vec![(path.join("a"), false)]
        );
    }

    #[test]
    fn cancellation_retains_admission_until_work_exits_and_blocks_late_publication() {
        let requests = Arc::new(Requests::default());
        let mut tickets = Vec::new();
        for id in 1..=4 {
            tickets.push(requests.begin(id).unwrap());
        }
        assert!(requests.begin(1).is_err());
        assert!(requests.begin(5).is_err());
        requests.cancel(1);
        assert!(tickets[0].cancelled());
        assert!(tickets[0].publish(|| panic!("late publish")).is_none());
        assert!(requests.begin(5).is_err());
        tickets.remove(0);
        let next = requests.begin(5).unwrap();
        assert_eq!(next.publish(|| 42), Some(42));
        requests.cancel_all();
        assert!(next.cancelled());
    }

    type MorfHandler = Box<dyn Fn(&Path, &LocalSearchArgs) -> Result<(LocalPage, usize, usize), String>>;
    type ImmichHandler = Box<dyn Fn(&Path, &[PathBuf], &LocalSearchArgs) -> Result<LocalPage, String>>;
    type LocalHandler = Box<dyn Fn(&LocalSearchArgs, &[PathBuf]) -> Result<LocalPage, String>>;

    struct MockBackend {
        morf_root: Option<PathBuf>,
        morf_fn: MorfHandler,
        immich_fn: ImmichHandler,
        local_fn: LocalHandler,
        local_installed: bool,
        calls: std::cell::RefCell<Vec<String>>,
        coverage: std::cell::RefCell<Vec<(usize, usize)>>,
        morf_fallbacks: std::cell::RefCell<Vec<(String, String, bool)>>,
        immich_fallbacks: std::cell::RefCell<Vec<String>>,
    }

    impl MockBackend {
        fn new() -> Self {
            Self {
                morf_root: None,
                morf_fn: Box::new(|_, _| Err("morf unused".into())),
                immich_fn: Box::new(|_, _, _| Err("immich unused".into())),
                local_fn: Box::new(|_, _| Err("local unused".into())),
                local_installed: true,
                calls: Default::default(),
                coverage: Default::default(),
                morf_fallbacks: Default::default(),
                immich_fallbacks: Default::default(),
            }
        }
    }

    impl SearchBackend for MockBackend {
        fn morfphoto_covers(&self, folder: &Path) -> bool {
            self.morf_root.as_deref().is_some_and(|r| clip_providers::path_within(folder, r))
        }
        fn morfphoto_page(&self, scope: &Path, args: &LocalSearchArgs, _seed: Option<&Seed>) -> Result<(LocalPage, usize, usize), String> {
            self.calls.borrow_mut().push(format!("morf:{}:{}:{}", scope.display(), args.size, args.next.as_deref().unwrap_or("")));
            (self.morf_fn)(scope, args)
        }
        fn emit_morfphoto_coverage(&self, indexed: usize, eligible: usize) {
            self.coverage.borrow_mut().push((indexed, eligible));
        }
        fn record_morfphoto_failure(&self, reason: &str, fallback_to: &str, emit: bool) {
            self.morf_fallbacks.borrow_mut().push((reason.into(), fallback_to.into(), emit));
        }
        fn immich_page(&self, scope: &Path, _recursive: bool, _hidden: &[PathBuf], excluded: &[PathBuf], args: &LocalSearchArgs, _seed_asset: Option<&str>, _allow_cooldown: bool, _providers: &ActiveProviders, _cancelled: &(impl Fn() -> bool + Sync)) -> Result<LocalPage, String> {
            self.calls.borrow_mut().push(format!("immich:{}:{}:{}", scope.display(), args.size, args.next.as_deref().unwrap_or("")));
            (self.immich_fn)(scope, excluded, args)
        }
        fn record_immich_failure(&self, reason: &str) {
            self.immich_fallbacks.borrow_mut().push(reason.into());
        }
        fn local_query(&self, args: &LocalSearchArgs, _roots: &[PathBuf], _hidden: &[PathBuf], excluded_vector_scopes: Vec<PathBuf>, _seed: Option<&Seed>, _cancelled: &(impl Fn() -> bool + Sync)) -> Result<LocalPage, String> {
            self.calls.borrow_mut().push(format!("local:{}:{}:ex={}", args.size, args.next.as_deref().unwrap_or(""), excluded_vector_scopes.len()));
            (self.local_fn)(args, &excluded_vector_scopes)
        }
        fn local_models_installed(&self) -> bool {
            self.local_installed
        }
        fn tag_hit(&self, hit: &mut LocalHit, _version: i64) {
            hit.image.imgid = 99;
        }
    }

    fn page_of(paths: &[&str], next: Option<&str>) -> LocalPage {
        LocalPage {
            items: paths.iter().map(|p| dummy_hit(p, 3)).collect(),
            next: next.map(str::to_owned),
            revision: "rev".into(),
        }
    }

    #[test]
    fn a_source_keeps_its_page_size_after_another_ran_out() {
        let mut backend = MockBackend::new();
        backend.morf_fn = Box::new(|_, _| Ok((page_of(&["/nas/a.jpg"], None), 10, 10)));
        backend.local_fn = Box::new(|_, _| Ok(page_of(&["/local/x.jpg"], Some("local:more"))));
        let providers = ActiveProviders { morfphoto_root: Some(PathBuf::from("/nas")), ..Default::default() };
        let roots = vec![PathBuf::from("/nas"), PathBuf::from("/local")];
        let mut args = LocalSearchArgs { text: "bird".into(), size: 20, ..Default::default() };
        for _ in 0..3 {
            args.next = run_library_smart_search_with(&backend, &providers, &args, None, &roots, &[], &|| false).unwrap().next;
        }
        // the local cursor is signed with its page size, so another size would restart the search
        assert_eq!(*backend.calls.borrow(),
            vec!["morf:/nas:10:", "local:10::ex=1", "local:10:local:more:ex=1", "local:10:local:more:ex=1"]);
    }

    #[test]
    fn a_hidden_subfolder_of_an_accelerator_folder_stays_out_of_all_folders() {
        let mut backend = MockBackend::new();
        backend.morf_fn = Box::new(|_, args| {
            let next = args.next.is_none().then_some("morfphoto:2");
            Ok((page_of(&["/nas/a.jpg", "/nas/private/b.jpg", "/nas/private-not/c.jpg"], next), 10, 10))
        });
        backend.local_fn = Box::new(|_, _| Ok(page_of(&["/local/x.jpg"], None)));
        let providers = ActiveProviders { morfphoto_root: Some(PathBuf::from("/nas")), ..Default::default() };
        let hidden = vec![PathBuf::from("/nas/private")];
        let mut args = LocalSearchArgs { text: "bird".into(), size: 20, ..Default::default() };
        let paths = |p: &LocalPage| { let mut v: Vec<_> = p.items.iter().map(|h| h.image.path.clone()).collect(); v.sort(); v };
        // the Accelerator alone, and its next page
        let one = vec![PathBuf::from("/nas")];
        let page = run_library_smart_search_with(&backend, &providers, &args, None, &one, &hidden, &|| false).unwrap();
        assert_eq!(paths(&page), ["/nas/a.jpg", "/nas/private-not/c.jpg"]);
        args.next = page.next;
        let page = run_library_smart_search_with(&backend, &providers, &args, None, &one, &hidden, &|| false).unwrap();
        assert_eq!(paths(&page), ["/nas/a.jpg", "/nas/private-not/c.jpg"]);
        // with another source
        args.next = None;
        let two = vec![PathBuf::from("/nas"), PathBuf::from("/local")];
        let page = run_library_smart_search_with(&backend, &providers, &args, None, &two, &hidden, &|| false).unwrap();
        assert_eq!(paths(&page), ["/local/x.jpg", "/nas/a.jpg", "/nas/private-not/c.jpg"]);
    }

    #[test]
    fn library_smart_search_multi_cursor_paging_and_signature_check() {
        let mut backend = MockBackend::new();
        backend.morf_fn = Box::new(|_, args| {
            if args.next.is_none() {
                Ok((page_of(&["/nas/a.jpg"], Some("morfphoto:p2")), 5, 10))
            } else {
                Ok((page_of(&["/nas/b.jpg"], None), 10, 10))
            }
        });
        backend.local_fn = Box::new(|args, _| {
            if args.next.is_none() {
                Ok(page_of(&["/local/x.jpg"], Some("local:p2")))
            } else {
                Ok(page_of(&["/local/y.jpg"], None))
            }
        });
        let providers = ActiveProviders { morfphoto_root: Some(PathBuf::from("/nas")), ..Default::default() };
        let roots = vec![PathBuf::from("/nas"), PathBuf::from("/local")];
        let mut args = LocalSearchArgs { text: "bird".into(), size: 20, ..Default::default() };

        // Page 1 splits size across the 2 sources (10 each), tags remote hits, emits partial coverage, and returns a multi: cursor
        let p1 = run_library_smart_search_with(&backend, &providers, &args, None, &roots, &[], &|| false).unwrap();
        assert_eq!(p1.items.len(), 2);
        assert_eq!(p1.items.iter().find(|h| h.image.path == "/nas/a.jpg").unwrap().image.imgid, 99);
        assert_eq!(*backend.coverage.borrow(), vec![(5, 10)]);
        assert_eq!(*backend.calls.borrow(), vec!["morf:/nas:10:", "local:10::ex=1"]);
        let multi = p1.next.expect("multi cursor");
        assert!(multi.starts_with("multi:"));

        // Page 2 resumes both sources with their cursors and clears next once both finish
        backend.calls.borrow_mut().clear();
        args.next = Some(multi.clone());
        let p2 = run_library_smart_search_with(&backend, &providers, &args, None, &roots, &[], &|| false).unwrap();
        assert_eq!(p2.items.len(), 2);
        assert!(p2.next.is_none());
        assert_eq!(*backend.calls.borrow(), vec!["morf:/nas:10:morfphoto:p2", "local:10:local:p2:ex=1"]);

        // Changed query text or malformed multi: cursor is rejected
        args.text = "cat".into();
        let err = run_library_smart_search_with(&backend, &providers, &args, None, &roots, &[], &|| false).err().unwrap();
        assert!(err.starts_with(INDEX_CHANGED), "{err}");
        args.text = "bird".into();
        args.next = Some("multi:not-json".into());
        assert!(run_library_smart_search_with(&backend, &providers, &args, None, &roots, &[], &|| false).is_err());

        // Native morfphoto: cursor bypasses planning and goes straight to Accelerator
        backend.calls.borrow_mut().clear();
        args.next = Some("morfphoto:direct".into());
        let direct = run_library_smart_search_with(&backend, &providers, &args, None, &roots, &[], &|| false).unwrap();
        assert_eq!(direct.items.len(), 1);
        assert_eq!(*backend.calls.borrow(), vec!["morf:/nas:20:morfphoto:direct"]);
    }

    #[test]
    fn library_smart_search_falls_through_accelerator_to_immich_and_local() {
        let mut backend = MockBackend::new();
        backend.morf_fn = Box::new(|_, _| Err("accelerator offline".into()));
        backend.immich_fn = Box::new(|_, _, _| Err("immich timeout".into()));
        backend.local_fn = Box::new(|_, excluded| {
            assert!(excluded.is_empty(), "failed remote scopes must be lifted from local_excluded: {excluded:?}");
            Ok(page_of(&["/nas/local-fallback.jpg"], None))
        });
        let providers = ActiveProviders {
            morfphoto_root: Some(PathBuf::from("/nas")),
            immich: Some(clip_providers::ImmichCoverage {
                local_root: PathBuf::from("/nas"),
                canonical_root: None,
                server_root: "/uploads".into(),
            }),
            ..Default::default()
        };
        let roots = vec![PathBuf::from("/nas")];
        let args = LocalSearchArgs { text: "sunset".into(), size: 10, ..Default::default() };

        let page = run_library_smart_search_with(&backend, &providers, &args, None, &roots, &[], &|| false).unwrap();
        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0].image.path, "/nas/local-fallback.jpg");
        assert_eq!(*backend.morf_fallbacks.borrow(), vec![("accelerator offline".into(), "immich".into(), true)]);
        assert_eq!(*backend.immich_fallbacks.borrow(), vec!["immich timeout".to_string()]);
        assert_eq!(*backend.calls.borrow(), vec!["morf:/nas:10:", "immich:/nas:10:", "local:10::ex=0"]);
    }

    #[test]
    fn library_smart_search_tolerates_missing_local_model_after_remote_success() {
        let mut backend = MockBackend::new();
        backend.local_installed = false;
        backend.morf_fn = Box::new(|_, _| Ok((page_of(&["/nas/a.jpg"], None), 10, 10)));
        backend.local_fn = Box::new(|_, _| Err("Local text analysis is unavailable".into()));
        let providers = ActiveProviders { morfphoto_root: Some(PathBuf::from("/nas")), ..Default::default() };
        let roots = vec![PathBuf::from("/nas"), PathBuf::from("/local")];
        let args = LocalSearchArgs { text: "ocean".into(), size: 20, ..Default::default() };

        let page = run_library_smart_search_with(&backend, &providers, &args, None, &roots, &[], &|| false).unwrap();
        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0].image.path, "/nas/a.jpg");

        // When local models ARE installed, the local error propagates
        backend.local_installed = true;
        let err = run_library_smart_search_with(&backend, &providers, &args, None, &roots, &[], &|| false).err().unwrap();
        assert_eq!(err, "Local text analysis is unavailable");
    }

    #[test]
    fn library_smart_search_stops_on_cancellation_between_sources() {
        let cancelled = std::sync::atomic::AtomicBool::new(false);
        let cancel_ref = &cancelled;
        let mut backend = MockBackend::new();
        backend.morf_fn = Box::new(move |_, _| Ok((page_of(&["/nas/a.jpg"], None), 10, 10)));
        backend.local_fn = Box::new(|_, _| panic!("local source must not run after cancellation"));
        let providers = ActiveProviders { morfphoto_root: Some(PathBuf::from("/nas")), ..Default::default() };
        let roots = vec![PathBuf::from("/nas"), PathBuf::from("/local")];
        let args = LocalSearchArgs { text: "forest".into(), size: 20, ..Default::default() };

        let checks = std::sync::atomic::AtomicUsize::new(0);
        let err = run_library_smart_search_with(&backend, &providers, &args, None, &roots, &[], &|| {
            if checks.fetch_add(1, std::sync::atomic::Ordering::SeqCst) >= 2 {
                cancel_ref.store(true, std::sync::atomic::Ordering::SeqCst);
            }
            cancel_ref.load(std::sync::atomic::Ordering::SeqCst)
        })
        .err()
        .unwrap();
        assert_eq!(err, "Search cancelled");
        assert_eq!(*backend.calls.borrow(), vec!["morf:/nas:10:"]);
    }

    #[test]
    fn seeded_folder_respects_hidden_subfolders_and_falls_through_providers() {
        let mut backend = MockBackend::new();
        backend.morf_root = Some(PathBuf::from("/nas"));
        backend.morf_fn = Box::new(|_, _| Err("morf down".into()));
        backend.immich_fn = Box::new(|_, _, _| Err("immich down".into()));
        backend.local_fn = Box::new(|_, _| Ok(page_of(&["/nas/sub/match.jpg"], None)));
        let providers = ActiveProviders {
            morfphoto_root: Some(PathBuf::from("/nas")),
            immich: Some(clip_providers::ImmichCoverage {
                local_root: PathBuf::from("/nas"),
                canonical_root: None,
                server_root: "/uploads".into(),
            }),
            ..Default::default()
        };
        let roots = vec![PathBuf::from("/nas")];
        let hidden = vec![PathBuf::from("/nas/private")];
        let args = LocalSearchArgs {
            scope: "folder".into(),
            folder: Some("/nas".into()),
            recursive: true,
            seed_path: Some("/nas/seed.jpg".into()),
            ..Default::default()
        };
        let s = seed(Some(vec![1.0; 4]), true, Some("asset-1"));

        // Recursive folder containing a hidden subfolder skips Accelerator, tries Immich, and falls through to local
        let page = run_seeded_folder_with(&backend, &providers, &args, &s, &roots, &hidden, &|| false).unwrap();
        assert_eq!(page.items.len(), 1);
        assert_eq!(*backend.calls.borrow(), vec!["immich:/nas:100:", "local:100::ex=0"]);

        // Without hidden subfolders, Accelerator is tried first and falls through to Immich then local
        backend.calls.borrow_mut().clear();
        let page = run_seeded_folder_with(&backend, &providers, &args, &s, &roots, &[], &|| false).unwrap();
        assert_eq!(page.items.len(), 1);
        assert_eq!(*backend.calls.borrow(), vec!["morf:/nas:100:", "immich:/nas:100:", "local:100::ex=0"]);

        // Without a local vector and when both remote providers skip the seed, returns SIMILAR_UNAVAILABLE
        let no_vec = seed(None, true, None);
        backend.morf_fn = Box::new(|_, _| Err(skipped("no embedding on server")));
        let err = run_seeded_folder_with(&backend, &providers, &args, &no_vec, &roots, &[], &|| false).err().unwrap();
        assert!(err.starts_with(SIMILAR_UNAVAILABLE), "{err}");
    }
}

#[cfg(test)]
mod seed_tests {
    use super::*;
    #[test]
    fn clicked_version_resolves_its_own_cache_identity() {
        let dir = tempfile::tempdir().unwrap();
        let cache =
            crate::catalog_index::CatalogIndex::open(&dir.path().join("cache.sqlite")).unwrap();
        let a = cache
            .upsert_variant("/photos/a.jpg", "", "source", "edit", None, None, None)
            .unwrap();
        let b = cache
            .upsert_variant("/photos/a.jpg", "version:2", "source", "copy", None, None, None)
            .unwrap();
        assert_eq!(
            seed(&cache, "/photos/a.jpg", 0).unwrap(),
            Some(a.id.to_string())
        );
        assert_eq!(
            seed(&cache, "/photos/a.jpg", 2).unwrap(),
            Some(b.id.to_string())
        );
        assert_eq!(seed(&cache, "/photos/a.jpg", 1).unwrap(), None);
        assert_eq!(seed(&cache, "/photos/missing.jpg", 0).unwrap(), None);
    }

    #[test]
    fn the_accelerator_is_not_asked_for_unedited_photos_only() {
        let mut args = LocalSearchArgs::default();
        assert!(supports_morfphoto_filters(&args, true));
        for edited in ["edited", "unedited"] {
            args.filters.edited = edited.into();
            assert!(!supports_morfphoto_filters(&args, true), "{edited}");
        }
    }
}
