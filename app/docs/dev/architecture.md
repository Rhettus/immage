# Architecture

How Immage's three processes fit together, in detail: the process
boundary and its binary formats, the parts of App.tsx, every file's job,
the engine's pipes and commands, how each operation moves through the
app, and where data lives. [code-map.md](code-map.md) is the short
version, loaded into every agent session; this is read when a change
needs it. Paths below are relative to this file.

## Entry points and process boundary

`main.tsx` marks the document root with `windows` when the webview's user
agent identifies Windows. `styles.css` uses that class to give `.tool`
buttons and their descendants the native arrow cursor. This avoids the
hand cursor's apparent overlap with icon strokes while preserving native
pointer sizing, hover highlights, tooltips and click handling. Other
platforms retain the hand cursor. To verify on Windows, move slowly across
the rail buttons (including Presets, Crop and Adjustments), from their
padding onto the SVG strokes: the arrow should remain stable. Check
tooltips, clicks and disabled buttons as well.

| File | Responsibility |
|---|---|
| [index.html](../../index.html), [main.tsx](../../src/main.tsx) | The main window: mounts `App`. |
| [splash.html](../../splash.html), [Splash.tsx](../../src/Splash.tsx) | The splash window: shows `build` (version and commit, without the engine) at once, asks `about`, shows the main window once it reports `main-ready` (App's `signalReady`: the last folder's cached listing or first list is in, so the window opens on the user's grid or photo), closes itself. |
| [App.tsx](../../src/App.tsx) | The whole editor's shell and state. See [inside App.tsx](#inside-apptsx). |
| [main.rs](../../src-tauri/src/main.rs) | `main()`: on Linux selects the web view's EGL before GTK starts (`renderer::init`), migrates the old app name, registers the dialog, opener, updater, process, window state (the main window's size, position and maximized state) and immporter plugins. On Linux `setup()` builds the windows itself, with the frames web extension's folder (`webext_dir`). `setup()` picks the engine: `build/bin/darktable-engine` with runtime state in `build/app-runtime` for a dev build, the bundled `resources/darktable` with the app data folder for a release, or `DT_ENGINE_BIN`. Holds `AppState`; the commands are in the `*_cmds.rs` files below. A `supervise` thread waits for a dead engine connection (`Link::wait_dead`), emits `engine-state` `down{epoch}`, clears export cancels, checks `RestartBudget` (skipped for a manual restart), respawns under the engine lock as `engine_respawn`, re-applies the resource level and Edit on the GPU, and emits `ready{epoch}`. Before taking the engine lock it waits up to 500 ms for the dead engine's stderr to reach the log (`Link::wait_stderr`), then reads the end of `engine.log`: when the newest crash's backtrace (`_crash` in engine/main.c; none on Windows) has a frame in OpenCL or a GPU driver (`engine::gpu_crash`), it marks the `Link` CPU-only (`set_cpu_only`) and the ready event carries `gpu_off`, which the page reports (`app.status.gpuCrashCpu`) and Preferences shows (`GpuEditState.cpu_fallback`); a refused budget or a failed respawn emits `failed` and stops. `engine_restart` (no engine lock) asks for a manual restart, and `AppState.engine(op)` records the operation name that sets each request's soft deadline. |
| [catalog_index.rs](../../src-tauri/src/catalog_index.rs) | Variant metadata, warm folder-read cache, and CLIP analysis facade over `CatalogDb` (`catalog.sqlite`, schema v3), separate from darktable's in-memory catalog. Reads open independent WAL read-only connections; interactive writes use `CatalogDb::exec_priority` so they preempt background scan batches. Excluded directories and the Immage Accelerator's folder are strictly rejected on writes. Original image analysis is photo-scoped and shared by virtual copies; edited analysis is per variant. Analysis writes recheck the input fingerprint to reject stale inference results. Changed source bytes invalidate all variants; changed edits invalidate only that variant's edited analysis. Verified file relocation updates paths without dropping analysis; deleting a photo cascades its variants and analysis. Metadata JSON omits engine IDs; source/edit fingerprints guard writes and reads. Folder reads retain their own immutable directory stamps, validate the full virtual-copy set and raster-mask data, and send only cache-miss groups through engine import. `library_ids.rs` gives warm rows session handles outside darktable’s int32 range; `Tagged::prepare` (through `Tagged::resolve`, never under the engine mutex) imports one source on demand, shares that import among concurrent sibling requests, and resolves the exact version. Both tagged and foreground replies translate identity fields back to handles without touching render IDs, request IDs or job numbers. Restart clears engine bindings while retaining handles for re-resolution. Cached IDs are never persisted as engine IDs. |
| [morf_photo.rs](../../src-tauri/src/morf_photo.rs) | The client of the Immage Accelerator (morfPhoto) server, blocking and shared by the commands, the mirror and the search code. `Config` (`SETTINGS`, `native.morfphoto`; `load` reads it from the settings file) holds the server URL and the server and local folder mapping (`validate_mapping`, `server_folder`, `local_file`, `covers`), and the API key and its origin are one keychain entry (`entry`, `credential`, `app.immage` / `morfphoto-api-key`), cached in `CREDENTIAL_CACHE` (a mutex held only to copy). `Config::client` gives an `Api` over the one `HTTP_CLIENT`, which retries a 401 once with a freshly read key (`send_authed`). Folder listings (`list_cached`, `list_streaming`, `Page`, ETag revalidation, a gzip catalog cache in `morfphoto-cache/`), `subfolders` (`SUBFOLDER_CACHE`), thumbnails (`thumbnail_with_etag`, offline copies named by `offline_thumbnail_name`), `semantic` search, `metrics` and `rescan` are all on `Config`; a `Photo` becomes the page's `LibraryImage` through `library_image` / `Photo::images`. `clear_caches` empties the credential, subfolder and catalog caches. Its commands are in morf_photo_cmds.rs. Semantic search sends Find's ranges as `iso_min` … `megapixels_max` and `focal_35mm` (`range_filters`), only to a server whose index status has `clip.filter_ranges` (`clip_providers::morf_photo_filter_ranges`, read by the provider probe into `ActiveProviders::morfphoto_filter_ranges`; `supports_morfphoto_filters` sends a ranged search elsewhere otherwise). |
| [morf_photo_cmds.rs](../../src-tauri/src/morf_photo_cmds.rs) | The Immage Accelerator (morfPhoto) commands for Preferences and the browse path, over `morf_photo.rs` (settings in `morf_photo::SETTINGS`, the API key in the OS keychain with its origin). `morf_photo_status` (settings, `has_key`, `has_stored_key`), `morf_photo_save` (validates the mapping; on a new key stores it first and puts the old one back if saving the settings fails; clears caches when the server or folder mapping changes, invalidates the CLIP provider cache, refreshes share roots and resets the local catalog mirror when the server or root changed), `morf_photo_test`, `morf_photo_forget` (disables, clears caches and the thumbnail caches, resets the mirror, deletes the key), `morf_photo_set_sync_thumbnails` (kicks the mirror), `morf_photo_set_share_edited` and `edited_thumbnail` (edited_thumbs.rs), `morf_photo_metrics`, `morf_photo_rescan`, and `morf_photo_thumbnail` (marks the engine active so Smart search waits, then serves an offline copy or the cached or fetched server thumbnail, optionally at an edge size). `morf_mirror_status` and `morf_mirror_resync` are the sync commands. Everything runs in `spawn_blocking` (`worker`). |
| [edited_thumbs.rs](../../src-tauri/src/edited_thumbs.rs) | Thumbnails of edited photos and virtual copies shared through the Immage Accelerator. See [Shared edited thumbnails](#shared-edited-thumbnails). |
| [edited_thumbs/fill.rs](../../src-tauri/src/edited_thumbs/fill.rs) | Makes the edited thumbnails the Accelerator lacks while the computer is idle; off by default. See [Shared edited thumbnails](#shared-edited-thumbnails). |
| [morf_mirror.rs](../../src-tauri/src/morf_mirror.rs) | The local copy of the morfPhoto catalog at `morfphoto-mirror.sqlite` (WAL, `user_version`, a corrupt file quarantined; an exclusive `morfphoto-mirror.lock` makes one Immage instance the writer). Tables `photos`, `versions`, `keywords` and `mirror_meta` hold the fields Find's filters use, with server paths. One `morfphoto-mirror` thread owns the only writer connection; `Mirror.state` is a leaf lock over in-memory status, never held across HTTP, SQLite or disk work. Kicks, reset, stop and the generation are atomics; the thread waits on a condvar in 5 s slices, ticks every 60 s, and checks the generation before every page and before COMMIT. It yields while `Tagged::quiet_for()` is under 300 ms (at most 10 s per page). Delta sync pages `/api/v1/library/changes?after_seq&after_id&limit`, replaces each file's versions and keywords whole, deletes `missing` and `deleted` rows and commits the cursor with every page; a 404 falls back to a snapshot of the recursive listing (at most every 10 minutes, swept only after a full run). A changed `catalog_id`, server URL or server folder, Forget and Resync clear the tables in one transaction, never the file. `morf_mirror_status` reads memory only; Preferences polls it every 5 s while visible. Readers (`folder`, `subfolders`) open a read-only connection per call (`query_only`, 2 s busy timeout), take no lock, never run on the event loop, and read `mirror_meta` identity (origin, server root, `user_version`), `catalog_id`, `complete`, `high_water` and the rows in one read transaction; they return nothing unless the identity equals the current Accelerator settings. Subtrees use range predicates on `photos.dir` (`dir >= "<folder>/" AND dir < "<folder>0"`), never LIKE. Server paths map to local ones at read time through `Config::local_file`; `library_image` in morf_photo.rs is the one mapping shared with `Photo::images`. `open_folder` (library_cmds.rs) publishes the rows as `known`, probes `/index/status` for at most `PROBE_TIMEOUT` (1.5 s), and `morf_mirror::plan` decides: the copy is final when `catalog_id` and `high_water` match a complete copy (no catalog request); a mismatch streams the server's listing, with the copy standing in if that fails; no answer leaves the copy as the local copy. A `folder-source` event follows the rows with the mapped root's cached offline state (`volumes::cached_offline`: unmounted share or stuck drive, never a fresh answer check) and whether the rows are the local copy. After each committed delta page the sync thread calls the callback set with `set_events` (no lock held) with the changed local directories, at most 200, else `all`; a directory counts as changed when a photo in it looks different to readers (`shown_photo`, the row with our overrides laid over) or its sidecar changed without Immage having written it in the last 5 minutes (`Overrides::wrote`), so a saved edit coming back from the server does not re-read the folder; the page's `mirror-changed` listener re-reads the open folder when it touches it. `list_subfolders` asks the server, then `subfolders`, then the files. Local overrides ([mirror_overrides.rs](../../src-tauri/src/mirror_overrides.rs), [mirror_notes.rs](../../src-tauri/src/mirror_notes.rs)): `Mirror.overrides` is a second leaf lock beside `state`, never nested with it (`state` before `overrides` should that ever change; debug builds assert it) and never held across SQLite, HTTP, disk, an emit or an engine call. It guards what Immage changed itself and the server has not indexed: per server path and version a `FieldOverride` (rating, rejected, labels, keywords, edited, capture time), a removed or created virtual copy, and per file `Gone` or `Added(row)`. Commands call `note_*` (through `mirror_notes`, on the blocking pool, unawaited) after their file work succeeded: `meta_set`, `keywords_set`, `capture_times`, `save`, `history_discard`, `paste_batch`, the export's keyword tag, `trash_files`, `create_virtual_copy`, `remove_virtual_copy`, `move_files` (`transfer_photo_indexed`'s `placed` callback) and `rename_files`. A moved or copied photo takes the source's mirror row (`source_photo`, read from the local file, never the share); a move or rename is `Gone` plus `Added`, a copy `Added`. Each call that adds or removes a photo or virtual copy then emits `mirror-changed` for the directories involved; a change of fields does not, since the page shows its own change already. Readers take a copy first (`Mirror::snapshot`, in `Source.overrides` for Find): `folder` and `subfolders` lay it over the rows (`merge_rows`; directory counts for the tree), and a Find page leaves overridden paths out of the SQL (`NOT IN (SELECT value FROM json_each(?))`), reads them on their own with the changes laid over, tests them with `passes` and merges them into the page in path and version order; the facets count them the same way. After each committed delta page (and a full snapshot) the sync thread reads the server's row for each overridden path of the page and drops an override that the server has caught up with (`Overrides::expire_path`), one the server changed more than 60 s after it, a `Gone` the server reports missing and an `Added` it reports present; every cycle drops what is older than 30 minutes. `request_reset`, an identity change and a catalog change clear all of them. Not covered: the server-listing fallback of `open_folder` and semantic searches, which read the server's values. |
| [mirror_query.rs](../../src-tauri/src/mirror_query.rs), [find_facets.rs](../../src-tauri/src/find_facets.rs), [camera_names.rs](../../src-tauri/src/camera_names.rs) | Find over the mirror. `photos` carries the keys the filters compare, written by the same functions `search_filters::passes` uses (`f_camera`, `f_body`, `f_ext`, `f_kind`, `f_raw`, `f_photo`, `f_iso`, `f_aperture`, `f_focal`, `f_shutter`, `nver`; `versions.day` is the capture day), with make, model and lens in darktable's spelling (`camera_names`, applied in `library_image` too). A metadata search (no text vector) over a complete mirror reads rows with `Source::page`: one read connection, batches of 300 by `(server_path, version)` keyset, each row mapped like the folder listing, so only matches are loaded; the page cursor carries that key (`Cursor.mirror`), and mirror rows rank before provider and cache rows. `find_facets` (async, `spawn_blocking`, cancelled by `local_search_cancel`) counts each requested list over the photos every filter but its own admits: scalar lists by `GROUP BY` (from `photos` alone, summing `nver`, when no clause reads a version), keywords by streaming rows, on up to 4 threads each with its own read connection; the photo cache's rows are counted in Rust in batches of 256 with its lock held per batch only. The writer runs `ANALYZE` when the copy changed by a fifth, which the planner needs to choose between path order and a selective index. No new lock exists. Names come back in code point order and the page sorts what it draws. `mark_served` runs over every `local_search` page before it is sent: a result another source found (Immich, or the photo cache) gets `morfphotoPreview` when the complete local copy, with the overrides laid over it, has that photo as an unedited original, so the page shows the synced thumbnail instead of rendering the original. |
| [index_query.rs](../../src-tauri/src/index_query.rs) | Find over the Library Index. `Source::open` takes the index's folders from `stats_sources::index_roots` (none inside the Accelerator's folder) and adds them to the roots a search covers. `Source::rows` reads `catalog.sqlite` by row id with a connection of its own, leaves out by SQL only what `search_filters::passes` would refuse, skips the photos the search cache has read (`CatalogIndex::read_originals`: that row knows Immage's own edits and the virtual copies), and makes `LibraryImage`s through `morf_photo::library_image`. A photo whose header was not read (`meta_state` 0 or 2) passes only a name or file type. One whose header cannot be parsed (3 or 5) is judged by its sidecar, and never passes a filter for something missing (`Judge`). `local_search::retrieve_with_provider` appends these rows after the cache's (`INDEX_BASE` ids keep the page cursor one number) for metadata queries, never for ones ranked by a vector; Smart queries do not get the index's folders as roots either. Its hits carry `index_only`: in Both, `searchIdentity` merges one with the Immich result mapped to the same path, and `preferSearchEntry` shows Immich's; `find_facets::facets` counts them |
| [catalog_container.rs](../../src-tauri/src/catalog_container.rs) | The Library Index (`catalog` in the code) as one container over two indexes: the Immage Accelerator's mirror for its folder (`morf_photo::Config::configured_root`, so the folder stays the Accelerator's while its server is down) and catalog.sqlite for the sources added here. `accelerator_overlap` refuses a source inside or around that folder (`AddError::Accelerator` in `plan_add` and `add_source`, `source_relink`), and a source that overlaps it later is not scanned or read (`scan_one`, `meta_one` end with state `accelerator`). `catalog_status` reports `AcceleratorPart` from `Mirror::status`. Immich is not part of it. |
| [catalog_db.rs](../../src-tauri/src/catalog_db.rs), [catalog_settings.rs](../../src-tauri/src/catalog_settings.rs), [catalog_migrate_cache.rs](../../src-tauri/src/catalog_migrate_cache.rs), [catalog_sources.rs](../../src-tauri/src/catalog_sources.rs), [catalog_scan.rs](../../src-tauri/src/catalog_scan.rs), [catalog_relink.rs](../../src-tauri/src/catalog_relink.rs) | The Library Index's database, `catalog.sqlite` in the runtime folder, opened on startup (`CatalogDb::open_or_recover`, quarantining a corrupt file and rebuilding from `settings.json`) and refused on a network share (`volumes::network_refusal`). One writer thread with a high/low priority inbox (`exec_priority` preempts queued scan batches) and a mutation `revision` counter; migration `LADDER` (v1 sources, dirs, photos, runs, jobs; v2 typed metadata columns and `keywords`; v3 `sources.role`, `exclusions`, `photos.original_fingerprint`/`media_kind`, `variants`, `analyses`, `render_failures`). User intent (`autoIndex`, `excluded`, `removed`: listed folders taken out of the index, which automatic indexing skips; per-source overrides) lives in `settings.json` (`catalog_settings.rs`, backed up under `"settings"`, synced on startup, library folder changes, and restore). A source whose excluded folder is included again, or whose exclusions change under a running scan, is marked `rescan:<id>` in `meta`: its next scan reads everything and continues no interrupted run, and the mark goes when that scan ends `complete` or `incomplete`. With the value `1` a sync offers the source for a scan; Stop makes it `0`, so the scan starts only when the user asks. Removing a source removes its mark (`delete_source`), because ids are used again. A new source adopts the photos of the sources and browsed folders inside it, with their ids, so versions and analyses stay. `catalog_migrate_cache.rs` performs a one-time verified import from legacy `search-cache.sqlite` and deletes the old file. Sources carry a volume identity from the mount table (`MountTable`, `VolumeId`) so a remount elsewhere is relinked, and an `Availability` (online, asleep automount, offline) that never touches the share. `run_scan` lists folders over `ScanFs` with deadlines, checkpoints, exclusion skipping, and pause, resume and cancel (`ScanControl`); `finish_run` marks only what a complete run did not see as missing. macOS volumes are identified by `getattrlist`'s volume UUID (`system_uuid_of`, using `/System/Volumes/Data`'s persistent UUID for `/` because the Sealed System Volume snapshot UUID changes on OS updates); `reconcile` moves a source still kept under `dev:/dev/diskNsM` or a stale `/` APFS snapshot UUID to it. A `dev:` source whose node is gone (macOS and Linux number a drive anew when it is plugged in again) takes the identity of a local drive with the same file system, its UUID or new `dev:` node, when at least half of up to 20 of its present photos are there with the size and modified time the index saved (`same_photos`, `same_file`: 2 s of slack, and whole hours on FAT and exFAT, which keep local time; behind `volumes::answering`). A source with no photos indexed matches no drive. A source whose node is still mounted where it was, or elsewhere with its photos, keeps it, so a connected backup with the same files is not taken for it. The drive is refused only when another source holds it with an overlapping folder (`rel_overlaps`, as `relink` checks), counting identities taken earlier in the same pass; its old mount point is tried first. Windows keys a volume by its id, which a new letter keeps. |
| [catalog_meta.rs](../../src-tauri/src/catalog_meta.rs), [catalog_meta_tiff.rs](../../src-tauri/src/catalog_meta_tiff.rs), [catalog_meta_iso.rs](../../src-tauri/src/catalog_meta_iso.rs), [catalog_meta_xmp.rs](../../src-tauri/src/catalog_meta_xmp.rs), [catalog_meta_job.rs](../../src-tauri/src/catalog_meta_job.rs) | The header reader: a pure `extract` over a head window (64 KB, then 256 KB, then 1 MB) for JPEG, RAF, every TIFF-based RAW, HEIC/HEIF/AVIF, CR3 and MP4/MOV, plus XMP sidecars; no engine call. `run_metadata` reads each new or changed photo with an adaptive back-off on a slow share, then relinks renamed and moved photos by content key. `meta_state` is 0 pending, 1 done, 2 failed, 3 unparsed. A sidecar read alone that lacks a rating, label or edited mark the photo has sends the photo through the full read, the one place that knows whether the file or the old sidecar said it. |
| [stats.rs](../../src-tauri/src/stats.rs), [stats_sources.rs](../../src-tauri/src/stats_sources.rs), [stats_cmds.rs](../../src-tauri/src/stats_cmds.rs), [typed_stats.rs](../../src-tauri/src/typed_stats.rs), [catalog_stats.rs](../../src-tauri/src/catalog_stats.rs) | Statistics. `stats_sources::load` reads each path from one place: under the Accelerator's folder the mirror (`mirror_query::Source` with the overrides, originals only; nothing while `Source::ready` is false, so a folder mid-sync is not counted in part), under a Library Index source catalog.sqlite's present rows (`meta_state` 0 counts as not read yet, 4 as read), elsewhere the search cache's rows (`stats_page`, parsed on worker threads). All become `stats::Parsed`, and `stats::Index::build` makes the in-memory index every `stats_*` command answers from; it is rebuilt when `stats_sources::revision` (the cache's revision, the two database files' sizes and times, the overrides) changes and the last build is a few seconds old, and the same check drives `stats_dirty`. The library scope is the Folders list plus the index's folders. `stats_grid_entries` builds a grid row from the index for a photo the cache has no row for. The Library Index tab's `catalog_stats` is `catalog_stats::aggregate`, one read-only pass over catalog.sqlite. No photo, folder or share is touched. |
| [PeopleView.tsx](../../src/PeopleView.tsx), [peopleStore.ts](../../src/peopleStore.ts), [peopleModel.ts](../../src/peopleModel.ts), [PeopleGrid.tsx](../../src/PeopleGrid.tsx), [PeopleName.tsx](../../src/PeopleName.tsx), [PeopleMenu.tsx](../../src/PeopleMenu.tsx), [PeoplePick.tsx](../../src/PeoplePick.tsx), [PeopleModal.tsx](../../src/PeopleModal.tsx), [PeopleSuggest.tsx](../../src/PeopleSuggest.tsx), [PersonPage.tsx](../../src/PersonPage.tsx), [PeoplePane.tsx](../../src/PeoplePane.tsx), [FaceOverlay.tsx](../../src/FaceOverlay.tsx), [PeopleCard.tsx](../../src/PeopleCard.tsx), [FindFaces.tsx](../../src/FindFaces.tsx), [facesFilter.ts](../../src/facesFilter.ts), [FacesPrefs.tsx](../../src/FacesPrefs.tsx), [people.css](../../src/people.css) | The People view, in the grid's place while `grid` is and Statistics is not (`peopleOn` in App.tsx): the consent card, one toolbar, the virtualised face grid with keyboard selection, a person's page, and Undo through `faces_undo`. The right panel is closed while it is open (`rightPanelOpen`), as in Statistics. People is one grid of blocks (`peopleBlocks`: named, then unnamed; two-face groups wait behind a button) whose places are computed from counts alone (`layoutOf`), under the "Same person?" cards (`PeopleSuggest`). A name is edited in its tile (`InlineName`), actions are in the tile's menu (`PeopleMenu`), and the selection bar and Undo line float over the grid's foot, so nothing moves the tiles (`verify/people-shift.test.mjs`). `peopleStore.ts` holds the state, listens to `faces-progress` / `faces-changed`, batches reads every 2 s while the pointer is off the grid, runs changes one at a time (`inTurn`), and is the only caller of the `faces_*` commands. Faces are drawn on a canvas (`Crop`): WebKitGTK often leaves a loaded `<img>` blank there. `FaceOverlay` draws the open photo's faces in a box placed like the mask editor's, at the places `faces_photo_faces_shown` gives (the engine's `points` with `from: "oriented"` takes a face through the edit's geometry); `PeopleCard` lists them in the left column. Find's one People row (`FindFaces.tsx`) edits `Filter.people`, a provider-neutral `PeopleFilter` of `{ source, id }` refs (a local person by their permanent `uid`); local photos are decided from path sets (`faces_filter_paths`) kept per filter, so `passes` stays synchronous, and Immich is sent its own people as `personIds` (`setPeople`), with `immichAnswers` deciding when it can answer at all. `PersonPicker` (PeopleName.tsx) is the one person combobox, for naming and for Find. Stop is People's own (`faces_pause`). The status poll is every 2 s only while People is on or its view open; a changed `instance` drops the face pictures held. |
| [Statistics.tsx](../../src/Statistics.tsx), [statsStore.ts](../../src/statsStore.ts), [catalogStatsStore.ts](../../src/catalogStatsStore.ts), [statsApi.ts](../../src/statsApi.ts), [statsModel.ts](../../src/statsModel.ts), [statsMath.ts](../../src/statsMath.ts), [statsCatalog.ts](../../src/statsCatalog.ts), [statsExposure.ts](../../src/statsExposure.ts), [statsFormat.ts](../../src/statsFormat.ts), [statsGrid.ts](../../src/statsGrid.ts), [statsNormalize.ts](../../src/statsNormalize.ts), [statsThumbs.tsx](../../src/statsThumbs.tsx), [statsTop.ts](../../src/statsTop.ts), [statsTypes.ts](../../src/statsTypes.ts), [statistics.css](../../src/statistics.css), [stats/](../../src/stats) | Frontend Statistics view (lazy-loaded in the grid's place, keeping the Folders card beside it): cross-filter state, paged top-images feed, Leaflet map over cached `map_tile` blobs, Library Index tab, LRU thumbnail cache (one the caches lack is drawn by the engine through `thumb` when its card is in view), and section/chart components. `statsStore.ts` and `catalogStatsStore.ts` tested by `verify/stats-stores.test.mjs`. |
| [catalog_cmds.rs](../../src-tauri/src/catalog_cmds.rs), [typed_catalog.rs](../../src-tauri/src/typed_catalog.rs), [catalog_tree.rs](../../src-tauri/src/catalog_tree.rs) | The typed Library Index commands (`sources_list`, `source_*`, `scan_start`, `metadata_start`, `job_*`, `jobs_active`, `metadata_jobs_active`, `catalog_status`, `catalog_settings_get`, `catalog_set_auto_index`, `catalog_set_excluded`, `catalog_clear_embeddings`, `catalog_rebuild`, `catalog_tree_children`), the sync at startup, after a restore and on every save of the library state, which includes opening a photo (`sync_auto_sources`, `purge_excluded_paths`), and the `catalog://scan-*` and `catalog://metadata-*` events; scans and reads run on their own threads, one source at a time. A source has one metadata job: a scan that ends while it runs makes it read once more before it leaves (`read_again`, `read_in_turn`), and Stop drops that run. A running scan keeps the exclusions it works with (`Active.using`); a sync cancels it only when those differ from the settings (`cancel_outdated`), and then marks its source to be scanned again. A source whose last scan was stopped is stored as `paused`, and the page shows it so (`sourceState`, `isUnfinished` in `catalogModel.ts`), or as needing attention when the last try to resume it failed (`problemOf`). Lock order: `SYNC_LOCK`, then `Catalog.scans`, then `Active.using`; none of the last two is held while a job is waited for or the database is used. `Catalog.metas` is taken without `Catalog.scans`. `catalog_tree_children` answers a source's folder tree from the database alone, cached per source until its shape (or `Mirror::revision`) changes. `catalog_reindex` is `catalog_rebuild` for one source (`reset_for_rebuild` with its id), refused while a job of that source runs; the page's `reindexSource` follows it with a scan. |
| [catalogUi.tsx](../../src/catalogUi.tsx), [catalogStore.ts](../../src/catalogStore.ts), [catalogTreeStore.ts](../../src/catalogTreeStore.ts), [catalogModel.ts](../../src/catalogModel.ts), [catalogEvents.ts](../../src/catalogEvents.ts), [catalogTree.ts](../../src/catalogTree.ts), [IndexPopover.tsx](../../src/IndexPopover.tsx), [IndexCard.tsx](../../src/IndexCard.tsx), [CatalogDialogs.tsx](../../src/CatalogDialogs.tsx), [CatalogPrefs.tsx](../../src/CatalogPrefs.tsx), [FolderMenu.tsx](../../src/FolderMenu.tsx), [SectionStatus.tsx](../../src/SectionStatus.tsx), [windowTitle.ts](../../src/windowTitle.ts) | Frontend Library Index state, folder-tree counts/icons/popovers, remove dialog, Preferences card, folded Folders header status and window title strip (`catalogTreeStore.ts` tested by `verify/catalog-tree-store.test.mjs`). |
| [library_ids.rs](../../src-tauri/src/library_ids.rs) | Resolves cached session handles through the existing import worker on first use, retaining exact virtual-copy identity and coalescing concurrent sibling imports. Successful mutations invalidate affected cached metadata and edited analysis; source changes invalidate all versions, including outstanding inference writes. |
| [analysis_queue.rs](../../src-tauri/src/analysis_queue.rs) | Shared bounded background queue. Running jobs retain admission slots until they return; pause stops dispatch, cancellation changes the generation and deduplication keys include that generation, and publication under `Job::commit` cannot race a clear/rebuild. Shutdown cancels without joining blocked filesystem work. |
| [clip_models.rs](../../src-tauri/src/clip_models.rs) | Explicit-consent-only CLIP package provisioning, independent of application startup and metadata caching. Pins both float ONNX towers, tokenizer and processor to Xenova/clip-vit-base-patch32 revision `6b7c523703ae26e39be4b03774966f8571c7f523`. Graphs are verified by LFS SHA-256; small assets by Git blob hashes including their headers. Bounded streams reject truncation, corruption and excess bytes. Separate staging directories publish only complete verified packages; cancellation is serialized with publication. Existing valid packages are verified and reused without network access. Native typed status/download/cancel commands are preparatory; preferences are wired through `SearchPrefs.tsx`. Local package preparation verifies hashes after a file stamp change, caches the reference tokenizer and writes a separate engine manifest without altering the pinned Hugging Face configuration. |
| [clip_text.rs](../../src-tauri/src/clip_text.rs) | Reference Hugging Face tokenizers 0.23.2, with HTTP features disabled, loads the verified package's serialized pipeline. Enforces CLIP special tokens, a 77-token context, right padding and truncation with EOS retained. Installation checks a known prompt for tokenizer compatibility. Headless boundary tests use an explicitly synthetic pipeline, not a substitute CLIP BPE fixture. |
| [clip_image.rs](../../src-tauri/src/clip_image.rs) | Validates the pinned processor configuration and prepares orientation-correct sRGB RGB8 as a `[1,3,224,224]` float32 tensor: shortest-edge resize, antialiased bicubic, center crop, rescale and channel normalization. Source, intermediate and extreme-aspect dimensions are bounded. Independent pinned Pillow/NumPy hashes cover eight RGB crops and complete CHW tensors. |
| [clip_infer.rs](../../src-tauri/src/clip_infer.rs) | Shared-queue admission and diagnostic two-tower probe. Sends little-endian tensors through unique temporary files (0600 on Unix), closes files before cleanup on Windows, and accepts only finite normalized 512-value projections. `Job::commit` guards publication after cancellation. The probe uses an already installed verified package and never downloads one. Native `engine/clip.c` starts its serial CPU worker lazily, caps queued plus active work at eight, binds inputs by name and validates every output's type/shape before execution. It does not access the editor session. `engine/clip_contract.h` isolates output-shape and normalization checks. Headless tests run tiny locally generated ONNX graphs; they do not establish pretrained CLIP semantic quality. |
| [search_cmds.rs](../../src-tauri/src/search_cmds.rs) / [SearchPrefs.tsx](../../src/SearchPrefs.tsx) | Local cache status/counts/root history, remembered background pause, serialized clear/rebuild and opt-in model controls. Clear cancels the analysis generation before deleting disposable rows, retains root identity and ID sequences, and leaves model packages alone. Rebuild schedules fresh root jobs without releasing old active admission slots. `search_analysis_status` is a sync command over atomics (`Progress` in [search_analysis.rs](../../src-tauri/src/search_analysis.rs)) and the queue's pause flag. A photo that cannot be rendered is remembered in `render_failures` until its file, Immage's version or the month changes: an `edited` row stops only that version's analysis, an `original` row (`remember_unopenable`: the engine's import gave no photo, `engine::UNOPENABLE`) all work on the file, its metadata too. Status is polled every 2 s by [AnalysisStatus.tsx](../../src/AnalysisStatus.tsx), the icon at the end of Find's search row (always shown, dimmed without the CLIP model; a click calls `search_pause`, optimistically). The analysis service thread ticks every 1 s: it submits `clip:scan` every 5 s, and, only while the page has asked within 10 s, recounts the real backlog every 5 s (`count_backlog`: `pending_analysis_paths` pages of 1024 by id, the cache lock held per page, filtered by the library selection; the queue's count is not the backlog, as a scan offers at most 32 photos). It counts on its own thread, so it works while paused; `RunGuard` around photo jobs feeds `running` and the `active` window (15 s). Preferences poll only status on mount; model downloads and diagnostics require explicit button actions. |
| [cull_measure.rs](../../src-tauri/src/cull_measure.rs), [cull_features.rs](../../src-tauri/src/cull_features.rs), [cull_group.rs](../../src-tauri/src/cull_group.rs), [cull_plan.rs](../../src-tauri/src/cull_plan.rs), [cull_store.rs](../../src-tauri/src/cull_store.rs), [cull_apply.rs](../../src-tauri/src/cull_apply.rs), [cull_prepare.rs](../../src-tauri/src/cull_prepare.rs), [cull_cmds.rs](../../src-tauri/src/cull_cmds.rs) | Auto Cull backend (the page is `CullOptions.tsx`, `CullingPanel.tsx`, `CullReviewBar.tsx`, `CullSetStrip.tsx`, `CullInspector.tsx` and `cullModel.ts`, below). `cull_prepare.rs` imports a session's changeable photos (`cull_apply::prepare_targets`: rejects and highlights, also every photo in a set when the last Apply tagged or colored the sets (`applies_to_sets`), or the photos an applied session wrote) on a low-priority background thread once a plan is made or `cull_session` opens it, so Apply and Undo only write (an import costs about 115 ms alone against 30 ms for the write): one photo at a time, `background` imports behind the user's own, only after `quiet_for` 1.5 s (120 s on a network drive), skipping photos the engine holds, cancelled by a generation counter on a new run, Apply, Undo or deleting the session; `EngineLibrary::prepare` imports what is still missing and reports nothing when all are known. `cull_cmds::cull_plan` measures each photo on the engine's `analysis_preview` as jobs on the shared analysis queue (`cull_queue.rs`: up to 16 queued at once, background priority, each waiting out the user's recent activity for at most 2 s, a cancel flag per run, the queue's pause shown as the `waiting` stage, results returned in scope order; [auto-cull-analysis.md](auto-cull-analysis.md)), with `cull-run-progress` events, reusing cached measurements (one small file per photo in the evictable `DiskCache` folder `<runtime>/cull/analysis/`, named by a SHA-256 of path, version, size, mtime and `FEATURE_SET_VERSION`, v5 since the measurement moved to `cull_measure`; `cull_cache_clear` empties it). `cull_plan::plan` groups look-alikes by `CullSettings.similarity_mode` through `cull_group::group` ([cull_group.rs](../../src-tauri/src/cull_group.rs), which takes plain bytes and no analysis type), in two steps. Step 1 scores each pair on the pictures alone, a logistic over [CLIP cosine (both photos embedded and the tier `Clip`), L1 of the 8x8x3 layout, Hamming distance of an 8x8 gradient hash and total variation of a 4x4x4 histogram of the 64 layout cells], the layout, gradient hash and a 64-byte color histogram taken on the same 64x64 squeeze of the preview (`cull_features::features_of`, both stored in `Cached`); the `Hash` tier scores `cull_measure`'s fingerprint alone, by a curve through seven fingerprint distances (`HASH_BITS`, one per step). Step 2 adds a time bonus by the gap (+4 within 1 s, +3.5 within 5 s, 0 to 30 s, -2 to 2 min, -3 to 10 min, -4 beyond; unknown time on either side 0; past the step's ceiling forbidden); times that are all the same second (20 or more photos) or outside 1990-2100 are treated as unknown. Candidates are the next 400 photos in time order within the ceiling for timed photos, and for an untimed photo its 20 nearest CLIP neighbors over every photo (exact, chunked) or the photos sharing a band of its hash. Pairs scoring at least `tau - 2` make connected blocks (a block over 400 photos has its edge level raised by 0.25 until it splits, and the photos that dropped out get another round, with consecutive runs of 200 as the last resort); inside a block every pair is scored and sets grow by merging the two with the best mean score, refused unless the union keeps its weakest pair at least `tau - 2`, its mean pair at least `tau`, and every member at least `tau` against the union's medoid, so a set cannot chain; a bridge pass then joins time-adjacent all-timed sets (union at most 400) whose boundary frames score at least `tau + 2` and whose union keeps every pair at least `tau - 2`. The seven steps of `look_alike_step` (stored 1 to 7) pick a row of `cull_group::STEPS` (`tau` and the time ceiling); everything runs on photos in natural path order, so the result does not depend on the input order. Candidate scoring and block merging use a few threads (`par_map`). The capture time comes from the engine's `meta` (`capture_time_raw`, else `datetime`; never the file time: darktable fills `datetime` with the file's modified time when a file has no EXIF date, so `parse_capture` drops a `datetime` equal to the modified time, else every export of one batch would share one "time"), the layout and time are cached with the metrics (`Cached`), and the CLIP embedding in its own `e-` file (512 floats, `EMBEDDING_VERSION`), taken first from Smart search's cache (`CatalogIndex::reusable_embedding`: the file's stamp, the pinned model, an `original` analysis for any copy, an `edited` one only for a plain JPEG or PNG darktable calls unedited), then from that file, else computed from the analysis preview (`clip_infer::image`); `cull_clip_missing` counts the photos that need computing, for Very accurate's time estimate; a Clip run without the pack, or with every embedding failing, runs as `Layout` and records requested and used in `CullSession.grouping`. It keeps the top share of each set (duplicate ratio), rejects single frames whose crispness is under the limit of the blur step (`BLUR_STEPS[blur_step - 1]`, with the softest area recorded as `soft_spot`) and marks the highlight share. A plan is a session: one `session-<id>.json` (with a `version` field) in `<runtime>/cull/`, written beside and renamed, holding the decisions, overrides, events and the before/after records Undo needs. A record (`CullApplied`) also names what the photo's look-alike set gave it: `set_label` (the color), `added_keywords` (`Look-alikes|Set N`, numbered as the page's `setNumbers`) and `removed_keywords` (an earlier cull's set keyword that Apply replaced). A call on one photo after Apply (`override_applied`) keeps the set's color and keyword; Undo takes back both, and gives back the replaced keyword. A session keeps those records while they can still be used: an Undo that could not read or write a photo leaves it applied, and `prune` and `delete_session` keep one whose Apply was cut off. Session and review history remain JSON; optional learned examples use the separate `learning.sqlite` database described below. `cull_store::Store` keeps every session in memory behind one lock per folder (commands open a handle each), writes through on each change, and batches Apply's per-photo records to at most one write per 500 ms (a state change or dropping the handle writes at once). Only the newest session of a scope label is kept, plus an older one while it is still applied; undoing it lets it go. A corrupt or unknown-version file (every session saved before `FILE_VERSION` 2) is skipped with a log line. Decision ids are `session id * 2^24 + index + 1`. What the user decides lives in a second file, `session-<id>.review.json` ([cull_review.rs](../../src-tauri/src/cull_review.rs)), so a re-plan never touches it and "proposal versus yours" is always computable: `Manual` per photo (status, best, placement), `SetRec` per touched set (origin, `absorbed` ids of merged sets, limits, reviewed time) and a log of at most 500 entries holding the before and after of what each edit changed, so undo, redo and jump swap values and run no logic. The effective decision is computed on read (`resolve`: the proposal overlaid with the manual entries, merges resolved through `absorbed`, a group of one frame is a single, the best of a set chosen by fixed rules), and `Store::decisions` / `decision` return effective ones, so Apply, Undo and `override_applied` are unchanged. Frames are ordered by capture time (`CullDecision.captured`, from the planner), else file time, then path. Commands `cull_edit`, `cull_edit_undo`, `cull_edit_redo`, `cull_edit_jump`, `cull_history`, `cull_carry_edits`; `cull_override` is a `cull_edit`. A review file for another session, size or version is renamed `.bad`. Apply and Undo mark the session busy (`Store::busy`) and edits are refused meanwhile. A session a re-run supersedes while it holds edits is kept in memory (`retired`) so `cull_carry_edits` can still read it. It is separate from darktable's library. `cull_apply` writes rejects (flagged in place, never moved or deleted), highlight ratings and labels through the engine's `meta` / `meta_set` (the `Library` trait), recording each file's before and after, so `cull_undo` restores it unless something changed it since. Both run in two stages through the `Library` trait: `prepare` imports every photo the engine has not seen this session in one pass (an import between writes made each photo cost three times as much), then each is read (the tagged `meta`, no search-index write) and written, and `finish` refreshes the search index once. They report as `cull-apply-progress` (`{ session, kind, stage: prepare | write, done, total }`, at most every 100 ms and always at a stage's ends); `runCullApply` (background.ts) sets `cullStore.applying` before the call and clears it in one `finally`, and `CullReviewBar` shows `applyView` (cullModel.ts) as a line, the time left and a thin bar. A decision's score is its `merit` alone; a later input (faces, say) adds to it in `plan` before sets are ranked. Two optional checks run on models from Preferences > General > AI models, never downloaded by a cull: **Subject focus** (`CullSettings.subject_focus`: off, rescue or all) asks `subject_reading` for the faces of a photo (`cull_faces`, YuNet, a fraction of a second) and, with none that can be judged, for the engine's `subject_mask` (BiRefNet, several seconds on the CPU), and puts the subject's crispness, share and box in the measurement (`cull_subject::apply`), stored with it so a later run does not ask again; **Closed eyes** (`reject_closed_eyes`, `eyes_down`) runs after the plan, on the photos it keeps (`closed_eyes` in `cull_cmds.rs`, the `eyes` progress phase, `cull_eyes::main_face_outcome`), then `plan_with_eyes` rejects a kept photo whose main face is closed, or gives a set whose every keeper is closed to its best open-eyed duplicate; with a model missing the kept photos carry `EyeFinding::Unchecked` and the page turns the check off for the run. See [faces.md](faces.md). |
| [cull_subject.rs](../../src-tauri/src/cull_subject.rs), [cull_faces.rs](../../src-tauri/src/cull_faces.rs), [cull_eyes.rs](../../src-tauri/src/cull_eyes.rs), [subject.c](../../../engine/subject.c) | Auto Cull's two optional checks. `cull_subject.rs` reads a subject's crispness, share and box from a mask (`measure_subject`) and records it in the reading (`apply`: the subject's merit is its own field, `subject_merit`, used only by a run that looked at every photo, so a stored reading serves every later run). `cull_faces.rs` runs YuNet through the engine's `faces_infer` and makes the face mask; `subject.c` is the engine's `subject_mask` (BiRefNet). `cull_eyes.rs` finds a photo's main face and asks the OCEC eye model about it (`main_face_outcome`). See [faces.md](faces.md). |
| [packs.rs](../../src-tauri/src/packs.rs), [pack_cmds.rs](../../src-tauri/src/pack_cmds.rs), [analysis_settings.rs](../../src-tauri/src/analysis_settings.rs), [AiModelsPrefs.tsx](../../src/AiModelsPrefs.tsx), [PackCard.tsx](../../src/PackCard.tsx), [PackDialogs.tsx](../../src/PackDialogs.tsx), [ModelCard.tsx](../../src/ModelCard.tsx), [AllModels.tsx](../../src/AllModels.tsx), [modelInstall.ts](../../src/modelInstall.ts), [ReindexPrompt.tsx](../../src/ReindexPrompt.tsx), [aiPacks.ts](../../src/aiPacks.ts), [aiModels.css](../../src/aiModels.css) | Preferences > General > AI models. `packs.rs` is the generic model pack pipeline: a `PackSpec` of pinned files (size and SHA-256), download with Range resume, verify, repair, remove, cancel, `pack-state` / `pack-progress` events; nothing downloads except from the consent dialog, Resume or Repair, and a cull never downloads. `pack_cmds.rs` has the `pack_*` and `analysis_*` commands and the eye model's (`eyes_model_*`). Pack status and consent persistence run on workers. `PackStore.run` protects in-memory reservations only. Cancellation takes effect until publication starts. Removal keeps its reservation through file cleanup and disabling the analysis. The Faces and eye model checks serialize inspection without holding a mutex over hashing or manifest writes. Eye model download and removal are mutually exclusive. `AiState` holds the packs and the lazily opened People side. `analysis_settings.rs` is the `ai.*` switches and consents. The page: `AiModelsView` draws pack cards (`PackCard`) and the four single-file cards (`ModelCard`: Select Subject, Generative removal/LaMa, Face masks and Eye state), `usePacks` keeps the list current from events and a poll, `PackDialogs` are the consent and removal dialogs. LaMa and Face masks use the same pinned `EXTRA_MODELS` download/status/remove commands as Select Subject, but their restricted weights require the card's explicit license confirmation (`ConsentModel`) and neither Heal nor the mask menu downloads them (`withInstalledModel`); the mask menu's Face offers `ai-models/face` instead. Links open with `openUrl`. Card headers wrap their titles, chips and status without overlap; Heal's setup action uses Preferences' existing `card` navigation to scroll to `ai-models/lama`. `modelInstall.ts` keeps page-wide state: `downloadAll` fetches every missing model one after another from `AllModels`' single consent dialog, and `offerReindex` asks (`ReindexPrompt`, drawn by `catalogUi.tsx` so it shows with Preferences closed) whether to index again once CLIP or Faces arrives and an indexed folder answers. Faces is watched through `pack-state`, since three places download it; a repair asks nothing. The yes runs `indexSource` on each such folder (its end queues unanalysed photos for Smart search) and `faces_reprocess` for Faces; the other models work on a photo on request and ask nothing. |
| [faces_models.rs](../../src-tauri/src/faces_models.rs), [faces_detect.rs](../../src-tauri/src/faces_detect.rs), [faces_culling.rs](../../src-tauri/src/faces_culling.rs), [faces.c](../../../engine/faces.c), [analysis_image.rs](../../src-tauri/src/analysis_image.rs) | The Faces model and its inference, which Auto Cull uses: the pack (YuNet, SFace) and the eye model file (`faces_models.rs`), the pure detection and alignment maths (`faces_detect.rs`, `faces_culling.rs`), the engine's `faces_infer` worker (`faces.c`: one thread pool, its locks ranked through `eng_lock`) and a small decoded picture of a photo without the pixel pipeline (`analysis_image.rs`). |
| [people.rs](../../src-tauri/src/people.rs), [faces_service.rs](../../src-tauri/src/faces_service.rs), [faces_feed.rs](../../src-tauri/src/faces_feed.rs), [faces_store.rs](../../src-tauri/src/faces_store.rs), [faces_cluster.rs](../../src-tauri/src/faces_cluster.rs), [faces_doubt.rs](../../src-tauri/src/faces_doubt.rs), [faces_cmds.rs](../../src-tauri/src/faces_cmds.rs), [faces_eyes.rs](../../src-tauri/src/faces_eyes.rs), [morf_faces.rs](../../src-tauri/src/morf_faces.rs), [tags_health.rs](../../src-tauri/src/tags_health.rs), [catalog_meta.rs](../../src-tauri/src/catalog_meta.rs) | The People backend behind the People view (`peopleStore.ts`): `faces.sqlite` and the scan service open on first use through `people::Lazy`, when a `faces_*` command asks, not at start-up, so nothing runs or is stored until the user turns People on. `faces_eye_state` and `faces_eyes_for` are not in `collect_commands!` yet. Every People command runs on a blocking thread (`faces_cmds::blocking`; verify/blocking-commands.test.mjs). One gate decides every scan, `faces_service::may_scan`: the pack installed, People on and not stopped, and the consent recorded in this computer's settings; turning People off or deleting its data empties the folder queue (`forget_folders`), and a scan's write carries the store's epoch, which `delete_all` bumps under the connection, so nothing found before a delete is written after it. A restore of `faces.sqlite` drops the backup's folder queue and gives the store a new `instance` (face pictures are kept per instance), and a restore of the settings keeps People's switch, consent and allowed shares as this computer has them (`backup.rs` `LOCAL_ONLY`). A person's `uid` (schema v5) is what filters keep; face ids are never given twice within a store (`meta.face_next`). The store runs with `secure_delete`, and `delete_all` empties the log after its `VACUUM`. `faces_service.rs` is the background scan, `faces_feed.rs` the list of photos it works through (each finished photo starts the next), `faces_store.rs` the biometric store (schema v7 adds `photos.person_share`), `faces_cluster.rs` the grouping, `faces_cmds.rs` the commands, `faces_eyes.rs` the stored eye verdicts, and `morf_faces.rs` the single-flight `AnalysisQueue` delta sync from Immage Accelerator (`/api/v1/faces/changes`, with leaf-lock `State` and recognizer-family matching; `faces_cmds::crop_file` fetches NAS face crops from `/api/v1/faces/crop`); `tags_health.rs` is the failure classes and backoff the service uses, and `catalog_meta*.rs` the read-only EXIF/TIFF/ISO-BMFF header reader `analysis_image.rs` uses for RAW previews. `faces_cmds::load_picture` is shared with Auto Cull and refuses a photo on a network share unless the caller allows it, and requires `volumes::answering` before decoding or asking the engine for a fallback preview. Grouping sets unlikely faces aside (`faces_doubt.rs`) by `photos.person_share` (when synced from Accelerator) or the photo's vector in Smart search's cache, read without the face store's lock. |
| [cull_review.rs](../../src-tauri/src/cull_review.rs), [cull_review_store.rs](../../src-tauri/src/cull_review_store.rs), [cull_review_carry.rs](../../src-tauri/src/cull_review_carry.rs) | The user's side of an Auto Cull (the page is [Auto Cull review](#auto-cull-review)). `cull_review.rs` is pure, with no files or locks: `ReviewFile` (`Manual` per photo, `SetRec` per touched set, a log of at most `LOG_CAP` entries), `resolve` / `effective` (the proposal overlaid with the manual entries), `apply_edit` for the `CullEdit`s and `undo` / `redo` / `jump`. `cull_review_store.rs` (a child module of `cull_store.rs`, so it reaches the store's private slots) is the review half of `Store`: `edit`, `undo_edit`, `redo_edit`, `jump_edit`, `history`, `sets`, `edit_count`, `carry_edits`, and the Apply guard (`busy` / `try_busy` return a `Busy` that marks the session as being written and clears it on drop; edits meanwhile are refused with `cull.error.sessionBusy`; an edit of an applied session holds the same mark through `while_busy` until the library has followed it (`cull_apply::edit_session`), and the page's Apply and Undo wait for the edits still being sent (`editsDone`). Every change recomputes the session's effective decisions under the store's one lock and queues the review file's write (`session-<id>.review.json`, debounced like Apply's records); the caller waits for that write outside the lock (`flush`, `finish`). `cull_review_carry.rs` (`carry`) brings a review over to a re-run: photos are matched by path and version and only when the file is the one analyzed in both runs (size and modification time), and the sets the user made and the reviewed flags and limits on automatic sets are carried too. The whole carry is one history entry, so one Undo takes it all back; `CarryReport` counts `carried` and `dropped`. Reached from `Store::carry_edits` and `cull_carry_edits`. |
| [cull_learn.rs](../../src-tauri/src/cull_learn.rs), [cull_learn_log.rs](../../src-tauri/src/cull_learn_log.rs) | Optional Auto Cull learning, off by default. `cull_learn.rs` extracts frame features, fits the conditional-logit model, checks it on held-out reviewed sets, and returns ranks and `Standing` for Preferences. `cull_learn_log.rs` stores one numbers-only example per eligible reviewed set in `<runtime>/cull/learning.sqlite`, separate from session and review JSON. SQLite transactions collect, update, and clear examples. Captures and undo/redo changes are queued by the cull store writer; status and Forget also use the writer to observe earlier review edits in order. Reviews before the feature was enabled are not backfilled, and the old JSON learning format is not imported because it has no reliable baseline. Forget clears rows and advances the generation so in-flight writes cannot restore cleared history. `cull_plan::plan_ranked` applies accepted learned ranks only within look-alike sets; it can change the proposed Best there. Technical merit drives the global highlight order among keepers.
| [CullOptions.tsx](../../src/CullOptions.tsx), [CullingPanel.tsx](../../src/CullingPanel.tsx), [CullUnfinishedList.tsx](../../src/CullUnfinishedList.tsx), [CullReviewBar.tsx](../../src/CullReviewBar.tsx), [CullSetStrip.tsx](../../src/CullSetStrip.tsx), [CullInspector.tsx](../../src/CullInspector.tsx), [cullModel.ts](../../src/cullModel.ts), [cullStore.ts](../../src/cullStore.ts), [cullDefaults.ts](../../src/cullDefaults.ts) | Auto Cull's setup and review page. The panel owns the active preset and setup in `immage.autoCullSettings`, defaults to Quick cull when there is no saved setup, remembers each preset in `immage.autoCullByGenre`, and Reset restores the selected type. `runSettings` disables checks hidden by the genre. For the Quick cull preset, `runSettings` fixes Layout matching and disables subject focus and closed-eye detection. The finished plan is shown by `CullReviewBar` (a bar at the top of the grid: Start review or Resume at set N, Apply and Undo, the Show chips, a More menu and Close with Keep for later or Discard) and `cullStore`; a finished run leaves the grid as it was (Folder order unless By set was chosen) and folds the Culling card. Start review calls `openSetCompare` (cullEdits.ts), which sets `cullStore.walk` so App gives the lightbox the plan's set scope (`lightboxScopes`) even in Folder order, then opens Compare on the first unchecked stop; `walk` ends when the lightbox closes. The review's stops are the sets in display order, then one last stop, Blurry photos, when photos in no set were rejected for blur (`reviewStops`, `firstToReview`, `stopAfterSet` and `inBlurStop` in cullModel.ts: group null and the planner's reason is blurry, so a photo the user keeps stays in it). `lightboxScopes` gives those photos one scope (`blur: true`) whose `prev` is the last set. From the last set Reviewed → opens it; there Checked, back to grid calls `setBlurChecked` and closes the lightbox, and Reject all blurry is one `setStatus` edit over the stop's photos (one undo step). The backend has no reviewed state for the stop, so `cullStore.blurChecked` holds it per session for the run of the app (`blurCheckedFor`); it counts as one more step in `reviewProgress`, `barStage` and the strip's final wider segment. Close with Keep for later leaves the session on disk and App's `savedReview` offers it on the Culling card (Resume review); App's `parkReview` does the same when the Find card is opened or the grid is left for editing (skipped while an Apply or Undo runs); Discard and Done go through `discardReview` (cullStore.ts), which adds the session to `clearedSessions` and deletes an unapplied one. Both paths in `closeReview` expand the Culling card (`showCullRun`), and `findReopenQuiet` keeps Find on the browsed folder when Find is expanded after Culling folded it or after a review ends so the grid keeps its folder and scroll position (`Filmstrip`'s `reviewFiltered` also preserves `flatView` across review chip filters). `FilmCell` carries decisions and `GridCulling` hosts the inspector. By set lays `SetCard` rows across the available width; `CullGroups.tsx` opens one inline `DrawerRow` below the clicked card, and its continuous frame flow applies Quality or Time ordering, reject visibility, Compare and Reviewed-next actions. `Filmstrip.tsx` keeps Folder order as the existing arrangement and virtualizes the card/drawer rows. `cullModel.ts` remains the pure source of set membership, ordering, geometry, review state and keyboard targets; `GridCulling.tsx` hosts the preview for set Compare entry points and draws the side-by-side view with `LightboxCompare.tsx`. The preview shares its Reviewed action in the Single and Compare footers. Both Compare panes and the Single view use `CullDecide` for review decisions. |
| [renderer.rs](../../src-tauri/src/renderer.rs) | Linux window renderer: Automatic leaves EGL vendor selection to the system on every GPU; explicit Mesa or NVIDIA selects that EGL vendor. Stored as `native.webview-renderer` in `settings.json` (see [settings.rs](../../src-tauri/src/settings.rs)) so startup can read it before GTK. An inherited marker allows Relaunch to change the selection, while a user-supplied EGL environment override takes priority. Only the web view receives the override; benchmark display metadata records the running and next selections. |
| [pinch.rs](../../src-tauri/src/pinch.rs) | Linux touchpad pinch. WebKitGTK scales the whole page for a pinch with its own GtkGestureZoom; a handler on the webview's GTK `event` signal takes the pinch first (GTK 3 runs that bubble-phase gesture only when `event` leaves it unhandled) and dispatches each update to the element under the fingers as a synthetic `WheelEvent` with `ctrlKey`, sized so the viewer's ctrl-wheel zoom in App.tsx scales by the pinch's change. Mac and Windows web views already send a pinch as a ctrl wheel event. `pinch_math::update(scale, last)` ([pinch_math.rs](../../src-tauri/src/pinch_math.rs)) turns one update of the pinch's scale into the wheel `deltaY` (the inverse of the page's `exp(-deltaY * 0.006)`, `CTRL_WHEEL_RATE`) and the scale to remember; it is split from pinch.rs, which needs GTK, so it builds and is tested on every platform. |
| [engine.rs](../../src-tauri/src/engine.rs) | The engine child. Spawns it (`--core --configdir --cachedir -d perf`, darktable's resource level from Preferences (`resource_level`), OpenCL on with export's pipe type allowed the GPU, which the base borrows, and the full pipes (edits and drags) too with Preferences' Edit on the GPU (`gpu_edits`, on by default); on Linux, when ROCm is installed, its platform on in place of RustiCL and its kernels built as OpenCL C 2.0, `rocm_installed`), retrying while an old one holds darktable's database lock: each start sends a `version` request and goes on as soon as it is answered (after `dt_init`), or after 400 ms if the engine is still alive (`started`). `request()` writes one JSON line with a request number (`rid`, never reused) and reads replies until the one echoing it, dropping a late reply to an earlier request; an engine that never echoes `rid` (an old build) is read in order. `rid` is not `id`, which `render` uses for a base's number. Thumbnails and background exports (`Tagged`) are tagged and sent without the engine's mutex, and AI Denoise's DNG and the AI selections' outlines come as a tagged answer after the main loop's own (`expect`, `on_engine_thread` in ai_cmds.rs); a stdout thread (`read_stdout`) hands each tagged reply to its caller, a merge's progress lines to what follows them (`request_with_progress`, as `merge-progress`), and the rest to `request()`. A stderr thread writes the log and keeps darktable's `-d perf` timings apart for the performance overlay. `Engine` holds the current connection, a `Conn` (stdin, the waiting reply channel, progress, the child, a `dead` flag) numbered by an `epoch`, inside a shared `Link` (the current conn, a condvar, the tagged-reply and base-cancel tables, `quitting`, the manual restart flag, events). `Tagged` and `BaseCancel` hold the `Link`, so they follow a respawn. `respawn()` starts a new child with the same arguments, and `read_stdout` marks its conn dead when stdout closes. `request()` waits with `recv_timeout` against `soft_deadline(op, req)`; past it, it emits one `slow{op,seconds}` event, and the reply still arrives as `ready` with the same epoch. `RestartBudget(3, 60 s)` limits crash loops. After a GPU crash the `Link`'s `cpu_only` makes every later start of the session pass `--conf opencl=false` (`last_crash_was_gpu`, `gpu_crash`). |
| [engine/main.c](../../../engine/main.c) | `main()`: keeps the real stdout for replies, starts darktable with an in-memory library (`dt_init`), sets its confs, then starts `_read_requests`, which reads a line and hands it to `_handle()` through the `_commands[]` table, and replies. The other engine files are listed under Engine below. |

The boundary is strict. The front end never touches files or darktable
directly. It calls typed commands (`commands.x(...)`, from the generated bindings), and every command that needs the
engine goes through the one `Mutex<Engine>` in `AppState`, so engine work is
serialized, one request at a time. Thumbnails, folder imports and
exports are the exceptions: the engine builds thumbnails on its own threads
(`library_thumb_run`; Preferences' Library workers sets their count and the
metadata pool's through `thumb_threads`, in `library_thumb_threads` and
`library_metadata_threads`), and reads folders (`library_import_run`), exports
(`export_run`, including shared-DNG jobs), runs the standalone denoise fallback
(`ai_denoise_run`) and the AI selections' models (`ai_run`) on one each, beside
whatever the mutex's holder is doing. LaMa's detached idle watcher uses atomic
timestamps and directly queues an uncounted static sentinel under the rank-8
export-pool lock; the export owner handles it before parser dereference, with
no protocol reply or `export_jobs` increment, and `export_wait` drains it before
defensive cleanup. A single request goes through
`AppState::request`: it first imports the request's cached (morfPhoto or
search) photos the engine has no id for yet (`Tagged::resolve`), without the
mutex, then takes it; under the mutex `Engine::request` only maps those ids
(`prepare_cached`) and never imports, so a slow share's import cannot keep
other commands from the engine. An id a respawn cleared in between is
`NEEDS_IMPORT`, imported again before anything is sent. The search cache's
update after a request (`Link::after_success`) runs once the mutex is let go.
A wait for the mutex, and the request, run through `blocking`
(`tokio::task::block_in_place`), so the async worker hands its other tasks
on first. `AppState::engine`, for a few requests in a row on the open photo
(previews, masks maps), and render's own lock take only the wait for the
mutex off the worker; their requests carry no cached photos. The ids'
bookkeeping (`Link::note_ids`) stays under the mutex, in the engine's order;
only the SQLite part runs after it. `verify/blocking-commands.test.mjs` keeps
the commands to these. A wait or request over 1 s is noted in `engine.log`
(`[immage] op: waited ... then ...`), and each of its lines starts with the
time of day. `main()` still gives Tauri a tokio runtime of its own
(`tauri::async_runtime::set`) with `ENGINE_WAITERS` (8) workers more than
cores (`async_workers`), for commands that block on file or SQLite work. The
runtime is leaked, as Tauri's default is a static it never drops. `prefetch`
leaves out cached photos not imported yet (`Tagged::imported_only`). Large results are binary and travel as
`tauri::ipc::Response`:

| Result | Format |
|---|---|
| Frames | a 64-byte header (six u32: size, image size, window x/y; six f32 timings; darktable's u64 hash; the edits' f32 timing; padding), then RGBA |
| Thumbnails | an 8-byte header (u32 width, u32 height), then RGBA |
| Range and mask maps | an 8-byte header (u32 width, u32 height), then RGBA |

The engine writes these into scratch files in the runtime folder, and Rust
reads them back while it still holds the engine.

On Windows a frame doesn't come back in the reply. WebView2 copies a reply
into a COM stream on the UI thread and reads it across two process
boundaries, at 125-240 MB/s against the Mac's 3-4 GB/s. `render` instead
writes the frame into a WebView2 shared buffer (`shared_frame` in session_cmds.rs),
posts it to the page tagged with an id, and replies with the 64-byte
header alone; [sharedFrames.ts](../../src/sharedFrames.ts) puts the two
back together. [benchmarking/](../../../benchmarking/README.md) measures
its timings.

Linux does the same through `/dev/shm`. WebKitGTK delivers a reply at
about 25 ms a megapixel, and more while a page at 2× draws. `render`
writes the frame to a file there named for the page's token and the
frame's id (`shm_frame` in session_cmds.rs), created new with mode 0600 and
without following a symlink. A WebKit web extension loaded into
the window's web process,
[webext/frames.c](../../src-tauri/webext/frames.c), gives the page
`immageFrame()`, which copies the file in and deletes it. It can't hand
over the mapped file itself: WebKit stops the web process when a page is
given memory it didn't allocate.

## Front end

State lives in React `useState` and refs, mostly in `App`, plus small module
stores including [activity.ts](../../src/activity.ts),
[background.ts](../../src/background.ts), [probe.ts](../../src/probe.ts),
[perf.ts](../../src/perf.ts), [tripStore.ts](../../src/tripStore.ts) and
[geotagStore.ts](../../src/geotagStore.ts). Preferences
are keys named `immage.*` in the settings store
([settings.ts](../../src/settings.ts)), which is kept in `settings.json` by
Rust (see Where data lives).

In Advanced mode, `AdvancedMaskCards` in `AdvancedPanel.tsx` renders the
selected mask's instances in processing order. `MASK_MODULES` in `manifest.ts`
limits Add module to supported local adjustments. The engine's `masks` reply
includes unmapped-edit flags and complete parameter snapshots; `Mask.extra`
keeps those operations out of `planMerge`, and the snapshots preserve their
settings through duplication, Copy Settings and undo. Mask shapes and blend
attachments are rebuilt for the destination rather than copying source mask
identifiers.

### Shell

| File | Responsibility |
|---|---|
| [main.tsx](../../src/main.tsx), [boot.tsx](../../src/boot.tsx) | `main.tsx` only waits for the settings to load (`ready` from [settings.ts](../../src/settings.ts)), then imports `boot.tsx`, which holds the start-up code `main.tsx` had before. The splash waits for `ready` before it renders. |
| [ErrorBoundary.tsx](../../src/ErrorBoundary.tsx), [pageErrors.ts](../../src/pageErrors.ts) | A component that throws while drawing makes React remove the whole window. `ErrorBoundary`, around `App` in boot.tsx, shows **Something went wrong** instead: the message, **Copy details** (`pageErrorDetails`: the build, message, stack and component stack) and **Reload**. The session's save timer keeps running behind it, so a reload keeps the edits. `reportPageError` sends that error, and `logPageErrors`' uncaught errors and rejections, to `page_error` in app_cmds.rs, which appends one clipped line to `webview.log` off the event loop (capped at 1 MB, like `csp_violation`); the page drops repeats and stops after 20. |
| [App.tsx](../../src/App.tsx) | Library, viewer, panels, tools, undo, before/after, compare, keyboard, plugins. Its top-level components live in the files below. Hover previews (`showHover`) render on the preview pipe: Presets tiles and the Editing Presets card's rows (`onHover`, user and Immage presets without lens or module presets, open photo only) at up to 1600 pixels, a panel's swatches (`hoverValues`; grain, B&W filters) at the displayed size up to 3200, so grain is not stretched. |
| [layoutPrefs.ts](../../src/layoutPrefs.ts) | `loadLibrary`/`saveLibrary` (the library panel's folders and last photo), `loadGridPosition`/`saveGridPosition` (the last folder grid's first photo and scroll position), and `loadLayout`/`saveLayout` (which panels show, and their sizes), in the settings store; tested with `railPrefs.ts`, `memoryBudget.ts` and `lutFolder.ts` by `verify/prefs-helpers.test.mjs`. |
| [railPrefs.ts](../../src/railPrefs.ts) | Optional tool-rail items (`people`, `map`, `zones`, `film`, `negative`, `presets`, `print`) hidden via the rail context menu in `App.tsx`, persisted in `immage.rail.hidden`. Essential rail items always stay visible; `Tour.tsx` skips callouts for hidden targets. |
| [zoom.ts](../../src/zoom.ts) | The `Zoom` levels and the `Placement` type that App.tsx, Toolbar and Navigator share. |
| [compareAlign.ts](../../src/compareAlign.ts) | Pure math for the two Compare panes, shared by the editor's Compare and LightboxCompare.tsx: one zoom for both panes, a locked pan that moves both, and a per-pane offset set by middle-drag (or Shift + Space + drag) that the pan of the other pane does not change. It also maps a zoom anchor from one pane to the other. `partnerScale` scales B proportionally by the Fit ratio (`fitB * z / fitA`) so same-size photos match 1:1 and different-size photos grow together at equal display size; `clampCenter` keeps both A (in App.tsx) and B (in CandPane.tsx) centred on any axis where the photo fits its pane and clamped to the pane's edges when larger. Tested by `node --test verify/compare-align.test.mjs`. |
| [comparePane.ts](../../src/comparePane.ts) | A Compare pane's picture loader, shared by LightboxCompare.tsx and CandPane.tsx: `usePane` paints the grid thumbnail, then the cached preview or a render at the pane's size, and the full photo when zoomed in (an optional gate waits, in the editor, until the open photo's render is idle); `fitIn` is the Fit scale, never past the preview's own pixels; `comparePreviewSize` is the size culling reads ahead at. |
| [CandPane.tsx](../../src/CandPane.tsx) | The editor Compare's right-hand photo: loaded by `usePane`, placed every frame from the editor's zoom and centre plus the pane offset (compareAlign.ts), so it follows the left photo's zoom and pans with it; middle-drag pans it alone. |
| [icons.tsx](../../src/icons.tsx) | `icon()` and every outline icon component (`FolderIcon`, `SlidersIcon`, `PanelIcon`, ...). |
| [Toolbar.tsx](../../src/Toolbar.tsx) | The bar under the filmstrip (`Toolbar`), `ZoomBar`, `ResetAll` and the panel `Splitter`. |
| [RawOverexposedButton.tsx](../../src/RawOverexposedButton.tsx) | Toolbar toggle and right-click `.tile-menu` popover for darktable's `rawoverexposed` indicator (mode, solid color, threshold), persisted in `immage.rawOverexposed`. |
| [Filmstrip.tsx](../../src/Filmstrip.tsx) | The filmstrip and grid (`Filmstrip`, `FilmCell`, `KnownCell`, `GhostCell`), the thumbnail canvases (`CellCanvas`, and `ThumbCanvas` from PhotoTile.tsx), `ThumbProgress`, `InfoOverlay`. The grid saves its vertical scroll position by view while sharing the scrolling element with the editor filmstrip. On return, it restores that position after the vertical window is ready. On a normal launch, it waits for the folder listing and restores the saved photo anchor and row offset for that folder and layout. It falls back to the saved pixel position if the photo is gone. Explicit thumbnail jumps take precedence. During launch, the temporary grid cannot replace the saved anchor while the folder or editor is restoring. App startup resumes the saved folder before restoring Find. It reapplies the preferred Find scope on first display only for a saved search grid or when no folder was saved. A fallback folder shown when the saved folder is unavailable does not replace the saved destination or anchor. While a folder is read, `currentKey` marks the open photo's cell whichever kind it is, and the strip follows it (`followed`) until the user scrolls. |
| [PhotoTile.tsx](../../src/PhotoTile.tsx) | What a photo's tile shows: `PhotoTileFace` (name, type tag, picture and marks that are not buttons, for `KnownCell` and the Geotag target strip, where the whole tile is the button), `ThumbCanvas`, `EditedMark`, `OfflineDot`, `copyName`. |
| [filmWindow.ts](../../src/filmWindow.ts) | Which of the filmstrip's and grid's cells are drawn: only those in view and a few lines either side, with spacers for the rest, and the scroll that reveals a cell (`filmWindow`, `revealAt`). The cells are all one size, so positions are arithmetic. |
| [ActivityBar.tsx](../../src/ActivityBar.tsx) | The activity line's progress bar and a background job's row (`ActivityBar`, `JobActivity`). |
| [FileMenu.tsx](../../src/FileMenu.tsx), [fileMenuModel.ts](../../src/fileMenuModel.ts) | A photo's right-click menu, with `hdrBrackets` and `panoFrames` for its merge items. `fileMenuModel.ts` holds the photo menu's decisions as pure functions: `showInLibraryTarget` (where "Show in library" jumps from a search hit, `LibraryJumpTarget`), `canShowResultsMenu` and `immichMenuState` (Immich items, from the server base and search source), `findTargetEntry` (a photo by path and version, falling back to path). Used by App.tsx; `verify/file-menu.test.mjs`. |
| [HistogramView.tsx](../../src/HistogramView.tsx) | The histogram and darktable's other scopes, and the scope menu (`HistogramView`, `ScopeMenu`, `loadScope`). |
| [Navigator.tsx](../../src/Navigator.tsx) | The navigator: whole-image thumbnail, zoom levels and the pan rectangle. |
| [PanelView.tsx](../../src/PanelView.tsx) | `PanelView` and `PanelWidget` (the adjustment panels), `PresetRow`, `WBTools`, `useLiveEvent`, the folded-section helpers. `PanelView` runs at every App render; `PanelWidget` is memoized, so a slider's move draws its own panel and, through `SliderWidget`'s memo, its own row. A callback goes through `useLiveEvent`, Advanced's props stay in `PanelView`, and an object handed to a slider is made once (`nonTmModuleChoice`, `rowControl`, `greyed`). What the widget reads from the `Session` beyond its values must be in `sessionState`, or it goes stale. Checked by `verify/ui-rendering.mjs`. |
| [Controls.tsx](../../src/Controls.tsx) | The panel controls: `Slider`, `SliderWidget`, `Choice`, `Toggle`, `CurveGraph`, and `RowAction`, the picker or auto button a slider or menu row takes as its `action`. |
| [modulePicking.ts](../../src/modulePicking.ts) | Which card picker is waiting for the photo. `usePickButton` marks a button's press; a pick App starts during it (`pickStarted`, from `setWbPicking`) lights that button until `pickEnded`, and pressing a lit button cancels the pick; tested with `NumberField.tsx` by `verify/ui-controls-helpers.test.mjs`. |
| [SegmentedControl.tsx](../../src/SegmentedControl.tsx) | Standard segmented button selector: a recessed, bordered tray (`.segmented`) with a raised active pill. Supports `size` (`"default"` / `"small"`), `wrap`, `inline`, `disabled`, and per-option `blocked` (focusable non-selectable). Uses `radiogroup`/`radio` semantics with roving `tabIndex` and RTL-aware arrow/Home/End navigation by default, `tablist`/`tab` for panel tabs, and `group`/`aria-pressed` for action/zoom strips. |
| [useDialogFocus.ts](../../src/useDialogFocus.ts) | Shared modal dialog accessibility hook: traps Tab/Shift+Tab focus inside the dialog, restores focus to the trigger element on unmount, and optionally handles Escape when the dialog is topmost. |
| [Tour.tsx](../../src/Tour.tsx), [Shortcuts.tsx](../../src/Shortcuts.tsx) | The quick-start tour; the keyboard shortcuts sheet, searched through [shortcutsSearch.ts](../../src/shortcutsSearch.ts) (`normalizeShortcutSearch` folds accents and case, `filterShortcutGroups` filters the `ShortcutGroup`s, with aliases for the key symbols: `⌘` also matches cmd and command, `⌥` option and alt). |
| [menu.ts](../../src/menu.ts), [MenuBar.tsx](../../src/MenuBar.tsx) | The File, Edit, Photo, View and Help menus, defined once for both platforms (`forPlatform`; `nativeSpec` for the macOS bar). Labels are set once; `withLabels` renames an item for the app's state, as View › Hide Panels becomes Show Panels while both side panels are hidden. MenuBar always draws them in the existing title strip on Windows and Linux. Menu items use the same `ActionId`s as the keys. On macOS, `menu_set` in app_cmds.rs builds the menu bar from the native description; a click emits the `menu` event, which `runMenuAction` in App.tsx handles. |
| [importText.ts](../../src/importText.ts) | The importer's texts and errors from Immage's catalogs (`importText`, `importerError`); see [i18n.md](i18n.md). |
| [ImportView.tsx](../../src/ImportView.tsx) | The SD card importer, loaded from `@immporter/embed`; passes its translated labels, including the backup-folder and pre-cull lightbox text. The backup copy itself is described in [overview.md](overview.md#import-integration). |
| [actions.ts](../../src/actions.ts) | The key chords (⌘ or Ctrl held) as an ordered table of matcher and `ActionId` (`chordAction`); App's keydown handler runs the match through the same action table the menus use (`menuActionsRef`, `runMenuAction`). |
| [PanelCard.tsx](../../src/PanelCard.tsx) | Every side card's title row. `PanelHead` makes the whole row the fold target (a click on a control in it does not fold) with the title as a `panel-title-label` button carrying `aria-expanded`, then the row's buttons, then the `Chevron`; without `onToggle` it is a static title. `PanelAction` is a title-row icon button (26 px, `aria-label`, stops the click from folding). `PanelCard` is a head plus a `Collapse` body, `inert` while folded when `keepMounted`. Used by the adjustment panels, Advanced groups, Masks, History, Metadata, Keywording, Folders, Collections, Editing Presets, Find, Culling, Cull review, Tethering and the static Crop, Heal, Zone System and Negative heads. |
| [GroupHeading.tsx](../../src/GroupHeading.tsx) | A group folding inside a card: an `h3.group-heading` holding one button with `aria-expanded`, the start-side disclosure arrow (the shared `Chevron` turned, mirrored right to left), the label, optional `extra` (a tag or probe chip) and `count`. Used by the adjustment panels' and Masks' sections (which keep the `fold` class for the GUI specs), Collections' Local and Immich groups, the Presets panel's groups and Editing Presets' groups. |
| [RemoveButton.tsx](../../src/RemoveButton.tsx) | The X that removes a row in a side card (Folders' folders and drives, masks and their parts, Heal layers, Collections' saved filters). Hidden (`visibility`, so it cannot be clicked by mistake) until the pointer is over its row, the row has focus, or the mask row is selected; always shown where there is no hover. It stops the click from reaching the row. Chips (keywords, Zone System adjustments, Custom HSL colors) keep their own always-shown button with the same lucide X. |
| [Collapse.tsx](../../src/Collapse.tsx), [keys.ts](../../src/keys.ts), [paths.ts](../../src/paths.ts) | Folding panels (a fold that shrinks a scrolled list clamps its offset: WebKitGTK left it past the end); ⌘ or Ctrl by platform; path helpers for either separator. |
| [activity.ts](../../src/activity.ts) | The busy indicator's job store (`begin`, `progress`, `end`, `useWorking`); tested with `captureTime.ts` by `verify/capture-time-activity.test.mjs`. |
| [background.ts](../../src/background.ts) | Work in the background, for the activity lines under the photo: exports (`runExport`), HDR and panorama merges and single-photo shared DNG changes (`runMerge`), and batch denoise (`runPhotoBatch`), each one's progress and Stop (`stopJob`: `export_cancel`, `merge_cancel`), then what it did, with a next step such as Open (`useJobs`). `runCullApply` tested by `verify/cull-apply-ui.test.mjs`; job lifecycle tested by `verify/background-jobs.test.mjs`. |
| [styles.css](../../src/styles.css) | All styling. |

### Inside App.tsx

| Part | What it holds |
|---|---|
| Viewer core | refs `session`, `canvas`, `baseCanvas`, `center`, `viewZ`; `dragging` / `draftShown` (drag drafts); `scheduleBase` (the idle whole-image render) |
| `currentView` | the `View` asked for: fitted to the viewer (capped at `MAX_PREVIEW`), a zoomed window, or a half-size draft while dragging |
| `paintFrame` / `drawFrame` | a `Frame` onto the canvas; the histogram; `showOverview` for a whole-image frame (base layer, navigator) |
| `animateTo`, `setZoom` | eased zoom; renders wait until it settles |
| `openFile` / `openEntry` | open a photo: the filmstrip's thumbnail as a stand-in, `Session.open`, then the new-photo defaults (tone mapper, profile, exposure compensation, preset, Edit In returns); once it is idle, `prefetchNext` has the engine decode the photos the arrow keys open next (Preferences' Read ahead) |
| `change` / `changeMany` | every control edit: undo step, `values` state, `Session.set` |
| Simple/Negative WB picker | Persistent repeated picking with a pipette and approximate Kelvin overlay. `baseImage()` shares one cached base-canvas readback between the card probe, click and animation-frame hover sampling. `previewWB` feeds the existing refinement; `previewTemperature` converts Negative's D50-relative result back to Kelvin. `wbTarget` is cleared on photo open/close/change, snapshot restore, and any newer edit (including quiet automatic rounds) so old refinement cannot write into another photo, reapply Undo, or overwrite a newer edit. This newer-edit-wins rule can stop a pick at an intermediate value when another setting changes before refinement converges. Each pick has a gesture number: its refinement rounds share one Undo step, and separate picks do not. Advanced and other one-shot pickers are unchanged. |
| undo (`record`, `restore`, `Snap`) | snapshots of values, masks, spots and look |
| before/after, compare | `setBaMode`, `setBefore` (`Session.showBefore`), `toggleCompare`. The Compare candidate pane follows the editor's zoom and pan through [compareAlign.ts](../../src/compareAlign.ts) and loads its full-resolution render through the same pane loader as [LightboxCompare.tsx](../../src/LightboxCompare.tsx) |
| crop and turns | `enterCrop`, `leaveCrop`, `turn` (`Session.turned`) |
| `runGuiBenchmark`, `runGpuCheck` | thin wrappers that hand App's refs and callbacks (`benchCtx`) to the drivers in [benchDrivers.ts](../../src/benchDrivers.ts) |
| keyboard | one `keydown` handler for every shortcut; the ⌘/Ctrl chords are looked up in `CHORDS` (`actions.ts`), the plain keys, which depend on App state, stay in the handler; `fieldKeeps` (`keys.ts`) leaves a focused field its keys: text all, a slider its arrows, a switch Space, a menu its arrows, Home/End, Page Up/Down, Space and Enter |
| `openLaunched`, `dropped` | a photo handed over (`launch-file`), or photos and folders dragged onto the window (`onDragDropEvent`, `path_kind`) |
| undo steps ([undoStack.ts](../../src/undoStack.ts)) | the stack's pure steps, kept out of App.tsx for tests: `UndoStack` (`past`, `future`, `key`, `at`), `UNDO_LIMIT` (200), `editGroup` (the key of a run of edits to the same controls, per gesture), `startsEditStep`, `truncateRedo` and `pushBatchStep` (one step carrying a batch snapshot, after which redo is dropped), `pushAside` and `finishAside` (an assistant call's step, its redo list held aside; see [Assistant calls in the window](#assistant-calls-in-the-window)); each returns the steps it dropped, which the caller releases |
| the window's assistant (`assistantBridge`) | the bridge [assistantLive.ts](../../src/assistantLive.ts) is given: `session`, `epoch`, `userEdits` (the `userEdits` ref), `busy`, `pushStep`, `finishStep`, `sync`; the host is started once (`startAssistantLive`) |

`enterCrop` snapshots the displayed placement before `prepareCropView` clears
it, so the initial aspect orientation follows the current photo or crop. Edge
drags in `CropTool.tsx` preserve that orientation; only corner drags across the
diagonal can swap it. `node --test verify/crop-transition.test.mjs
verify/crop-corner.test.mjs` checks orientation initialization, crop view resets
and constrained resizing.

The crop's guides: thirds and the fine grid are CSS backgrounds (`.crop-grid`);
the others are an SVG path from [cropGuides.ts](../../src/cropGuides.ts), drawn
in the crop's own pixels so right angles and 45 degrees are true, with a
non-scaling stroke. The guide (`immage.cropGrid`) and how the spiral and
triangles are turned (`immage.cropGuideFlip`) are settings.
`node --test verify/crop-guides.test.mjs` checks the geometry.

A plain drag outside the crop frame turns the photo. The drag belongs to the
viewer (`startRotate`, `moveRotate`, `endRotate` in App.tsx), since the overlay
hides while Rotate changes, and goes through `change` as the slider does, with
one gesture id so it is one Undo step. [cropRotate.ts](../../src/cropRotate.ts)
adds up the pointer's turn about the frame's middle, so Shift can slow it
without a jump. `node --test verify/crop-rotate.test.mjs` checks the angles.

Undo and redo work while cropping: `stepHistory` restores the step as usual,
then `followCrop` keeps the tool's own guide (`cropRect`, applied only at
Done) in line. An orientation change is replayed on the guide with
`turnPath` (manifest.ts, the fewest `Turn`s between two orientations) and
`turnRect`, so a dragged guide keeps its shape; any other change to the crop
settings reloads guide and aspect with `loadCrop`, shared with `enterCrop`.
Batch paste steps stop with a status message, because restoring them reopens
the photo. `leaveCrop` keeps `crop_rd`/`crop_rn` at 0:0 on a whole photo left
at Original. `enterCrop` reads 0:0 as Original there, and the change alone
would be an invisible Crop step that the next ⌘Z took first. The GUI case
`crop-undo` checks a turn and Rotate undone by keyboard inside the tool, redo,
and one undo after Done.

### Session and engine bridge

For a fresh RAW the viewer can hold the initial render until it submits synchronous defaults. It releases the hold once they are in, listed in the folder or not, and before waiting on a paired JPEG's size. When the photo's own picture is on screen (`openingSharp`) and the Look pad is on show, the pad's nine small previews go before the first sharp frame (`Session.padTurn`): `due` sends the settings, then `on` keeps the pump off the engine until `LookPad.tsx` calls `endPadTurn`. The user's first edit, a zoom, Before, leaving the photo, a pad that asks for nothing within 0.8 s, or 5 s in all ends the turn. There is none without a reduced raw (`reduced` in `open`'s reply, `session_reduced`): the first small preview would need the full raw, and would hold up a sharp frame that is quick by itself. Nor is there one when the opening's settings turn AI Denoise on. A new photo waiting for Auto or Match Camera skips it. From the click on, the pads show the same opening picture as the viewer (`beginPadOpening`, `showPadOpening` in `LookPad.tsx`) in place of the photo being left, until the first of their own frames is in. Leaving a photo ends that turn and stops its settled frame (`Session.stopSharp`, `cancel_render`): its edits still go in, but nothing more is rendered for it (`away`) unless it stays open. During a primary Advanced drag, eligible field writes travel with the render. The page presents the frame before reading mapped values back and keeps Basic controls changed during the request. Geometry, masks, restores and coupled fields keep their ordered writes. A close flushes pending edits without asking for another outgoing view.

Session waiters wake on progress or shutdown. Look and Mood can drop their blend after the visible edit, even if a background copy is still in progress. The idle draft warm-up asks for a header only. The engine processes the draft and writes no pixels out. Darktable can still make its own copy of the frame when a soft proof is on. A newer hover supersedes unsent previews. A clipping job can serve two layers with identical pixels, with each layer checked again before drawing.

The render command runs the synchronous transaction in `crate::blocking`. The engine guard protects the reusable output through the read and drops before shared-memory delivery. Preview and map commands use `request_then` to read their outputs under the same ownership rule.

| File | Responsibility |
|---|---|
| [session.ts](../../src/session.ts) | One open photo. `Session.open` reads every mapped module (`get_params`) into control values. `set`/`setMany` update model values immediately and ignore unchanged values. Idle interactive calls defer dispatch until the next display frame. Input during a render is coalesced until that render returns. Discrete edits and release flush pending input immediately. `pump()` sends each dirty module's merged edit (`moduleEdit`) with one `render`, in the one call, so moves made during a render are coalesced, latest wins. It also holds masks, spots, look and the Before view, and saves 600 ms after the last edit. `renderView` decodes the frame header; `preview` renders one-off settings on the engine's preview pipe. Until the image changes (`changed`), it shows the full frames it was sent (`frames`, by view and darktable's hash) and a copy of the whole image at the zoom's scale (`requestCopy`, rendered on the base pipe once idle; at 100% while fitted, so the first zoom in is cut from it; only when `predictRenderMs` puts it under `Session.copyBudgetMs` (8 s) on the CPU or `copyBudgetGpuMs` (30 s) on a GPU, whose first frame counts the kernels' loading too: the engine's pixelpipe time per megapixel, the slowest full-resolution frame's when there is one, else the slowest fitted frame's (`notePipeTime`; drafts and detail views are not counted). An edit waits for the module under way when it stops a copy, and on a CPU-only Intel Mac a 42 MP copy took 81 s. `close` stops a base or copy in flight), so a view seen before or a pan's window is shown without the engine. Zoomed in, `requestFit` renders the fitted view on the base pipe once idle and keeps it as that view's frame (`current`), so zooming back out needs no render, and the main pipe keeps its cache of the window shown. App's `scheduleCopy` asks for both after each settled frame; App shows the copy as a layer under the sharp frame (`onCopy`). Editing on the CPU, a fitted photo settles in two steps when its sharp frame (the 3072 px box, `settledFitView`) has at least twice the pixels of the window's size in points (on a Retina screen, or a window well under 3072 px) and `predictRenderMs` puts it over `QUICK_FIT_MS` (700 ms) or has no rate yet: App's `quickFit` makes the view the window's size in points (a quarter of the pixels) until `hasFrame` finds the sharp frame of the current image, which `scheduleCopy` asks for with `requestFit`; the pump renders a requested fitted view before the base, and `onFitKept` has App render again, which shows the kept frame without the engine. On an i7-9750H the sharp frame took 2.9 s. After a change, a render sends the hashes it holds for the view (`have`), and the engine names one rather than render it when the image is back as it was (the Before view and back, undo); a copy set aside comes back the same way. App calls `abandon()` when the engine goes down; a dead session stops rendering and saving (`closed`). A drag keeps one draft size from start to end, as the drag pipe's cache keys on the frame's size and a change mid-drag renders again from the raw: `draftView` chooses it from `draftSteps` for the drag's modules (`draftKey`), starting at `draftLimits().start` (App's: the smallest step on the CPU), and `settleDraftSize` moves the next drag's step from the median of this one's frame times (`dragMs`, at least `DRAG_MIN_FRAMES`, or fewer when each took over `DRAG_FAR_OVER` times the target) once no draft has been asked for in `dragPause()` (400 ms, or 2.5 times the last frame); `warmDrafts` then renders the new size while idle. `editsSent` is `idle` without the view's renders, thumbnail, copy, warm-up, fitted view and base: what the window's assistant waits on between its changes. `snap`/`moduleEdit` sibling preservation and foreign-map skipping tested by `verify/snap-module-edit.test.mjs`; `pickModuleArea`/`readModule` stale-pick and stale-read guards tested by `verify/session-module-reads.test.mjs`. Module readings go through `readModule`: one asked for by a click (Auto) is read again after a render but ended by any edit since; one a card shows by itself (`readout`) is read again after either, once the engine is left alone, and gives way to a newer one of its kind; a drag on the photo (`placeModule`) keeps its last move unless an undo or Reset follows. An edit that skips `submitEdits` must call `pumpEdit`, so that it counts as one. |
| [engineState.ts](../../src/engineState.ts) | The page's engine-restart state, pure and tested by [engine-state.test.mjs](../../../verify/engine-state.test.mjs) (`node --test`). `step` takes each `engine-state` event (`down`, `ready`, `slow`, `failed`) to the notice shown; `wait` clears a `slow` notice; `reopenPlan` and `reopening` choose what to restore after a restart, and a photo whose reopening is cut short by another stop within `REOPEN_GUARD_MS` (30 s) is not reopened; `isEngineExit` and `engineText` turn the raw "engine exited" error into "the engine restarted". |
| [pixelRatio.ts](../../src/pixelRatio.ts) | Linux on Wayland at a fractional scale: `draftScale()`, how much smaller drag drafts are (`draftK` and `fullDraftK` in App.tsx; the latter also sizes `exactView`, the detail sliders' whole-view draft when zoomed in; fitted, with a GPU it is the settled Fit frame, and on the CPU, where that took 9.5 s a move, `null`, so the detail sliders take ordinary drafts), the screen's scale from `display_scale` over `devicePixelRatio`, as GTK 3 draws the window at the next whole scale; Preferences' "Drag drafts at the screen's scale"; `settledScale()` does the same for the settled Fit frame (`viewAt(1)` in App.tsx), behind "Fit frames at the screen's scale" (on by default). |
| [sharedFrames.ts](../../src/sharedFrames.ts) | Windows: `renderFrame` asks `render` to post the frame in a WebView2 shared buffer tagged with an id, then matches the `sharedbufferreceived` event to the reply, copies the frame out and releases the buffer. Linux: it asks `render` to write the frame to `/dev/shm` and reads it with the web extension's `immageFrame()`. On the Mac, on WebView2 runtimes before 1.0.1661, on Linux without the extension, or with Preferences' "Shared-memory frames" off, the frame comes in `render`'s reply. Tested by `verify/shared-frames.test.mjs`. |
| [HistoryPanel.tsx](../../src/HistoryPanel.tsx) | darktable's history plus this session's undo steps; a row's switch, delete or reset (`historyChange` in App.tsx, `Session.setModuleState`, the engine's `session_module_state`). The camera button and the Snapshots block above the steps (below). |
| [SnapshotList.tsx](../../src/SnapshotList.tsx), [snapshots.ts](../../src/snapshots.ts) | The History card's snapshots: the rows and their menu, and the per-photo lists of names the page holds (the engine knows ids only). Check: `verify/snapshots-state.test.mjs`. |
| [GridCulling.tsx](../../src/GridCulling.tsx), [culling.ts](../../src/culling.ts) | Grid culling (F in the grid): a fixed-frame preview with arrows, ratings, labels, K keywords, zoom and pan. `culling.ts` selects the neighboring photos and runs one speculative request at a time. See [Culling preview strategy](#culling-preview-strategy). |
| [editedPreviews.ts](../../src/editedPreviews.ts) | Render-ahead of an edited RAW's culling preview: `App.tsx` calls `schedule` after the photo's close has saved, and when the grid appears with an edited photo open (after `saveForPreview`), `cancel` on reopen (a pending job only; a running one finishes), `hold` while a photo opens and `release` on its first frame or a failed open (or 10 s later), `clear` on folder change; `GridCulling` reports its open state and stores its last preview size (`immage.culling.previewSize`). One job at a time through `fetchThumb(..., editedPreview)`, started only when the thumbnail loader is idle, culling is closed and no photo is opening. The result is an `edit-` entry in the thumbnail cache, which `DiskCache::evict` trims last (up to half the limit) and `cache_usage` reports as `thumbsEdited`. |
| [folderEdits.ts](../../src/folderEdits.ts) | `FolderEdits`: keeps only the fields changed (`patchImage`) while a folder read runs, and reapplies them to each arriving batch and the final list, so rating, label and reject changes survive the read's older snapshots. |
| [CopySettings.tsx](../../src/CopySettings.tsx) | Copy/Paste Settings: which groups, and the clip. Profile carries `clip.agx`, all of AgX's params, when Basic's values do not describe them (`Session.copyAgx`); `runPaste` writes them after the values, and `applyClip` first drops an unlisted look on the target (`Session.replaceAgxLook`). Advanced modules carries whole states of the instances Basic has no control for, one dialog row per `op` (`copyModules`), an unticked one kept as `skip:<op>` in the saved groups. Of the modules Basic drives, `Session.basicBeyond` gives the settings the controls do not say (`AdvancedCopy.fields`), and `basicShare` sends them with the module's own groups: a setting a slider maps with that slider's group, one no slider maps with any group of the module's, and a switched-off module only with all of them. The channel mixer goes with Advanced modules too. The dialog opens first and lists the rows once `App.tsx` `readCopyModules` has them; a grid photo is opened in a background session for it. Tests: `verify/copy-modules.test.mjs` (engine-free), `verify/copy-advanced.test.mjs`. |
| [trashPlan.ts](../../src/trashPlan.ts) | `splitKept`: which of the rejected photos Delete Rejected may delete; an original with a virtual copy that is not rejected is kept, with the copies' numbers for the message. |
| [batchPaste.ts](../../src/batchPaste.ts) | Exact selection targets; shared single/batch clip application; sequential background Sessions, native snapshot commit and rollback. Editing recipes can apply simple values, one darktable preset per module and optional Lens metadata in the same transaction. Each target resolves module preset references against its own camera, module and version before applying. Grid transactions retain an undo token for one batch step. Lens metadata fills only empty usable names unless replacement is selected. Rollback and helper logic tested by `verify/batch-paste-rollback.test.mjs`. |
| [aiModel.ts](../../src/aiModel.ts) | `withModel(id, run)`: runs an AI command with its model installed, downloading it on first use (`ai_model_ensure`). A model whose unpack was cut short passes that check but never loads; the engine's "cannot load the '<id>' model" error then downloads it again once and the command runs again. Used by App.tsx (`runAi`, `runDenoise`) and batchPaste.ts. |
| [fitPreview.ts](../../src/fitPreview.ts) | `settledFitView(viewport, profile, screenScale, settled)`: the size of the settled Fit frame. A settled frame outside the Performance profile is a 3072 pixel square (times the screen scale), which keeps fine detail before the viewer scales it down; the engine keeps the aspect ratio and never enlarges past native pixels. While not settled, or in Performance, it is the viewport at the screen's scale. Used by App.tsx (`viewAt`). |
| [pasteDefaults.ts](../../src/pasteDefaults.ts) | New-photo defaults applied to a photo a batch or a paste opens (`PasteDefaults`: profile, exposure compensation, auto, lens method, preset; `newPhotoDefaults` builds them from Preferences for App.tsx and the command line). `filterValuesForPhoto` strips tone-mapper-only controls and AgX profiles when the target is a display-referred (LDR) photo and falls back from embedded lens data to Lensfun when there is none; `newPhotoPresetValues`, `newPhotoLensMethod`, `preparePastePhoto` apply them to a `Session`. `withModuleChoices` gives a preset's values the module they were written for: presets carry no `mod_*` choices, so when the values move the own controls of exactly one of a tool's modules (local contrast's `clarity`, contrast & texture's `detail_clarity_*`), the photo's tool switches to it; applyPreset, the new-photo preset, `preparePastePhoto` and `applyClip` call it, and `verify/preset-modules.test.mjs` covers it. Used by batchPaste.ts and App.tsx. |
| [renderDimensions.ts](../../src/renderDimensions.ts) | `renderDimensions(width, height, max)` and `normalizeRenderArgs`: the `render` command takes positive integer pixels, so non-finite sizes become 1 and the rest are rounded and clamped to 1..max. Used by sharedFrames.ts and App.tsx. |
| [uiUpdates.ts](../../src/uiUpdates.ts) | Keeps high-rate input separate from immediate control feedback. `FrameUpdates<T>` queues functional updates (`enqueue`) and publishes them once per animation frame; `Snapshot<T>` is a small external store (`get`, `subscribe`, `set`, ignoring an equal value) read with `useSyncExternalStore`. Used by App.tsx for histograms and progress, and by HistogramView.tsx, ActivityBar.tsx and PanelView.tsx. |

### Control mapping (pure math, no Tauri)

| File | Responsibility |
|---|---|
| [manifest.ts](../../src/manifest.ts) | The panels and controls (`panels`, `Control`), and the `ModuleMap`s that translate control values to darktable params and back (`modules`, per-mask `localMaps`). `boundFields` lists every field the app reads. `"op#name"` is a named module instance. |
| [wb.ts](../../src/wb.ts) | Temp/Tint and color calibration's illuminant. `previewWB` shares the Basic/Negative pick calculation with the live readout; `previewTemperature` converts Negative's D50-relative preview back to Kelvin. Later render refinement can still move the result, so the pointer value is approximate. `App.tsx` moves the follower with a compositor transform on its own layer, using physical pointer coordinates in every writing direction and avoiding layout-repaint trails over the photo canvases. |
| [tonecurve.ts](../../src/tonecurve.ts) | Parametric and point curves and tonecurve nodes. |
| [transform.ts](../../src/transform.ts), [colorgrading.ts](../../src/colorgrading.ts) | Rotate/ashift and auto-crop; color balance hues (`verify/color-math.test.mjs` covers `colorgrading.ts`, `colorharmonizer.ts`, `bwauto.ts`, `maskSliders.ts`, `liquify.ts`, and `probe.ts`). |
| [colorequal.ts](../../src/colorequal.ts) | HSL and the B&W Mix at the hues their bands are named for: the mix of the color equalizer's eight nodes each slider sets (`toNodes`) and back (`fromNodes`), fitted to darktable's own curve through them. |
| [lookPadModel.ts](../../src/lookPadModel.ts) | Basic's Look pad, pure: `lookAdds(x, y)` (the one table, `LOOK_TABLE`, eased by `ease`) gives what the pad adds to each Basic control in that control's units; `lookYFromExposure` and `lookXFromClarity` invert the two anchors; `lookLayer` is the share a slider draws; `mapOrder` orders the live map's renders and `blendAt` picks the frames a drag mixes. Its `#look` maps are in manifest.ts. See [Look pad and Colors](#look-pad-and-colors). |
| [palette.ts](../../src/palette.ts) | Basic's Colors squares, pure: `extractPalette` (up to three main colors from a frame by hue window), `pickSwatch`, and `squareWrite` / `squareRead`, a square as the HSL panel's Luminance and Saturation of its two nearest bands (`hueBandWeights` in probe.ts). |
| [GuideOverlay.tsx](../../src/GuideOverlay.tsx) | The Transform grid and Guided Upright's guides on the photo. |
| [engineTurn.ts](../../src/engineTurn.ts) | `EngineTurns`: the queue for the engine's one open photo, whose requests name no photo. App.tsx asks through `engineTurn` (opens, Copy Settings, taking a snapshot, compressing the history, leaving a photo for a move, rename or deletion, an engine restart's reopening) and `batchTurn` (paste, reset, turn, roll calibration, Discard History, restoring a snapshot, and undoing any of them), which also blocks the page until its turn ends. What a turn acts on is read inside it, as an open asked for before may have changed it. A turn must not wait for another: inside one, `openFileNow`, `closePhotoNow` and `reopenAfterBatch` are called directly. |
| [pendingAutoMix.ts](../../src/pendingAutoMix.ts) | The B&W Mix's Auto between the click and the color frame it reads. It holds the Session it was asked for: a photo being left, closed or put aside for a batch drops it and gets its conversion back, so the next photo's first frame is never read for it. |
| [autoTone.ts](../../src/autoTone.ts), [bwauto.ts](../../src/bwauto.ts) | Basic's Auto and the B&W Mix's Auto, from the rendered frame. Auto's five tone sliders are all judged from one frame with them at 0, so they compound: Contrast adds at half the gain it removes with (`CONTRAST_ADD_GAIN`), because Whites and Blacks stretch a flat photo's spread about as much again. `benchmarking/autoexp.py` runs Auto over the corpus headless. |
| [panelValues.ts](../../src/panelValues.ts) | Which values a panel's eye (peek) shows at defaults: `peekIds(panel)` lists the panel's controls less the module choices (`MODULE_CHOICES`, `neg_on`, `sf_on` and similar, which pick a module rather than edit one), plus the hidden panels a panel edits through its own tools (point curve, vignette center, Upright). `panelControlIds(panel)` is the set of values a panel follows. `panelValues(panel, values, previous)` picks out only the values a panel reads (its controls, mode switches, routed negative controls, peek ids and graph point-curve coordinates) and returns `previous` itself when nothing changed, so the panel's memo holds. Used by PanelView.tsx. |

### Panels and controls

| File | Responsibility |
|---|---|
| [ColorWheel.tsx](../../src/ColorWheel.tsx), [PointCurve.tsx](../../src/PointCurve.tsx) | Color grading wheels; the point curve editor. |
| [LookPad.tsx](../../src/LookPad.tsx) | The Look pad: pointer, keyboard and double-click, the edge labels, and the live map (`useLookMap`: its own two `PreviewCache`s, keyed by `lookMapKey`: the photo, crop and transform, Treatment, profile, look and strength, masks, spots, instances and Custom HSL, but no slider, so moving one never renders the map again). Look and Mood share this implementation. During a live drag, the viewer runs the pad’s paint callback synchronously on the overlay canvas while the bitmaps are held. Only a four-way blend needs a scratch row. A drag belongs to the session it began on: another session, or that one closing, drops it (`cancel`) with no edit, and the viewer hides the blend at once (`onShow(null, true)`). The nine positions share a single set of bitmaps when the requested sizes match. Otherwise only small frame arrivals redraw the pad, and the large frames become available for dragging once the set is complete. `surface` holds small frames, as large as the pad needs (`surfaceSize`), for the nine parts it draws; they are asked for 250 ms after a key change, around the dot first (`mapOrderFrom`). `cache` holds frames at the size the photo is shown, for a drag's blend; it waits until `surface` has nothing pending, and starts 600 ms after the change with a GPU, 4 s on the CPU. A zoom or window change renders only the second set again. A slider moved while a set renders leaves frames of two edits side by side; once all are in and editing pauses, those not of the edit now render again (`mixedFrames`, `PreviewCache.expire`). Until the first surface of a photo is in, a base render in flight gives way: the surface's idle check stops it while renders wait (`Session.idleButBase`, `stopBase`), and `resumeBase` (App's) asks for it again when that cache drains (`PreviewCache`'s `onDrained`: the renders done or dropped by a key change or a folded section) or the pad unmounts. The drag's frames never stop a base render. A drag blends the large frames over the photo only while all nine were rendered with the current `editKey` (every panel's values but the pad's own position, asked for when needed through PanelView's `allValues`, which reads the session's values, as the page's follow a frame later); otherwise each move goes to the engine. PanelWidget renders it for `look_x`; `look_y` has no row. |
| [moodModel.ts](../../src/moodModel.ts) | Color Grading's Mood, pure: its value ids (`MOOD_IDS`, append only), the measure of a photo (`measure`), the formula (`padStrength`, `deepCurve`, `airCurve`, `toneCurve`, `nodeStrengths`), the params of its instances, the record in `rgbcurve#mood` (`rgbcurveParams`, `readRecord`), the subject's light (`subjectEv`, `surroundEv`), Color harmony (`harmonyOf`, `harmonySat`, `harmonyPull`, `harmonyParams`, `suggestHarmony`). See [Mood](#mood-color-grading). |
| [moodMeasure.ts](../../src/moodMeasure.ts) | Mood's measurements of a photo through `Session.preview` with Mood neutral (`measureMood`), the values they become (`measuredValues`), a hue at a point (`hueAt`) and a paste's remapping of the balls (`pasteMoodValues`). |
| [MoodPanel.tsx](../../src/MoodPanel.tsx) | The Mood tab: the pad (`LookPad` with `moodAxes`), Start over, the balls (`BallButton`: drag, tap to keep, double-click, keys), Black and White, Color harmony (`HarmonySection`, `HarmonyWheel`: rule, wheel handles, eyedropper, Balance, Amount), and the subject's buttons, Light on subject and Subject keeps its own color. Measures when shown; writes the measurements with the first gesture. |
| [moodSubject.tsx](../../src/moodSubject.tsx) | `useMoodSubject`: the photo clicks the Mood tab arms (pick, add, keep a color, the harmony's primary color), the candidates for Smaller and Bigger, Clear; `MoodOutline`, the subject's outline for a second after a pick. App.tsx renders its `ObjectBox` and outline. |
| [ColorSquares.tsx](../../src/ColorSquares.tsx) | Basic > Look's Colors, under the pad: the squares (kept per photo in memory only), their drag and keyboard, and **+**, a point pick through `Session.onModuleAreaPick` sampled from the histogram's small frame. |
| [CropTool.tsx](../../src/CropTool.tsx) ([cropGuides.ts](../../src/cropGuides.ts), [cropRotate.ts](../../src/cropRotate.ts)), [App.tsx](../../src/App.tsx), [VignetteOverlay.tsx](../../src/VignetteOverlay.tsx) ([vignette.ts](../../src/vignette.ts)), [GraduatedNdOverlay.tsx](../../src/GraduatedNdOverlay.tsx), [LiquifyOverlay.tsx](../../src/LiquifyOverlay.tsx) ([liquify.ts](../../src/liquify.ts)) | Crop overlay and aspects; Crop panel, Transform controls and live straighten angle; vignette guides (Simple mode and expanded Advanced `vignette` cards); graduated density on-photo placement overlay; interactive Liquify path/warp overlay and UI store. |
| [hsl.ts](../../src/hsl.ts) | Pure HSL/sRGB conversions (`hslToRgb`, `rgbToHsl`, matching darktable `common/colorspaces.h`) and CSS gradient tracks for **Split-toning** and **Colorize** swatches and sliders. |
| [MetadataPanel.tsx](../../src/MetadataPanel.tsx), [metaBatch.ts](../../src/metaBatch.ts) (pure: shared or mixed values of several photos, `verify/meta-batch.test.mjs`), [Keywording.tsx](../../src/Keywording.tsx) | The left panel's metadata and keywords cards. The Lens field commits through `meta_set` and stores a per-version override in `Xmp.immage.lensOverride` in the usual sidecar. The engine keeps the detected `exif.lens` separate for Lens Corrections. The common JPEG export path updates `Exif.Photo.LensModel` after encoding via `strip_metadata`, choosing the override, usable source EXIF, or usable detected name in that order. The same pass preserves usable `Exif.Photo.SubjectDistance` or fills it from the imported `exif_focus_distance` in meters. The Camera and lens option controls inclusion of both tags. |
| [KeywordSuggestions.tsx](../../src/KeywordSuggestions.tsx), [keywordRanking.ts](../../src/keywordRanking.ts) (pure, `verify/keyword-ranking.test.mjs`; the chips, `verify/keyword-suggestions.test.mjs`) | Keywording's Suggested chips. See [Keyword suggestions](#keyword-suggestions). |
| [keywordScores.ts](../../src/keywordScores.ts) | `readScores`: word scores read 20 photos at a time, the photos on screen first, stopping once stale. |
| [keywordWords.ts](../../src/keywordWords.ts), [keywordWords.json](../../src/keywordWords.json), [keywordLanguage.ts](../../src/keywordLanguage.ts) | The picture words in the other interface languages, `translateScores`, and the language chosen for them in Preferences (`immage.keywordLanguage`). |
| [CullKeywordsDialog.tsx](../../src/CullKeywordsDialog.tsx), [cullKeywords.ts](../../src/cullKeywords.ts) (pure, `verify/cull-keywords.test.mjs`) | Auto Cull's Keyword keepers: rows, ticked words, what Apply writes and Undo takes back. See [Keyword suggestions](#keyword-suggestions). |
| [BatchMetadataDialog.tsx](../../src/BatchMetadataDialog.tsx) | The confirmation before applying or clearing a text or lens field across several selected photos (`BatchMetadataDialog`, a `<dialog>` with Cancel focused), with a "don't ask again" box passed to `onConfirm` as `skipConfirmation` (`immage.skipBatchMetadataConfirmation`). Mounted by MetadataPanel.tsx from `pendingBatch`. |
| [advancedEdits.ts](../../src/advancedEdits.ts) | Simple mode's "N advanced edits" badge and Copy Settings' Advanced modules, pure. `advancedEdits` counts the engine's `instances` that are on and changed from defaults but that no Simple slider shows (`simpleShows`: a second instance, or a module Simple has no map for), per Adjustments group. `copyModules` lists the dialog's rows, with the reason for one that cannot be copied. `advancedCopies`, `AdvancedCopy` and `pasteTarget` choose which modules Copy Settings offers and which instance of the destination each pastes into. Used by `PanelWidget`, CopySettings.tsx and `Session.copyAdvanced` / `pasteAdvanced`. |
| [advancedJump.ts](../../src/advancedJump.ts) | Command+click (macOS) or Ctrl+click (Windows/Linux) jump from Simple sliders in Adjustments (`PanelView`) and Masks (`MasksPanel`) to Advanced module cards (`AdvancedGroup` / `AdvancedMaskCards`), resolving the target group and operation instance when present. |
| [advancedSearch.ts](../../src/advancedSearch.ts) | Advanced mode's module search, pure: `searchModules(layouts, groups, query)` returns `SearchHit`s, matching a module's title or the label of one of its settings (`SEARCH_MIN` characters, at most `SEARCH_LIMIT` hits). Called by AdvancedPanel.tsx; the layout table and group order arrive as arguments. |
| [agxProfiles.ts](../../src/agxProfiles.ts) | The Profile menu's My Presets group, kept in `agx-profiles.json`: AgX presets loaded from darktable or a file, and entries that follow the AgX presets saved in Immage's own darktable presets (Advanced mode's AgX card menu), marked by their `preset` name. `loadAgxProfiles` (at boot), `findAgxPresets` (from darktable's data, or a file when `pick`), `addAgxProfiles`, `deleteAgxProfiles` (loaded entries only, with a replacement value when one was the new-photos default), `syncOwnAgxPresets` (the `agx_own_presets` command: a new preset gets the next value, a changed one keeps its value with the new params, a removed one is marked `deleted`; resets the new-photos default to AgX Default when its preset went away and returns its label), `userProfiles`, `importedProfiles`, the `useAgxProfiles` hook and the `LOAD_AGX_PRESET_EVENT` / `DELETE_AGX_PRESET_EVENT` window events that Controls.tsx and AgxPresetDialog.tsx use. Changes to the list run one at a time (`serial`). Values are never reused, since the new-photos default stores one; photos are matched to a profile by their AgX params (manifest.ts, the `agx` map's `read`). It feeds `setUserProfiles` in manifest.ts. Each change bumps the hook's revision, and App.tsx then calls `Session.rereadAgxProfile`, so the open photo is matched against the new list (a preset saved on the AgX card names the photo's profile at once). AdvancedPanel.tsx lists the loaded entries (`importedProfiles`) in the AgX card's preset menu, after the module's own presets. |
| [AgxPresetDialog.tsx](../../src/AgxPresetDialog.tsx) | Profile > Load AgX Preset and its delete counterpart. `AgxPresetLoader` (mounted once by App.tsx) listens for `LOAD_AGX_PRESET_EVENT` and `DELETE_AGX_PRESET_EVENT` and opens a dialog listing AgX presets from darktable's own presets or from a `.dtpreset` / `.dtstyle` file (via the `agxProfiles` store, `useAgxProfiles`); picking one calls `onPick` with the new Profile value so the Profile menu keeps it. It also runs `syncOwnAgxPresets` once a photo is open (until one succeeds) and on each `immage:module-presets-changed` event, and reports a reset new-photos default through `onStatus`. |
| [alignment.ts](../../src/alignment.ts) | The 3x3 alignment grid of the Composite and Watermark cards: both modules keep one `alignment` int, 0 to 8 (rows top, middle, bottom; index modulo 3 is left, center, right). `alignmentCell`, `alignmentIndex`, `alignmentName`. Used by ModuleAlign.tsx. |
| [bands.ts](../../src/bands.ts) | The wavelet curve editor's rules, ported from `denoiseprofile.c` and `rawdenoise.c`: one curve per channel over the module's bands (`x` fixed at k / (bands - 1), `y` the noise force). `bandCurve`, `pull` and `pullRange` (a drag within `startRadius` / `wheelRadius`), `grabOffset`, `RES`. Drawn by ModuleBands.tsx. |
| [colorchecker.ts](../../src/colorchecker.ts) | The color checker patch editor's rules, ported from `colorchecker.c`: a patch has a source color (what it matches in the photo) and a target color, as `source_L[k]`, `source_a[k]`, `source_b[k]` and `target_*[k]`, up to `MAX_PATCHES`. `gridOf`, `patchAt`, `labToSrgb`, `sliderValues`, `editChannel`, `editSaturation`, `resetPatch`, `deletePatch`, `nearestPatch` (`color_picker_apply`), `pickIntoPatch` (shift-click in `checker_button_press`), `patchPaths`. Drawn by ModulePatches.tsx. |
| [colorzones.ts](../../src/colorzones.ts) | Color zones' curves from `colorzones.c`: three pages (`CZ_PAGES`: Lightness, Chroma, Hue) over the "select by" axis; default nodes (`czDefaultPoints`), the curve as a function (`czCurveFn`, `czSampleV2`, periodic for hue), node limits (`CZ_MAX_NODES`, `CZ_MIN_X`, `czMinNodes`) and the band colors under the graph (`czBandColors`, `czBandGradient`). Used by ColorZonesCurve.tsx and manifest.ts. |
| [ColorZonesCurve.tsx](../../src/ColorZonesCurve.tsx) | darktable's color zones curves (`ColorZonesCurve`): a page each for lightness, chroma and hue over the "select by" axis, with a color band under the graph and the interpolation of the shown page. Drawn by ModuleGraph.tsx for the `graph` layout of an Advanced card; named in advancedLayout.ts. |
| [fieldText.ts](../../src/fieldText.ts) | `fieldText(text)`: translates a built-in module field's name at presentation only. The English names stay the keys for module matching, saved layouts and user-named instances. Prefers darktable's own wording from the pinned catalogs (`fields.text.*`, synced by `scripts/sync_darktable_locales.py`, which leaves out context-ambiguous entries). Used by AdvancedPanel.tsx, HistoryPanel.tsx, CopySettings.tsx and the Module* cards. |
| [graphMaps.ts](../../src/graphMaps.ts) | `GRAPHS`: the manifest `ModuleMap`s behind an Advanced card's graph (`ModuleLayout.graph`: equalizer, satcurve, colorzones) and `graphFields`. Kept apart from ModuleGraph.tsx so Node tests import them without JSX. Used by AdvancedPanel.tsx, ModuleCard.tsx and ModuleGraph.tsx. |
| [hiddenModules.ts](../../src/hiddenModules.ts) | Advanced mode's hidden and pinned modules and its named layout presets (Preferences > Modules > Advanced modules), kept in the settings store. Keys are `group:op` (`hiddenKey`), so a module in two groups hides or pins in each on its own. `loadHiddenModules` / `storeHiddenModules`, `loadPinnedModules` / `storePinnedModules`, `togglePinnedModule`, `visibleLayouts`, `BUILTIN_PRESET_ALL` / `BUILTIN_PRESET_ESSENTIALS`, `AdvancedModulePreset`. `getModuleVisibilityRevision` and `subscribeModuleVisibility` let AdvancedPanel.tsx read the sets live. A photo that uses a hidden module still shows its card. |
| [levels.ts](../../src/levels.ts) | The levels widget's handle rules, ported from `rgblevels.c`: black, gray and white points of one channel as `Levels`. `moveHandle` (moving black or white carries gray at the share it had when the drag began; points keep 0.05 apart), `nearestHandle`, `grayShare`, `wheelPosition`. Drawn by ModuleLevels.tsx. |
| [lutFolder.ts](../../src/lutFolder.ts) | The 3D LUT folder preference (`immage.lutFolder`; `loadLutFolder`, `storeLutFolder`, `onLutFolder`): the folder the Advanced LUT 3D card takes files from, darktable's `def_path`. A LUT is stored in the photo as a path relative to it and a file outside it is refused. Empty means the home folder. settings.rs (`LUT_FOLDER`) reads the same key to start the engine with it. Used by ModuleFile.tsx and ModulePrefs.tsx. The engine starts with it as `--lut-folder`, not a `--conf`, which would win over every later change. A change makes the open photo's pipes read the file again when it names one (`files_set_lut_folder`), and the folder goes into its frame hash (`files_frame_hash`); the reply's `changed` has App.tsx draw it again. |
| [sliderDrag.ts](../../src/sliderDrag.ts) | The fine-drag rule shared by Shift-drag and right-click slow drag on sliders: `FINE_DRAG_SCALE` (0.1) and `slowDragPosition`, a position from a pointer delta along a track, snapped to `step` and clamped to `SliderBounds`. Used by Controls.tsx. |
| [colormapping.ts](../../src/colormapping.ts) | Color mapping's cluster previews, ported from `cluster_preview_draw`: `clusterSwatches` makes each cluster's 3 x 3 swatches at Lab L 53.39 from `source_mean` / `source_var` (and `target_*`); `clusterPaths`, `clearsOnClusters` (changing the cluster count clears the acquired `cm_source` / `cm_target`, held by the engine's `cmapping.c`). Drawn by ModuleClusters.tsx. |

### Masks, heal and zones

| File | Responsibility |
|---|---|
| [masks.ts](../../src/masks.ts) | `Mask` and `Shape` (ellipse, gradient, brush, luminance/color/parametric ranges, AI object or depth, and `pixel`/`raster`: darktable's own pixel-form and raster members, carried by form id and never drawn, edited or copied to other photos), in shown-image units 0-1; overlay and thumbnail pixels. The overlay's opacity (Preferences, `OverlayColor.opacity`, default `OVERLAY_OPACITY`) rides as the optional fourth entry of the `Rgb` that `maskOverlayRgb` returns, so the overlays' existing color dependencies redraw on a change; `tint` scales alpha by it. The overlay keeps each shape's coverage per grid (`cover`), and a brush stroke being painted is stamped around its newest segment only (`brushCover`). |
| [maskName.ts](../../src/maskName.ts) | `fitMaskName` cuts a mask's name to `MASK_NAME_BYTES`, the most `engine/masks.c` takes for a new name (`_MASK_NAME_BYTES`): darktable keeps 127 bytes of a form's name, and those made from a mask's add up to 36. [mask-names.test.mjs](../../../verify/mask-names.test.mjs) checks both on the engine. |
| [localMerge.ts](../../src/localMerge.ts) | `planMerge`: which masks share instances of a `merge` module (color balance rgb, color equalizer for HSL, diffuse for Texture, denoise, chromatic aberrations for Defringe), grouped by direction or by slider and sign, whichever needs fewer; each shared instance's strength and each mask's opacity in its combined mask. Masks share only with masks of the same ranges and refinements, which the shared instance carries; an inverted mask with ranges, ranges alone and refine Contrast keep their own instances (`canMerge`). |
| [MaskOverlay.tsx](../../src/MaskOverlay.tsx), [MasksPanel.tsx](../../src/MasksPanel.tsx), [ParametricEditor.tsx](../../src/ParametricEditor.tsx) | Drawing shapes on the photo; the Masks panel; darktable's parametric (blendif) editor. |
| [FaceMaskCard.tsx](../../src/FaceMaskCard.tsx) | The Masks panel's Face card: parts (`FACE_PARTS`), then all or picked faces, then the button that makes the mask. Open exactly while `App.tsx`'s `maskTool` is `face`, so whatever puts a tool down closes it. `App.tsx` finds the faces with `ai_faces` when it opens, `MaskOverlay` outlines them (`faces`), and `createFaceMask` sends the picked boxes' centers to `ai_face` as `points`. |
| [spots.ts](../../src/spots.ts), [SpotOverlay.tsx](../../src/SpotOverlay.tsx), [HealPanel.tsx](../../src/HealPanel.tsx) | Heal/Clone spots, sent to darktable's retouch module. The panel folds in two, Spots and Generative remove, remembered through `layoutPrefs.ts`'s `toggleClosedSection` (`heal/spots`, `heal/generative`); the removal brush is the spots' brush, so its Size and Feather show in both. The eyedroppers (`spotPick`) draw White Balance's pipette pointer without a readout, and end after one pick, a right-click, a press off the photo or Esc; a button marked `data-spot-picker` is left to toggle itself. Generative removal's selection is separate from the spots: `App.tsx` keeps `removeShapes` (brush strokes, erasing strokes and AI object outlines, in the order made) as temporary state, drawn and painted through a `MaskOverlay` with its brush. It is the last of `removeSteps`, every selection so far, which Undo steps back through while a removal tool is in hand. A click on a selected object takes it out (`withoutObjectAt`) before any detection runs, and the selection is locked while its preview shows. `removalObjects` counts the objects for the panel's one action button, which goes from Remove to Save enhanced copy and is disabled for half a second after that change, so that a second click does not save; `enhancedCopy` names the file it will write from the folder's listing. It must never become a retouch edit, because preview and Apply fill the source pixels and then render the complete edit over them: a Heal or Clone spot in the same place hides the fill. `spotsOverRemoval` finds existing spots that would, and the panel offers to delete them. `removalRaster` rasterizes the selection in shown-image coordinates only when **Remove** is chosen, and returns null when nothing is left of it; `App.tsx` owns the request, preview and retained-mask state, and `export_cmds.rs` / `engine/lama_remove.c` accept the optional gray mask. Apply sends the exact retained preview mask, not a recomputed selection. **In place** (`removesInPlace` in `denoiseMode.ts`: a RAW or JPEG, with the app-wide mode on or removals already there, `Session.hasRemovals`) has no preview: `runInPlaceRemoval` runs `remove_inplace` under `runMerge`, and `Session.removalEdit` reads the `airemove` instance's state (priority 0), runs the job outside `direct()` so no edit waits for it, then restores the replied state with `module_state`, unless the photo was left or its parameters changed. The History step records the state before it, so undo, redo and Reset go through the usual module states. `Session.onRemoval` reads the list again (`inPlaceRemovals`, `removal_masks` on a thumbnail thread) and has `aidenoiseQueue.renew` prepare the denoise plane anew. The instance is one photo's: `REMOVAL_OP` (manifest.ts) is left out of Copy Settings (`advancedEdits.ts`), Advanced has no card for it and the assistant's module tools refuse it. `lamaPreviewEdge` scales the preview request to the viewer's device-pixel scale (768-pixel minimum, 2048-pixel cap, never above the photo's long edge); Apply remains full-resolution. AI objects are expanded by `lamaObjectExpansion`'s validated 0.5% long-edge radius with `dilateGrayMask`'s separable max-filter so edge leftovers are not rebuilt; strokes are not, and erasing applies after the expansion. |
| [lama_remove.c](../../../engine/lama_remove.c), [ort_lama.c](../../../engine/ort_lama.c), [export_cmds.rs](../../src-tauri/src/export_cmds.rs) | Experimental generative removal: the page sends normalized rectangles or a row-major gray mask through the typed `lama_remove` command. Rust guards the source folder, then `export_hold` flushes the open edit and snapshots its `imgid`. Only the single tagged export thread may render, run LaMa and access its model pointers; untagged requests are rejected. The session context is cached, with discovery/load only while the context is NULL; the wrapper API and environment remain process-lifetime. The fixed-shape CPU wrapper disables memory-pattern and CPU-arena retention before session creation and uses caller-owned buffers. A detached watcher records idle time through atomics and queues an uncounted static sentinel under the rank-8 pool lock; `export_run` handles it before parser dereference, without a reply or `export_jobs` change, and releases the context after 30 seconds idle on that same owner. `export_wait` drains before defensive cleanup. Diagnostics-only stderr markers record the sentinel push and float eviction for validation; they are not protocol replies. No lock covers model-file I/O. After the render releases its reader, the export owner evicts the ephemeral snapshot's FULL and F float mips before removing the snapshot, then trims ordinary job buffers. Preview returns base64 RGB for a temporary canvas and creates no retouch edit or sidecar. Apply uses the same native-baseline patch path at full resolution, then publishes a new DNG for Bayer RAW or JPEG for JPEG beside the untouched source. JPEG writes pixels first, merges EXIF through `dt_exif_write_blob`, then embeds the source ICC, avoiding an unreadable raw-TIFF APP1 marker. It imports the derivative and copies the hold-time history, masks, metadata and history-related preset flags exactly once; snapshot/current hashes report edits made during the job. Completed reply paths release the hold; a failed release or dropped command future can leave it until engine restart. |
| [lama_baseline.c](../../../engine/lama_baseline.c), [lama_baseline.h](../../../engine/lama_baseline.h) | The shared preview/Apply native slice. It reads the source's native Bayer or X-Trans uint16 or JPEG grid (colors by `lama_baseline_cfa_t`: the Bayer word, or the 6x6 X-Trans pattern from the sensor's top left), reprojects the shown mask through crop/rotation/orientation landmarks, converts working camera RGB and ICC input through a documented color-managed proxy, and composites only the mask into a native copy. Small RAW removals use one native-anchored square object crop with bilinear edge-replicated photo sampling, nearest mask resizing, and a crop-local mean exposure computed from unmasked surround samples and used for both proxy directions with shared per-axis scale ratios; larger RAW masks and all JPEG masks are filled in 512 px tiles with feathering; RAW tiles compute the same local exposure independently from each tile's unmasked, valid working-RGB surround, used symmetrically before camera-space accumulation. This adds one allocation-free full-tile sampling pass before each intersecting tile's inference; model calls, buffers and cancellation points are unchanged. The tiles' working size follows from the mask alone (`lama_baseline_fill_edge`), so a preview and the file saved from it get the same fill (only a thin mask over more than 8 tiles is previewed at the preview's own size, to keep it quick): a mask whose largest inscribed square is over 128 px (`LB_HOLE_MAX`) is filled on a grid reduced until it is not, at most half size, because a tile that is all hole gives the model nothing to follow and comes back gray. On that grid a mask that fits one tile with 96 px around it gets one tile centered on it instead of the fixed grid's average of overlapping fills. The crop decision is scale-independent and capped at 1024 native pixels. Rolling accumulation is capped at 128 MiB; unsupported sensors and non-JPEG LDR formats fail clearly before publication. RAW working pixels capture the committed rawprepare parameter prefix rather than module defaults. Large JPEG previews use native-orientation reduced DCT decoding and patch deltas only when the full float input would exceed 64 MiB; smaller images retain the full-resolution path. Reduction is capped at 1/2 because larger block-phase reductions failed the geometry gates. The 64 MiB value is the trigger for avoiding full-frame float input, not a cap on the reduced buffer; actual preview RSS/HWM is measured. `verify/lama-baseline.c` covers 55 color/clamp/ICC, mask, crop-bounds, geometry, tiling, finishing and preview/Apply checks; `verify/lama-fill-match.py` compares a preview's fill with the full-size one on the real model. |
| [removal_finish.c](../../../engine/removal_finish.c), [removal_finish.h](../../../engine/removal_finish.h) | What happens to the model's fill before `lama_baseline.c` writes it. Pure functions over the caller's buffers; `lama_baseline_finish` turns them on for a real removal, and they are off for the identity probe, which measures the color round trip. `removal_finish_tile` runs on each 512 px tile after inference, in the model's sRGB domain: the model's error in level around the hole is carried across it by solving Laplace's equation, stray color is averaged over pixels of the same brightness, and a hole whose ring (3 to 12 px out) is smooth but for noise is replaced by the smooth surface through its surroundings. `removal_texture` replaces the bilinear enlargement wherever the fill was made on its own grid: a mask filled at a reduced size and the RAW single crop. The native-size tile grid keeps its rolling buffer and gets only the tile step. It works in blocks of 384 grid px with 128 px of photo around them (one block's buffers at a time, at most 640 x 640 grid px), and matches each place in the hole to a place outside every hole with PatchMatch, on blurred tone and on how busy the place should be; that comes from the hole's surroundings, not from the fill, which is softer. The match lends the native detail the grid cannot hold and as much of the grid's finest band as the fill lacks, never more than three times the fill's own plus what the calmest tenth of the surroundings has, so rock beside haze does not speckle it. RAW detail is compared gamma-coded and unclipped, then added in camera RGB; shifts are multiples of the mosaic's period (2 for Bayer, 3 for X-Trans, whose greens repeat after 3), so a copied sample was measured at a site of its own color. The random tries use a fixed seed: a preview, its saved file and a replay from the recipe get the same fill. On a reduced grid the model's input is the photo averaged over each grid pixel, without what is removed; point samples showed it noise that it then enlarged. Stop is checked between blocks. `verify/lama-baseline.c` has its checks. |
| [lama-apply-engine.py](../../../verify/lama-apply-engine.py), [lama-apply-foundation.py](../../../verify/lama-apply-foundation.py), [lama-apply-geometry.py](../../../verify/lama-apply-geometry.py), [lama-apply-raw-geometry.py](../../../verify/lama-apply-raw-geometry.py), [lama-apply-dtdata.py](../../../verify/lama-apply-dtdata.py) | Apply verification: real RAW/JPEG publication and hold-time inheritance, native four-channel CFA preservation, EXIF/ICC readback, external darktable rendering, stale names and unsupported formats, warmed 20/50 MP RSS/HWM/smaps measurements, EXIF/flip/crop/rotation landmarks with preview/Apply sRGB comparisons, transformed-RAW identity/no-op/masked checks, and editable raster-mask inheritance with corrupt/merge failure injection. |
| [files.c](../../../engine/files.c), [library.c](../../../engine/library.c), [strip.cc](../../../engine/strip.cc) | Apply's file and library ownership. Hashed hidden reservations and temp names prevent collisions; exact old-file sweeps and atomic no-replace publication leave the source untouched. Generated import rejects stale name rows, then checked inheritance compares history, mask and raster rows in both directions before writing the sidecar. History-related preset flags travel so reopening does not apply defaults twice. Native CFA metadata restores source camera IDs for maker-note lens detection without changing rendered-positive DNG behavior. Post-publication failures keep and name the created file. |
| [enhance.c](../../../engine/enhance.c), [export_cmds.rs](../../src-tauri/src/export_cmds.rs), [enhance-apply.py](../../../verify/enhance-apply.py) | The shared DNG `<name>-enhanced.dng` (`_1` on only when an unrelated file has the name), one per Bayer or X-Trans RAW, behind the typed `enhance_apply` and `enhance_recipe` commands. App.tsx calls them from Detail and Heal and reloads an updated open DNG through a session-guarded open; the Denoise dialog uses the saved strength, and Heal shows a thumbnail of each stored removal mask on hover or focus. `enhance_apply` takes one change: add (a denoise amount, one removal, or both), undo one removal by its recipe id, or turn denoise off. The command asks `enhance_check` whether the RAW has its DNG (a recipe whose base matches the RAW's size and SHA-256), whether the change can be made and whether it will run the denoise model, takes removal's `.reserve` name for the target (a taken one is refused, not passed over), and holds the live edit. `export_hold` with `denoise` claims the denoise model (`_dn_busy` in ai.c) on the main loop before anything else; the claim is dropped by the job, by its `export_release` if it never ran, and at shutdown, each only for the job that holds it. A job that would run the model without holding it, because the recipe changed since the check, fails with `enhance_recipe_changed`. `enhance_apply` runs on the export thread: base sensor data, then denoise, then the removal (`lama_remove_fill`), with Stop checked between tiles and steps and last before publishing. A removal's mask in the recipe is the reprojected, feathered alpha on the native sensor grid. A new DNG is written by darktable's CFA writer, with no embedded preview, the RAW's EXIF, camera names and edit (`library_inherit_generative_remove`), and published without replacing anything. An update copies the DNG and writes only the changed encoded tiles into the copy, so tags no writer carries over (lens opcodes) stay, carries the file's mode bits, and replaces the DNG only while it still has the stamp read at the job's start; its own history, masks, rating and sidecar are not touched. An added removal is patched onto the DNG's own sensor data. An undo or a new or removed denoise amount rebuilds from the base: the file beside the DNG with the recorded name, or, after both were renamed, the DNG's own name with or without its `-enhanced` suffix, accepted only with the recorded size and SHA-256 (`enhance_base_missing`, `enhance_base_changed`). The base is denoised if the recipe says so and the removals are replayed in their order with their stored native masks, so the DNG's crop, rotation and lens settings play no part. After a changed amount every removal is inferred again. After an undo, those joined to the undone one through overlapping masks are, whether made before or after it (an earlier one's samples where they meet were written over), and every other one's samples are copied from the DNG. An undo or denoise-off that would leave no step is refused (`enhance_last_step`); the page offers the existing Trash confirmation for a local file. Rust's `trash_files` checks that a file confirmed this way is a non-virtual enhanced DNG with one step and uses local Trash only. The denoise and removal XMP marks then follow the recipe and the base. `enhance_recipe` reads a DNG's recipe for the page (amount, each removal's id, box and mask, and whether a base of the right name and size is there) from the file alone, on a thumbnail thread, so it does not wait behind exports. Both read the recipe and tiles back before the rename, then `library_refresh_changed` makes every version of the file drop its cached pictures; the page's caches key on size and modification time. Older `_raw-denoise` and `-removed` files can be a new DNG's base and are not changed, and `strip.cc` leaves the recipe out of everything derived from a shared DNG. |
| [recipe.cc](../../../engine/recipe.cc), [recipe.h](../../../engine/recipe.h), [enhance-recipe.py](../../../verify/enhance-recipe.py), [enhance-recipe.cc](../../../verify/enhance-recipe.cc) | The shared AI denoise and generative removal DNG's recipe and publication primitive. The recipe (base file, denoise, removals with their masks) is versioned JSON of at most 1 MiB in private TIFF tag 0xfa17 of the DNG's first IFD, behind the magic `immage.enhance`; `recipe_read` reports none, malformed, too large, newer and I/O errors apart, and `recipe_write` never rewrites a recipe it cannot read. It is not XMP: darktable copies a source's XMP into exports, and over a JPEG segment's 64 KB `dt_exif_xmp_attach_export` drops all the export's XMP and leaves GPS in though location was left out. darktable copies a small private tag into an export's EXIF, so `strip.cc` removes it from every export whatever the metadata settings are. `files_publish_replace` (files.c) flushes a temp file and renames it over the DNG only while size, modification time and inode still match `files_stamp`, with no copy fallback. |
| [removals.c](../../../engine/removals.c), [airemove/](../../../engine/airemove), [removal-inplace.py](../../../verify/removal-inplace.py) | Generative removal in place: an edit, no file. `airemove` is Immage's own darktable plugin, as `aidenoise` is (`session_plugin_load`, `_order_add`; no darktable patch), with one instance right after rawprepare and before `aidenoise`. Its params name one `.dtdata` entry of kind "patch", a gray PNG holding each removal's samples and then its mask, and a box per removal (`airemove_patch.h`), up to 64: for RAW, 16-bit mosaic samples and mask (`2*h` rows per removal); for RGB JPEG, 8-bit R, G, B planes and mask (`4*h` rows per removal). On RAW, the module copies the samples over the mosaic at scale 1, converted as rawprepare converts the photo's own, so the result is that of the removal's DNG. On JPEG, it composites the RGB planes over the 4-channel float input at any pipe scale (exact copy at scale 1, area-averaged below 1, bilinear above 1). `remove_inplace` runs on the export thread on the job's snapshot, as `lama_remove`: it lays the earlier removals on `lama_baseline`, fills the new one with `lama_remove_fill`, writes a new entry under `session_dtdata_lock` and replies the module's state; it never touches the history. The page restores that state with `module_state`, one History step (`Session.removalEdit`), so undo and redo only swap params. Taking one out fills those that overlap it again. Entries no step names go when the photo is left (`library_dtdata_sweep`); the scanner the module registers is for darktable's sweep in a history compress. `removal_masks` gives the page each box and mask, on a thumbnail thread. The last four entries read are kept under `_lock`, a leaf held over no file read; an export or print holds its own until it is done (`removals_pin`). When the entry cannot be read, the editor and thumbnails show the photo without its removals, the page says so, and an export or print fails with `removal_missing`. Limit: the samples do not get rawprepare's flat-field gain (`apply_gainmaps`), so switching that on after a removal leaves the filled area brighter or darker; making one while it is on is refused. With AI Denoise in place, the plane's cache key includes the entry: `_plane_patch` copies the whole photo's plane and denoises only the areas around the boxes again, and until then `_plane_skip` keeps the old plane out of the boxes. The DNG commands do not use any of this |
| [xtrans-dng.py](../../../verify/xtrans-dng.py), [xtrans-dng.cc](../../../verify/xtrans-dng.cc) | The CFA DNG writer on X-Trans raws. `dt_imageio_dng_write_cfa_bayer` (in `patches/darktable-engine.patch`) writes a 6x6 CFAPattern counted from ActiveArea, so `buf_dsc.xtrans`, which starts at the sensor's top left, is rotated by the crop offset modulo 6; rawspeed's `DngDecoder` shifts it back. The `immage-xtrans-dng-check` target writes a raw's mosaic unchanged with the metadata `enhance.c` adds, reopens it and requires the same samples, pattern, crop, per-site black, white, white balance, color matrix and orientation, also at moved crop offsets; the script exports both at full size with `darktable-cli` under one edit. White balance comes back within one float step (DNG stores its inverse), so a few pixels can differ, and the camera's nominal black level is not carried beside the per-site ones. |
| [xtrans-denoise.py](../../../verify/xtrans-denoise.py), [xtrans-denoise.c](../../../verify/xtrans-denoise.c) | AI denoise back onto the X-Trans mosaic (`ai_denoise_cfa`, used by `enhance.c` for the shared DNG). The linear model demosaics a snapshot with no edit (`library_snapshot_neutral`), so the samples depend on the file alone; margins and clipped samples stay native. The check links the engine's sources with `main()` renamed. |
| [generated-dng-exposure.py](../../../verify/generated-dng-exposure.py) | Standalone denoise, a second denoise, a raw panorama and an HDR merge open with the raw's highlight compensation (`exposure_info`) and brightness, on squares cut from DR200, DR400, DR100, Low Key and Active D-Lighting raws; a panorama of 16:9 frames is not cropped to 16:9. |
| [stock-darktable.py](../../../verify/stock-darktable.py) | The finished Bayer and X-Trans DNGs in darktable's own release build, unpacked under `build/stock-darktable/`: denoise and the removal are in the samples, the sidecar gives the same picture as Immage's export, and the files keep their bytes. `build/bin/darktable-cli` has Immage's patches, so it cannot show this. |
| [negadoctor.ts](../../src/negadoctor.ts), [NegativePanel.tsx](../../src/NegativePanel.tsx) | Film negatives: input and working profile choices on `colorin`, plus negadoctor's presets and its pickers, ported from `src/iop/negadoctor.c` and fed `sample` at negadoctor's input; the Negative panel. A converted photo (`neg_on`) has the modules of `NEG_OFF` (manifest.ts) forced off in `Session.moduleEdit`, read as if on when it opens if the history has them, and kept in the history by the engine's `_held_for_mode`. Converting writes the switch-off only for modules that are on (`Session.conversionChanged`), so one that was never on is not switched on when the photo, opened again, is turned back; `NEG_CHOICES` moves Basic's tools after it. Export to Library and Turn Off sit in [PositiveFooter.tsx](../../src/PositiveFooter.tsx), shared with Film Simulation. |
| [negRoll.ts](../../src/negRoll.ts), [rollAuto.ts](../../src/rollAuto.ts) | Calibrate roll: `runRollCalibration` converts every selected frame inside one `pasteBatch` token (abort on Stop or error, one undo entry), opening each frame three times: measure the border and photo-area boxes at negadoctor's input with crop bypassed, pool them (`poolRoll`: per-field median, frames that would be clamped or whose Dmin is off the roll's left out), find each kept frame's neutral Temp/Tint from the photo area's mean (`areaMean` into `neutralizeNegative`), then apply the roll's set and the median balance to all. App's `calibrateRoll` wires it like `pasteSettings`; `negConversionEntries` is the conversion shared with `negPicked`. |
| [spektrafilm.ts](../../src/spektrafilm.ts), [FilmPanel.tsx](../../src/FilmPanel.tsx) | Film Simulation: darktable's spektrafilm. `SF_FIELDS` makes one `sf_<field>` control per param (the hidden `film` panel and the `spektrafilm` map in manifest.ts); `SF_PRESETS` is `init_presets()` over `_preset_defaults()` (`PRESET_BASE`), stocks by name; `stockHash` is the module's `_name_hash()` (djb2 xor, folded to 32 bits), which must stay identical or presets name no stock (`verify/film-simulation.test.mjs` compares it with the engine's for every stock); `filmOf`, `autoPaper`, `filmChanges` and `paperChanges` port `_current_film_entry`, `_auto_paper_entry`, `_film_changed` and `_paper_changed`. A simulated photo (`sf_on`) has `SF_OFF` (the tone mappers) off and `SF_CHOICES` moving Contrast, Saturation and Blacks off them. The two conversions are listed in `CONVERSIONS` (manifest.ts), which Session (`conversionChanged`, `moduleEdit`, `open`, `chooseModules`) and `batchPaste.applyClip` read; App.tsx keeps them mutually exclusive (the `exclusive` dialog). The panel reads the pack with `spektra_stocks` when it opens and polls `spektra_fetch` while downloading. |
| [FilmPacks.tsx](../../src/FilmPacks.tsx), [filmPacksModel.ts](../../src/filmPacksModel.ts) | The panel's Film Packs section: the pack site's link with stocks ticked (`packSiteUrl`), install, choose and remove, and what the open photo can do about another pack (`photoPack`). `immage.filmPack` holds the choice. See [Added film packs](#added-film-packs). |
| [GuidedSteps.tsx](../../src/GuidedSteps.tsx) | The numbered-step accordion both Film Simulation and Negative render: one open step (remembered per panel in `immage.steps.open`), folded summaries, a check on visited steps, Back and Next over the steps that can open, and locked or skipped steps. Each panel passes `Step`s with a title, summary and content. |
| [zones.ts](../../src/zones.ts), [ZoneSystem.tsx](../../src/ZoneSystem.tsx) | The Zone System: zone statistics, the placement curve (a tone equalizer instance ahead of the [mask anchor](masks.md#where-the-instances-run)), zone masks. |
| [ColorRangeSection.tsx](../../src/ColorRangeSection.tsx), [CustomHslSection.tsx](../../src/CustomHslSection.tsx), [FillSection.tsx](../../src/FillSection.tsx) | Color-range limiting and its two users. `ColorRangeSection` (`DEFAULT_COLOR_RANGE`, a picked color or a parametric range with width, feather and chroma, whose slider is `minChromaControl` in masks.ts, on a cubic track, as in MasksPanel.tsx) is shared by `FillSection`, the settings Fill and Blur spots share in one retouch instance (color only or color and tone, strength, color range, with an Off mode; used by HealPanel.tsx), and `CustomHslSection`, the picked-color chips with Hue, Saturation, Lightness and Uniformity (`CustomHslPickMode` add or repick; used by PanelView.tsx for the HSL / Color panel and MasksPanel.tsx for a mask's HSL, with App.tsx handling the picks). |
| [negProfiles.ts](../../src/negProfiles.ts) | The profiles the Negative panel's input and working menus list. negadoctor takes the log of the working space, so curved spaces, HDR (PQ, HLG), Lab, XYZ, infrared and test profiles are left out (Advanced mode's color input card lists all). Ids are the engine's (`_profile_id` in session.c): profile type + 1 for built-ins, 256 + a hash of the name for an ICC file, 0 for "Default for Photo". `negativeProfiles`, `negativeProfileShown`, `profileType`, `nameDefaultProfile`, `NEG_DEFAULT_PROFILE`. Used by NegativePanel.tsx, ModuleCard.tsx and App.tsx. |
| [rollCalibration.ts](../../src/rollCalibration.ts) | The roll calibration and reference frame a tethered film scan keeps: `buildRollCalibration(values, reference, frame?)` captures every Negative panel conversion setting (profiles, negadoctor parameters except `film` and `dmin`, and the `ROLL_ADJUST_IDS` sliders) and optional uncropped `border`, `area` (`Box`) and `crop` (`FrameCrop`, `isCropped`); `loadCalibration` drops unreadable boxes or crop while keeping the conversion; `isReference` checks for full `params`, both boxes and a non-full crop; `referenceMissing` lists what a frame still needs; `calibrationApplyPlan` turns a calibration back into values to apply, and `validCalibration` accepts legacy film-base-only calibrations. Used by ShootingSessions.tsx and App.tsx. |

### Presets and looks

| File | Responsibility |
|---|---|
| [presetFile.ts](../../src/presetFile.ts) | The load and save guard of `presets.json` and `export-presets.json`: `save` rejects until the last `load` succeeded, so an unreadable file is never replaced by the empty list on screen. Only the window's list and the Export dialog call `load`; the command line and the assistant use `readPresets`, which leaves the guard alone. |
| [Presets.tsx](../../src/Presets.tsx) | Develop presets (control values, optional `lensName` and versioned `modulePresets` references in `presets.json`), looks (darktable styles from `app/looks`), the preview tile cache, management panel and New Preset dialog. Recipe references identify module operation, preset name and version; darktable's module preset definitions remain in its `data.db`. |
| [EditingPresets.tsx](../../src/EditingPresets.tsx), [editingPresetsState.ts](../../src/editingPresetsState.ts) | Compact left-card list in Edit and Library: a `PanelHead` with New preset and Manage as `PanelAction`s (disabled in the grid), an always-shown search, Favorites, user, Immage and darktable groups under `GroupHeading`s (darktable folded; a search opens all), rows marked for a Lens name or metadata (`data-preset` holds the name for the GUI specs) with a star button to toggle favorites, drag-to-reorder (pointer events, lifted `.order-float` row, dashed `.ghost` row, `.order-drop` line) and Alt+Up/Down reordering within each group (disabled while searching), then the chosen recipe's details, its Lens and metadata in a `meta-grid`, Amount in a fixed place (dimmed until that preset is applied) and the review dialog. Favorites (`immage.editingPresets.favorites`) and per-group order (`immage.editingPresets.order`) are managed by `editingPresetsState.ts` and persisted in `settings.json` (covered by Backup & Restore). In Edit a click on a row applies it (`pick`; not on the second click of a double-click, nor again while its Amount is live, which would reset Amount's baseline); in the grid a button applies the chosen row. Only a preset with a Lens name or metadata opens the review dialog (`needsReview`). App.tsx supplies adjustment presets and installed module-catalog entries, explicit local targets, and application. `batchPaste.ts` checks camera and format filters on each target and rolls back an incompatible batch. The dialog requests separate opt-in for a saved Lens name and for replacing an existing name. |
| [presetMetadata.ts](../../src/presetMetadata.ts) | Optional per-field metadata recipe shared by the save dialog and batch apply. The engine captures before and after metadata in the existing paste transaction and restores the changed fields. |
| [presetName.ts](../../src/presetName.ts) | `presetLabel(raw)`: a darktable preset's name as menus show it. The `_builtin_` prefix darktable keeps on shipped presets is dropped and `|` in a name (a submenu in darktable) is shown as "a › b". The raw name is what the engine applies. Used by PresetMenu.tsx and AdvancedPanel.tsx. |
| [profileDefault.ts](../../src/profileDefault.ts) | The new-photo defaults in Preferences: the input profile for new raw photos (`loadNewPhotosProfile`, `storeNewPhotosProfile`, `immage.newPhotosProfile`, falling back to `AGX_PROFILE_DEFAULT`, refusing a value not in `PROFILE_OPTIONS`) and the lens correction method (`loadNewPhotosLensMethod`, `storeNewPhotosLensMethod`; `LENS_METHOD_LENSFUN` or `LENS_METHOD_EMBEDDED`), the exposure compensation, camera exposure bias, Auto and non-raw switches (`loadExposureCompNew`, `loadUndoCameraBias` (`immage.undoCameraBiasNew`, off unless `"1"`: a new raw gets `exp_bias` 0, exposure's `compensate_exposure_bias`, which darktable turns on for a raw's first instance; `isExposureStart` in manifest.ts keeps it through Reset and Before, and `Session.copyValues` leaves it out of a rendered file's copy; `verify/camera-bias.test.mjs`), `loadAutoToneNew`, `loadNewPhotosNonRaw`, kept here so the command line's script does not need Preferences.tsx's view code), and the camera JPEG crop (`loadNewPhotosJpegCrop`, `storeNewPhotosJpegCrop`, `immage.newPhotosJpegCrop`, on unless `"0"`). `jpegCrop` is pure: from the raw's `p_width`/`p_height` (the open reply's `sensor_width`/`sensor_height`, after rawprepare's crop) and the paired JPEG's stored pixel size (`exif.file_width`/`file_height`, exiv2's, unoriented like the raw's), it returns a centered `crop_l..crop_b` in the shown orientation (transposed when the flip has bit 4) and a reduced `ratio_d:ratio_n`, long side first, capped at 10000; null within 1% of the raw's own aspect. App applies it to a fresh local raw with a same-name JPEG, whatever the stacking preference, and adds a History base entry. The size comes from the folder listing (`pairKey`, not a virtual copy) when the raw is in it; a raw opened before the listing arrives (a file argument, an early click) asks `paired_jpeg_size` in library_cmds.rs, which looks for `<stem>.jpg`/`.jpeg` beside the raw on a blocking thread, behind `volumes::answering`, and reads the header with the `image` crate. Tested by `verify/jpeg-crop.test.mjs`. Read by App's new-photo defaults, Preferences.tsx and agxProfiles.ts. |

### Library and filmstrip

Grid’s bottom toolbar can override the saved pair-stacking preference for the app session. App.tsx keeps the override in memory across editor, folder, search and filter changes. The editor filmstrip reads the saved preference. Grid stack expansions reset on folder and search changes, and enabling stacking maps selected companions and navigation to their visible RAW. Turned off there while the preference is on, a stack's files all show when its cover passes the filter (`splitStacks`, minus the file types and rejects the filter leaves out), as an expanded stack's do; with the preference off each file passes by itself.

| File | Responsibility |
|---|---|
| [library.ts](../../src/library.ts) | `ImageEntry`, and `Known`: a photo as the folder's last read found it; `openFolder` (batches arriving as `folder-progress` events); `withKnown`, the read and known photos in one order; version stacks (`stackGroups`, `coverPartners`, `originalPartners`, `behindCover`, `renamedStem`); `ThumbLoader`, which fetches two thumbnails from the engine at a time, alongside editing, shows a known photo's last thumbnail until it is checked, and lets those off screen longest go past the memory budget's thumbnail share (`verify/thumb-loader.test.mjs`). |
| [FolderTree.tsx](../../src/FolderTree.tsx) | The folder tree; with folders on more than one drive, a heading per drive (`folder_volumes`, read again every 10 s), its dot green while the drive answers and red while it does not. A row's right-click menu (`FolderMenu`, closed by `useMenuClose` from FileMenu.tsx): New Folder… (an inline `NameEdit` row first among the subfolders, then `create_folder`), Show in the file manager, Remove from List. |
| [filter.ts](../../src/filter.ts) | The filmstrip's `Filter` over a folder's photos (`passes`), and what the photos hold to filter by (`facets`): kinds, cameras, lenses, keywords, exposure settings. |
| [HdrDialog.tsx](../../src/HdrDialog.tsx) | HDR Merge's dialog (Auto Align, when the engine has OpenCV: `hdr_can_align`); `runHdrMerge` in App.tsx runs it in the background. |
| [PanoDialog.tsx](../../src/PanoDialog.tsx) | Panorama Merge's dialog (reduced-resolution preview above projection and Auto Crop; `pano_preview`, `merge_cancel`, `pano_can_merge`); `runPanoMerge` in App.tsx runs it in the background, and the DNG's first open takes a raw's new-photo defaults with Lens Corrections off (`pano` in `openFile`). |
| [findModel.ts](../../src/findModel.ts) | The Find state, `FindState`: the folder `Filter` plus the `ImmichSearch` (words, mode, `searchIn`, library, server filters). `reach` says which sources a search covers; `needsSearch` whether it runs a search or just filters the folder; `effectiveFilter` the `Filter` actually applied (local-only fields dropped when Immich is unavailable); `CATEGORIES` and `visibleCategories` the grouped filters; `chips` the filters on (the panel's active count and `excludes` warnings; there is no chip UI), each marked when it excludes a source in a Both search; `clearAll` (the title bar's reset icon: the words and every category, keeping mode, source, scope and library); `SavedFilter`, `sameFind`, `normalizeFind`. |
| [FindPanel.tsx](../../src/FindPanel.tsx) | Find, drawn only in the grid's right-hand column (`findLocked` in App.tsx): search row, Search in, the title bar's reset icon (`clearAll`: the words and the filters), the Filters header (active count), one scroll region of filter rows each opening its editor beneath it (`expanded` is one `CategoryKey`, derived closed when its category is hidden; the clicked row is pinned in a layout effect, then the editor is scrolled into view), Escape folding an open editor first, and the footer (count, Load, Save filter). The toolbar's Find button goes to the grid and focuses the box through `focusToken`. Everything applies live; typed words on Enter or after a short debounce. Edits the one `FindState` App holds, which the toolbar's stars, reject, edited and label buttons also edit. |
| [FindFilters.tsx](../../src/FindFilters.tsx) | Find's filter list: `FilterGroup`, `FilterRow` (a button with `aria-expanded` and `aria-controls`, its summary from `summarize`, a sibling clear button, the Immich tag and the `excludes` warning) and `categoryTitle`. |
| [FindEditors.tsx](../../src/FindEditors.tsx) | The editors a row opens: `FilterEditor` (one per `CategoryKey`: stars, color labels, Rejected radios, Ticks lists, Exposure tabs, Captured, the Immich pickers), writing through findModel.ts's functions; facets are computed only for the open one. |
| [RangeSlider.tsx](../../src/RangeSlider.tsx) | Find's two-thumb range slider over the recorded values of one setting, with a box for each bound; reports the range while dragging (`now` false) and on release. |
| [rangeModel.ts](../../src/rangeModel.ts) | The sliders' pure arithmetic (logarithmic positions, snapping, keys, parsing) and the matching rule they share with `filter.ts`: values round as displayed (`roundAs`, `inRange`), as search_filters.rs, the mirror SQL and the Accelerator do. A focal range compares the 35 mm equivalent (`focal_length` x `crop_factor`, when the factor is 0.5 to 12) while `focal35` is on; the Accelerator mirror (`focal35` column, from the feed's `focal_length_35mm`) and the Library Index work the factor out from the recorded equivalent. |
| [savedFilters.ts](../../src/savedFilters.ts), [SavedFilterMenus.tsx](../../src/SavedFilterMenus.tsx) | Saved filters (`immage.savedFilters`, part of the Preferences & library backup): store, `savedForDigit` for Alt+1 to Alt+9, and the Saved menu, save dialog and Manage dialog. |
| [aspectRatio.ts](../../src/aspectRatio.ts) | `displayAspectRatio` gives a cell its temporary ratio from library metadata (orientation and crop applied) until the loaded thumbnail's size replaces it (`bitmapAspectRatio`). Used by library.ts and useJustifiedFilmstrip.ts so the justified layout does not jump when thumbnails arrive. |
| [captureTime.ts](../../src/captureTime.ts) | Capture-time arithmetic for the batch offset dialog. Camera clocks are wall times, so `captureMillis`, `captureStamp` and `captureShift` use UTC arithmetic and never the computer's DST rules. Used by CaptureTimeDialog.tsx and App.tsx (`capture_times`); `verify/capture-time.test.mjs` covers it. |
| [folderSource.ts](../../src/folderSource.ts) | Where an open folder under the morfPhoto mapping got its photos, pure: the `FolderSource` of the engine's `folder-source` event (mapped root, `offline`, `localCopy`, `syncedAt`), `isOffline`, `within`, and `mirrorChangeTouches(folder, recursive, root, change)`, which decides whether a `mirror-changed` event (`MirrorChange`) should re-read the open folder. Used by library.ts, Filmstrip.tsx and App.tsx; `verify/folder-source.test.mjs`. |
| [gridTurn.ts](../../src/gridTurn.ts) | `gridTurnTargetsFromBase` applies Rotate's stacked-companion and remote eligibility to App's already scoped base; `gridTurnTargets` retains the key-photo `markScope` wrapper for other callers. Rotate turns the key photo's multi-selection (else itself), without stacked companions or photos off this computer. The grid hides the open photo, so App.tsx never turns that one in their place; Discard History is disabled there (`disabledViewActions`). |
| [gridSelection.ts](../../src/gridSelection.ts) | Pure rules for browsing the grid without opening photos in the darkroom: clicking or stepping with arrows only moves the selection and the inspected photo (Metadata, Keywording, Copy/Paste, Export). `gridActivePhoto`, `stepGridSelection`, `shouldOpenOnPick`, `photoToOpenOnLeaveGrid` (the session opens when the grid is left or a photo is edited). Used by App.tsx and useCullReview.ts. |
| [justifiedLayout.ts](../../src/justifiedLayout.ts), [useJustifiedFilmstrip.ts](../../src/useJustifiedFilmstrip.ts) | The Library's justified layout. `justifiedLayout.ts` is pure row geometry: `calculateJustifiedLayout` from `JustifiedItem` aspect ratios and `JustifiedLayoutOptions`, `findRowAtY`, `findNearestInAdjacentRow` (arrow navigation between rows), `visibleRowRange`. `useJustifiedFilmstrip` measures the viewport (no layout while it has no width, as when the window is still hidden at startup, so the saved scroll position waits for the real rows), builds the layout over the listed and known photos (cell headers and footers add `JUSTIFIED_DECORATIONS`), windows the rows in view (`justifiedWindow`), drives thumbnail loading for them and gives Filmstrip the `LibraryNavigation` `move`. `justifiedDestination` is the scroll target of a move. |
| [libraryFacets.ts](../../src/libraryFacets.ts) | Find's value lists for Search in = All folders. `useLibraryFacets(on, open, filter, search)` asks the `find_facets` command (the local morfPhoto mirror and the photo cache, see find_facets.rs) for only the lists the open editor shows (`LISTS`), counted over the whole library rather than the result pages loaded. With one folder, filter.ts `facets` stays the source. `shownValues` limits a list to the `MOST_USED` values plus chosen and typed ones. Used by FindPanel.tsx and FindEditors.tsx; tested by `verify/library-facets.test.mjs`. |
| [loopGuard.ts](../../src/loopGuard.ts) | `frameGuard(limit, later)`: stops a layout effect that measures and sets state from running away (React ends a chain of 50 synchronous updates by blanking the page). `allow()` is true for the first `limit` calls in a frame; past that it is false and `later` runs once after the frame, so the last call's work still happens a frame late. Used by Filmstrip.tsx's layout effect. |
| [photoMarks.ts](../../src/photoMarks.ts) | Rating, color label, pick and reject marks over a selection, pure. `markScope(from, images, selection)` gives the photos a mark from one photo applies to (its multi-selection, else itself), shared by the rating keys and, in the editor, the bottom bar; `markTargets(photos, companions)` expands the selected photos to one entry per stack (companions included), `summarizeMarks` gives each control its `MarkState` (true, false or "mixed"), `markEdits` the metadata change for a `PhotoMark`; `MARK_STARS`. Used by PhotoMarkControls.tsx, Filmstrip.tsx and App.tsx (`applyMark`). |
| [PhotoMarkControls.tsx](../../src/PhotoMarkControls.tsx) | The rating, flag and color label controls over `PhotoMark` and `MarkState` (photoMarks.ts, with `mixed` for a selection that differs). `MarkSelection` is the toolbar's menu (App.tsx); `ThumbnailMarks`, with `compact`, is the strip on a filmstrip cell (Filmstrip.tsx). Menus use cardMenu.ts (`useCardMenu`, `menuKeys`). |
| [FrameImage.tsx](../../src/FrameImage.tsx) | `FrameImage`: one photo on a canvas at the size shown, from the thumbnail on disk else a render. Keeps the last picture until the next arrives, and never sizes its box. Used by the cull merge dialog and the move menu (CullEditDialogs.tsx, CullMenus.tsx). |
| [timeline.ts](../../src/timeline.ts), [GridTimeline.tsx](../../src/GridTimeline.tsx) | The dates at the Library grid's edge. `timeline.ts` is pure: `timelineDays` (each photo's date to the minute, made to never get newer down the list, as derived files sit beside their sources), `runs` and `timelineMarks` (year, month or day labels by the span of the dates, then `filled` puts months, days, hours and minutes in the stretches left without a mark, for folders mostly from one month or day; a label names the coarsest part of its date that differs from the label above; the tag names days once they have 4 px each), and `fixedPlace`/`justifiedPlace`, which match a photo and a height of the grid's content in each layout. Pointing at a fraction of the strip scrolls the grid to that fraction of its range, so the photo pointed at is always in view. `GridTimeline` draws it, follows the grid's scroll and takes the pointer and its own arrow keys. Filmstrip.tsx mounts it beside the grid (`.timed` hides the scrollbar) and keeps the first photo in view in place when it comes or goes. App.tsx offers it only for a folder (`inDateOrder`): a search is ranked, and a review and Statistics' photos have their own order. While it is on, `newestFirst` (library.ts) turns the list the grid, filmstrip and arrow keys share, keeping pairs, copies, derived files and open stacks in their order; `images` stays oldest first, and `oldestFirst` gives Rename and Export their numbering. The choice is `getGridTimeline`/`setGridTimeline` in settings.ts, off by default. Tests: `verify/timeline.test.mjs`, GUI case `grid-timeline`. |
| [tripModel.ts](../../src/tripModel.ts) | A trip on the map without its drawing, for the Map view. Pure: `tripStops` groups dated photos into stops in the order of their capture times, by a radius that follows the size of the trip and grows until at most `MAX_STOPS` are left; `along`, `path` and `heading` follow the shortest path over the globe, with lines that run on past the date line; `timeline` and `moment` say where the trip is at a given second, so playback, the slider and a video's frames give the same picture; `photoShown` fades a stop's photo, and `overview`, `flight` and `camera` say how near the map is. An `Area` is a circle on the globe: `inArea`, its outline, and the radius the map can draw |
| [mapModel.ts](../../src/mapModel.ts) | The Map view's arithmetic without the map: `dotRadius` and the same as a MapLibre expression, `bestPhotos` (which photos a hovered dot shows) and `hoverLayout` (where the ring or card goes, and the box that keeps it open). Pure; `verify/map-model.test.mjs` |
| [MapDates.tsx](../../src/MapDates.tsx) | The Map panel's dates: Find's own `FilterRow` and `FilterEditor` for `taken`, over App's one `FindState`, so there is no second date filter |
| [MapOverlays.tsx](../../src/MapOverlays.tsx), [placeTitle.ts](../../src/placeTitle.ts), [placeSearch.ts](../../src/placeSearch.ts) | What lies over the map: `MapHoverPhotos`, `MapPhotoStrip` (the picked photos over the large map, in the filmstrip's tiles, only those in view) and `MapSearch`. `placeTitle` names a place; `placeSearch` tells a missing Geoapify key from other failures, here and in `LocationEditor.tsx` |
| [ownPlaces.ts](../../src/ownPlaces.ts) | The user's own names for places, in the setting `immage.mapPlaceNames`: a name, a position and a reach (`NAME_KM`). `placeTitle` asks it first, by position, because a stop is only a group of photos that changes with the filters. The nearest name that reaches wins; a rename within `SAME_KM` of an older name replaces it. `useOwnPlaces` redraws what shows a name |
| [MapPanel.tsx](../../src/MapPanel.tsx), [map.css](../../src/map.css), [tripStore.ts](../../src/tripStore.ts) | The Map panel: its Places/Geotag tabs, map, looks, playback, and the list of places, which is the map's keyboard form and works without WebGL 2. `tripStore` holds what outlives the panel: the picked photos and the area that picked them, the map's size, look and shape, and the hover style. The map lives in one element that moves between the panel and the middle of the window, so it never reloads. See [Map view](#map-view) and [Manual bulk geotagging](#manual-bulk-geotagging) |
| [tripScene.ts](../../src/tripScene.ts), [mapStyles.ts](../../src/mapStyles.ts) | The one file that imports MapLibre, loaded on first use. `browse`/`look` show the photos as clustered pins, sized by their count. It also draws the picked area, takes the drags that draw, move and resize it, and says which dot the pointer rests on (`onHover`). `showMoment` the trip at a second, `frame` the same drawn whole for a video. Geotag adds a separate draft-pin source, saved/draft/empty-map location dispatch, drag suspension and validated `pointAt` reads. `mapStyles` holds the dark, light and satellite styles and the credit each must show |
| [tripVideo.ts](../../src/tripVideo.ts), [TripVideoDialog.tsx](../../src/TripVideoDialog.tsx), [tripOverlay.ts](../../src/tripOverlay.ts) | A trip's video: the dialog, the frame loop on a second map out of sight, and the photo card and credit, drawn by the same code in the panel and the video |
| [LibraryLayoutToggle.tsx](../../src/LibraryLayoutToggle.tsx) | The Grid / Justified switch of the library view (`LibraryLayoutToggle`, over `LibraryLayoutMode`); the choice is kept by `getLibraryLayout` and `setLibraryLayout` in settings.ts. Mounted by App.tsx. |
| [FolderMoveDialog.tsx](../../src/FolderMoveDialog.tsx) | The confirmation for moving or copying a whole folder: shows the `FolderMovePlan` (counts, bytes, whether the move is instant on one volume, free space, clashes to overwrite one by one) with a Move or Copy choice. App.tsx builds the plan with `folderMovePlan` and runs `folderMove` on confirm; the Rust side is move_cmds.rs. |
| [RenameDialog.tsx](../../src/RenameDialog.tsx) | Photo > Rename: a filename pattern with the export tokens plus `{originalname}` and metadata tokens (title, caption, creator, copyright), a preview of every new name and the engine's refusals mapped to messages (`renameErrors`, `dialogs.rename.*`). Confirmed in App.tsx through `renameFiles`. |
| [ResetPhotosDialog.tsx](../../src/ResetPhotosDialog.tsx) | The confirmation before resetting the edits of one or more photos (`ResetPhotosDialog`, a `<dialog>` with Cancel focused), with a "don't ask again" box passed to `onConfirm` as `skipConfirmation`. Mounted by App.tsx from `resetConfirmation`. |
| [quitting.ts](../../src/quitting.ts), [QuitDialog.tsx](../../src/QuitDialog.tsx) | The page's part of [quitting](#quitting). `Quitting` answers "quit-asked": it takes an engine turn, saves and closes the open photo and keeps the turn, or asks when the save fails. `QuitDialog` appears after a second, or at once for a failure. The same file's `StopWorkDialog` asks before a relaunch or an update cuts off background jobs (`mayStopWork` in App.tsx, `runningWork` in background.ts; `installUpdate`'s `mayStop`). |
| [UnsavedPhotoDialog.tsx](../../src/UnsavedPhotoDialog.tsx) | The question when the open photo cannot be saved and another is being opened (`UnsavedPhotoDialog`): Leave without saving, or Stay on this photo (focused, and what Esc does). `leaveUnsaved` in App.tsx mounts it, and `openFileNow` waits for the answer: leaving abandons the session, staying brings its viewer back. |
| [SavedFiltersPanel.tsx](../../src/SavedFiltersPanel.tsx) | The Collections card in the left panel (`SavedFiltersPanel`): the saved filters in a local and an Immich group, applied with `onApply` (an Immich album through `onAlbum`), renamed, deleted and reordered by pointer drag (`DRAG_SLOP`; a single click waits `CLICK_DELAY` for a possible double click, since the webview exposes no system interval). Keys Tab, Space and Enter stay inside it. A row's `RemoveButton` asks before deleting; its right-click menu (`SavedFilterMenu`, also opened by the menu key or Shift+F10, placed on screen and focused, arrows move, Escape returns focus to the row, keys kept from the app) renames, updates from the current Find (`updateSaved`, off when `sameFind`), moves up or down and deletes. Rows do not scroll inside the card. Mounted by App.tsx; the store is savedFilters.ts. |
| [secondaryClick.ts](../../src/secondaryClick.ts) | `SecondaryClickGuard`: WebKit can report the click that follows a secondary-button gesture as a primary click, so the guard keeps the originating pointer button (`pointerDown`) until that click arrives and tells the handler to ignore it. Used by Filmstrip.tsx and HistogramView.tsx. |
| [selectionIdentity.ts](../../src/selectionIdentity.ts) | Keeps the selection and pick anchor on the same photos when a listing hands them other ids (a refresh, lazy import or rename). A photo is identified by `photoKey` (path and version); `followSelection(listing, selection, anchor, followed, now)` re-maps them, and `followRename` records identities a rename moved the selection to, waited for 30 s in `wanted` in case the listing has not reached them. State is `Followed` (`NO_FOLLOW`). Used by App.tsx. |
| [stacking.ts](../../src/stacking.ts) | Stacks in the filmstrip and grid, pure. `stackKey` (lowercase path without extension), `stackGroupKey` (a stack's shortest name, stable when its cover changes), `buildStackView(passing, partners, expanded, isStackedUnread)` produces the shown cells with a `StackBadge` each (`collapsed`, `head`, `member`, `tail`; the count and the "ORF+JPG" type text), `toggleStackKey`, `selectionAfterCollapse` (a selection inside a stack that folds moves to its head) `splitStacks` (the grid with its stacks taken apart from the toolbar: every file of a stack whose cover passes, side by side) and `movedCompanions` (the JPEG, HEIF and .ORI files a move may leave behind; the RAW and its DNGs always go together). Used by Filmstrip.tsx and App.tsx. |
| [starRating.ts](../../src/starRating.ts) | `shownRating(photo)` is the stars a photo shows and exports: a rejected photo keeps its stars in the library but shows none. `starMeta(photo, n)` is the change a click on star n makes (the same star again clears the rating, any star un-rejects). Used by MetadataPanel.tsx, Filmstrip.tsx, GridCulling.tsx and exportTokens.ts. |
| [aidenoiseQueue.ts](../../src/aidenoiseQueue.ts), [AiDenoiseStatus.tsx](../../src/AiDenoiseStatus.tsx), [AiDenoiseMode.tsx](../../src/AiDenoiseMode.tsx), [denoiseMode.ts](../../src/denoiseMode.ts) | AI Denoise as an edit. A DNG is the default and the edit is opt-in for every photo, because darktable has no such module: it renders the photo without the edit and drops it from the sidecar it saves. `denoiseMode.ts` holds the app-wide mode (`immage.aidenoiseMode`: anything but `inplace` is DNG) and the one question every way in goes through (`allowInPlace`, shown by `InPlaceDialog` in `AiDenoiseMode.tsx`): the mode switch in Preferences, a paste (`pasteSettings`) and a preset (`applyPreset`). New-photo defaults (`pasteDefaults.ts`) leave the edit out while it is not allowed, and the assistant's tools (`mcp/tools.ts`, `mcp/modules.ts`) and `immage process --preset` (`cli/main.ts`) refuse it. `PanelView` gets the section's parts as `denoiseTools` and `denoiseHidden`, which hides the switch and sliders until the photo has the edit; **Denoise…** opens `DenoiseDialog` in both modes. The grid's **AI Denoise…** opens it too, and in place mode pastes the edit. Advanced has no card for it. Every output prepares a missing plane first: `aidenoise_for_export` in ai_cmds.rs (asked by `export_images` per photo, with `denoise` in `export-progress`, and by `print_photo` / `print_sheet`, which send `print-denoise` for the Print button in PrintPanel.tsx, and by `positive_export`, which sends `positive-denoise` for the job's line in App.tsx `exportPositive`; the Export dialog asks `aidenoiseQueue.ts` to prepare the photo its preview shows) reads `aidenoise_status`'s `enabled` (the saved edit, or the open photo's live one) and runs `aidenoise_prepare`; `immage process` and `immage mcp` do the same in cli_process.rs (`prepare_denoise`) and share the app's plane folder through `IMMAGE_AIDENOISE_CACHE` (engine.rs `AIDENOISE_CACHE`). A second prepare of a ready photo answers at once (ai.c, `_plane_do`). The engine prepares one photo at a time, so `prepare_plane` in ai_cmds.rs, which the page's prepares and every export share, waits out a refusal because another is running (`denoise_busy`), stops only its own request when cancelled (`aidenoise_cancel` with its tag, asked until the prepare ends), and then holds the cache folder to its limit. The `aidenoise` module is Immage's own darktable plugin, not part of darktable or its patch: `engine/aidenoise/` is built with darktable's introspection parser into `lib/darktable/plugins/immage/`, a folder darktable does not scan (it refuses to start with a module its order tables do not place). `ai_planes_init` (engine/ai.c) loads it after `dt_init` with darktable's `dt_iop_load_module_so`, places it after rawprepare in the default order and sets its hooks (`dt_aidenoise_hooks`, found with `g_module_symbol`); a photo's own order gets it on its first AI Denoise edit (`_order_add` in session.c), which makes the order a custom one stored with the photo. Without the module, darktable would drop the edit on any load of the photo's history, so the engine then refuses to open, copy, export or make a thumbnail of a photo that has the edit (`session_aidenoise_unreadable`), and works as usual on the others. On raws it blends a per-photo denoised raw plane into the sensor data, on other photos a denoised RGB plane (`denoise-nind`), with **Amount** and **Detail** (wavelet texture recovery). The plane is made once by the engine's `aidenoise_prepare` (engine/ai.c: RawNIND on Bayer data; X-Trans through RawForge's model when `<models>/rawforge-xtrans` is installed, else RawNIND's linear model, re-mosaicked), with progress lines and `aidenoise_cancel` from the engine's own counters (on Bayer raws the progress is read from the tiles darktable has written; a cancel reaches darktable's tile loop through a job made for the request, `_plane_jobs`, so the model stops at its next tile), and cached as `<cache>/aidenoise/<key>.plane`, the key naming the file, its size and time, and the model. First, when the main pipe last rendered less than 40% of the photo, the area it showed (mapped back through the modules after aidenoise with `dt_dev_distort_backtransform_plus`, since highlight reconstruction makes the module itself read the whole raw) is prepared alone into `<key>.quick` (`_plane_view`, `_plane_quick_*`; on X-Trans its RawForge tiles simply go first), and a progress line with `partial` makes the page refresh; the module mixes a quick plane in with a feathered edge, and the engine hands it only to the open photo's screen pipes (main, drag, base), never an export. The plane's generation is part of `session_frame_hash`, so a landed plane is never answered with an older frame. When a plane lands, `aidenoise_status` with `refresh` clears the pipes' caches from the module on, so they rerender. `aidenoiseQueue.ts` downloads the models first (`rawdenoise-nind`; `rawforge-xtrans`, an `EXTRA_MODELS` entry in ai_cmds.rs, for a `.raf`), asks for the plane of the open photo when its switch is on, and of the Export dialog's preview (`want`, one slot each; a pasted photo is prepared when it is opened), and redraws when it is ready. A photo left while it waits is dropped, one being prepared gives way to the next, and all wait while a DNG is denoised or its dialog is open (`hold`); `aidenoise_status`, `aidenoise_cancel` and `aidenoise_cache` serve the status line and Preferences › Performance › Cache. |
| [DenoiseDialog.tsx](../../src/DenoiseDialog.tsx) | AI Denoise's dialog, for the DNG and the edit in place alike: a shared DNG starts at the Amount and Detail from its recipe, its preview made from its base file with the DNG's removals and edit (`enhance_preview_base`, enhance.c; no preview without the base; [denoise-detail.py](../../../verify/denoise-detail.py) tests it), and a photo with the edit in place at the edit's; both offer undo. Otherwise it starts at the last values (`immage.denoiseAmount`, default 100; `immage.denoiseDetail` and `immage.denoiseColor`, default 0). Amount, Detail and Color noise show, and the photo's Sharpening folds (`immage.denoiseMore` keeps it open); without a preview or an open photo there is no Sharpening section. A 1:1 piece of the photo shows the result: the engine renders it as it is, denoised, and denoised with all its texture back (`ai_denoise_preview`, ai.c), and Amount and Detail mix the three in the page. The open photo's Sharpening sliders are tried as `edits` (`Session.trialEdits`) on a snapshot of the photo's edit (`_preview_edit`), so Cancel has nothing to undo; Color noise is tried the same way, and for a selection denoised in place with `colorNoiseEdit` (manifest.ts). It is a slider of its own (`cn_amount`) on the `denoiseprofile` instance named `color`, whose chroma thresholds are fixed and whose opacity (`blend.opacity`, session.c) is the slider: on a denoised photo any threshold takes out all the noise that is left. It runs after the network, as a raw whose colors were smoothed first comes out grainier. ⌥ on Masking asks for the module's mask in place of the renders (`mask`, `_preview_mask` in ai.c, from a pipe set up as darktable's own preview pipe), drawn as a gray piece; the other sliders' gray is made in the page. The engine keeps the denoised piece (`_pv`) and renders it again without the model, except for an X-Trans raw without RawForge, which goes through darktable's own preview and has no mask (`denoise_mask_unsupported`). Removals in place are denoised with the piece, as the plane has them (`_fills_t`), and Detail's thresholds are scaled to the whole photo's noise (`_noise_share`). One request is out at a time, asked again while the engine's one denoise is busy, and only once the photo's folder answers. Denoise in place is one History step with its sharpening (App.tsx); a small photo beside it moves the piece, as the Navigator moves the view. |

### Tethering

The page side of taking photos from a connected camera (Preferences > Tethering turns it on, `immage.tethering`). The camera work is Rust; see [Tethering backend](#tethering-backend). The page calls the generic `camera_*` commands (`commands.camera*`) and the pairing and USB slot commands.

| File | Responsibility |
|---|---|
| [liveViewTransform.ts](../../src/liveViewTransform.ts) | The live view's rotate and flip (`ViewTransform`, remembered under `immage.liveViewTransform`). `stageStyle` turns the `om-live-stage` container that holds the frame, clipping canvas, overlay, crop and focus frame (a size container, so a quarter turn swaps `cqw` and `cqh`); `toStage` inverts the transform for pointer input (focus clicks, the split handle). Crop editing is disabled while the view is transformed. |
| [LiveOverlay.tsx](../../src/LiveOverlay.tsx) | The live view's library-photo overlay: `useOverlayBitmap` loads the selected photo through `fetchThumb` at 1600, `OverlayLayer` draws it over the frame's picture area with opacity and `mix-blend-mode`, `SplitHandle` is the draggable split line, `OverlayControls` the row under the tools. Settings are remembered under `immage.liveOverlay`; App.tsx passes the current photo as `overlayPhoto`. |
| [LiveGrid.tsx](../../src/LiveGrid.tsx) | The live view's composition grid: `gridLines` gives the line positions per kind (thirds, golden, quarters, diagonals, center), `LiveGrid` draws an SVG with edge ticks and triangles over the picture's `box` inside the stage (so it follows rotate and flip), `pointer-events: none`. State and kind are remembered under `immage.liveGrid`; the button and type list are in `OmPreview.tsx`. |
| [TetheringCard.tsx](../../src/TetheringCard.tsx) | The collapsible card the tethering side panel is built from (`TetheringCard`, `TetheringSection` = `session`, `camera`, `film`). A `PanelCard` (PanelCard.tsx) with a `Collapse` that keeps its body mounted but `inert` when closed; Alt-click is passed to `onToggle` so App.tsx can fold the others. App.tsx draws the Shooting session card with it and, through `renderCards` in OmPreview, the Camera and Film cards. |
| [OmPreview.tsx](../../src/OmPreview.tsx) | The live view for a connected camera (`OmPreview`), mounted by App.tsx with a key of capture folder, `CameraRef` and active session. Reads `cameraCapabilities` so controls the camera lacks are not drawn; starts and stops the preview with `cameraPreviewStart` (status events over a `Channel`), pulls frames with `cameraPreviewFrame`, and handles a stalled or interrupted preview (`cameraPreviewRecoveryPending`, `cameraPreviewRecoveryDiscard`, `cameraPreviewStop`). `PreviewFrame` draws the frame, the clipping overlay (`paintClipping`), the session crop (`CropOverlay`) and the focus frame; a click sends focus and the manual-focus buttons (`mfButtons`) send `cameraPreviewControl`. Camera settings go through `cameraSettings`. It owns the shutter, the capture review and the live histogram, and hands its cards to App.tsx's `renderTetheringCards`. |
| [CameraControls.tsx](../../src/CameraControls.tsx) | The exposure tiles of the Camera card (`CameraControls`): shutter, aperture, ISO, white balance, focus mode, drive mode, high-res and metering, each with step buttons and a refresh. It shows the camera's `CameraSettings` and sends `SettingChange`s through `onUpdate`; OmPreview.tsx decides when they are sent and which are disabled. |
| [ShutterButton.tsx](../../src/ShutterButton.tsx) | The Take photo button (`ShutterButton`): a camera icon, a spinner and `aria-busy` while `capturing`, a Stop square while a capture sequence `running`, and a badge when options are set. Used by OmPreview.tsx. |
| [CaptureOptions.tsx](../../src/CaptureOptions.tsx) | The Capture options button and its popover (`CaptureOptionsButton`, over `useCardMenu`): self-timer, shots, interval and bracketing, stored by OmPreview under `immage.captureOptions`. |
| [captureSequence.ts](../../src/captureSequence.ts) | Pure logic of a capture sequence: `sanitize` stored options, `planSequence` (bracket frames chosen by value from the camera's Shutter or Ev choices; refuses with `mode` or `range`) and `runSequence`, which takes `capture`, `setting`, `wait`, `now` and an `AbortSignal` as arguments, restores the bracketed setting at the end, on Stop or on error, and returns what was taken. OmPreview's `captureSequence` runs it, every shot through the normal `onCapture` and `onPrepareCapture`. Each wait is the async `camera_wait(ms)` command (a sleep holding no lock or camera) raced against the abort, so Stop answers at once and window throttling does not stretch timers. Tests: `verify/capture-sequence.test.mjs`. |
| [CaptureReview.tsx](../../src/CaptureReview.tsx) | The overlay that shows the photo just taken (`CaptureReview`): a 1600 px thumbnail from `fetchThumb` on a canvas, dismissed after the session's review seconds unless held, or while film scanning is on. Accepts `filmReference?: "set" | "needed"`: with `"needed"`, the primary button is **Prepare reference** (`onOpenNegative`); with `"set"`, **Next frame** dismisses review alongside **Open in Negative** and **Open in editor**, and an unedited `photo` shows the **Not converted** status; without a session (`undefined`), **Open in Negative** stays primary when `filmScanning` is on. Mounted by OmPreview.tsx. |
| [LiveHistogram.tsx](../../src/LiveHistogram.tsx) | The histogram of the live view (`LiveHistogram`): samples the preview image on a canvas at a limited rate, computes it with the histogram kernels and draws it with `drawScope`, with the clipping toggles (`clip`, `clipMode`, `onClip`). Paused while the preview is not live, an action runs or a review is shown. Portaled into the host App.tsx supplies (`histogramHost`). |
| [ShootingSessions.tsx](../../src/ShootingSessions.tsx) | Shooting sessions: `useShootingSessions` keeps the saved list and the active one in `immage.shootingSessions` (a session has a name, destination folder, `{seq}` file pattern checked by `validPattern`, next sequence number, review seconds, film scanning flag, roll calibration/reference loaded via `loadCalibration`, and crop; entries failing `validSession` are dropped, `clearCalibration(id)` clears the active session's calibration/reference, and each change is flushed at once). `ShootingSessions` is the card's body: start, resume, edit and close a session, with optional `captureWatch` and `filmReference` slots. `defaultReviewDuration` and `saveDefaultReviewDuration` keep the last review time (`immage.captureReviewSeconds`; 3, 5 or 10 s). |
| [TetheringPrefs.tsx](../../src/TetheringPrefs.tsx) | Preferences > Tethering (`TetheringPrefs`): the enable switch, the connection (`OmTransport`, Wi-Fi or USB) and pairing. `useOmPairing` loads the camera's pairing with `loadOmPairing` only once enabled or requested and stores it with `saveOmPairing` (in the keychain; a failure or a session-only pairing is reported through a status key). USB pairing slots use `omUsbPairingSupported`, `omUsbReadSlots`, `omUsbPairSlot` and `omUsbClearSlot`. App.tsx calls `useOmPairing` too, so the camera the preview connects to is the one Preferences shows. |

**Film-scanning reference frame and `captureEdits` data path.** A named session stores its `calibration` (`RollCalibration`) in `immage.shootingSessions`. App.tsx gates reference setup in the shared Negative panel on `shootingSessions.filmScanning` and the active roll session. In Tethering it renders the disabled save action and ordered missing steps from `referenceMissing` before the first conversion. In the **Film scan** card, **Save reference** calls `shootingSessions.calibrate` with `buildRollCalibration(values, current.path, negFrame)` once `referenceMissing(values, negFrame)` is empty (converted photo with picked `negBorder`, picked `negArea`, and a non-full crop). The card exposes the saved filename in a live status region. At shutter (`takeOmPhoto` in `App.tsx`), if `entry?.filmScanning` and `isReference(entry.calibration)` hold, `reference` is included (legacy calibrations without boxes/crop are omitted) and `shotCrop` resolves as `crop ?? reference?.crop ?? null` (live-view guide wins over reference crop). When either `shotCrop` or `reference` is non-empty, `takeOmPhoto` writes `{ crop: shotCrop, calibration: reference }` under `immage.captureEdits:<folder>/<filename>` and flushes settings before returning. When `OmPreview` invokes `onPrepareCapture(filename)` (`prepareOmCapture` in `App.tsx`), a capture with a stored `captureEdits` key is opened via `openFile(..., keepTethering = true)`, which runs `applyCaptureEdits`: it bypasses `crop`, applies `calibration` via `negPicked("border", calibration.border ?? area, true, calibration, area)` (taking `calibration.params` directly via `calibrationApplyPlan` without re-sampling), applies `crop`, saves the edit via `s.saveForPreview()`, and deletes and flushes the `captureEdits` key. `prepareOmCapture` then re-reads `meta` and publishes the updated `ImageEntry` before `OmPreview` sets `review` and mounts `CaptureReview`.

### Culling preview strategy

| File type | Fit preview | 100% detail |
|---|---|---|
| Unedited JPEG (`.jpg`, `.jpeg`, `.jpe`) | Decode the main JPEG with decoder downsampling when possible, apply EXIF orientation, and resize to Fit. Use the thumbnail render pipeline for unsupported JPEGs and those with an ICC profile or non-sRGB EXIF color space. | Render at native resolution. |
| Unedited RAW (ORF, ARW, CR3, NEF, DNG, and others) | Extract the largest usable embedded camera preview, apply orientation, and shrink it if needed. A smaller camera preview retains its native dimensions and scales for display. Use the thumbnail render pipeline if extraction fails or the preview is unsuitable. | Use the embedded preview only when it is at least the processed size (`dt_image_get_final_size`), brought down to that size, so compare views that scale each photo by its own pixels line up. Otherwise render at native resolution. |
| Edited RAW | Render with edits by default. With **Camera previews** enabled, use the same embedded preview path as unedited RAWs and fall back to the edited render. | Render at native resolution with the photo's edits. |
| Edited JPEG | Render the Fit preview with the photo's edits. | Render at native resolution with the photo's edits. |
| Other supported formats (TIFF, PNG, HEIF, and others) | Use the thumbnail render pipeline. | Render at native resolution. |

Auto advance (`immage.cullingAutoAdvance`, a toolbar toggle in GridCulling.tsx) moves the
lightbox on after the `rate`, `label`, `togglePick` and `toggleReject` keys (and `K`/`B` during review), never after
a click. `autoAdvanceTarget` and `autoAdvanceStep` in culling.ts decide: in Single mode they take the next photo in
`direction.current` from `images` before the change; in Compare mode they step through `cv.strip` and, when going
forward past the last frame, signal `reviewedNext()` to mark the set reviewed and open the next unreviewed set. They
return null when off, on a key repeat, for a remote photo, or at the end of the Single list. If the change drops the
photo from a filtered list, the lightbox has already moved to the target, so the `fallbackPhoto` effect finds the shown
photo still in the list and does not step again.

Fit requests the longer viewport dimension in device pixels. The grid
thumbnail can appear immediately as a placeholder. Fit checks the lightbox's
bitmap cache and then Immage's disk cache before requesting an engine frame.
The disk cache uses the original and sidecar stamps, virtual-copy version,
and requested size. Source-based Fit previews have their own cache keys
within the thumbnail cache. The edited-RAW camera mode has its own bitmap,
in-flight, and disk cache keys. Rendered previews of edited photos are `edit-` cache entries, prepared ahead after editing (`editedPreviews.ts`). The frame reply does not wait for JPEG
encoding or the disk write.

Read-ahead uses the filtered grid order and the last arrow direction. It
prepares Fit previews one at a time and can join a matching in-flight request
when the user moves to that photo. If the next photo is edited, read-ahead
is scheduled as soon as the current Fit preview is ready. Otherwise it waits
180 ms for navigation to settle. Native detail is requested on demand.

[Lightbox](../../src/GridCulling.tsx) · [Rust thumbnail commands](../../src-tauri/src/library_cmds.rs) · [Engine preview implementation](../../../engine/library.c)

The [Auto Cull model decision tree](diagrams/auto-cull.svg) ([Excalidraw scene](diagrams/auto-cull.excalidraw)) covers setup, Measuring, grouping and the optional eye pass. See [Auto Cull analysis](auto-cull-analysis.md) for cache behavior and timing diagnosis.

### Auto Cull review

`stackGroups` in `library.ts` finds each photo's files: the camera RAW, the
files beside it, and the DNGs and JPEGs named with Immage's endings
(`_raw-denoise`, `-removed`, `-enhanced`, chained and numbered), traced to the
one RAW of that name in the same folder. The grid and filmstrip show the most
finished DNG as the cover (`coverPartners`). Auto Cull works on the RAW:
`cullStackPartners` and the review's stacks (`originalPartners`) are headed by
it, as a review drops a set's other files. `scopeFor` sends companions as backing targets and marks a scope item
as starred if any member has a positive rating. The planner protects starred
items from automatic rejection before evaluating closed eyes. Review uses
the saved backing targets for stack membership. Single and Compare render the
selected file while keeping Auto Cull navigation and decisions tied to the head.

#### Unfinished culls

`Store::unfinished` (cull_store.rs; command `cull_unfinished`) lists the sessions
in state planned or undone, newest first, leaving out unwritten ones and those an
Apply or Undo is writing. It reads only memory: set and reviewed counts come from
the effective sets, and the folder is the `folder:` key's, else the deepest
folder holding every decision's path (`nested` when some photo is below it). A
review edit writes only the review file, so `updatedAt` is the later of the
session's time and the review log's.

The page keeps the list in `cullStore.unfinished` (`loadUnfinished`, the latest
request wins and a failure keeps the last list), read at startup and when a
review opens, changes or closes, a run, Apply or Undo ends, or a cull is discarded.
`CullUnfinishedList` draws it at the top of the Culling card and `FolderTree` a
ring per `folder:` cull; the pure rules (status, order, whether a selection's
folder can show it, rings) are in cullModel.ts. Drive state is asked with
`folderVolumes` only while the list shows. Folding it (`immage.cullUnfinishedOpen`)
leaves the shown folder's own row, and Show all scrolls within a fixed height.
The list also shows over an open review, where Resume goes on with that review
and Discard closes it, and during a run or Apply, with both buttons disabled.

Resume (`resumeCull` in App.tsx) reads the session, opens its folder as the tree
does, then shows that plan and opens the first set not reviewed. `pendingResume`
keeps the folder's own restore effect from showing another cull meanwhile, and is
dropped when another folder is opened; the plan is shown only over its own folder
(`planIsOf`). Show folder uses the same ref with no session, so no review is
restored over the folder. The card's Resume review box remains only for the shown
folder's applied cull, whose Undo is reached there.

The page files for editing a cull by hand and reading its decisions, beside the Auto Cull page row under Rust layer ([CullReviewBar.tsx](../../src/CullReviewBar.tsx), [cullModel.ts](../../src/cullModel.ts) and the others there). The rules are the backend's `cull_review.rs`; the page only sends `cullEdit` commands and merges the replies.

| File | Responsibility |
|---|---|
| [cullEdits.ts](../../src/cullEdits.ts) | The page's side of editing a cull's sets. `runEdit(edit)` sends one `cullEdit` (the backend, cull_review.rs, runs it as one history entry), merges the reply through `cullStore.applyEdit`, keeps the grid's cursor and selection, and says what happened in a toast (`toastOf`, `labelText`) and the live region. Also `undoEdit`, redo and jump, `targetIds`, `membersOf`, `bestOf`, `neighbor`, `holdTarget` (the Compare view's right-hand photo), `carryOver`. It reaches the grid only through `ReviewBridge` (`setBridge`), so it knows nothing of React. Whole-set actions take a list of sets and send one edit, so one Undo takes each back: `keepSets`, `bestOnlySets`, `rejectSets` (`setStatus`), `dissolveSets` (`move` to single), `mergeSets` (`merge`, or `mergeMany` for three or more). `cullStore.picked` holds the sets picked with Ctrl or Cmd on their cards, apart from the photo selection, which is held to one set; `setTargets` and `targetIds` read it, and moving to another photo clears it. `dropSets` runs a set drag: it asks through the merge dialog unless `immage.cullMergeConfirm` is off (cullDefaults.ts), and always asks for three or more. |
| [CullGroups.tsx](../../src/CullGroups.tsx) | The By set grid's bands, set cards and drawer header, drawn over `arrangeCompact` (cullModel.ts). Until a cull is applied, `ReviewArg.sections` splits the grid into To review (sets not reviewed, then blurry and closed-eyes photos in no set until they are checked), Reviewed, and No look-alikes; `SECTIONS_FOLDED` start folded, and a Show chip opens them all. The section headers (`dockedRows`) are drawn in one layer, `.cg-docks`, with `position: sticky`, so they stay at the grid's top and bottom edges, stacked there in order so that none covers another; spacers place them, since sticky keeps an element's margin inside the layer. Code that scrolls a row into view must leave `dockInsets` free. A click on a header folds or opens only that section, whatever Focus mode says; Alt opens it alone (`toggleSection`). During a drag, a folded one (`data-folded`) opens when the drag rests on it (photoDrag.ts `Springs`, `springSection`). Folding or opening a section scrolls by `sectionScroll`, and the grid is empty only when it has neither photos nor section headers. `underGrid` gives the selection bar its own strip below the grid and keeps the toast and the activity lines above the docked headers; By set does not show a finished run's line. `focusSet` opens a folded section before it scrolls to a set in it. `blurChecked` and `eyesChecked` last until Immage closes; only the blurry photos are a stop of the lightbox and count in the progress. |
| [cullActions.ts](../../src/cullActions.ts) | Every review operation as one list (`actions(cursor, anchor)`, `Action`) with its key, for the More menu, the frame's context menu and the "Ask for anything" search (`search`). Built for the frame at the cursor and its targets; items that do nothing there are off, not missing. Used by CullMenus.tsx. `setActions(sets)` is a set's own menu, in groups, for one set or every picked one. |
| [cullKeys.ts](../../src/cullKeys.ts) | The review's keys as pure functions: `cullKey(event, ctx)` returns a `CullKey` or null (Tab, plain Enter, the app's own letters and Alt chords are never taken; `OWN`), plus `lightboxKey`, `frameStep`, `digitOf`, and the `KEY_SHEET` for the key sheet. `verify/cull-keys.test.mjs` fails when an app key collides. |
| [useCullKeys.ts](../../src/useCullKeys.ts) | `useCullKeys(enabled)` installs `cullKey` as a capture listener on `window` while the keyboard is in the By-set area (`inArea`, `data-cull-area`; `reviewTakes`), so a consumed key never reaches App's handler. A press on the review bar, or select all, keeps the keyboard there; a focused button of the bar keeps its arrows, Home, End, Enter and Space. While the selection or tray bar shows, the keys written on it are the review's wherever the last press was (`keyFor`). Fields, menus, dialogs and the lightbox keep their keys. |
| [useCullReview.ts](../../src/useCullReview.ts) | `useCullReview` wires the grid to the review: gives cullEdits.ts its door to the grid (selection, keyboard cursor, photos on screen), mirrors selection and cursor into `cullStore`, holds the selection to photos on screen and opens the set the cursor is in. Called by App.tsx and the review harness. |
| [cullLightbox.ts](../../src/cullLightbox.ts) | The lightbox's Compare view during a review, pure: `compareView` (1–6 panes with Best anchored in pane 0 and remaining frames paged, `RightTag`), `compareGrid` (grid cols/rows for 1–6 panes), `stepAllFrames` (all frames in `strip` that arrows walk in Compare), `rejectStep`, `nearestKept`, `paneSize`, and the `LIGHTBOX_VIEW_KEY` / `INSPECTOR_OPEN_KEY` settings with `parseLightboxSplits` (migrating legacy `single`/`compare`). Drawn by GridCulling.tsx and LightboxCompare.tsx. |
| [cullError.ts](../../src/cullError.ts) | `errorText(e)`: the Rust side names its own refusals by a `cull.error.*` key so they read in the user's language; any other error (engine, disk) is shown as sent. Used by CullReviewBar.tsx and cullEdits.ts. |
| [cullFactor.ts](../../src/cullFactor.ts) | `factorText`: one line of a decision's "Why" in the user's language, from the planner's id, variant and arguments (`num*` arguments are formatted for the locale); the planner's English text is used only for sessions stored before ids existed. Used by CullInspector.tsx. |
| [cullNotify.ts](../../src/cullNotify.ts) | `notifyCullEnded` and `askNotifyPermission`: when a run ends in a background window, the taskbar entry asks for attention and the system shows a notification (`wantsAttention`). The window and notifier come in through `NotifyApi` for tests. The only file that uses `@tauri-apps/plugin-notification`; called from `runCull` in background.ts. |
| [CullEditDialogs.tsx](../../src/CullEditDialogs.tsx) | The review's modal dialogs: merge two sets (best frame preselected), how many frames a set keeps, `ApplyDialog` (what Apply does with the user's changes), and the keyboard sheet. `CullDialogs` draws whichever `cullStore` names. Each focuses its primary button, keeps Tab inside, closes on Escape and gives focus back to what opened it; `Modal` is also Keyword keepers' shell. |
| [CullReviewBar.tsx](../../src/CullReviewBar.tsx) | The review of an Auto Cull, one bar at the top of the Library grid while a plan is shown (it takes the place of the old review card). `barStage` (cullModel.ts) picks its state: nothing checked (Start review, Apply suggestions…), some checked (Resume at set N, Apply…), every set checked (Apply…), applied (Done, Undo) or a plan with no sets (Apply…). It owns Apply and Undo (`cullBarActions.ts` + `runCullApply`, with the progress line and thin bar; tested by `verify/cull-apply-ui.test.mjs`), the Show chips (Blurry and Duplicates after Reject; Closed eyes in a menu on the Reject chip, `REASONS`), the More menu (undo and redo, History, Rules for every set, Folder order or By set, Run Auto Cull again) and Close (Keep for later, or Discard through `discardReview`). Its menus are portals placed by `useCardMenu`. Apply always opens `ApplyDialog` (CullEditDialogs.tsx). It sits outside the grid's `data-cull-area`, so the review keys do not reach its buttons. |
| [cullBarActions.ts](../../src/cullBarActions.ts) | `createCullBarActions`: Apply and Undo action helpers for `CullReviewBar.tsx` (defaults persistence, `runCullApply` orchestration, skipped-item and error note formatting, and session refresh), extracted so `verify/cull-apply-ui.test.mjs` can exercise them without mounting the bar. |
| [CullSetStrip.tsx](../../src/CullSetStrip.tsx) | One segment per set in display order, filled when checked, the open set outlined, and a wider last segment for the Blurry photos stop when there is one; each segment opens its stop in Compare. Used by the review bar (`openSetCompare`) and by `LightboxCompare` (`goToSet` in GridCulling.tsx). |
| [CullMenus.tsx](../../src/CullMenus.tsx) | The review's menus, one open at a time (`cullStore.menu`): the move menu, the frame menu (Shift+F10 or the Menu key) and a set's menu. `CullMenus` places them on screen, with Up and Down between items, Escape and an outside click to close. Items come from cullActions.ts; thumbnails use FrameImage.tsx. `SetMenu` lists `setActions` for `menu.sets`; it opens at the pointer on a right-click (`openSetMenu`), under the `...` button (`end`), or under the card for the keyboard (`setMenuFrom`). |
| [CullTray.tsx](../../src/CullTray.tsx) | `ReviewOverlays`: the toast that says what an edit or Keyword keepers did, with Undo (`TOAST_MS`, 9 s; `ToastOverlay` shows it alone in Folder order), the tray bar for picked-up photos, the selection bar for two or more, and a polite live region. All are absolutely positioned over the grid so none moves a band or tile. |
| [LightboxCompare.tsx](../../src/LightboxCompare.tsx) | The culling lightbox's Compare view for a plan under review: 2 to 6 panes arranged by `compareGrid` under a shared set/stop count and active filename header, one zoom and scroll (`ZoomAnchor`, `fitIn`; N-pane offset math in [compareAlign.ts](../../src/compareAlign.ts)), the set's frames in a strip, and per-pane filename selector, crispness score, and `CullDecide` controls. The active pane (`subject`, matching `head`) is highlighted (`--accent`); clicking an inactive pane activates it without toggling zoom, while clicking the active pane toggles Fit/100%. GridCulling supplies the toolbar actions (including the 1–6 Splits slider, Auto advance, Inspector toggle, and Full screen toggle). Compare centers the zoom controls between **Previous** and the review controls and shows `CullSetStrip` in the footer. Each pane loads the cached preview, else a render at `comparePreviewSize`, and the full photo when zoomed in. Drawn by GridCulling.tsx; its choices are in cullLightbox.ts. |

### Export

| File | Responsibility |
|---|---|
| [exportSettings.ts](../../src/exportSettings.ts) | Export `Settings`, presets (built-in, local, shared file) and frame items (borders, keylines, captions). `FormatSupport`, `availableFormats`, `bitDepths(format, support)` and `withSupport` filter the formats and bit depths by what the engine can write; `withSupport` shows an unavailable saved format as JPEG without rewriting the saved settings. HDR output is a `ColorSpace` (`pq_rec2020`, `hlg_rec2020`, `pq_p3`, `hlg_p3`, darktable's PQ/HLG output profiles) plus `pqPeak` in nits: `canHdr` offers it for AVIF, HEIF, JPEG XL and PNG (the formats darktable marks as HDR with CICP and light levels) at 10 bits or more and never with AI upscale, whose model renders SDR light; `withSupport` shows an HDR space on another format as the SDR space with its primaries. The dialog shows it as an HDR row (`hdrMode`, `withHdrMode`) over the color space row. The engine (`export_export`) maps the names to darktable's profile types, refuses an HDR space for DNG, positives, previews and upscale, and sets the request's `pq_peak` with `dt_ioppr_set_thread_pq_peak_nits` around the export (thread-local, so concurrent exports keep their own; reset to 0 after, which is darktable's export setting, 1000 nits). The command line mirrors the rules in `cli_process.rs` (`HDR_FORMATS`, `sdr_of`). `movePreset` is the pure reorder of My Presets (array order is display order in `export-presets.json`); `savePresets` runs saves through a serial queue (`serialQueue`) because every save writes the same temporary file, and a failed save rejects only to its own caller. |
| [useExportFormats.ts](../../src/useExportFormats.ts) | Asks the `export_formats` command once, when the Export dialog first opens, and keeps the promise for the session (a failed query is asked again next time; until it answers, and if it fails, every format is offered). |
| [exportTokens.ts](../../src/exportTokens.ts) | File name and caption tokens. |
| [exportResult.ts](../../src/exportResult.ts) | `exportSummary(reply, total, album)`, the finished job's translated text. The folder comes from the paths written (`writtenFolders`), not from the dialog's destination: one is named, several are counted. `ExportDialog` adds the Show in file manager action. |
| [ExportDialog.tsx](../../src/ExportDialog.tsx), [ExportFrame.tsx](../../src/ExportFrame.tsx) | The Export dialog, its live preview, the Immich target; the Frame & Captions editor. A generative removal's preview exists only as a canvas in the page, so `App.tsx` passes `unsavedRemoval` and the dialog says that the export leaves it out and offers to save it. The dialog asks what an export needs (the upscale model, names that clash), hands it to `runExport` and closes. My Presets reorder by pointer events (HTML drag and drop is taken by the window file drop): a press becomes a drag past `SLOP` (photoDrag.ts) and captures the pointer then; the click after a drag is swallowed once by a short-lived window capture listener; Escape is caught in the window capture phase so `useDialogFocus` never sees it; the list auto-scrolls near its edges on a timer; Alt+Up/Down moves a focused row and announces it. The lifted row and landing line reuse the Module order `.order-*` styles. |
| [ExportFilenamePattern.tsx](../../src/ExportFilenamePattern.tsx) | The export file name field: `TokenPattern` with the export `TOKENS` and its suggestion list. A thin wrapper used by ExportDialog.tsx. |
| [NumberField.tsx](../../src/NumberField.tsx) | `NumberField`: a number input kept as typed (so "5" on the way to "5128" is not clamped to a minimum of 16, nor "-" or "0." lost). A value in range is applied as typed; leaving the field or Enter applies the clamped value (`min`, `max`, `integer`). |

### Print

| File | Responsibility |
|---|---|
| [print.ts](../../src/print.ts), [PrintPanel.tsx](../../src/PrintPanel.tsx) | The Print panel (`RightMode` `"print"`, the rail's last button under Export, ⌘P): settings kept in the settings store, PDF papers, the page `layout()` and the Cells grid `cellsLayout()`, the requests for `print_photo` and `print_sheet`; the soft proof (`applyProof`), which App.tsx keeps on across panels (S, the `Soft Proof:` badge) and follows with `Session.redraw()`. Design and verification in [print.md](print.md). |

### Books

| File | Responsibility |
|---|---|
| [books/BooksView.tsx](../../src/books/BooksView.tsx) | The Books view, lazy, over the whole window under the title strip (`booksOpen` in App.tsx, `.books-slot`; the rest of the window is `inert`). The shelf of covers, the new-book dialog (Photo › New Book from Selection, `new-book`), delete with Undo. |
| [books/BookEditor.tsx](../../src/books/BookEditor.tsx) | The editor. Every change is one `book_apply` of `BookOp`s on the revision it saw; Rust rebases onto a newer revision (an assistant's) and reports what it dropped. Undo is a stack of whole books put back with `book_put`; a 1 s `book_revision` poll reads an outside change and makes it one Undo step. Menu Undo/Redo arrive as the `books-menu` window event. |
| [books/photoDrag.ts](../../src/books/photoDrag.ts), [bookEdits.ts](../../src/books/bookEdits.ts) | Moving photos. `photoDrag` follows the pointer on the window with a ghost and a label pill; it hit-tests frames, pages, the cover, list spreads and the photo row (`DropTarget`), using the saved geometry (`DragHost.slotAt`) so a live preview cannot change the target under the pointer. Holding at the book's edge turns the page (a ring, then `DragHost.turn`). BookEditor is the host: `mark` outlines targets, `preview` shows a grow or fill as ops applied to a copy (`bookApply.ts`, then `bookLayout.ts` geometry), `drop` sends the ops `bookEdits.ts` builds (`placeOps`, `moveOps`, `removeOps`, `dropOnPageOps`, `layoutOps`). There are no empty frames: every op sets whole pages, as Rust requires. |
| [books/bookLayout.ts](../../src/books/bookLayout.ts), [bookApply.ts](../../src/books/bookApply.ts) | TypeScript copies of `books_layout.rs` `geometry` and `apply`, used only to draw previews (the dock's tiles, a grow before the drop) and by the harness's fake API. Rust stays the authority; `verify/books-model.test.mjs` checks the copy against the geometry Rust wrote for the harness fixtures. |
| [books/SpreadList.tsx](../../src/books/SpreadList.tsx), [LayoutDock.tsx](../../src/books/LayoutDock.tsx), [PhotoStrip.tsx](../../src/books/PhotoStrip.tsx), [BookInspector.tsx](../../src/books/BookInspector.tsx), [CheckMark.tsx](../../src/books/CheckMark.tsx), [BookClosed.tsx](../../src/books/BookClosed.tsx), [bookFlip.ts](../../src/books/bookFlip.ts) | The editor's parts: the spreads list (pointer reorder, `move_spread`), the layout dock (hover preview) and its larger named copy in the Spread tab ([BookLayoutPicker.tsx](../../src/books/BookLayoutPicker.tsx)), a selected photo's size, fit and stacking ([BookFrameControls.tsx](../../src/books/BookFrameControls.tsx)) and its frame moved or resized on the page ([bookFrames.ts](../../src/books/bookFrames.ts): snapping, then `set_frames`, which makes the page `Layout::Free`; overlapping frames get a white print edge, `Item::Photo.border`), the book's photo row, the inspector's tabs, the check marks (octagon, triangle, circle), the closed 3D cover, and FLIP glides for moved photos. All sizes are fixed by the editor's grid, so nothing moves as they change (`verify/books-shift.test.mjs`). |
| [books/BookStage.tsx](../../src/books/BookStage.tsx), [BookPage.tsx](../../src/books/BookPage.tsx) | The open book: pages drawn from `BookGeometry` (Rust's boxes and crops, in mm), the leaf turn (CSS rotateY, none under reduced motion), each binding's fold shade, page edges, boards and staples (`BINDING_LOOK`). Sizes come from a ResizeObserver on the stage, so nothing around it moves. |
| [books/bookThumbs.ts](../../src/books/bookThumbs.ts) | Pictures by path: the disk cache's 240 px thumbnail, else `book_photo_id` (the engine's handle for the path) and the grid's `thumb`. Four at a time, kept per path and size. |
| `books_render.rs`, `books_proof.rs` | The one page renderer: `page` draws a page of `books_layout::geometry` at any px/mm, at the trim or with the bleed; `spread` joins two for assistants. Photos come in as RGB (this file reads no photo) and are sampled bilinearly through their crop, so a photo across the spread meets itself at the fold. Words are shaped and wrapped by cosmic-text in the bundled Source Serif 4 and Inter (`include_bytes!` from `src/books/fonts`; books.css loads the same files as "Immage Book Serif/Sans"), with the system's fonts as fallback for other scripts; `text_mm` matches BookPage.tsx's `textMm`. `book_page_picture` (books_proof.rs) draws a page as JPEG for Proof (bookProof.ts, two screen pages and one print page at a time; BookPrinted.tsx's loupe asks at 300 ppi after the pointer rests): photos at the next 120 px step from the thumbnail cache (`cache::refresh` names), else the engine's `thumb`, kept there; drawn pages kept in memory (160 MB) by a hash of the page's items, size and each photo's cache name. |
| `books_export.rs`, `books_pdf.rs`, [books/BookExport.tsx](../../src/books/BookExport.tsx) | Print files. `TARGETS` lists each printer's file shape (Lulu: pages PDF with the bleed all round plus a cover spread whose spine is `pages / 444 + 0.06` in; Prodigi and Peecho: one PDF at the trim, covers first and last, even; any printer: PDF/X-4 or JPEG pages), its trims, page ranges per binding, safe margin and the page its rules came from (notes/photobooks-printer-specs.md). `check` gives what stops a target (size, binding, pages) and what to warn of; `export` draws each page once at 300 ppi through `books_render::page` (photos at print size from the book's print copy, else the engine, never cached) and `books_render::sheet`/`strip` for the back cover and spine. `books_pdf.rs` writes the PDF by hand: one DCTDecode JPEG per page with an ICCBased sRGB profile it builds itself, MediaBox, BleedBox and TrimBox, and for PDF/X-4 the XMP packet and an output intent naming GRACoL 2006. Progress goes out as `book-export-progress`. |
| `books_media.rs` | A book's own copies of its photos, so it stands alone: `<book>/photos/<key>-s.jpg` (screen, 2048 px), `<key>.jpg` (print, its largest place at 300 ppi in 600 px steps, 2400 to 7200) and `<key>.json` (the `cache::edit_stamp` of the original they came from). `key` hashes path and version. `request` queues a book on the one `book-photos` thread (book_read, book_create, book_apply, book_put, book_duplicate and book_restore ask); `sync` draws screen copies of every readable photo first, then print copies, through the engine's `thumb`, emits `book-media` per copy, and removes copies no version of the book names. `states` gives the view's `media` (saved, saving, offline, missing); a photo with a copy is never missing to the checks. `pick` chooses the copy for a size (books_proof.rs). Duplicating a book copies its photos. Page side: bookMedia.ts reads copies with `book_photo`, decodes them ahead of the pages, and BookStage.tsx waits (up to 400 ms) for a view's copies before turning to it. |
| `books_mcp.rs`, `books_pictures.rs` | The assistant's book tools in `immage mcp` (`TOOLS`, `tool_list`, `INSTRUCTIONS` appended to mcp.rs's). `Router::call` (mcp_window.rs) asks `Headless::books` first, so the window link never sees them and they work with Immage closed. Refused unless `native.assistant-library` is "on" and `native.assistant-folder` holds a folder, both written only by `assistant_library_set`, which asks in native dialogs from Rust (the folder, then an Allow question naming it); `Scope` is that one folder, and paths must be under it (canonicalized, so `..` and links cannot leave it). The Folders card grants nothing; `current` counts only inside the folder. Photos are read by a second engine on a `Private` copy, started on first need. Photo ids are a hash of path and copy, so they hold across sessions. `edit_book` translates printed page and spread numbers to `PageRef`s and ids, applies all ops to a copy and writes once with `before_assistant`; a stale `base_revision` is refused. `check_printers` is books_export.rs `targets_for`, `list_versions` / `restore_version` / `duplicate_book` the `Store`'s own. `draft_book` is books_smart.rs `draft_with` over `Owner`s built from the import rows and faces.sqlite (`books_analysis::faces_of`, only with `ai.faces.enabled`) and insights measured from the private engine's 1024 px render into the shared insight cache (re-opened before saving, so the window's entries stay); no subject finder, eye model or suggested keywords, and it returns without a book after `MEASURE_TIME`. `list_people` and find_photos' `person` read faces.sqlite. `export_book` is books_export.rs `export_into` with `Sources.render` on the private engine (in scope only), into `immage.books.exportFolder`. `delete_book` / `undelete_book` are the `Store`'s; `list_books` lists `Store::deleted`. `open_in_immage` writes `books/.open`; App.tsx polls `book_open_request` every 3 s and passes `show` to BooksView. Pictures are re-encoded RGB JPEGs, no metadata. |
| `books_chat.rs`, [books/BooksChat.tsx](../../src/books/BooksChat.tsx), [books/chatModel.ts](../../src/books/chatModel.ts) | Chat in Books, for local models only. `books_chat_send` checks `books_cmds::library_now` (the switch on and a folder allowed; "library-off" otherwise) and `local_base` (loopback hosts only: `localhost`, 127/8, `::1`; no redirects followed), then runs a turn on a thread of its own: `McpChild` is Immage's own program as `immage mcp` (`assistant_window::own_program`), started on the first message and kept for the chat, spoken to in newline JSON-RPC (`initialize`, `tools/list` filtered to `books_mcp::TOOLS`, `tools/call`); `Conversation` is the OpenAI-compatible `/chat/completions` history with the server's `instructions` as the system prompt; `run_turn` loops model step, tool calls, results, up to `MAX_CALLS` (25) calls a message, answering every call in the history even when stopped. Tool pictures go to the model as a following user message of `image_url` data URIs only with `sees_pictures`, at most `MAX_PICTURES` a step, and are stripped from history at the next message. Each step is a `books-chat-event` (`ChatPayload`: turn plus `ChatEvent` text, tool, toolDone with a `ToolSummary`, done, error). `books_chat_stop` sets the flag the HTTP and MCP waits poll; `books_chat_reset` drops the session (killing the child); `BooksChat::quit` runs at `RunEvent::Exit`. `books_chat_models` is `GET {base}/models`. The page keeps its settings in `immage.booksChat`; the drawer is mounted by BooksView over both the shelf and the editor. The ignored test `ollama_probe` runs one real read-only turn against Ollama. |
| `books_insight.rs`, `books_smart.rs`, `books_analysis.rs` | The smart draft. `books_insight.rs` turns an analysis preview into an `Insight` (stored on `PhotoRef.insight`, serde-default, so older books load): cull_measure.rs's crispness, peak, tone and merit and fingerprint, mean L*, near-black and near-white shares, and once the subject finder ran (cull_cmds.rs `subject_mask`: faces, then BiRefNet) the subject's box in the photo's own frame, its crispness and its visibility: the L*a*b* difference between the sure-subject pixels and a ring round its box, with the color part weighed down in the dark, so a dark bird on a dark blue sky scores low. A subject box is used only while the photo's edited aspect matches the preview's (`subject_for`). The insight cache is one JSON file keyed by path, version, size and mtime. `books_analysis.rs` runs the job on the shared analysis queue through cull_queue.rs (background priority, `give_way`): measure every photo (preview, `measure`, the engine's `meta` for capture time and edited size), then the subject in rounds of `subject_wanted`: the photos a draft of the book would use that were not looked at yet, best by `rank` first (`score` held down to 0.6 below a 1600 px long side, so an original beats its small copy and a clear small photo still beats an empty large one); a round after a photo fell out on what its subject showed names its replacement; 80 in all at most, emitting `book-analysis-progress`. An insight measured again (a new `VERSION`) keeps the subject findings of the same file (`Cache::older`, `carry_subject`). `books_smart.rs` is pure: `judge` (too dark, blown out, soft by cull_plan.rs `soft_verdict` in Rescue, no subject and soft, subject hidden); `score` (a measured subject's own crispness, else the frame's peak standing in for it, so a crisp hawk on a plain sky is crisp; held down for a small, hidden or missing subject); look-alikes by cull_group.rs's Hash tier, each set split again by color layout (`Insight.layout`, cull_features.rs `color_layout`), since a plain sky's fingerprint matches anything; `same_scene` (within 20 minutes and a layout distance under 0.10, or under 0.06 without capture times); `choose` (best first: 0.7 for each photo kept within two minutes, 0.35 for a second photo of a scene and almost nothing for a third, and almost nothing for a photo with no subject once there is one for each section); `separate` (no two of a scene on following pages); sections at a new day or a three-hour gap; the cover whose subject stays above the title; across spreads only where `across_focus` finds a crop with the subject whole and outside the central 12% band; pacing (full when books_layout.rs `full_fits` and sharp enough, for the strong and after two bordered pages, at most two running; two to a page for quieter or small photos of one stretch, never of one scene); the title page, openers, a time caption every fourth bordered page and the closing page; and a reason per spread from the measurements. books_layout.rs `full_fits` lets a full page crop to as little as 45% of a photo when its subject box stays inside with 4% room; bordered and two-up pages use a 7% margin, the bordered photo and its caption placed at 42% of the free height; `retitle` keeps page 1 opening with the title on `SetTitle` (bookApply.ts and bookLayout.ts copy both). `normalise` is the auto-fix after a draft (`Scope::All`) and after each `book_apply` (`Scope::between`: only spreads and pages the change touched, never a spread whose focus the owner set in that change): subject off the fold or a page of its own, soft full page to border, blank spreads to the page rule, Lift for a book that just became dark; `BookApplied.fixed` and `BookDrafted.fixed` say what it did (`FIX_WORDS`, en.json `books.fixed.*`). `book_eligible` lists the photo files in the folders of the book's photos (read-only, offline folders skipped) with the cache's insights and `why_out`. |
| `books.rs`, `books_layout.rs`, `books_cmds.rs` | The store (one folder per book, atomic writes, a version kept on every write, a per-book file lock with a 2 s wait), the layout (the one place pages are laid out; full falls back to border below 60% kept, computed and never stored), edits and checks. The commands are async and run on the blocking pool; only `book_sizes` is answered from memory. |

### Immich and plugins

| File | Responsibility |
|---|---|
| [localSearch.ts](../../src/localSearch.ts) | The local search source: queries over the metadata cache and, once the CLIP model is installed, text and image similarity; paging and the "Show more like this" image query; tested with `clipStatus.ts`, `useExportFormats.ts`, and `assistantInfo.ts` by `verify/search-export-assistant.test.mjs`. |
| [clipStatus.ts](../../src/clipStatus.ts) | Whether the local CLIP package is installed (`search_status`'s `model_installed`), asked by App after the first paint, when Preferences closes and during a download; decides Find's Smart switch, its CLIP tip (`smartAvailable`, `clipTipVisible` in findModel.ts) and Show more like this |
| [combinedSearch.ts](../../src/combinedSearch.ts) | Frontend-only coordinator over independent sources (local, Immich): each keeps its own results, errors and pagination; it knows neither backend, callers pass adapters. |
| [searchIdentity.ts](../../src/searchIdentity.ts) | Merging a local and an Immich result only on an exact indexed local path (Immich mapping canonicalizes the file); virtual copies stay separate. It is path identity, not proof the bytes are equal. |
| [immich.ts](../../src/immich.ts), [ImmichPrefs.tsx](../../src/ImmichPrefs.tsx) | Search, remote assets as `ImageEntry`, path maps from Immich to local files; the search itself is driven from Find; connection settings (from the immporter). Tested by `verify/immich-prefs.test.mjs`. |
| [plugins.ts](../../src/plugins.ts), [PluginPrefs.tsx](../../src/PluginPrefs.tsx) | Edit In program discovery and configuration, built-in presets and custom strategies, and return settings. |
| [EditInChoiceDialog.tsx](../../src/EditInChoiceDialog.tsx), [editInChoice.ts](../../src/editInChoice.ts), [photoCraftStatus.ts](../../src/photoCraftStatus.ts) | The shared chooser renders the eligible modes and refusal reasons. The planner combines stored preferences with preflight facts. Status formatting translates native handoff results. |

[canvasLayers.ts](../../src/canvasLayers.ts) preserves canvas allocations when dimensions
match and tracks immutable frame identity to skip repeated uploads. A fitted
CPU frame copies the sharp canvas into the base instead of uploading its bytes
again. External writes on photo/crop reset clear the tracked identities. Layer
placement skips unchanged styles and navigator/crop placement snapshots.
Navigator drawing runs in a deferred task and checks the session and base frame
identity before drawing, so replacement frames cancel obsolete work.

### Preferences, histogram, probe, performance

| File | Responsibility |
|---|---|
| [settings.ts](../../src/settings.ts) | The synchronous settings store every module uses in place of `localStorage` (`get`, `set`, `remove`, `keys`), over an in-memory copy. Changes go to Rust (`settings_set`) in batches about 250 ms apart, flushed before relaunch and Quit. Copies the web view's `localStorage` in once, marked `immage.settings-migrated`. `ready` resolves when loaded; there is no top-level await, because the pixel worker bundle reaches this module through perf.ts. |
| [Preferences.tsx](../../src/Preferences.tsx), [prefsSearch.ts](../../src/prefsSearch.ts), [PrefsUI.tsx](../../src/PrefsUI.tsx) | The Preferences dialog and its `load*`/`store*` pairs; live cross-tab search (`normalizePrefSearch` / `filterPrefEntries` in `prefsSearch.ts`, jumping to and highlighting the target row/card); `PrefCard`, `PrefRow`, `PrefSwitch`; `ABOUT_LINKS` (homepage, Discord, GitHub icons under the sidebar version). |
| [CullLearnPrefs.tsx](../../src/CullLearnPrefs.tsx), [cullLearn.ts](../../src/cullLearn.ts), [cullLearnModel.ts](../../src/cullLearnModel.ts) | Auto Cull learning controls and status in Preferences. The page snapshots consent when it queues a review and checks it again at dispatch. The backend also checks the persisted setting before capture and model use. |
| [BackupDialog.tsx](../../src/BackupDialog.tsx) | Preferences > General > Backup: the Back Up and Restore dialog (opened from the Backup row in Preferences.tsx). Lists the parts the backup holds, including Auto Cull learning, with sizes; `settings.flush()` before a backup, and after a restore `settings.discard()` so nothing this page holds is written over the restored files, then a reload. |
| [MoveDialog.tsx](../../src/MoveDialog.tsx) | The confirmation of photos dropped on a folder: `move_plan`'s units (count, size, versions, photos already there, clashes with Skip / Keep both, free space) and Move or Copy. App's `askMove` opens it, `confirmMove` runs `move_files` through `runMove` in background.ts. Tested by `verify/move-dialog.test.mjs`. |
| [photoDrag.ts](../../src/photoDrag.ts) | A thumbnail dragged onto a Folders row, with pointer events (`pressPhoto`, from a `FilmCell`'s `onPress`), not HTML drag and drop, which the window's file drop takes on WebKitGTK and Windows. Rows take a drop by `data-folder-path`, refuse one with `data-folder-refuse`; `usePhotoDrag` gives FolderTree the folder taking the drop (`over`, outlined with `drop-into`, not the window overlay's `drop-target`) and the folder under the pointer (`rest`, opened after 500 ms when shut, the photos' own folder included). `DragStart.sets` drags sets of the review instead (CullGroups.tsx `pressSet`): only `data-drop-set` zones that `accepts` names take the drop, never a folder or another application, and the ghost carries the sets' name. A drag in the review that rests `SPRING_MS` on a folded section's header (`data-folded`, unless the header takes the drop itself) opens it through `listenSprings`: Filmstrip.tsx opens it beside the others whatever Focus mode says, and when the drag ends, by a drop or not, folds it again and scrolls back to where the drag began. After a section opens, nothing takes a drop until the pointer moves `SLOP`. Edge scrolling starts inside the docked headers and stops over a folded one. |
| [SelectMenu.tsx](../../src/SelectMenu.tsx) | Mounted once in `main.tsx`. Intercepts `mousedown` on any single-choice `<select>`, shows its options in a `.context-menu.select-menu` (inside the enclosing `.filter-pop`, `.icon-picker`, `.modal` or `.context-menu`, so outside-click handlers don't close it), and writes the choice back to the `<select>` and fires `change`. Handlers and `data-*` test hooks are unchanged. Space and Alt-arrow open it; arrows, Home/End, Enter and Escape drive it. |
| [histogram.ts](../../src/histogram.ts) | Histogram and scope kernels (worker with main-thread fallback), clipping overlay. |
| [probe.ts](../../src/probe.ts) | The color under the pointer, for the Tone Curve, HSL and B&W cards. |
| [PerformanceTuner.tsx](../../src/PerformanceTuner.tsx), [previewTuning.ts](../../src/previewTuning.ts), [tunerOptions.ts](../../src/tunerOptions.ts), [tunerWorkload.ts](../../src/tunerWorkload.ts) | Performance profiles (`PROFILES` in Preferences.tsx: preview size, smallest draft, draft time and loupe defaults; `applyProfile` stores them, Reset re-applies the selected one; one drag-draft path in App.tsx `draftK`, `DRAFT_SKIP` in session.ts is the same for all three) and quality-first preview search with trimmed-median metrics with FPS/latency targets, explicit apply and remeasurement, restart/resume and navigation workload comparisons; AI and thumbnail settings excluded. |
| [perf.ts](../../src/perf.ts), [PerfHud.tsx](../../src/PerfHud.tsx) | Edit-to-pixels timing by stage, the performance overlay and the GUI benchmark's recording. |
| [benchDrivers.ts](../../src/benchDrivers.ts) | The Preferences GUI benchmark (`runGuiBenchmark`: scripted slider drags through `change`, zooms, the idle base, timed by the overlay) and GPU check (`runGpuCheck`: [gpuCheck.ts](../../src/gpuCheck.ts) cases through `changeMany`, `gpu_check_parity` for each). They take a `BenchContext` of App's refs and callbacks. |
| [gpuCheck.ts](../../src/gpuCheck.ts) | The GPU check's cases (a module choice, then sliders moved by a share of their range), `resolveCase` and the pass verdict; `gpuName`, the device name Preferences shows. |
| [CachePrefs.tsx](../../src/CachePrefs.tsx) | Preferences > Caches: the total cache limit (`SIZES`, default 11.5 GB, `immage.cacheLimits`; older per-cache limits are summed into one total by `loadLimits`), the usage by cache (`cacheUsage`) and Clear all (`cacheClear`). `storeLimits` and `applyCacheLimits` send the limit to Rust (`cacheLimits`; keep the default in step with `DEFAULT_LIMITS` in cache.rs); App.tsx and tunerOptions.ts call them. |
| [MorfPhotoPrefs.tsx](../../src/MorfPhotoPrefs.tsx), [MorfPhotoMetrics.tsx](../../src/MorfPhotoMetrics.tsx), [accelConnection.ts](../../src/accelConnection.ts) | Preferences > Immage Accelerator. `MorfPhotoPrefs` shows `morfPhotoStatus` and its settings, saves (`morfPhotoSave`), tests (`morfPhotoTest`), forgets (`morfPhotoForget`) and rescans (`morfPhotoRescan`) the connection, and sets thumbnail syncing (`morfPhotoSetSyncThumbnails`); it includes MorfPhotoMirror. `MorfPhotoMetrics` is the indexing rows (state, files seen of total, last run, errors), re-read from `morfPhotoMetrics` every 10 s while open. `accelConnection.ts` parses the `immage-accelerator:?url=&key=&root=` code the NAS installer prints into a `ConnectionCode`, with `DEFAULT_SERVER_ROOT` (`/photos`) and a check that the URL is a usable http(s) origin without credentials. |
| [MorfPhotoMirror.tsx](../../src/MorfPhotoMirror.tsx) | Preferences > Immage Accelerator: the local copy of the server's catalog (`MorfPhotoMirror`), showing `morf_mirror_status` and offering `morf_mirror_resync`. The Rust side is morf_mirror.rs. |
| [MapSearchPrefs.tsx](../../src/MapSearchPrefs.tsx) | Preferences > Search: the map-search API key. Shows whether a key is stored (`mapSearchKeyStatus`), saves it (`mapSearchKeySave`) or removes it (`mapSearchKeyRemove`); the key never comes back to the page. |
| [ThemePrefs.tsx](../../src/ThemePrefs.tsx) | Preferences > Appearance: the theme list (`themeEntries`), choice (`selectTheme`, `selectedTheme`), import from a file (`importTheme`), export (`themePayload`) and removal of custom themes (`removeTheme`, `isCustomTheme`); the store and the built-in themes are themes.ts. |
| [CameraBiasNotice.tsx](../../src/CameraBiasNotice.tsx), [cameraBias.ts](../../src/cameraBias.ts) | The one-time card over the first new raw whose exposure compensation is kept (0.54.0). `startCameraBiasNotice` (boot.tsx) sets `immage.cameraBiasNotice` to `pending` when the quick start guide was finished in an earlier run, else `done`; it stays owed until answered. App.tsx's `openFile` marks the photo (`biasPhoto`), unless Apply Auto evens it out, and `answerBias` stores the choice and sets `exp_bias` on the open photo, as its starting point while it has no edits. |
| [tourSeen.ts](../../src/tourSeen.ts) | Whether the quick start guide was finished (`tourSeen`, `setTourSeen`, `immage.tour.done`), apart from Tour.tsx so that settings code needs no view. |
| [UpdateBanner.tsx](../../src/UpdateBanner.tsx) | The corner card shown when a newer release exists (`UpdateBanner`, mounted by App.tsx; state from `useUpdate` and `useBannerShown` in updates.ts). Shows the release notes on request, download progress, and Install, Later, Skip this version or the release page; a dev build cannot install. `prepare` runs before the install. |
| [i18n.ts](../../src/i18n.ts), [i18nCore.ts](../../src/i18nCore.ts) | `i18n.ts` finds every catalog in `locales/` (`LOCALES`), reads the language preference (`loadLanguage`, `storeLanguage`; a change applies on the next start) and exports `language`, `direction`, `t`, `formatNumber` and `formatDate`. `i18nCore.ts` is the pure part, with no settings or browser access: `canonicalLocale`, `resolveLanguage` (preference against system languages and catalogs), `textDirection`, and `createTranslator` (plural fallback). Rules in [i18n.md](i18n.md). |
| [perfDiagnostics.ts](../../src/perfDiagnostics.ts) | `PerfDiagnostics`: the bounded event log (default 30000 events, oldest dropped and counted) behind the performance trace, on one frontend clock. `record`, `begin` / `finish` for spans, `activeEvents`; events describe overlap and are not additive stage durations. perf.ts owns the one instance and records only while a measurement is on (`tracing`). |
| [pixelWorker.ts](../../src/pixelWorker.ts), [pixel.worker.ts](../../src/pixel.worker.ts), [pixelTasks.ts](../../src/pixelTasks.ts) | The histogram and clipping overlay off the main thread. `PixelWorker` (App's `pixelWorker`) posts a `PixelTask` to the module worker `pixel.worker.ts`, coalesces a task still pending (`workerCoalesced`), transfers the buffers back, and runs the task on the main thread when the worker fails (`threaded`). `pixelTasks.ts` holds `runPixelTask`, which runs `computeHistogram` or `clippingPixels` from histogram.ts and is shared by both paths. `PixelCadence` defers these auxiliary copies until after drawing and keeps only the latest frame. |
| [filledSliders.ts](../../src/filledSliders.ts) | Preferences > General > Filled sliders, off by default (`immage.sliders.filled`): `loadFilledSliders`, `storeFilledSliders`, `useFilledSliders`, `applyFilledSliders` (the `data-filled-sliders` attribute styles.css reads), and the pure math of a slider that holds the Look pad's share: `shownLayer`, `ownValue`, `shownRange`, `shownControl` (`verify/filled-sliders.test.mjs`). |
| [themes.ts](../../src/themes.ts), [themeValidation.ts](../../src/themeValidation.ts) | Color themes. `themeValidation.ts` is pure: `THEME_TOKENS`, `validateTheme` (version 1, a name, `colorScheme`, every token a color, unknown fields refused), `parseTheme` (text up to `THEME_MAX_BYTES`). `themes.ts` has `BUILTIN_THEMES` (ordered by window luminance), the user's custom themes and the selection (`immage.themes.v1` in the settings store), `themeEntries`, `selectedTheme`, `isCustomTheme`, `themePayload` and `applyTheme`, which sets the CSS variables, and `--look-layer` from `lookLayerColor` ([lookLayerColor.ts](../../src/lookLayerColor.ts), pure: the Look pad's orange in a shade with 4.5:1 on the theme's panel and card, kept between 25% and 80% lightness so it stays orange; Dark keeps #f2a33a; `verify/look-layer-color.test.mjs`). Applied by boot.tsx; used by histogram.ts, HistogramView.tsx and LiveHistogram.tsx. |
| [updates.ts](../../src/updates.ts) | The in-app update. `tauri-plugin-updater` reads `latest.json` from the newest GitHub release (`plugins.updater` in tauri.conf.json), checks its signature and installs it. The state (`UpdateState`: idle, checking, current, available, failed, ...) lives outside React so the banner (UpdateBanner.tsx, App.tsx) and Preferences > About share it: `useUpdate`, `useBannerShown`, `checkForUpdate(asked)`, `installUpdate(prepare)` (downloads first, then `prepare` saves the open edit and stops the engine before the install and relaunch; on Windows the installer exits the app), `loadAutoCheck` / `storeAutoCheck`, `lastChecked`, a skipped version (`immage.updates.skip`) and `releaseUrl`. Settings are flushed before the relaunch. Tested by `verify/updates.test.mjs`. |

## Rust layer

| File | Responsibility |
|---|---|
| [main.rs](../../src-tauri/src/main.rs) | `AppState` (the engine, scratch file paths, looks and models folders, the folder-read token, perf state) and its `engine(op)` helper, `main()` and its setup. Every command lives in one of the `*_cmds.rs` files below, which `bindings.rs` lists in `collect_commands!`. |
| [frame_output.rs](../../src-tauri/src/frame_output.rs) | Where the engine writes pixel output (`frame.rgba`, `preview.rgba`, `range.bin`, `denoise-preview.f32`, thumbnails), kept apart from the runtime folder's persistent data. `FrameOutput::new` makes the store (`AppState._frame_output`), `path(name)` names an output for the engine, `read` / `append` read it back, `remove` drops it. Linux: a private 0700 folder in `/dev/shm` (`immage-engine-XXXXXX`, an `owner.lock` held while the app runs, and `sweep` removing folders no running app holds after a 60 s grace), falling back to the runtime folder. macOS and Windows: named shared-memory objects (`shm:` paths, `shm_open` on macOS), read through `shared_read`. Callers: session_cmds.rs, export_cmds.rs, edit_cmds.rs, ai_cmds.rs, library_cmds.rs, cull_cmds.rs. |
| [session_cmds.rs](../../src-tauri/src/session_cmds.rs) | The open photo: `open_image`, `history`, `module_state`, `get_params`, `set_params`, `sample`, `color_profiles`, `agx_auto`, `match_camera`, `points`, `render` and its frame reply (`shm_frame` on Linux, `shared_frame` on Windows), `cancel_base`, `cancel_render`, `save`, `paste_batch`, `snapshot`, `history_discard`, `baseline_end`, `before_view`, `rawoverexposed` and `preview`. |
| [library_cmds.rs](../../src-tauri/src/library_cmds.rs) | Folders and their import (`open_folder`, snapshots, the folder-read token), `list_subfolders`, `create_folder` (the tree's New Folder: one new folder, the name checked as a single, visible folder), `folder_volumes`, thumbnails and their caches (`thumb_known_current`: whether the thumbnail shown from the folder's snapshot is the file the fresh listing names, so the page keeps it instead of reading and decoding it again), the opening preview (`opening_preview` and `opening_preview_put`: a photo's last sharp frame, kept in the thumbnail cache at up to 2048 px, shown with the camera's embedded preview as the fallback while the photo opens and at the next start), `photo_id` (a listed photo's handle from the cache alone, so the early open at start matches the filmstrip's cell), `meta` and `meta_set`, keywords, `capture_times`, `location_set`/`location_get` (exact path+version identity, drive check before import/engine, applied-only index/mirror refresh), trash and virtual copies, `path_exists`, `path_kind`, `sample_folder` and launch-file handling (`Launch`, `launch_path`). |
| [export_cmds.rs](../../src-tauri/src/export_cmds.rs) | Export (naming conflicts, `export_images` and `export_cancel`), HDR and Panorama merges, `positive_export`, `export_preview`, `shared_import`, the export and look presets files, and the file pickers (`pick_files`, `pick_save`) with `path_inside`. |
| [immich_cmds.rs](../../src-tauri/src/immich_cmds.rs) | The `immich_*` commands: albums, the browse and export checks, search, libraries, suggestions, people, tags, thumbnails and path resolving, over `immich_call`. |
| [print_cmds.rs](../../src-tauri/src/print_cmds.rs) | Print profiles, `softproof`, printers, `print_photo` and `print_sheet`, `fonts` and the PDF picker. |
| [edit_cmds.rs](../../src-tauri/src/edit_cmds.rs) | Masks, ranges, zones, spots, `upright`, `lenses`, `colormapping_acquire`, `rasterfile_*`, looks (`looks_list`, `look_*`, `import_look`), AgX presets and profiles, and the film simulation stocks. |
| [ai_cmds.rs](../../src-tauri/src/ai_cmds.rs) | The AI selections and depth, `ai_denoise` and its preview, `ai_accel`, and AI model download (`install_model`, `install_extra`, through reqwest; darktable's archives checked against the sha256 pinned per darktable version in `MODEL_RELEASES`, written by `scripts/pin_models.py`, or against the release's published versions.json for an unpinned version, then unpacked by the engine's `unpack`; downloads are cut off past the expected size, and extra models are fetched from a fixed commit, or from the model's own GitHub release pinned by its checksum; an extra model's `also` files, such as Face masks' YuNet, are fetched into its folder before it, and its config.json is written last). `ai_face` sends the engine's `ai_mask` with kind `face`. |
| [quit.rs](../../src-tauri/src/quit.rs) | Quitting: `Quit` (`Running`, `Asked`, `Leaving`), the waits for a shot and for the page's save with their limits, and the commands `quit_app`, `quit_ready` and `quit_step`. See [Quitting](#quitting). |
| [app_cmds.rs](../../src-tauri/src/app_cmds.rs) | Preferences' darktable resources, GPU edits and window renderer, the performance overlay and reports (`perf_*`, `machine_block`), the GPU check (`gpu_check_parity`), `build`, `about`, `licenses`, `engine_quit`, `engine_restart` with the `supervise` thread, the macOS native menu (`menu_set`), Full Screen Preview and the CSP violation log. |
| [engine.rs](../../src-tauri/src/engine.rs) | The engine child and its protocol (above); `perf_mark` and the `-d perf` parser. |
| [perf_trace.rs](../../src-tauri/src/perf_trace.rs) | `TracedMutex<T>`, the mutex around `AppState.engine`. While a recording runs (`start` / `stop`, from `perf_trace_start` and its stop in app_cmds.rs) every `lock(operation, request)` notes when it asked, when it got the lock and when its `Guard` dropped, as a `Span` on a native monotonic clock (at most 30,000 spans, then `dropped` counts); `snapshot` returns the finished spans and the owners still pending, and `Guard::set_output_ms` attaches the engine's own timings. With recording off the cost is one relaxed atomic load. A separate `recording` mutex guards the span list and is never held while the engine lock is waited for. Read by the performance reports to show who held the engine lock. |
| [immich_search.rs](../../src-tauri/src/immich_search.rs), [immich_upload.rs](../../src-tauri/src/immich_upload.rs) | Immich: search, thumbnails, originals (cached); album and upload calls. The API key never reaches the front end. |
| [memory_budget.rs](../../src-tauri/src/memory_budget.rs) | `subject_model_fits`: whether 7 GiB is available and memory is not under pressure, for a Subject model run nobody asked for by name (maskScene.ts). The `memory_budget` command: total RAM (sysinfo), darktable's own adjustment (1 GB less below 8 GB) and the saved Memory level (small 128, default 512, large 700 of 1024) give a budget B = max(512 MB, RAM x level); the frame cache is B/10 and thumbnails B/8, each at least 128 MB and at most the level's ceiling (frames 128, 256, 512 MB; thumbnails 256, 512, 1024 MB for small, default, large). `watch` emits `memory-pressure` when memory is short (macOS: the kernel's pressure level; elsewhere under a tenth of RAM available), and the page drops the frames and thumbnails not on show. `ThumbLoader.trim` lets larger Justified pictures go first while those off screen hold over half the limit; `Session.close` drops the photo's frames. [memoryBudget.ts](../../src/memoryBudget.ts) fetches it at startup and after a level change; `loadFrameCacheMb` and `loadThumbMemoryMb` read it live (256 MB and 512 MB until fetched). |
| [listing.rs](../../src-tauri/src/listing.rs) | A folder's entries with each file's size and modified time from the listing itself (`getattrlistbulk` on macOS, the listing's own on Windows; elsewhere left to a stat), so a folder on a network share is listed and its thumbnails checked without a round trip per file. |
| [volumes.rs](../../src-tauri/src/volumes.rs) | The drive a library folder is on, its name and whether it is a network share (the mount table on macOS and Linux, the volume calls on Windows), for the folder tree's headings. `answering()`: whether a path's drive answers a stat within 3 s, tried on a thread of its own, as a share whose server has gone away holds a stat in the kernel for good; a drive that doesn't is skipped until that stat returns. `open_folder`, `list_subfolders`, `folder_volumes` and `path_exists` ask it first. |
| [scale.rs](../../src-tauri/src/scale.rs) | Linux on Wayland: the screen's real scale, its output's mode over its xdg-output logical size on a Wayland connection of its own, for `display_scale`. |
| [plugins.rs](../../src-tauri/src/plugins.rs) | Edit In: owns the plugin configuration (`plugins.json`; `config`, `config_save`, `set_app`, `ready`), finds apps, launches by plugin id with files checked by `photo_file`, polls their output folders, remembers each result (`plugin-returns.json`). Macro Studio's protocol (`plugin_job`): a job manifest in `plugin-jobs/<id>/`, its receipt read until every stack is saved or closed, and a ledger (`plugin-jobs/pending.json`) drained at start and on each `open_folder` (`drain_jobs`), for stacks saved later. |
| [plugins/photo_craft.rs](../../src-tauri/src/plugins/photo_craft.rs) | Preflight and staging for Edit In. Reuses a folder listing within the command. Original mode rechecks sharing, writability, and file identity before handing the file to the editor. [layered.tif](../../src-tauri/tests/fixtures/layered.tif) verifies byte-copy behavior. |
| [plugins/editor_document.rs](../../src-tauri/src/plugins/editor_document.rs) | Writes PSD and layered TIFF handoff documents from rendered TIFF inputs. |
| [model_dirs.rs](../../src-tauri/src/model_dirs.rs) | Where downloaded models live: `<data>/models/` with `darktable/`, `clip/`, `faces/`, `faces-eyes/` and `faces-arcface/` (a dev build keeps darktable's models in `build/ai-models`). `migrate` renames the folders of releases before 0.53.0 into it, once the data folder's lock is held: in the app's setup before the engine starts, and in `immage process` before its engine. A folder already at the new place wins over an old one. |
| [settings.rs](../../src-tauri/src/settings.rs) | The settings store: `settings.json` in the runtime folder, written atomically; `settings_all` and `settings_set` for the page; `native.*` keys (`native.darktable-resources`, `native.gpu-edits`, `native.webview-renderer`) written only here. On first start it moves the old `darktable-resources`, `gpu-edits` and `webview-renderer` files into those keys and deletes them. `read_key` lets renderer::init read `native.webview-renderer` before Tauri starts. A damaged file is moved aside as `settings.json.corrupt-<time>` and defaults are used. |
| [map_search.rs](../../src-tauri/src/map_search.rs) | Place search for the location editor's map, over Geoapify geocoding. `map_search` sends the query and the stored key to `api.geoapify.com` on a blocking thread (12 s timeout, at most five results, `parse_response` drops entries without finite coordinates) and returns `Place`s with optional bounds; `map_search_key_status`, `map_search_key_save` and `map_search_key_remove` keep the API key in the OS keychain (`geoapify-api-key`), and the key never reaches the page. Called from `LocationEditor.tsx`. |
| [backup.rs](../../src-tauri/src/backup.rs) | Backup and Restore (`COMPONENTS` lists the seven parts and their zip folders, including the separate `cull_learning` component; `create`, `inspect`, `restore`). The `backup_*` commands; the save and open dialogs open here. See [Backup and restore](#backup-and-restore). |
| [film_packs.rs](../../src-tauri/src/film_packs.rs) | Film packs the user adds: `film_packs` (list, choose), `film_pack_install`, `film_pack_remove`. See [Added film packs](#added-film-packs). |
| [cli.rs](../../src-tauri/src/cli.rs) | The command line, `immage backup create\|inspect\|restore`, `presets list`, and `process` (cli_process.rs): `main()` calls `wanted` and `run` before `renderer::init` and Tauri, so no window, webview or engine starts. Parses the arguments, takes the instance lock, calls backup.rs, prints text or `--json`, and returns the exit code (0 done, 1 failed, 2 usage, 3 in use). English only. |
| [cli_process.rs](../../src-tauri/src/cli_process.rs) | `immage process`: photos rendered to files by an engine of its own. See [Processing from the command line](#processing-from-the-command-line). |
| [cli_js.rs](../../src-tauri/src/cli_js.rs) | `Script`: the command line's bundled TypeScript (`app/src/cli/`) in QuickJS, with the host functions it is given (`__engine`, `__read`, `__settings`, `__presets`, `__exportPresets`), `call` (runs jobs and its own timers until the promise settles) and `attach` (the engine, once it runs). `call_in` names the global (`immageCli`, `immageMcp`). Used by `process`, `presets list` and `mcp`. |
| [mcp.rs](../../src-tauri/src/mcp.rs) | `immage mcp [--allow-save]`, the MCP server (guide: [ai-assistant.md](../ai-assistant.md)): protocol, tool list, and the private copy (`LazyHeadless`, started by the first call that needs it). See [MCP server](#mcp-server-immage-mcp). |
| [cli/mcp.ts](../../src/cli/mcp.ts) | `immageMcp`, the headless host (`open`, `info`, `settle`, `changed`, `close`, `reset`): the server's one photo as a background `Session`, in the command line's bundle. It gives the develop tools their `Ctx` (`step` = its settle, `mutate = f => f()`) and keeps the `changed` flag. |
| [mcp/tools.ts](../../src/mcp/tools.ts) | The develop tools (`listControls` … `look`, `describe`, `runAutoTone`, `runToneequal`), shared by the headless host and the window host. They take `Ctx = { s, step, mutate, touched }` and return the reply as an object; every `Session` change goes through `ctx.mutate`, which `verify/mcp-host-allowlist.test.mjs` checks by scanning `app/src/mcp/*.ts`. `ctx.touched()` sets `Opened.changed`. Tests: `verify/mcp-tools.test.mjs`. |
| [mcp/controls.ts](../../src/mcp/controls.ts) | The Simple controls that apply to the open photo (PanelView.tsx's rules) and the validation of `set_adjustments`. |
| [mcp/modules.ts](../../src/mcp/modules.ts) | Advanced modules for the MCP tools: schema fields, `get_module`, validated `set_module` through the card's edit path. |
| [mcp/presets.ts](../../src/mcp/presets.ts) | Editing Presets by id or name, shared by the command line and the MCP server. |
| [mcp/film.ts](../../src/mcp/film.ts) | The MCP film simulation tools: the data pack's films and papers and darktable's film presets by name, applied as the Film Simulation panel does. |
| [assistantLive.ts](../../src/assistantLive.ts) | The window host of the MCP tools: listens for `assistant-call` and `assistant-cancel`, runs `mcp/tools.ts` on the editor's `Session` one call at a time, each editing call one History step, and answers with `assistant_reply`. See [Assistant calls in the window](#assistant-calls-in-the-window). Tests: `verify/assistant-live.test.mjs`. |
| [mcp/masks.ts](../../src/mcp/masks.ts) | The MCP mask tools on both hosts: `listMasks`, `addMask`, `editMask`, `deleteMask` over the Session's mask methods, each call checked in full before its first change; `maskInfo` / `overlayMask` for `render`'s overlay, `maskStepName` for the History step. See [masks.md](masks.md#assistant-mask-tools). Tests: `verify/mcp-masks.test.mjs`. |
| [maskReading.ts](../../src/maskReading.ts) | Copy Settings' masks by meaning, pure: what a drawn mask covers on the source photo, against the AI areas and the scene luminance on a small grid (`Scene`). `planOf` picks the masks it can read (not soft shapes or mixed densities), `readDrawn` takes the simplest description over `THRESHOLD` (an area, the tones below or above a level, or the dark or bright part of an area; each also spread as a loose brush spills), `readStroke` reads an AI mask's stroke by what it changed. `meaningOf` gives the parts a mask becomes (read, kept in place, or fixes the copy may leave out) or why it stays in place, and whether another area could read it better (`unsure`); `readAll` is the worker's job. Design: [masks.md](masks.md#copying-masks-by-meaning); measurements: benchmarking/mask-reading/. Tests: `verify/mask-reading.test.mjs`. |
| [maskReading.worker.ts](../../src/maskReading.worker.ts) | Runs `readAll` off the page's thread for maskScene.ts. |
| [maskScene.ts](../../src/maskScene.ts) | The source photo's side of masks by meaning: `matchable(s)` names the masks the dialog offers; `readMaskMeanings(s, names, wanted)` asks the engine of an open session for the landscape model's areas (`ai_mask` without stored pixels) and the scene luminance from a ladder of `range_map` luminance ranges, reads the masks in maskReading.worker.ts, and runs the Subject model only for unsure readings, and only with the memory for it (`subject_model_fits`, else `lowMemory`). Called by App's `readCopyMasks` in an engine turn once a mask is set to match in the Copy Settings dialog; null when stopped. Engine test: `verify/mask-match-engine.test.mjs`. |
| [aiSelect.ts](../../src/aiSelect.ts) | What an AI selection is apart from the window: model and engine kind per choice (`AI_KINDS`), recipe and shape of a result, the depth band, face errors, `runAiCommand` and the `AiHost` a host gives the mask tools. Shared by App.tsx and `mcp/masks.ts`; never downloads a model. See [masks.md](masks.md#ai-components). |
| [maskSliders.ts](../../src/maskSliders.ts) | Which sliders a mask offers (`LOCAL_GROUPS`, `MONO_GROUPS`, `maskSliderIds`) and whether it has adjustments (`maskHasAdjustments`), shared by the Masks panel and the mask tools; no React. |
| [assistantInfo.ts](../../src/assistantInfo.ts) | `useAssistantInfo`: the link's `AssistantInfo` for Preferences and the toolbar, read once with `assistant_window()` and then from `assistant-state` events; `refresh` reads it again (after a failed `assistant_window_set`, whose answer can be lost to its 5 s wait while the change still happens). |
| [AssistantPrefs.tsx](../../src/AssistantPrefs.tsx) | Preferences > General > AI assistant: the switch (`assistant_window_set`), the status (serving, another window, error, and a switch that could not be saved), Let assistants see your library (`assistant_library_set`), Connect AI apps (`AssistantApps.tsx`) and the guide link. |
| [AssistantApps.tsx](../../src/AssistantApps.tsx) | Connect AI apps: one `PrefRow` per app `assistant_clients()` found, with its state and a Connect, Update or Disconnect button (`assistant_client_connect` / `_disconnect`; connecting first turns the library switch on), a restart hint after a change, the apps not found in one line, and under Show the command the Claude Code command in a read-only field with Copy (`navigator.clipboard.writeText`, falling back to selecting the text). The command's program is `assistant_program()`: the AppImage's file, the executable, or `immage-cli.exe` on Windows, quoted for a terminal; an example path with its own hint when there is none (a macOS app run from quarantine). |
| [assistant_clients.rs](../../src-tauri/src/assistant_clients.rs) | The AI apps Immage can add itself to: `CLIENTS` (Claude Desktop, Claude Code, Codex, Antigravity, Gemini CLI, Cursor, Windsurf, LM Studio, VS Code), `locate` (config file per OS and whether the app is installed, over an injectable `Env`), and the edits. JSON files are validated with serde_json and edited as text at the spans a small scanner finds, so other keys keep their order and bytes (the crate's serde_json has no `preserve_order`); a file that does not parse is refused. Codex's `config.toml` gets its `[mcp_servers.immage]` table replaced, appended or removed with every other byte kept. The first write saves `<file>.immage-backup`; writes go through a temporary file and a rename, follow a symlink, and keep the permissions. Debug builds add `LD_LIBRARY_PATH` under `env`. The program is `assistant_window::own_program()`. Tests run on a temporary home. |
| [AssistantIndicator.tsx](../../src/AssistantIndicator.tsx) | The toolbar's mark that an assistant is connected (`Toolbar.tsx` mounts it itself, so App.tsx is untouched): a spinner while `running`, and a popover (`useCardMenu`) with the name (cut to 40 characters), what it does, the `app.assistant.waitAuto` notice and Turn off (`assistant_window_set(false)`: also turns the switch off), which takes the focus when the popover opens; closing it gives the focus back to the button. After a Turn off that could not be saved (`AssistantInfo.unsaved`) it stays, as a warning. The notice follows `watchAssistantWait` in `assistantLive.ts`, set when a refusal or stop was `userAuto`; the indicator ends it (`recheckAssistantWait`) when that Auto is done, asked every 500 ms while the popover is open, or when the assistant disconnects. |
| [bin/immage-cli.rs](../../src-tauri/src/bin/immage-cli.rs) | Windows' `immage-cli.exe`: the app there has no console, so this runs `immage.exe` beside it with `IMMAGE_CLI` set, copies its piped output, and ends with its exit code. Built with the `console-cli` feature, which only `tauri.windows.conf.json` turns on. |
| [instance_lock.rs](../../src-tauri/src/instance_lock.rs) | `instance.lock` in the runtime folder: shared for the app's life and a command-line backup, exclusive for a command-line restore. `app.lock` beside it is held alone by the window app, so a second Immage on the same data waits up to 5 s for one that is closing, then says so and ends. See [Backup and restore](#backup-and-restore). |
| [handoff.rs](../../src-tauri/src/handoff.rs) | Linux: a photo opened from the desktop starts a second Immage. Before GTK or Tokio start (and again in `setup` while waiting on `app.lock`, covering simultaneous launches), it sends its path (or nothing, to only raise the window) over `app.sock` beside the lock (or a `0700`-checked `$XDG_RUNTIME_DIR` fallback when over 100 bytes), verifying `SO_PEERCRED` on both sides and enforcing a total deadline and 64 KiB cap; it exits on `ok`. The running app validates the path behind `volumes::answering` on a blocking worker and emits `launch-file`, as macOS's `RunEvent::Opened` does. A wake pipe stops the listener at a relaunch's `ExitRequested` and at `Exit`, so a relaunch waits for the lock instead of handing itself to an app on its way out. Not on Windows yet. |
| [mcp_window.rs](../../src-tauri/src/mcp_window.rs) | `immage mcp`'s choice between the open Immage window and a private copy, per tool call: the `Router` (mode rules and notes, window tools and refusals, the merged channel of stdin and socket lines), over `assistant_link`'s client side. Tests in `mcp_window/tests.rs` against a fake window. See [Window or private copy](#window-or-private-copy-per-call). |
| [assistant_link.rs](../../src-tauri/src/assistant_link.rs) | The local link between the open window and `immage mcp`: the ownership lock (`assistant/window.lock`), `window.json` discovery with a random token, the hello, newline-delimited JSON framing with its caps and deadlines, and the listener, connection and client API. No thread of its own: `assistant_window.rs` serves it and `mcp_window.rs` is its client. See [Assistant link](#assistant-link-local-transport). |
| [assistant_link/unix.rs](../../src-tauri/src/assistant_link/unix.rs) | Its endpoint on Linux and macOS: a `0600` Unix socket in the `0700` `assistant/` folder (or a checked fallback folder when the path is over 100 bytes), the peer-uid check (`SO_PEERCRED`, `getpeereid`), and a self-pipe that wakes a pending accept. |
| [assistant_link/windows.rs](../../src-tauri/src/assistant_link/windows.rs) | Its endpoint on Windows: an overlapped named pipe with a random name, a current-user-only security descriptor (plus a High no-write-up integrity label when the app runs elevated), no remote clients, two instances, and reader and writer halves (`Rd`, `Wr`, run by `transfer`, each with its own `OVERLAPPED` and event) so a reply is written while a read is pending. |
| [assistant_window.rs](../../src-tauri/src/assistant_window.rs) | The open window serves the assistant link: the supervisor thread (owns `window.lock`, the listener, the connection and `window.json`), the listener, the single-writer connection thread with its reader, the page's events and replies, and the render and image-stats path (the page settles, the engine's preview runs in the page's epoch, the photo must match). Its tests are in `assistant_window/tests.rs`. The Preferences switch is `native.assistant-window` (`settings.rs`), written only by `assistant_window_set`. See [Assistant window](#assistant-window-serving-the-link). |
| [move_cmds.rs](../../src-tauri/src/move_cmds.rs) | Moving and copying photos into a folder (`move_plan`, `move_files`, `move_cancel`, "move-progress"). A unit is a photo's file with every sidecar the engine's `sidecars` finds; each file is copied to a hidden part file, flushed, its page cache dropped (Linux), read back and compared by SHA-256 (Immich downloads also by Immich's SHA-1), then renamed in. A move removes the sources once the unit verifies, then `forget`s the photo, and tells People (`faces_moved`), as a rename and a folder move do, so names follow the file ([faces.md](faces.md)); on the same drive it renames. Clashes: identical by checksum counts as there, else Skip or Keep both (`numbered`). A sidecar left at the destination that darktable would read as the photo's own or a version of it (`adopts`) is a clash too, so a photo never takes over another one's edit. A move removes nothing when any file found at the destination is its own source under another name (`aliased`: a link, a hard link, the source folder mounted again). Each unit runs on its own thread; 30 s without a read or write ends the job. |
| [move_cmds/folder.rs](../../src-tauri/src/move_cmds/folder.rs) | Moving or copying a whole folder (the Folders tree's drag and drop, confirmed in `FolderMoveDialog.tsx`), as a child of move_cmds.rs that reuses its checksummed copy (`transfer_batch`, `sums`, `Ctx`, `DestinationReservation`, `WorkerPermit`). `folder_move_plan` walks the source (`walk`: rejects drive roots, mount points, a destination inside the source, links are counted and skipped) and returns `FolderMovePlan` (files, photos, subfolders, bytes, free space, whether it is instant or on a network, the files that already exist identical or in conflict by SHA-256). `folder_move` then renames the folder when `Tree::can_rename` (same drive, no merge, no links; `rename_no_replace`) and otherwise creates the directories (`CreatedDirectories` removes them on failure) and runs one `Unit` per file through `transfer_batch`, with the user's overwrite choices; a move deletes the source once everything verified. A merge decides a photo and its sidecars as one set before any file is written (`owner`, `merge_sets`): one unapproved conflict leaves the whole set alone. A sidecar that only the destination has for a photo being overwritten (`DestinationEdits`) is listed by the plan as a conflict too, and removed with the overwrite once approved. Both run through `bounded`: a worker thread under a `WorkerPermit`, the job's cancel flag in `AppState.move_cancels` (ended by `move_cancel`), and a stall limit of `STALL` without any file activity. A finished transfer carries over the thumbnails, makes the engine `forget_folder` the old path and moves the search cache's rows (`rebase_index`); progress is the `move-progress` event with `phase` (`copying`, `removing`). |
| [camera/mod.rs](../../src-tauri/src/camera/mod.rs), [camera/types.rs](../../src-tauri/src/camera/types.rs) | The generic tethering commands and shared camera types. `CameraRef` selects native OM or libgphoto2. The frontend uses typed settings, capability flags, and readback confirmation. OM settings carry numeric codes and libgphoto2 settings carry camera choice strings. |
| [camera/gphoto.rs](../../src-tauri/src/camera/gphoto.rs) | USB discovery, settings and synchronous still capture over the packaged libgphoto2 on Linux and macOS. Discovery reports the eligible camera count or the failing step to `tethering.log`, including loader errors and raw autodetect failure codes. The trace write runs on a blocking worker and the scan response does not wait for it. Outside live view, each blocking job opens, uses and closes its own camera handle on the same thread. Only a completed, validated download is published to the destination, with no-clobber naming. After the capture call it waits for `FILE_ADDED` events until the camera is quiet for `QUIET_MS` (`MORE_FILES` at most since the last file) and saves each file under the first one's name, so RAW+JPEG gives both (`next_file`, `save_companions`); the RAW is the reply. |
| [camera/gphoto/preview.rs](../../src-tauri/src/camera/gphoto/preview.rs) | A blocking worker owns the camera during live view. A bounded channel runs settings, focus and still capture between frames. One registry mutex protects the active session, latest JPEG and standalone-operation reservation; it never nests with another lock or covers camera or file I/O. Standalone settings, capabilities and capture reserve that same slot before opening the camera. Stop signals cancellation for preview reads and settings/focus calls; a capture already claimed before stop finishes its transfer. Startup config reads use the cancellable preview context, while viewfinder cleanup uses an uncancelled context. Shutdown lets a claimed still capture finish before applying the preview teardown deadline. |
| [camera/gphoto_settings.rs](../../src-tauri/src/camera/gphoto_settings.rs) | Maps known config widget names to shared setting keys. Preserves the camera's original choice strings for writes and only publishes supported settings. |
| [capture_file.rs](../../src-tauri/src/capture_file.rs) | Whether a tethered capture is complete, and how it is published. `ready(path)` is true only for an ORF whose single RAW strip (IFD0 tags 273 and 279, read by `raw_strip_end`) ends inside the file, so a half-written file is never taken for a finished one (other types are never ready); `register_capture` in library_cmds.rs calls it when the page's folder watch passes `check_orf`. `publish(staged, ext, expected_size, destinations)` takes a temporary file written in the destination folder (`staging`), checks its length against the size the camera announced and `ready_as`, syncs it and moves it (`place`) to the first destination name that is free, so an existing capture is never replaced. Where a volume cannot rename without overwriting, `place` takes the name with an empty file and renames over that. Bytes the camera sent are never deleted: the camera may hold no other copy, so a capture that fails any check or cannot be placed stays as `Recovered-*` (`keep`; also for a transfer whose final flush failed, `transferred` in om_capture.rs, and for USB cameras, `save_capture` in camera/gphoto.rs). Used by om_capture.rs and camera/gphoto.rs. No threads or locks. |
| [om_capture.rs](../../src-tauri/src/om_capture.rs) | The tethering core for OM System cameras (tested on the OM-1 Mark II). `ConnectionTarget` is Wi-Fi (a private or link-local IPv4 address, PC name and 16-byte GUID, checked by `connection_settings`; PTP/IP on port 15740 over two `Channel`s) or `Usb` (macOS, Linux and an experimental Windows 11 path over `nusb`; Windows requires WinUSB and hardware validation is pending); `Camera` wraps either transport with one deadline and a PTP session. `take_om_photo` (reached from the page's `camera_capture` command) stages a RAW beside its destination, takes it (through the live-view session when one runs, else `capture`), and publishes it with `capture_file::publish`; `load_om_pairing` / `save_om_pairing` keep the Wi-Fi pairing in the OS keychain (`app.immage`, `om-wifi-pairing`). `CameraUse` is the one-owner guard on the camera (`CAMERA_IN_USE`, refused as `busy`); `begin_shutdown` and `active` let `main.rs` hold the app open while a camera operation finishes. Progress goes to the page on a `tauri::ipc::Channel<CaptureProgress>`; there is no event. Details in [Tethering backend](#tethering-backend). |
| [om_capture/preview.rs](../../src-tauri/src/om_capture/preview.rs) | OM live view. `start_om_preview` (the `camera_preview_start` command) takes `CameraUse`, then runs one worker (`run`, in `spawn_blocking`) that switches the camera into live view, polls frames (`preview_frames`, `jpeg_length` trims the trailer) and serves queued `SessionCommand`s (`Control`, `Exposure`, `Capture`) between frames. State is one `PREVIEW` mutex (`id`, `status`, `sequence`, latest JPEG, the status channel, one pending command, `controlling`) with the `PREVIEW_WAKE` condvar and the `STOP` flag; the status is `starting`, `live`, `stalled`, `stopping`, `ended`, `failed` or `recovery`, pushed over a channel and read by `om_preview_status`, with `om_preview_frame` returning the JPEG for a sequence number. The properties live view changes are written to `om-preview-recovery.json` (app data dir, `Recovery`) before the first write and restored on exit (`restore`) or at the next start; `om_preview_recovery_pending` and `discard_om_preview_recovery` let the page report and clear a stuck record, and `with_direct_capture` uses the same record for a shot without live view. A shot of the camera's own shutter waits in the camera: `BodyShots` notices it and bumps `shots` in `PreviewStatus`, again every 10 s while it stays; the page, which knows the folder and naming, answers with `camera_capture(collect: true)`, which reads it (`high_res::collect`) and never fires. `try_exposure` and `try_capture` hand work to the worker when live view runs (`SessionDispatch::Inactive` otherwise). `PREVIEW` is the only lock and is never held across camera I/O. |
| [om_capture/preview/controls.rs](../../src-tauri/src/om_capture/preview/controls.rs) | What the live-view page can ask of the camera: `PreviewControl` (`Focus`, `Magnify`, `Fit`, `AfOn`, `MfDrive`), validated by `valid`, run on the live-view worker by `run`. `focus_target` maps a point in the frame to a cell of the camera's 39 by 27 focus grid and returns the focus frame (`PreviewFocusFrame`) to draw; `magnify_point`, `mf_drive_params` and `AutofocusPress` (releases the AF press on drop) do the rest. `FocusCache` keeps the grid and the focus choices between calls. Reached by `control_om_preview` in preview.rs (the `camera_preview_control` command). |
| [om_capture/exposure.rs](../../src-tauri/src/om_capture/exposure.rs) | The Camera card's exposure settings. `om_exposure` (behind the `camera_settings` command) reads nine properties (`OmExposureProperty`: shutter, aperture, ISO, white balance, High Res, exposure compensation, focus mode, drive mode, metering) with the exposure mode, and optionally writes one (`OmExposureChange`); a write counts as `confirmed` only when the value was among the camera's choices and reads back. `run_on_camera` does the work on an open `Camera`, either the live-view worker's (`ExposureCache` remembers each property's choices) or a short session of its own opened through `CameraUse`. `parse_descriptor` decodes a PTP property descriptor into `OmExposureValue` (`current`, `choices`); controls.rs reuses it. Over USB the OM-1 Mark II refuses writes to the standard shutter (0x500D) and ISO (0x500F) with 0x200A; `write_vendor` then writes the Olympus twin instead: 0xD01C for shutter (`numerator << 16 \| denominator` seconds, matched to 0x500D's ten-thousandths by `vendor_choice`), and for ISO 0xD007 or 0xD1C0, whichever reads the same value, else the property `find_vendor_iso` finds among DeviceInfo's (`device_properties` in om_capture.rs) by `iso_twin`, remembered in `FOUND_ISO` while the app runs. |
| [om_capture/more.rs](../../src-tauri/src/om_capture/more.rs) | The Camera card's More settings. `MORE` lists the vendor properties read (bracketing, shooting, focus, image, white balance, flash); it is also the write guard: `may_write` refuses any code outside it or in `READ_ONLY` (image quality, 0xD00D, which capture needs to include RAW) before any camera I/O. `parse` decodes an integer descriptor of any width and signedness (enum or range form, at most 512 steps, trailing bytes ignored, honoring the get/set byte); signed values keep their raw bits as `code` and the signed decimal as `text`. `run_more` optionally writes one value (it must be a declared choice, as in exposure.rs), then reads every `MORE` code, skipping and tracing those the camera refuses. `om_more` (the `camera_more_settings` command; the key is `Other(hex)`) goes through the live-view worker's `SessionCommand::More` (`try_more` in preview.rs, same `controlling` flag and lock discipline as `Exposure`) or a short session of its own under `CameraUse`. A camera-side change to a `MORE` code counts as a settings change (`exposure::shown`). The page's groups (one icon button and popover each, as Capture options) and names for the codes are in MoreSettings.tsx, and `moreLabel` in omMoreValues.ts names their values (a known code's unknown value falls back to the camera's number); keep the lists in step. `run_more` traces each code's current value and choice list in the camera's order (`[more] d0ad: current 1, writable, choices ...`) on a read with no write, again only when they change. |
| [om_capture/high_res.rs](../../src-tauri/src/om_capture/high_res.rs) | The camera's direct transfer of a shot, used when live view is on, for recovery-record captures and for every High Res shot. `capture` checks that no earlier item is pending (`pendingTransfer` otherwise), holds the shutter for 120 ms (`press_shutter`), then for up to three announced items waits for the item-ready event, reads `DirectItem` info and reads the file in 4 MiB chunks (`read_item`), keeping only the RAW (a High Res shot also announces a JPEG preview and a reference frame, `CaptureFile`). Returns the RAW's size for `capture_file::publish`. `waiting` asks whether the camera holds an item; `collect` reads one the camera's own shutter made, without firing (the JPEG when the camera makes no RAW, kept as `Recovered-*.JPG`). |
| [om_capture/usb_pair.rs](../../src-tauri/src/om_capture/usb_pair.rs) | Wi-Fi pairing over USB, so OM Capture is not needed (macOS and Linux; other platforms answer `unsupported`, `om_usb_pairing_supported` says which). `om_usb_read_slots` lists the camera's four PC connection slots, `om_usb_pair_slot` writes a computer name (1 to 15 bytes) and a random locally administered MAC into one and returns the GUID the page stores as the pairing (`mac_to_guid_hex`), `om_usb_clear_slot` empties one. The pure parts (`validate_slot`, `parse_slot_payload`, `encode_slot_payload`, `generate_pairing_mac`) build on every platform for tests; the macOS part calls the `immage_om_usb_*` functions of `macos_usb_pair.m` (compiled by build.rs, ImageCaptureCore); the Linux part runs the same PTP operations through `Camera` over `UsbTransport`. Each command holds `CameraUse` and runs in `spawn_blocking`. |
| [om_capture/usb_ptp.rs](../../src-tauri/src/om_capture/usb_ptp.rs) | `UsbTransport`, the USB twin of the Wi-Fi transport inside `Camera`: `connect`, `exchange`, `try_event`, `wait_event` and `close_on_drop` over the `immage_om_usb_ptp_*` bridge in `macos_usb_pair.m` (macOS), or over `nusb` and usbfs on Linux (finds a vendor 0x33a2/0x07b4 device with a still-image 6/1/1 interface, opens the PTP session itself, streams data phases through `ContainerReader`, keeps eight interrupt reads queued for events; a timed-out or broken transfer poisons the session and `Drop` drains transfers and runs a class Device Reset unless `TransferError::Disconnected` marked it disconnected for a fast drop; failures carry a `UsbConnectError` code that `connect_error` hands the page: `usbMode`, `usbPermission`, `usbHeld`); elsewhere a stub whose `connect` fails. On Linux, `UsbTransport` wraps `ParkedTransport<UsbSession>` over a `ParkSlot` (`PARKED` + `HAS_PARKED`): healthy sessions park on drop when `park_on_drop` is true and `owner_epoch == release_epoch()` and `!is_closing()`, keeping interrupt URBs queued; `connect` reaps and clears stale events (`EventQueue::clear`), resets `reopened`, and reuses the session; `close_on_drop()` and `release_parked()` (`camera_release` / shutdown) close outside `PARKED` with `CloseSession`. `encode_ptp_command`, `parse_ptp_response_status` and `parse_ptp_event` frame USB PTP containers and are tested on every platform. Closes its ImageCaptureCore session in `Drop`. |
| [om_capture/trace.rs](../../src-tauri/src/om_capture/trace.rs) | `tethering.log` in the runtime folder, beside engine.log: every PTP exchange `Camera` makes (`exchange`: transport, opcode, parameters, the first 16 bytes sent, response code, bytes received, time; live-view frame reads only when not OK or slower than 500 ms), events received, connects, live-view status changes, session commands refused as busy and their outcomes, and for each exposure write whether the value was among the camera's choices, the camera's answer and the value read back. Rotated at 2 MB to `tethering.log.1`; the support bundle adds both, the older first. `TRACE` is a leaf lock, never taken while `PREVIEW` is held; `note_later` sends async callers' lines to a blocking worker. `init` is called from main.rs's setup. |
| [video.rs](../../src-tauri/src/video.rs), [video_metadata.rs](../../src-tauri/src/video_metadata.rs), [video_transport.rs](../../src-tauri/src/video_transport.rs) | Read-only video, on its own identity and command path (the commands are `video_open`, `video_close`, `video_metadata`, `video_metadata_set` and `video_playback_ready`, which on Linux checks once that GStreamer's autodetect plugin exists so the page makes no video element WebKit would abort on) (video ids are negative, from `FIRST_VIDEO_ID`; `video.rs` holds the `ADVERTISED` registry of ids, mounted paths and Immich targets under a mutex that covers only copies). `video_metadata.rs` keeps a clip's culling marks (`VideoMetadata`: rating, rejected, color labels, keywords; `VideoMetadataPatch` for changes): in an XMP sidecar `<clip>.xmp` next to a mounted original (`atomic_sidecar`, packet at most 8 MiB, symlinks refused), and always also as a fallback file in `<runtime>/video-metadata/` named by a hash of the file path or Immich origin and id, so a read-only or Immich-only clip keeps its marks (`mounted_fallbacks` re-applies them). `write` queues the save on the one `WRITER` thread (bounded queue of 32, then "busy"), which orders saves for paths that alias one sidecar and retries a sidecar that changed during the save up to three times; no mutex is held during file I/O. `video_transport.rs` serves a clip to the page's media element: a loopback-only HTTP listener (`video-listener` thread, a `video-response` thread per connection, at most 8) with range and HEAD support, where `open(Source)` returns `http://127.0.0.1:<port>/video/<token>` for one mounted file or one Immich asset and `close(url)` revokes it. At most 8 leases are live, the oldest evicted; a lease expires after 12 hours; Immich bytes are fetched with the lease's own client. |
| [bindings.rs](../../src-tauri/src/bindings.rs) | The typed command protocol (tauri-specta, pinned exactly in Cargo.toml). `commands()` lists every `#[tauri::command]` of ours (each carries `#[specta::specta]`); their signatures and reply structs (`MetaReply`, `BuildInfo`, ...) are exported to [bindings.ts](../../src/bindings.ts), which the page reaches only through [commands.ts](../../src/commands.ts), and `handler` is the app's one invoke handler for them. [typed-commands.test.mjs](../../../verify/typed-commands.test.mjs) (engine-free, in CI) fails when a page file other than bindings.ts imports or calls `invoke`, and when a `#[tauri::command]` is missing from `commands()` or lacks `#[specta::specta]`. Failed commands reject with their error string, as `invoke` does. Binary replies return `Frame`, exported as `ArrayBuffer`. Reply structs are read from the engine's JSON without denying unknown fields. The generated file is checked in: `cargo test` fails when it is stale; regenerate it with `cd app/src-tauri && IMMAGE_WRITE_BINDINGS=1 cargo test --locked bindings`. To add a command, write it with `#[tauri::command]` and `#[specta::specta]`, list it in `commands()`, regenerate, and call it as `commands.name(...)`. Where the Rust layer reads an engine reply into a struct, the struct must fit the engine's real reply: [`tests/engine-replies/`](../../src-tauri/tests/engine-replies) holds those replies per engine command (`<command>.json`, a list of `{label, reply}`), and `ENGINE_REPLIES` in bindings.rs's tests names each command whose reply is typed and fails when its fixture file is missing or no longer parses. Refresh them after an engine change with `python3 -I verify/engine-protocol.py --fixtures app/src-tauri/tests/engine-replies` (headless, about two minutes; deterministic, so a diff is a real change), then run `cargo test`. The open-photo commands' request and reply types are in [typed_session.rs](../../src-tauri/src/typed_session.rs); free-form parts (a module's parameters by field name) stay maps. The library commands' (folders, import, thumbnails, keywords, capture times, copies, map search) are in [typed_library.rs](../../src-tauri/src/typed_library.rs). The export, print, merge, AI Denoise and presets commands' are in [typed_export.rs](../../src-tauri/src/typed_export.rs), and the masks, spots, Upright, AI selection, looks, film, lens, font and AgX preset commands' in [typed_edit.rs](../../src-tauri/src/typed_edit.rs), and the Immich, Preferences, performance, support bundle and menu commands' in [typed_app.rs](../../src-tauri/src/typed_app.rs) (the backup, plugin and memory budget types sit beside their commands); where a reply's shape follows a request flag (`ai_object`, `ai_mask`) or the page owns a document's shape (mask shapes, presets), that part stays a free-form `Value` inside a typed outer struct. Merges, AI Denoise and the generated positives have no `ok` fixture (they need models or a heavy merge): their `image` is the same listing object as `import`'s. |
| [Cargo.toml](../../src-tauri/Cargo.toml), [tauri.conf.json](../../src-tauri/tauri.conf.json), [capabilities/](../../src-tauri/capabilities) | Dependencies (each with its reason); windows, bundle resources (`resources/darktable`, `looks`, `sample`); window permissions. |

Commands by what they reach:

| Reaches | Commands |
|---|---|
| The open photo, through the engine | `open_image`, `get_params`, `set_params`, `module_state`, `render`, `cancel_base`, `cancel_render`, `preview`, `save`, `before_view`, `rawoverexposed`, `history`, `masks`, `mask_shapes`, `combine`, `mask_delete`, `mask_rename`, `mask_map`, `range_map`, `sample`, `zones`, `lenses`, `agx_auto`, `spots`, `spots_enable`, `spot_source`, `look_apply`, `look_amount`, `positive_export`, `ai_object`, `ai_mask`, `ai_depth`, `ai_denoise`, `ai_denoise_preview` |
| The library, through the engine | `open_folder` (engine `import` in batches), `thumb`, `thumb_cached`, `thumb_known`, `thumbs_saved`, `prefetch`, `rest_photo`, `meta`, `meta_set`, `location_set`, `location_get`, `capture_times`, `keywords`, `keywords_set`, `create_virtual_copy`, `remove_virtual_copy`, `hdr_merge`, `hdr_can_align`, `pano_merge`, `pano_can_merge`, `trash_files`, `export_images`, `export_cancel`, `export_preview`, `export_formats`, `fonts`, `print_photo`, `print_profiles`, `printers`, `printer_info`, `softproof`, `spektra_stocks`, `spektra_fetch`, `ai_accel`, `about` |
| Files only | `list_subfolders`, `create_folder`, `folder_volumes`, `path_exists`, `path_kind`, `export_existing`, `presets_load`, `presets_save`, `export_presets_load`, `export_presets_save`, `looks_list`, `sample_folder`, `launch_file` |
| Files the user picks (the dialog opens in Rust, so the page never names the path; each returns null or false on cancel) | `export_presets_export`, `export_presets_import`, `shared_import` (presets and looks), `look_export`, `print_profile_add`, `agx_presets_pick`, and the PDF of `print_photo` and `print_sheet` (the page sends only a suggested `pdf_name`, any `pdf` in the request is dropped by `without_pdf`, and the reply carries the chosen path as `pdf`; the capability grants `dialog:allow-open` and `allow-message` but not `allow-save`) (and `agx_presets` for darktable's own data.db). `look_apply`, `look_export` and `look_delete` accept only a path inside the looks folders (`path_inside`) |
| AI models (download, then the engine's `version`) | `ai_model_ensure`, `ai_model_reinstall` |
| Immich (HTTP) | `immich_albums`, `immich_create_album`, `immich_export_check`, `immich_browse_check`, `immich_search`, `immich_libraries`, `immich_suggestions`, `immich_people`, `immich_tags`, `immich_thumb`, `immich_resolve` |
| Plugins | `plugin_find_apps`, `plugin_pick_app`, `plugin_choose_app`, `plugin_add_app`, `plugin_config`, `plugin_config_save`; preflight and handoff commands for PhotoCraft and custom editors, PureRAW, and Helicon; `plugin_job` for Macro Studio; watch and return commands. |
| Backup (zip files; the dialogs open in Rust) | `backup_components`, `backup_pick_save`, `backup_pick_open`, `backup_create`, `backup_inspect`, `backup_restore`; create asks the engine for `data_backup` |
| Performance | `perf_set`, `perf_modules`, `perf_report_write`, `perf_ping` |
| The window | `preview_fullscreen`, `display_scale` |
| The build | `build`: the version and commit, answered without the engine. `build.rs` sets `IMMAGE_BUILD_COMMIT` and `IMMAGE_BUILD_DIRTY` from Git; `build_label` in app_cmds.rs shortens the commit to ten digits with `-dirty`, as `about` and `build` return it, and `perf_report_write` stores the full commit and the dirty flag as every report's `build`. Built outside Git, all are absent. |

Events from Rust: `folder-progress`, `export-progress`, `ai-model`,
`launch-file`, `plugin-returned`, `plugin-watch-end`, and `engine-state`
(`down`, `ready`, `slow`, `failed`; see `supervise` in app_cmds.rs). The immporter plugin
emits its own (`import-done`, `volumes-changed`, ...).

### Import pre-cull

The embedded `immporter` plugin supports read-only pre-culling before import:

- **Full-resolution preview protocol**: `preview://<gen>/<item>` serves full
  embedded JPEGs from RAW files or paired/standalone JPEGs read-only without
  re-encoding, passing container orientation in the `X-Orientation` header.
- **Lightbox & read-ahead**: `ImportLightbox.tsx` decodes previews through a
  9-frame `ImageBitmap` LRU cache with read-ahead (3 forward, 1 backward),
  supporting Fit/100% zoom, pan, wheel zoom, and Pick/Reject/Star/Auto-advance
  shortcuts. The zoom and the point in the middle of the view belong to the
  lightbox, not the photo: they carry over between photos, and a rebuilt item
  list (every scan batch and every mark) must not touch them. A mark that
  filters the open photo out moves on to its neighbor (`photoToShow` in the
  importer's `lightbox.ts`).
- **Look**: the importer's own `ui.css` holds its controls (`im-*` classes) in
  Tailwind's `components` layer. `.import-view .immporter` in `styles.css` maps
  its `--app-*` colors to the theme's tokens.
- **Checks**: `verify/import-lightbox.test.mjs` runs `ImportView` with the real
  importer over a pretend card (`app/harness/importview.html`).
- **Local persistence & XMP carryover**: `set_precull_marks` is an async Tauri
  command that updates in-memory scan state and persists flags/ratings via
  `spawn_blocking` to the `precull_marks` table in `immporter`'s
  `catalog.sqlite` so the source card stays read-only. During import, marks are
  written to standard `.xmp` sidecars at the destination and backup folder
  without overwriting existing sidecars.

### Backup and restore

[backup.rs](../../src-tauri/src/backup.rs) writes and reads one .zip. Its
`manifest.json` has `format` (1), `app`, `version`, `created` and `components`
(each with its `files` and `bytes`). Every file sits under its component's
folder: `settings/settings.json`, `presets/presets.json`,
`export_presets/export-presets.json`, `looks/<name>`, `plugins/plugins.json`,
`darktable/data.db` and `cull_learning/examples.json`. The learning component
contains active learned examples only; its setting remains in `settings/settings.json`. The archive is written as `<name>.<pid>.part` and renamed
when complete. API keys are never in it.

Reading checks every entry before anything else: a name must be
`manifest.json` or a known component's file (no absolute paths, `..`,
backslashes, subfolders, duplicates or symbolic links); the entry count is
capped at 20,000, the unpacked total at 4 GiB, and an entry over 64 MiB may not
expand more than 200 times. A `format` above 1 is refused as a newer Immage's
backup. Each chosen component is then parsed: settings must be a map of
strings, the presets files must be JSON, `plugins.json` must match
`PluginConfig`, `data.db` must begin with the SQLite header, and the learning
examples file must be a valid export of active examples. `looks` files
are copied without parsing. Everything is staged in `backups/staging-<pid>/`
and validated there before anything is replaced; any failure leaves the app as
it was.

Restore first keeps a copy of each chosen component's current files in
`backups/pre-restore-<stamp>/<id>/` (a `-n` suffix if the name exists), and
keeps only the three newest such folders. `immage backup restore --overwrite`
(`backup::restore_over`) removes its own copy once the restore succeeds and
leaves earlier ones; a failed restore keeps it. For `cull_learning`, this saves the
current examples file before replacement. The archive's active examples then
replace both active and inactive local learning state; they do not inherit local
undo history. Forget clears current examples but leaves backup and pre-restore
copies intact. Components are replaced data.db
first. If darktable is chosen, the whole replacement runs inside
`Engine::stop_for_restart` (engine.rs): the engine is quit and reaped while the
engine lock is held, the files are swapped, `-wal` and `-shm` beside data.db are
removed, and the lock is released so the supervisor starts a new engine. Only
then is `settings.json` replaced, through `Settings::replace_all`, which writes
the file before swapping the map (native keys included). Plugins are the one
component rewritten before it is put in place: each plugin keeps the program from
the current `plugins.json` with the same id, and any other gets an empty
program. A program path is never taken from a zip.

In the app, create asks the engine for `data_backup`, which runs `VACUUM data INTO` the
given path (`library_data_backup` in library.c). That makes a consistent copy
while the engine holds data.db open, where copying the file could miss what is
in its write-ahead log. The copy goes to `backups/snapshot-<pid>/` and is
removed afterwards.

The command line ([cli.rs](../../src-tauri/src/cli.rs)) uses the same `create`,
`inspect` and `restore`, without an engine:

- `instance.lock` ([instance_lock.rs](../../src-tauri/src/instance_lock.rs)) is an OS
  file lock. The app takes it shared in `setup`, before `Settings::load`, and
  holds it until the process ends. A command-line backup takes it shared, a
  restore exclusive, so a restore is refused while the app runs and an app
  started during one waits 5 s, then says so and quits. It comes before the engine
  and store locks. The app's own restore already runs under the app's hold.
- An app from before the lock, or an engine still exiting, shows as a live darktable
  process in `config/data.db.lock`; a restore waits 5 s for it.
- A restore first removes `staging-*` and `snapshot-*` folders left by killed runs, and
  keeps a damaged `settings.json` as `settings.json.corrupt-<stamp>`.
- Where the file system has no locks, the app starts, a backup is made, and a
  restore is refused.
- The AppImage launcher passes the caller's folder on in `IMMAGE_CWD`, as `AppRun`
  changes it.
- Create reads `settings.json` with `Settings::read_only`, which moves and writes
  nothing, and the learning database directly: opening `CullStore` deletes part
  files the app may be writing.
- `copy_data_db` copies data.db without an SQLite lock, since darktable sets no busy
  timeout and would lose a write made during one. It reads the bytes until two
  reads 100 ms apart agree and (Linux, macOS) no process holds an SQLite write lock,
  then runs `quick_check` on the copy.

### Processing from the command line

`immage process PHOTO|FOLDER... --out FOLDER|FILE`
([cli_process.rs](../../src-tauri/src/cli_process.rs)) takes `--preset`,
`--export-preset`, `--look`, `--xmp`, `--no-defaults`, `--format`, `--quality`, `--bpp`,
`--color-space`, `--long-edge`, `--conflict unique|overwrite|skip`,
`--recursive`, `--save-edits` and `--json` (one line a photo, then a summary).
Each photo: `import`, `xmp_read` for `--xmp`, the script's `edit` (new-photo
defaults on a photo never edited, then the preset), the look (`open`, `look`,
`save` with `--save-edits`), `export`. `immage presets list` prints the
built-in and user presets; `presets list --export` the export presets.

- It never uses the app's engine or config folder. `Private` copies `config/`,
  the built OpenCL programs and the four settings `Engine` reads into
  `<runtime>/command-line/run-<pid>-<time>`, and removes it at the end, so it
  runs beside an open app. When a photo failed, the engine's log is kept as
  `command-line/run-….engine.log` (the path is printed) and removed by a run a
  week later.
- `run-….lock` is held while its copy is in use. The next run removes copies
  whose lock is free, under `command-line/lock`, which is also held from making
  a copy's lock file to locking it. `instance.lock` is held shared while
  copying. The order is `command-line/save-edits.lock` (tried, never waited
  for), then `instance.lock`, then `command-line/lock`.
- The engine starts with `--no-sidecars` (`library_no_sidecars`), which stops the
  two writers beside a photo: `_write_sidecar_location` (library.c) and
  `_compress_history` (session.c), whose sweep rewrites `.dtdata` on open too.
  A command that writes there by another path (AI masks, denoise, merges) must
  check it before `process` uses that command.
  `paste_batch` takes no undo snapshots there (`_paste_undoable`, session.c):
  a snapshot's raster data would go beside the photo under its version
  (`dt_dtdata_path`), and a damaged `.dtdata` would fail the paste. `undo` and
  `redo` are refused; `abort` only ends the batch. With `--save-edits` the engine runs with sidecars, so
  the snapshots, and their `.dtdata` beside the photo, are taken as in the app.
  The script holds the engine weakly: the run owns it, and it stops before the
  private folder is removed. A call's leftover timers are cleared when it ends,
  and a call that runs a million timers fails.
- `--save-edits` starts the engine without the flag. It is refused with exit 3
  while another `--save-edits` run holds `command-line/save-edits.lock`, or
  while anything else holds `instance.lock` (the app, a restore, or another
  command for longer than 5 s). It then holds `instance.lock` shared and
  `save-edits.lock` alone to its end, which keeps out a restore and another
  such run. The app is checked only at the start: one opened during the run is
  not stopped, as the app also takes the lock shared. The app's library
  takes up a saved edit when it next imports the photo (checked with two
  engines on separate libraries sharing one photo).
- `--xmp` is the engine's `xmp_read`: that sidecar's edit in place of the
  photo's own, in the library only. It reads no `.dtdata` of that sidecar.
- With the app open the engine uses the `small` resource level, as both share
  the GPU. A photo that ends the engine fails alone; the engine starts again.
- Virtual copies are not exported, only the photo itself.
- **Presets run the page's code.** Defaults and presets are TypeScript
  (`runPaste`, `preparePastePhoto`, `newPhotoDefaults`, `presetValues`), so
  [cli_js.rs](../../src-tauri/src/cli_js.rs) runs them in QuickJS (`rquickjs`)
  rather than a Rust copy that would drift. `app/src/cli/main.ts` is bundled by
  `app/cli.rolldown.config.mjs` (`npm run build`, so `tauri build` has it) to
  `app/dist-cli/immage-cli.js`; `build.rs` sets `cfg(cli_script)` and embeds it
  when present. Without it (a bare `cargo build`) presets and defaults fail
  with a message; `--no-defaults` without `--preset` needs no script.
  `cli/host.ts` stands in for `@tauri-apps/*` and `@immporter/*`: `invoke` maps
  each command to its engine request as the Rust command would (as
  `verify/shim.mjs` does under Node), through the host's `__engine`; `__read`
  gives the preview and zone files the engine writes in the private folder;
  `__settings` and `__presets` are the app's `settings.json` and
  `presets.json`, read once; `settings_set` does nothing. A command missing
  from the table fails the photo, as `runPaste` can let a failure pass with no
  error. `cli/prelude.ts` supplies what QuickJS lacks: English-only `Intl`,
  `TextEncoder`/`TextDecoder`, `crypto`, `localStorage`, and timers on a clock
  of their own that `Script::call` advances when no job is pending. The script
  is created before any folder is made, so a wrong `--preset` fails first
  (`find`), and is given the engine (`attach`) once it runs; the engine is an
  `Rc<RefCell<Engine>>` shared by the photo loop and the script, one request at
  a time. CI runs `presets list` on all three systems' release builds.
- **Export presets.** `--export-preset` is resolved before the target
  (`exportFind`: the preset over the dialog's `DEFAULTS`, its long edge as the
  dialog's, the canvas's longer side with a canvas), so its format can choose
  the extension. `chosen` lays the typed options over it, then the dialog's
  defaults; a file name in `--out` wins over the format. Each photo's frame
  (`frameFor`) and file name (custom or template naming, `expand`) come from
  `exportPlan`, after the edit, from the engine's `meta` of that photo, as
  ExportDialog's `stemFor` makes them; a name is cut to one path part
  (`plain_stem`). The metadata switches and the preset's keywords go into the
  export request as `export_images` sends them. Not taken: the folder,
  subfolder, source-folder and Immich target (`--out` decides), `reveal`,
  upscaling and keywords on the originals (both warn).
- A preset is applied as Editing Presets applies it to grid photos
  (`applyEditingPreset`): values, custom HSL and module presets, without its
  lens or metadata (the dialog's boxes default off). Built-ins match by their
  English names.

### MCP server (`immage mcp`)

`immage mcp [--allow-save]` ([mcp.rs](../../src-tauri/src/mcp.rs)) serves the
Model Context Protocol (JSON-RPC 2.0, protocol 2025-06-18) on stdin and stdout
for an agent that launches it. The viewing tools
(stage 1) are `open_photo`, `photo_info`, `close_photo`, `render` and
`image_stats`; the develop tools (stage 2) and `export` and `save_edits`
(stage 3) are listed below. Only `save_edits` writes beside a photo, and only
with `--allow-save`. The design and review outcome are in `notes/design-mcp.md`.

- **Process shape.** It is `process`'s machinery with a longer life: a
  `Private` copy of the data, one engine from `Engine::spawn_without_sidecars`
  (so nothing is written beside a photo; see the `--no-sidecars` note above),
  and one QuickJS `Script` holding one photo's `Session` (`cli/mcp.ts`, global
  `immageMcp`, in the command line's bundle). One thread works. stdin is read
  on a second thread into a channel, as newline-delimited JSON or with
  `Content-Length:` headers; a reply uses the framing of its request.
  `notifications/*` are not answered; `notifications/cancelled` is ignored in
  the private copy, so a request already sent runs to its end (a call in the
  window is cancelled, below). End of input or `shutdown` quits the engine and
  removes the copy; a killed server leaves a copy that the next run's `sweep`
  removes. The copy starts at the first call that needs it (`LazyHeadless`), so
  a session that only uses the window never starts an engine.
- **Stdout.** The protocol goes through a duplicate of fd 1 (close-on-exec, so
  the engine does not inherit it), and fd 1 is pointed at stderr before
  anything else runs, so no stray print can corrupt the stream. On Windows
  `bin/immage-cli.rs` passes the process's stdin and stdout through, in chunks
  flushed at once (a Content-Length message ends in no newline). Untested on
  Windows.
- **Locks.** None is held between requests. The copy is made under
  `instance.lock` (shared, as `process`) and `command-line/lock`; the
  `run-….lock` marks the copy live. `save_edits` takes
  `command-line/save-edits.lock` (tried, never waited for), then `instance.lock`
  exclusive (`instance_lock::exclusive`, which waits up to 5 s for another
  command or an engine of the app), and drops both before it replies. The
  `run-….lock` files are only ever try-locked by others, so holding one while
  asking for `instance.lock` cannot deadlock. Before taking them `save_edits`
  waits for the session to settle and checks that the photo's folder answers
  (`volumes::answering`); the stale check, the engine save and the identity
  refresh then run under both. A save to a share that stalls after that check
  holds `instance.lock` until it finishes, so the app may report that it is
  busy. With the app open the engine uses the `small` resource level.
- **A photo.** `open_photo` records the sidecar's identity (exists, size,
  modification time, SHA-256), imports in Rust (the engine's library is in
  memory and import reads the XMP), then calls `immageMcp.open`, which opens a
  background `Session` as `batchPaste.ts` does and, for a never-edited photo,
  applies the new-photo defaults (`preparePastePhoto`). Every `immageMcp` entry
  waits for `Session.settled()`: a call's timers are cleared when it ends.
  Closing or replacing a photo sends the engine `forget` for it, so opening the
  same photo again reads its sidecar again. The photo is the image of version 0
  (whose sidecar is `<photo>.xmp`); an import that gives only virtual copies
  is refused. A sidecar that exists but cannot be read has no hash, and a save
  refuses it. `Opened.changed` is set when `set_adjustments`, `set_module`,
  `auto`, `apply_preset` or `apply_look` changed something (the page's code
  reports it through `immageMcp.changed`, which Rust asks after each of them),
  not when they set what was already set; `reset_edits` clears it. Paths from
  the agent (`path`, `out`) are full paths or begin with `~`; the folder is
  checked with `volumes::answering` before anything touches it, and `export`
  with `conflict` overwrite refuses an existing file that is a photo.
- **Pixels.** `render` and `image_stats` send the engine `preview` with `rgba`
  set to `preview.rgba` in the private copy; Rust reads the RGBA, drops the alpha,
  encodes a JPEG (quality 90) or measures it (Rec. 709 luminance on the 8-bit
  values), and never passes pixels through QuickJS. Long edge 16 to 4096.
- **Failures.** A tool error is a result with `isError`. An unknown tool is
  JSON-RPC -32602, an unknown method -32601. When a tool fails and the engine
  no longer answers `version`, it is started again, `immageMcp.reset()` drops
  the session, and the reply says the open photo and its unsaved edits were
  lost.
- **Boundary.** `cli/host.ts` `COMMANDS` is the only way the page's code
  reaches the engine. Stage 2 added two read-only commands to it, `module_schema`
  and `toneequal_auto`; `verify/mcp-host-allowlist.test.mjs` also checks that
  the MCP page files never call a writing command, change a module preset or
  an instance, or reorder the pipe.
- **Develop tools** (`mcp/tools.ts`, taking a `Ctx`; all in the one background `Session`; each entry waits for
  `settled()` and then reports the first failure the session raised).
  - `list_controls`, `get_adjustments`, `set_adjustments`
    (`mcp/controls.ts`). `listed()` applies PanelView.tsx's rules to
    `panels` in `manifest.ts`: the panel's `showIf`, `choiceShows`, the
    `whites_brilliance` rule, `controlUsable` (RAW-only, negative and film
    greying), `routedControl` (a converted negative's own sliders) and
    `optionsFor`; a hidden panel's controls (Crop, Upright, Tone Mapper) are
    listed with `edited_by_tool`. Film Simulation's switch, stocks and pack
    identity (`FILM_TOOL_IDS`) are left to `apply_film_simulation`, and its
    other controls are listed only while it is on. Hard limits are `typed.min/max` else
    `min/max`. `set_adjustments` checks every entry first (known id, finite
    number, limits, choice option, a tone mapper choice the photo can take) and
    applies nothing when any is refused; values snap to the control's step
    as `typedValue` does and the snap is reported. Then `endBaseline()` once,
    `setMany(entries)` (never `coalesce`), `settled()`, and the reply lists
    the applied ids and every control whose value moved.
  - `auto` runs App.tsx's one-click tools without the canvas: `tone`
    (`runAutoTone`: zero the five sliders, `zones` for `autoExposure`, AgX's
    range from `agx_auto`, then `autoTone` on an engine `preview` frame), `agx_levels`, and `toneequal_exposure` / `_contrast`
    (`toneequal_auto` applied with `setFields`). Auto white balance measures
    through canvas frames and is not offered.
  - `list_modules`, `module_schema`, `get_module`, `set_module`
    (`mcp/modules.ts`). The modules are the ones `LAYOUTS` has cards for,
    with the engine's `instances`; fields come from the engine's
    `module_schema` (numbers only; arrays up to 64 elements spelled out,
    larger ones listed as `not_editable`; `liquify`, `retouch`, `rasterfile`
    refused). `set_module` validates every path, limit and enum name before
    anything is sent, then edits as the Advanced card does: `editOf` for the
    layout's side effects, `setFields` / `setAdvancedEnabled`, `reloadAdvanced`,
    and reports the Simple controls that moved. Both tools also request the
    fields an open card loaded (curve nodes), so reading a module leaves the
    card its settings (`verify/assistant-cards.test.mjs`, real engine).
    Switching a tone mapper on while
    another is on is refused. Instances cannot be added or moved.
  - `list_masks`, `add_mask`, `edit_mask`, `delete_mask` (`mcp/masks.ts`): see
    [Assistant mask tools](masks.md#assistant-mask-tools).
  - `list_presets`, `apply_preset` (`mcp/presets.ts`, shared with
    `immage presets`/`edit`): the preset's values through `applyClip` and its
    module presets as `runPaste` applies them, on the open Session; lens and
    metadata are left out, as in `edit`.
  - `list_looks`, `apply_look`: Rust lists the look files (`looks_in`), finds
    the one named and gives its path to `immageMcp.look` (`setLook`,
    `setLookAmount`). A look is not turned to color on a black-and-white
    photo as the app's picker does.
  - `list_film_simulations`, `apply_film_simulation` (`mcp/film.ts`): the stocks
    come from the engine's `spektra_stocks` for the open photo. A choice sets
    what `filmChanges`, `paperChanges` and `presetValues` (`spektrafilm.ts`) do
    in the panel, preset first, then film, then paper, as one `applyClip`, which
    also switches off the tone mappers no slider covers. Refused without the
    data pack (the tools never download it), on a converted negative, and for a
    slide film with a paper.
  - `export` (stage 3): `cli_process::export_open` turns the tool's arguments
    into `process`'s own options (`export_args`, so one parser checks them) and
    uses `target`, `chosen`, `can_write` and `Job::write`, which `process` uses
    too: format from `out`'s extension or `format`, the export preset
    (`exportFind`, `exportPlan`), `export_target`'s numbering for `conflict`,
    and AVIF/HEIF/EXR availability. Rust waits for `immageMcp.settle`, then
    sends the engine an `export` for the open imgid with no `save` before it:
    an export with no job tag writes the open photo's history itself
    (`_cmd_export`). It never writes over the photo (a name that is the photo's
    own is refused; the folder case is `process`'s `originals` rule), creates
    the folder, and checks first that the folder answers (`volumes::answering`).
  - `save_edits` (stage 3, only with `--allow-save`): refused without a photo,
    without an agent change since it was opened ("nothing to save") or when the
    photo's folder does not answer. Then `save-edits.lock` → `instance.lock`
    exclusive ("Quit Immage to save edits" on Busy), then the stale check: the
    sidecar's identity (`sidecar_of`: exists, size, mtime, SHA-256) is compared
    with the one recorded at `open_photo` and any difference refuses ("the
    photo's edits changed since it was opened"; the engine's library is in
    memory and holds the sidecar as it was then). Then `settle` and the engine
    `save {sidecar: true}`: `session_save_ex(err, force_sidecar)` runs
    `_compress_history_forced` (the `.dtdata` sweep under `session_dtdata_lock`)
    and `library_write_sidecar_forced` for that one save, while
    `library_no_sidecars` stays on for every other path and thread
    (`session_save_pending` is unchanged). The identity is recorded again so a
    second save in the session is not refused as stale, and the locks are
    dropped before the reply.
  - `reset_edits`: Rust closes the photo, sends the engine `forget` for its id
    (the private library's record, so the XMP is read again) and opens the file
    as `open_photo` did. There is no undo or redo.

### Window or private copy, per call

[mcp_window.rs](../../src-tauri/src/mcp_window.rs) makes `immage mcp` use the
open Immage window when the app accepts an assistant (Preferences switch), and
the private copy above otherwise. Design: `notes/design-mcp-live.md` (section 1
"Mode: decided per call, sticky per photo", section 2).

- **Mode.** Before each `tools/call` the `Router` decides: connected to the
  window, then window; else, with no private photo open, find `window.json`,
  connect and say hello (`assistant_link` client API), and `ok` is window; else
  the private copy. A private photo makes the mode sticky until `close_photo`;
  while it is open a reachable `window.json` is only mentioned once. The tool
  list is the same in both modes; `photo_info` reports `mode` and `initialize`
  carries `instructions` about the two modes.
- **Hello answers.** `starting` is retried every 500 ms for 10 s (each wait on
  the merged channel, so a cancel or the end of stdin ends it) and then is a
  tool error, not a fall back to the private copy. `busy`, `token`, `protocol`,
  a missing or unreachable window and (Windows) an access error work privately
  with a note; "no window" is believed for 2 s. Whether the app runs
  (`instance_lock::in_use`) is asked once per mode change, for the note about a
  switch that is off and for the copy's GPU sizing.
- **Notes.** A mode change is told once, as the first text of the next reply
  (an error reply carries it before its message): into the window, out of it
  (with the reason when the window said `bye`: "turned off" or "Immage was
  closed"), the window offered while a private photo is open, the switch off.
- **Window tools.** Everything is forwarded as `{id, tool, args}` and the
  window's `{id, content, isError}` is the tool's reply. Decided here:
  `open_photo` (the path is checked like the private copy's, then it must be
  the photo the window shows, else refused), `close_photo`, `reset_edits` and
  `export` (refused), a render or `image_stats` size above 2048 (refused, never
  shrunk), `save_edits` (forwarded so the page settles, answered
  `{"saved":"automatic"}`). "The window reloaded" arrives as the window's own
  error reply and leaves the link up.
- **Threads and channels.** The main thread is the only writer (stdout and the
  socket) and the only decider. Both readers feed one channel of `Event`s: the
  stdin thread (`mcp.rs`), and a socket reader per link (`spawn_reader`) that
  accepts lines up to 32 MiB (`assistant_link`'s client role) and ends when the
  link is closed. No lock is taken. During a window call, the main thread
  waits on that channel: `notifications/cancelled` for the running request
  sends `{"cancel":n}` and the call is not answered once the window's reply
  comes (up to 10 s; ping and other messages are still taken meanwhile); end of
  input during the call sends the cancel, closes the link and ends the server
  without a reply (requests queued before the end are all answered when it was
  seen between calls); `ping` is answered at once; other requests wait their turn.
  Socket lines between calls (`bye`, the end) are handled as they arrive.
- **Connect.** On unix the connect is non-blocking with a 2 s limit and checks
  that the socket's owner is this user; on Windows `ERROR_PIPE_BUSY` is asked
  twice before it is read as `busy`.
- **Tests.** `mcp_window/tests.rs`: a fake window made with `assistant_link`'s
  server API (hello answers, replies, cancel, `bye`, a closed connection) and a
  fake private copy. They cover each rule above; the app's page side is not
  involved (it answers `starting` until it is ready).

### Assistant link (local transport)

[assistant_link.rs](../../src-tauri/src/assistant_link.rs) is the transport for
letting `immage mcp` edit the photo in the open window. It is a library only:
no thread starts here. `assistant_window.rs` (the app's supervisor) serves it;
`mcp_window.rs` (the client) uses the rest. Design: `notes/design-mcp-live.md`.

- **Ownership.** `Owner::take(runtime)` try-locks `<runtime>/assistant/window.lock`
  (never waits). Held elsewhere is `OwnerError::Held`; a free lock means anything
  left in the folder is stale, and `window.json` is removed without a probe. The
  lock file stays. `Listener::bind` keeps an `Arc<Owner>`, so the endpoint and
  `window.json` are only touched while the lock is held.
- **Endpoint and discovery.** Unix: `assistant/window.sock` (`0600`, folder
  `0700` and ours), or `immage-assistant-<8 hex of sha256(runtime)>.sock` in
  `$XDG_RUNTIME_DIR` (Linux) or `$TMPDIR` (macOS) when the path is over 100
  bytes; that folder must be ours and closed to group and others (0700), or the
  link is not served. A peer that is not our uid is closed in `accept`. Windows:
  `\\.\pipe\immage-assistant-<random>`, DACL for the current user's SID only,
  `PIPE_REJECT_REMOTE_CLIENTS`, first-instance flag on the first instance only,
  `nMaxInstances` 2; an elevated app adds a High no-write-up integrity label, so
  a normal client gets access denied. The client opens only a name of the form
  `immage-assistant-` plus 32 hex digits, and only if the pipe's server process
  is the pid in `window.json`. `window.json` (`protocol`, `immage`, `pid`, `endpoint`,
  `token`) is written after the bind, by tmp file and rename, `0600` from its
  first byte (a new file, `O_EXCL`, after any leftover temporary is removed); the token is 64 hex characters, compared in constant time.
- **Lines.** One JSON object per line. The window's reader refuses lines over
  1 MiB and its writer refuses over 32 MiB; the client's are the other way
  round (`Role`). Every read and write takes a deadline; a writer that failed
  in any way is spent (half a line may be on the wire), so the connection is
  closed. A reader that met an over-long line is spent too.
- **Hello.** The first line carries `{"hello":1,"token":…,"client":{…}}` within
  2 s of the connection being made (the clock starts at accept, not at the call
  that reads it). `read_hello` gives `Late`, `Closed`, `Token` or `Protocol`;
  `Conn::refuse(reason)` answers `busy` or `starting` and closes.
- **Locks and threads.** The module's only lock is `window.lock`, held by its
  `Owner` (the supervisor thread, later) and never together with another lock or
  waited for, so it cannot deadlock with `instance.lock` or `save-edits.lock`.
  A `Listener` is used by one thread; its `Stopper` is the shared handle. A
  `Conn` splits into a `Reader` (one thread), a `Writer` (one thread; the
  connection thread is the only writer) and a `Closer` (any thread), which wakes
  a pending read. Unix: `shutdown(Both)`, and bytes already written still reach
  the peer. Windows: `CancelIoEx`, and the pipe handle, shared in an `Arc`, is
  closed only when the last part is dropped; the peer sees the end then.
- **Tests.** `assistant_link/tests.rs`, platform-independent where it can be;
  the `windows` module there runs in the Windows x64 CI job (`cargo test
  --release --locked assistant_link`, after the build).

### Assistant window (serving the link)

[assistant_window.rs](../../src-tauri/src/assistant_window.rs) lets the open
window serve [the link](#assistant-link-local-transport) to one `immage mcp`
and pass its tool calls to the page. The switch is the typed command
`assistant_window_set(on)`, called by Preferences (`AssistantPrefs.tsx`) and the toolbar indicator's Turn off (`AssistantIndicator.tsx`); both follow the `assistant-state` event. Design:
`notes/design-mcp-live.md` (sections 1, 3 and 4).

- **Threads.** One *supervisor* (`assistant-link`, started at setup, idle on
  its command channel) owns `window.lock`, the `Listener`, the connection
  and `window.json`. Commands: `Start`, `Stop(Off|Quit)`, `Retry` (the
  supervisor's own 60 s `recv_timeout` while the switch is on and another
  window owns the lock), and `Accepted(conn)` from the *listener*
  (`assistant-listen`, which only accepts). The *connection* thread
  (`assistant-conn`, one at a time) is the only writer of its stream: replies,
  `bye`, and the error written for a call that is stopped. Its *reader*
  (`assistant-read`) reads the hello, then lines, into the connection's
  channel (`ConnMsg`: `Hello`, `Line`, `ReaderEnd`, `Reply`, `Reloaded`,
  `Stop`). A second client is answered `busy` by a short `assistant-refuse`
  thread; at most four run at once, further clients are closed unanswered.
- **Lock order** (the only nesting; everything else is held alone):
  supervisor command (a channel) -> `window.lock` (try only, supervisor only)
  -> `Settings.map` (the supervisor writes `native.assistant-window` itself,
  after a `Start` or `Stop(Off)` that came from `set` and before it acks, so
  one thread orders the live state and the file; startup and Quit write
  nothing) -> `Shared.emit` (held across one
  `assistant-state` emit so events keep their order) -> `Shared.state` (leaf:
  `on`, status, client name, running call, `page_ready`, the pending map; never
  held across I/O, an emit, a channel wait, the engine lock or the settings
  lock). The engine mutex is taken by the connection thread only through
  `AppState::request_in_epoch`, with `Shared.state` released. `window.lock` is
  never waited for. `Shared.emit` and `Shared.state` are taken after
  `Settings.map` is released, never inside it.
- **Stop sequence** (supervisor, `Off` and `Quit`): remove `window.json`; stop
  and join the listener (before the lock goes, so a `Start` right after is not
  `Held`); send `Stop(reason)` to the connection, which emits `assistant-cancel`
  for a running call, writes that call's error reply, then `{"bye":"off"|"quit"}`,
  closes the stream, joins its reader and ends (all parts of the connection are
  dropped; nothing keeps a `Closer` in the shared state); drop the lock; status
  `off`. A `window.json` left by a quit that was cut short, or by an Off after
  which the process died, is cleaned by the next start under the lock. A client
  that connects while the previous connection is still ending, or has just
  left unnoticed, makes the supervisor wait up to 150 ms for it (200 ms more to
  join it) instead of being told `busy`; one that arrives from a stopped
  link (each link has a generation) is closed. A stop during the hello also
  sends `bye`. Quit: writes wait 200 ms, joins at most 250 ms each, and
  `Assistant::quit` (called first in `RunEvent::Exit`) waits 500 ms for the
  ack; process exit closes what is left.
- **Page protocol.** Rust emits `assistant-call` `{id, tool, args}` and
  `assistant-cancel` `{id}` to the `main` window, and `assistant-state`
  `{on, status, error, client, running}` (status `off|serving|otherWindow|error`)
  on every change. The page answers with `assistant_reply(id, reply)`, where
  `reply` is `{content: [...], isError}`; for the internal call `settle` it is
  `{imgid, epoch}` (or an `isError` refusal). `assistant_ready(true)` after its
  `listen` promises resolve (a load or reload) fails every waiting call at
  once with "window reloaded"; until then a client's hello is answered
  `starting`. A call waits 120 s for the page.
- **Rust-side tools.** `list_looks`, `render` and `image_stats` never reach the
  page except for `settle`: the page settles its edits and reports
  `{imgid, epoch}`; Rust then runs the engine's `preview` through
  `request_in_epoch` with that epoch (a restarted engine says "engine
  restarted; try again"), compares the reply's `imgid` (the engine's `preview`
  reply carries the open photo's id) and encodes with the helpers shared with
  `mcp.rs` (`rgb_of`, `jpeg`, `stats`, `base64`). A size over 2048 is refused,
  never reduced. Only the tools `immage mcp` lists (`mcp::tool_names`) are
  accepted; any other name, and `settle`, is refused in Rust, so the page never
  sees an unknown one. A cancel for a queued call removes it, and one that comes
  during the engine's preview is honoured when it returns. `apply_look` resolves the name with `mcp::find_look_in`, then
  passes `{name, path, amount}` to the page. Every other tool goes to the page
  unchanged.
- **Commands** (`bindings.rs`): `assistant_window()` (non-async, reads state),
  `assistant_window_set(on)` (async; the supervisor's ack, after it has also
  written `native.assistant-window`, on a blocking thread; a failed write is
  `AssistantInfo.unsaved`, kept until one succeeds, not an error: the switch did act), `assistant_program()`
  (async: it looks at the file), `assistant_ready(ready)` and
  `assistant_reply(id, reply)` (non-async: a leaf lock and a channel send).
  The setting is read from memory at setup; `settings_set` refuses `native.` keys.
- **Tests.** `assistant_window/tests.rs`: the supervisor and the real link on a
  fake page (`Host` trait): start/stop/start, quick toggles from several
  threads, retry, one client at a time, one writer through a stop, reload,
  timeout, cancel, quit against a client that never reads, imgid mismatch.

### Assistant calls in the window

[assistantLive.ts](../../src/assistantLive.ts) runs the calls the
[assistant window](#assistant-window-serving-the-link) forwards, on the photo
open in the editor, with the tools of `mcp/tools.ts`. App.tsx starts it once
(`startAssistantLive`) and gives it a bridge (`assistantBridge`, renewed every
render). Design: `notes/design-mcp-live.md` §3.

- **Readiness.** `listen("assistant-call")` and `listen("assistant-cancel")`
  resolve before `assistant_ready(true)`; leaving the page sends
  `assistant_ready(false)` and stops the running call.
- **One call at a time.** A call that comes while the previous one still runs
  (after a cancel or Rust's 120 s timeout) waits up to 5 s, else is answered
  "the previous call is still finishing". A cancel answers a call still
  waiting its turn at once; a running call stops at its next wait
  (`ctx.step`) or change. A tool's own engine requests (`commands.zones`,
  `commands.agxAuto`, `Session.preview`, `commands.toneequalAuto`) cannot be
  interrupted: a cancel that comes during one is seen when it returns.
- **What runs where.** `photo_info`, like `settle`, is refused only without a
  photo or engine. The other read-only tools (`list_controls`,
  `get_adjustments`, `list_modules`, `module_schema`, `get_module`,
  `list_presets`, `list_film_simulations`) run while a dialog is open, the crop tool is up or the user
  holds a control. Editing tools (`set_adjustments`, `auto`, `set_module`,
  `apply_preset`, `apply_look`, `apply_film_simulation`) are refused while `busy()` names any reason.
  `settle` (Rust's render and image stats) waits for the edits and answers
  `{imgid, epoch}`; `save_edits` waits and never refuses. `open_photo`,
  `close_photo`, `reset_edits` and `export` are refused (the client refuses
  them first). Arguments must be an object; only `apply_look` keeps a `path`
  (Rust's), with its `amount` checked here.
- **Busy** (`assistantBridge.busy`, first that holds): `noPhoto` (no editor
  session, the grid, or `Session.closed` with no restart under way), `switching` (`Session.closing`: the
  old session stays until the next photo is open), `restarting` (`lost`, or the engine
  notice `restarting`/`failed`), `userAuto` (`holdRecord`, `tonePending`,
  `autoPending`, `wbTarget`), `userDrag` (`dragging`), `paste`
  (`pastingRef`), `ai` (`aiBusy`), `crop` (`croppingRef`), `dialog` (the
  menus' modal test). Each refusal is logged with `console.warn`.
- **The user wins.** `ctx.mutate` checks, before every change: the same
  session, neither `closing` nor `closed`, the same non-null engine epoch
  (`Session.readoutEpoch`), the same `userEdits` count, `busy()` null, not
  cancelled. `ctx.step` polls `Session.editsSent` every 20 ms, rechecks the
  session, `closed`, the epoch and the cancel after each wait, and gives up
  after 30 s. A failed check throws `Stopped`. App bumps `userEdits` at the top
  of `record` (before its `holdRecord` return), in `restore`, `stepHistory`
  and `compressHistory`, when the engine goes down and when a restore starts,
  and in the Graduated density overlay's `onDragPoints` (which changes the
  module before it records). `verify/assistant-live.test.mjs` scans App.tsx
  for Session mutators a handler calls with neither `record` nor a bump before
  them, against a reviewed list.
- **History step.** The first `ctx.mutate` of a call pushes its step
  (`pushStep`: `pushAside` with the label "Assistant: <step>", leaves the
  Before view): a read-only or refused call never touches the stack. The
  baseline is left to the tool's first real change (`endBaseline` in the
  `mutate` that makes it, and only when a value differs; `apply_preset` always ends it, as applying a
  preset by hand does), so a call that changes nothing leaves a new photo unedited. The redo list is held aside, not released (a redo step
  may hold a batch snapshot). `finishStep` then, in this order: the step is
  no longer in `past` (undone, or dropped by the 200-step limit): release the
  held redo list only; the call changed something (the tool's `touched`, or
  values, look, custom HSL, module states or a listed Advanced card differ):
  keep the step, relabelled "Assistant: <step> (stopped)" when it was stopped,
  and release the held list; nothing changed: remove the step by identity, and
  give the redo list back if it was on top. `finishStep` returns what became
  of the step: `kept`, `undone`, `removed`, `photo` (the session changed or is
  closing) or `engine` (the session was abandoned with its engine; the photo
  opens again from its last save, with a new History). Truncating the history during a call releases the held list too.
- **Panels.** `sync` runs after each change (with the Simple controls that
  moved) and in full when a call that changed something ends, stopped or not:
  what `changeMany` does around `setMany` (Before view off, `baseStale`,
  Editing Preset amount, grain/vignette/transform indicators), then values,
  look, custom HSL and `historyRev`. The module schemas are read again when
  the session changes (`forgetSchemas`).
- **Replies of calls cut short** are written after the step is closed. A tool
  that fails with an ordinary error after a change waits up to 300 ms for the
  engine's or photo's going (a dead engine's rejection comes before
  `engine-state`) and is then a stop; so does a finished one whose edit failed
  on its way to the engine (`Session.sendError`); else its error is followed by the same
  account. A finished call whose step the user undid meanwhile carries that
  account as `note`. Stops are errors
  that say why, and what became of the step: kept (with the Simple controls
  the call had set, `values_after`, and for `auto tone` the sliders now at 0
  that it set to 0 before measuring, with their values before), undone by the
  user, nothing changed, gone with a photo that was closed or opened
  again, or perhaps lost with the engine. Each ends "Call get_adjustments to see the photo now."
- **The App.tsx scan** covers Session's mutators (the list in the test) in
  App.tsx only; other files are not scanned. `createSpot` bumps the counter
  before it adds a fill layer, which comes before its `record` (after the
  color sample).

### Tethering backend

Tethering takes a photo from an OM System camera (written against the OM-1 Mark II) into a
folder, with live view, camera settings and capture review in the page. The engine is not
involved: the whole camera side is Rust, in `om_capture.rs` and its children. The page reaches
it through the generic `camera_*` commands (`camera_capabilities`, `camera_settings`, `camera_more_settings`,
`camera_capture`, `camera_preview_start`, `_stop`, `_frame`, `_control`, `camera_wait`, `camera_release` and the two recovery
commands), which match on a `CameraRef` and call the OM functions named below; today OM is the
only driver. Pairing and the USB slots keep their own `om_*` commands. Enabling it is the page's
`immage.tethering` setting.

**Connection.** The page passes the camera's `OmConnection` (inside the `CameraRef`) to every command. On Wi-Fi and macOS USB, no session survives
between calls except live view's. On Linux and Windows USB, a healthy `UsbSession` parks in `usb_ptp::PARKED` when `UsbTransport` drops while the Tethering panel is open with USB selected, and is closed (`CloseSession`) when `camera_release` runs (panel closes, tethering turns off, transport switches away from USB, or relaunch) or on app exit, or when `camera.close_on_drop()` is called (such as before live-view restore verification, on live-view error exit, in `usb_pair`, and for unsupported models). Windows exposes the experimental OM-1 Mark II USB prototype through the existing `nusb` PTP transport and requires the camera's tether-mode interface to use WinUSB; native hardware validation is pending. `Wifi` carries an address, a PC name and a GUID, which the page
reads from the keychain with `load_om_pairing` (saved by `save_om_pairing`; entry `om-wifi-pairing`
under the service `app.immage`, validated by `connection_settings`: a private or link-local IPv4
address, a name of at most 254 UTF-16 units, a 32-digit hex GUID). It speaks PTP/IP on port 15740 as
a command `Channel` and an event `Channel` (`WifiTransport`). `Usb` exists on macOS, where `usb_ptp.rs`
calls ImageCaptureCore through `om_capture/macos_usb_pair.m` (compiled by build.rs), and on Linux
and Windows, where it speaks USB PTP over `nusb`. Windows discovery reads the active USB
configuration because whole-device WinUSB bindings lack interface summaries. Preferences checks
`om_usb_tethering_supported` for direct USB and `om_usb_pairing_supported` for pairing over USB.
`Camera` wraps either transport with one
deadline, an open-session flag (closed in `Drop`) and the PTP helpers `data`, `operation`,
`exchange`, `wait_event` and `handles`. A connection checks `supported_model` before it is used.

**Pairing over USB (macOS and Linux).** `usb_pair.rs` reads and writes the camera's four PC connection slots
(PTP `0x94C0`, `0x94BF`, `0x94C1`) so Wi-Fi pairing does not need OM Capture: `om_usb_pair_slot`
generates a locally administered MAC, writes it with the chosen computer name, and returns its GUID
for the page to save with `save_om_pairing`. The pure payload code is compiled and tested on every
platform.

**Live view.** `start_om_preview` starts one worker (`preview::run`) and returns an id. The worker
writes three camera properties (`PROPERTIES`: `0xd0dc`, `0xd052`, `0xd06d`) to their live-view
values, and polls JPEG frames (PTP `0x9484`, about every 25 ms). Before the first write it saves the
original values to `om-preview-recovery.json` in the app data folder (`Recovery`, with the camera's
serial and which properties were touched), and removes the record only after it has restored them
and read them back. If the app dies or the link drops in between, the next start (or `recover`)
restores first, and `om_preview_recovery_pending` / `discard_om_preview_recovery` let the page show
and clear a record the user has already resolved on the camera. The page receives status changes
on a `Channel<PreviewStatus>` (`starting`, `live`, `stalled`, `stopping`, `ended`, `failed`,
`recovery`) and fetches a frame with `om_preview_frame(id, sequence)`. `PreviewStatus.settings`
counts the camera's property-changed events (0xC108) for a property the exposure panel shows
(`exposure::shown`); when it changes, OmPreview waits 400 ms for the burst to settle and, once no
camera action, control or capture is under way, bumps CameraControls' `refresh` to read the
settings again. It stops with
`stop_om_preview`. Focus, magnify, autofocus and manual focus drive go through `control_om_preview`
(`controls.rs`).

**Exposure.** `om_exposure` reads the Camera card's properties (and writes one) as described in
`exposure.rs`. While live view runs, it is queued to the live-view worker; otherwise it opens a
short session of its own.

**Taking a photo.** `take_om_photo(folder, connection, naming, on_progress)`:
1. Checks the destination on a blocking thread: an absolute, answering (`volumes::answering`),
   canonicalized local folder (`volumes::on_network` refuses shares) with at least `MAX_RAW`
   (128 MiB) free, then chooses the first free file name and opens a hidden staging file
   `*.orf.part` in that folder.
2. Takes the RAW. With live view running, the worker does it (`SessionCommand::Capture`, so
   there is never a second session). Otherwise `capture` connects, checks the shooting mode
   (`check_shooting_mode`: RAW enabled, single-shot drive or High Res tripod or handheld, a short
   exposure), and uses direct transfer (`high_res::capture`) inside `with_direct_capture`, which
   temporarily sets live-view properties under the same recovery record. A single shot whose
   direct-transfer setup fails with `settings` falls back to pressing the shutter and downloading
   the new ORF from the card (`transfer`: wait for object-added events, `raw_size`, PTP GetObject).
   High Res has no fallback.
3. Publishes with `capture_file::publish` (size and ORF check, sync, no-clobber rename) and returns
   `SavedCapture { filename, next_sequence }`.

Progress is `CaptureProgress` on a `Channel`: `WaitingForCamera`, `Transferring { file, received,
total }` (updates at most every 125 ms) and `Saving`. Failures are short string codes the page
translates (`busy`, `recovery`, `destination`, `settings`, `connect`, `unsupported`, `rawDisabled`,
`singleShotRequired`, `shortExposureRequired`, `noRaw`, `pendingTransfer`, `ambiguous`,
`releaseUnconfirmed`, `uncertain`, `save`, `naming`, `sequence`).

**Naming.** `CaptureNaming { pattern, sequence }` comes from the active shooting session. The
pattern must contain `{seq}` once, use only letters, digits, space, `_` and `-`, and be at most 120
bytes; `filenames` yields `<pattern with {seq} as four digits>.<ext>` from `sequence` upward
(at most 10,000 candidates). Without a naming, a capture is `Capture-<uuid>.<ext>`. The extension is
the camera's own file type (`OM_RAW_EXT`, `ORF`). `first_destination` skips names that already exist
before the shutter fires, and `publish` re-checks at the end because a file can appear during the
transfer; an existing file always wins and the next free name is used, which `SavedCapture.next_sequence`
reports so the page can advance its counter.

**Completeness for the folder watch.** The page watches the capture folder by polling
`capture_candidates` and calling `register_capture(path, check_orf = true)` (library_cmds.rs), which
imports a file into the engine only when `capture_file::ready` says its ORF is complete. This
covers files written by other tools and means a half-written ORF is never registered.

**Threads, locks and events.** No Tauri event is used; progress and status use `Channel`s. Camera
I/O never runs on the event loop: commands are `async` and move to `tauri::async_runtime::spawn_blocking`
(`take_om_photo`, `om_exposure`, `om_more`, `discard_om_preview_recovery`, `camera_release`, the USB commands, the keychain
commands), and live view is one long `spawn_blocking` worker. Ownership of the camera is one atomic,
`CAMERA_IN_USE`, taken by `CameraUse::acquire` and released on drop; a second user gets `busy`.
Every shot of any driver runs in `camera/mod.rs`'s `CAPTURES`: a task that owns a `CaptureHold` from the request until its file is saved, so a queued shot, a transfer and a shot without live view all count in `still_capture_active()`, even when the page dropped the command. Quitting refuses new holds (`refuse_captures`), waits up to 180 s for the count to reach zero, lets the page save, and only then calls `begin_shutdown()` ([Quitting](#quitting)). A relaunch cannot be held back, so its callers ask `camera_finish` first. The two atomics take no lock and are raised before `CameraUse` and `PREVIEW`.

`CAMERA_CLOSING` (`begin_shutdown`) refuses new owners and bumps `RELEASE_EPOCH` (`SeqCst`). Lock order is `CameraUse` (outermost atomic, capturing `RELEASE_EPOCH` into `OWNER_EPOCH`) -> `PREVIEW` or `PARKED`; `PREVIEW` and `PARKED` never nest with each other. `PREVIEW` in preview.rs holds the live-view state, one pending `SessionCommand` and `controlling` (one
command at a time, else `busy`); it is never held across camera I/O or a channel send, and
`PREVIEW_WAKE` (condvar) wakes the worker for a new command or a stop (`STOP`, `request_stop`).
Replies to queued commands travel on `tokio::sync::oneshot`. `PARKED` in `usb_ptp.rs` (Linux only, `ParkSlot<UsbSession>`) is a pure leaf mutex held only to store or `take()` an `Option<UsbSession>` and mirror an atomic; `PARKED` is never held across USB I/O or `TRACE`. `release_parked()` does not acquire `CameraUse`: it bumps `RELEASE_EPOCH` (so any in-flight `CameraUse` sees `owner_epoch != release_epoch()` on drop and closes instead of re-parking), takes from `PARKED`, drops the lock, and closes outside the lock. Quitting (quit.rs, `camera_at_rest`) runs `begin_shutdown()` once no shot is left, waits at most 20 s for `om_capture::active()` and live view, and calls `release_parked()`; `RunEvent::Exit` does the same without the wait, as a backstop.

**Page files.** The page side is the [Tethering](#tethering) table under Front end.

## Engine

The engine is a set of C files in [`engine/`](../../../engine), one per
feature area, with `main.c` serving the requests:

| File | Prefix | Holds |
|---|---|---|
| [engine/main.c](../../../engine/main.c) | `engine_` | `main()`, the `_commands[]` table, `_handle`, `_read_requests`, replies, the foreground and background yield, the crash handler, memory pressure and trim. |
| [engine/session.c](../../../engine/session.c) | `session_` | Open and close, the pipes and their followers, holds, history snapshots, `session_set` and `session_get`, render, `session_frame_hash`, preview, save, paste. |
| [engine/match.c](../../../engine/match.c) | `match_` | Match Camera: AgX's settings fitted to the photo's camera JPEG (`match_camera`). See [Match Camera](#match-camera). |
| [engine/wb.c](../../../engine/wb.c) | `wb_` | White balance's temperature and tint, ported from darktable's temperature.c, which computes them only in its GUI. `wb_read` / `wb_write` serve the engine-own fields `temp_k` and `tint` (`_mul2temp`, `_temp2mul` on the camera matrices of `_prepare_matrices`; quirks kept identical to temperature.c). `wb_setting_read` / `wb_setting_write` (`wb_setting` combobox, `wb_tune` finetune, matched with `_match` against the camera's presets), `wb_various_read` (`wb_locked`), `wb_trouble_read` (the warning darktable shows on temperature and on each color calibration instance), `wb_illuminant_read` (`wb_x`, `wb_y`) and `wb_illuminant_changed` serve the Advanced card's extra fields; `wb_mark_user` and `wb_show_own` track a user edit. `wb_presets` is the `wb_presets` command's camera preset list for the menu (`ModuleCard.tsx`). Called from `session_set` / `session_get` in session.c. |
| [engine/library.c](../../../engine/library.c) | `library_` | Folder, import, thumbnails, prefetch, metadata, keywords, capture times, copies and versions, sidecars. |
| [engine/drives.c](../../../engine/drives.c) | `drives_` | Drives held while a read on them is stuck: the mount of a path from the mount table (never the system disk or a memory file system), the count of reads given up on, the running imports, and the `IMMAGE_TEST_STALL_DIR` hook for `verify/stuck-drive.py`. |
| [engine/export.c](../../../engine/export.c) | `export_` | The frame style, fonts, export, positives, upscale, the HDR and Panorama Merge glue, the export pool. `export_formats` (command `export_formats`) writes a 16x16 file through the AVIF, HEIF and OpenEXR plugins at each bit depth on its first call (setting the plugin's depth key under `_format_conf_lock` and restoring it), deletes it, and keeps the result for the engine's lifetime: a build without the HEVC encoder, or with an 8-bit one, lists fewer. The Rust command is async and `request()` blocks off the window's loop. |
| [engine/masks.c](../../../engine/masks.c) | `masks_` | Masks, shapes, combined masks, spots, ranges, zones, sampling, the working space, Upright. |
| [engine/liquify.c](../../../engine/liquify.c) | `liquify_` | Liquify module paths and warps (`liquify_get`, `liquify_set`): converts between shown-image `[0..1]` and darktable RAW sensor coordinates around `mod->iop_order`, runs autosmooth tangent solving (`_smooth_paths_linsys`), and updates `dt_iop_liquify_params_t` and pipe history. |
| [engine/checker.c](../../../engine/checker.c) | `checker_` | Color calibration's color checker detection (the `checker_analyze` command, needs an open photo). Copies darktable's channelmixerrgb.c calibration math and chart homography (src/chart/common.c): takes the sampled pipe image, finds the chart (`_extract_color_checker`, optionally inside a `box` the page drew), checks the fit (`_validate_color_checker`, `_convex_box`), and returns patch centers, the delta E before and after, the fitted illuminant (`x`, `y`, temperature, adaptation) and the 3x3 mix as module fields, or `normalization_unavailable` when an upstream exposure or a bad fit rules out normalizing. With `layout` it returns the chart's patch centers only. The page side is `ModuleChecker.tsx` through `commands.checkerAnalyze`. |
| [engine/ai.c](../../../engine/ai.c) | `ai_` | AI masks, objects, depth and denoise; built only with `HAVE_AI`. A model runs on a thread that then ends (`engine_on_own_thread`, `engine_ai_run`; `engine_ai_run_kept` for faces, eight runs to a thread; the caller waits): on CPUs with SME (Apple M4) ONNX Runtime keeps a table for each convolution of each input in `thread_local` storage, 3.5 GB after one denoise of a 20 MP raw, which neither the model's release nor anything else frees. New code that runs a model goes through them. |
| [engine/facemask.c](../../../engine/facemask.c) | `facemask_` | Face masks' arithmetic, which ai.c's `_ai_face` runs on the AI thread: YuNet on the AI guide (a letterbox pass, then 640 px tiles with 160 px overlap; decode, NMS that also drops a box mostly inside a bigger one, and the validity filter of `faces_detect.rs`), the CelebA-HQ/FFHQ alignment crop from the five landmarks (`facemask_crop`), SegFormer face parsing at 512 into per-class uint8 probabilities (`facemask_parse`), the part names' class bits (`facemask_classes`), painting a face's selected classes back onto the guide with a fade over the crop's outer 15% and faint probabilities cut (`facemask_paint`), and the face a click picks (`facemask_pick`). `HAVE_AI` only. |
| [engine/device.c](../../../engine/device.c) | `device_` | OpenCL, AI acceleration, the ONNX Runtime exports, the GPU check's parity run. |
| [engine/looks.c](../../../engine/looks.c) | `looks_` | Looks and the AgX presets. |
| [engine/film.c](../../../engine/film.c) | `film_` | Film Simulation: spektrafilm's stocks, pack fetch and the installed packs. |
| [engine/files.c](../../../engine/files.c) | `files_` | The file choosers of two module cards: the 3D LUT file of lut3d and the Watermark marker, plus Composite's photo and External raster masks (`rasterfile`). darktable fills LUT/marker lists in its GUI and stores the choice as a name in a char array; the engine's fields are numbers, so a choice is edited as the hash of its name (`_hash`) and found again from it on a write (`files_is_field`, `files_read`, `files_write`). `files_lut` and `files_watermarks` list the choices, `files_set_lut_folder` takes the LUT folder at engine start, `files_overlay_write` and `files_overlay_sync` handle Composite's `imgid`. `files_rasterfile_info`, `files_rasterfile_import`, and `files_rasterfile_clear` read PNG/PFM files into `.dtdata` via `dt_dtdata_file_write_gray` under `session_dtdata_lock` and manage `rasterfile` params. Lists and stored names match darktable's; the engine is built without gmic, so no gmz LUTs. The page side is `ModuleFile.tsx`, `ModulePhoto.tsx`, and `ModuleRasterFile.tsx`. Also here: the atomic publication of generated files (`files_publish_no_replace`, `files_publish_replace`). |
| [engine/engine.h](../../../engine/engine.h) | | The shared internal header: the session types, `_s`, and the prototypes and externs the files share. It documents the lock order, and debug builds check it. |

A function used by another file carries its file's prefix, as print.c's
`print_*` do; one used by its own file stays `static` with a leading
underscore, so a `_name` in the text below lives in the file of its section.
Printing, Upright, HDR Merge, Panorama Merge, the DNG writer, the metadata
stripper and the lens database keep their own files (below).

A request flows through `_read_requests` (the stdin reader thread), which
routes the tagged pool commands and `cancel_base`, `cancel_render` and `merge_cancel` itself and
queues the rest; `_handle` times it, finds its entry in `_commands[]` (an
`eng_cmd_t`: name, `_cmd_<name>` handler and flags), answers "no image open"
for an entry flagged `_CMD_NEEDS_OPEN` when none is, marks the photo unsaved
for one flagged `_CMD_EDITS`, and answers an unknown command with an error.
`_cmd_<name>` parses the request and calls the feature code in its file.
[verify/engine-protocol.py](../../../verify/engine-protocol.py) records and
compares every command's reply, and
[verify/engine-commands.test.mjs](../../../verify/engine-commands.test.mjs)
checks that each command the app sends is in the table.

The engine
holds one session, `_s` (`dt_engine_session_t`): the open image, its develop
(`dt_develop_t`, the module list and history) and five pipes over it.

| Pipe | Built by | Input | Used for |
|---|---|---|---|
| `pipe` | `session_open_image` | the full raw (`DT_MIPMAP_FULL`) | every frame (`render`); `full_width` / `full_height`. `render`'s `skip` leaves ops out of one frame (drag drafts skip grain and diffuse). A `render` with an `id` can be stopped by `cancel_render` (`_stoppable_cancel` on `_render_stop`) |
| `ppipe` | `session_ppipe_ready` | the full raw | AI input, sampling, mask maps, and a `preview` the reduced raw cannot serve |
| `spipe` | `_preview_pipe_ready` | the reduced copy (`_small_serves`) | `preview` (Look and Mood maps, preset tiles, hover) well inside the reduced raw. Its pixels can differ slightly from the full raw's. `_s.preview` is the pipe of the preview being made. On `spipe` demosaic runs on the CPU (`_small_demosaic_kept`), so its output stays in the pipe's cache and a frame of another size starts from it; a GPU run keeps only what comes after `demosaicscale`. The small `drag` pipe does the same only while nothing up to demosaic has changed (`_follower_demosaic`: a Rotate or lens drag); a white balance or highlights drag, or a quick frame after a raw edit, has to demosaic again and may use the GPU |
| `drag` | `session_drag_ready` | a reduced copy of a mosaic raw (`_small_input`, 3072 px on the long edge) for a `reduced` or `quick` fitted frame well inside it; else the full raw | `render` with `draft`: a drag's frames, kept off the main pipe's cache so the release finds its earlier modules there |
| `base` | `session_follower_ready` | the full raw | `render` with `base`: the idle whole-image render, on the GPU when there is one. `cancel_base` stops it (`_stoppable_cancel` on `_base_stop`, from the stdin reader thread `_read_requests`) |

The preview pipes exist so trying a setting never touches the edit or the
main pipe's cache. There are two because samples, masks and AI input need the
full sensor's pixels, while on a 40 MP X-Trans raw the first tile of a Look or
Mood map spent about 3 s demosaicking all of them. Switching one pipe's input
would empty its cache each time.

The drag pipe's reduced raw is made as darktable makes its own preview pipe's
input (`mipmap_cache.c`, `_init_f`): the mosaic is kept and shrunk, so every
module from rawprepare on runs as on the full raw, at a reduced scale. On the
full raw each move of a module before demosaic, or one that moves pixels
(Transform, lens), demosaicked the whole sensor again however small the frame:
470 to 570 ms a Rotate move for a 105 MP raw on an i7-9750H, 100 to 165 ms
with the reduced raw. The page asks for it with `reduced` on those drags only
(`REDUCED_DRAG` in `session.ts`: `RAW_STAGE` without Hot Pixels and RAW
denoise, which read single pixels and noise that the reduced raw has
averaged, and without Liquify, whose warps go by `liquify_set`). That covers
a Basic slider's edits, a turn or reframing written ahead of its render, and
an Advanced card's (`aheadReduced`). Other drags stay on the full raw, whose demosaic the drag pipe
keeps cached; after a reduced drag or a quick frame (below) the idle warm-up
draft (`warmDrafts`) fills it with the full raw again, or the next such
drag's first move would demosaic all of it (1 s for 61 MP on an i7-9750H).
The reduced raw is made at the first drag or preview that can use it and freed with the
photo. A frame at a set scale (zoomed in, a loupe), a diagnostic, an
edit with AI denoise or in-place removals, whose data is the full sensor's
(`_plane_acquire`), and the raw overexposure marks, which `rawoverexposed.c`
maps onto the full raw through the frame's own pipe, keep the full raw.
Changing input rebuilds the drag pipe and empties its cache. A frame from the
reduced raw reports the full raw's size (`full_width`, scaled by
`small_iscale`, within a few pixels), as the page places every frame by it. A
drag's frames are slightly softer than the release's; their colors match.
Capture sharpening keeps its radius, which counts input pixels (`capture.c`),
on the reduced raw. Measured at a fitted 1350 px frame of a 61 MP raw, such a
frame is still softer than the release (mean Laplacian 21.6 against 26.8),
with no halos; the radius divided by `small_iscale` gave 19.8, further from
the release.

With Capture Sharpening on, the main pipe's demosaic sharpens the whole raw
for any frame (5.8 s for 105 MP on an i7-9750H), as darktable's own darkroom
does. A fitted render after an edit to a module at or before demosaic, or one
that moves pixels (`RAW_STAGE` in `session.ts`; a turn or reframing written
ahead of its render sets `rawRerun`), first renders a draft on the drag pipe's
reduced raw (about 0.5 s) and shows it, then the sharp frame. Another edit
during the draft drops the sharp frame for that edit's own. The draft is
still shown if the view has not changed and no turn or reframing waits, so
steps faster than a draft (arrow keys on a slider) show as they go; a new
view, or a turn that moves what overlays, masks and spots are drawn in,
drops it. The draft goes
with `quick`. When the view is wider than the reduced raw gives (about 2765
px), `session_drag_ready` draws it smaller, as a drag's drafts are. It
declines it ("no reduced raw") when the drag pipe would run on the full raw:
a RAW under 6144 px on its long edge, a zoomed view or the raw overexposure
marks. There the draft
would cost what the sharp frame costs and only delay it (twice the time to
the sharp frame for 20 MP on a GTX 1080 and on the CPU), so the page goes
straight to the sharp frame; the edits went to the engine ahead of the
declined draft.

An edit made while that sharp frame renders stops it rather than waiting for a
frame already out of date. The page asks for that frame with `cancelable`
(`Session.sharp`), and for the frame on a slider's release when its drag sent
a RAW-stage value with its drafts (`Session.rawUnsharp`); Rust numbers it from `renders` (`RenderCancel`, beside the
base's `BaseCancel`) and sends the id. A newer edit in `Session.pump` sends
`cancel_render`, which Rust writes to the engine's stdin without the engine
lock; the engine's reader thread sets the main pipe's `shutdown` to
`DT_DEV_PIXELPIPE_STOP_NODES` (`_stoppable_cancel`, `_render_stop`). The
pipe stops at its next module, and capture sharpening between its passes
(the darktable patch, `capture.c`), so the stop comes within about 0.5 s
rather than at the end of demosaic. The frame comes back "canceled" and the
pump renders the newer edit, quick frame first. `STOP_NODES` alone is
checked in `capture.c`: `_module_pipe_stop` (`pixelpipe_hb.c`) never ignores
it before colorout and always drops the module's output, so a partly
sharpened demosaic is never kept. Mask readouts and other full-pipe frames
carry no id and run to the end. `verify/sharp-cancel.py` checks the stop and
that the next frame matches one from an engine never stopped.

An edit does not bring the main pipe up to date at once: `session_changed`
adds it to `pipe_pending`, and `session_pipe_ready` applies it when the pipe
next renders or is read. A new, moved or deleted instance means new nodes, a
rebuild of the whole pipe (65 to 135 ms each on an i7-9750H). That is
deferred only while a `set` runs (`_s.in_set`), and `_handle` applies it
before any other command, so a tool that adds several instances with one
`set` each (Mood seven, a Look five) rebuilds once, before its render, and
every other command finds the nodes as they would have been.

The base renders the whole raw, so each module's output is large (760 MB at
50 megapixels). darktable holds a pipe's cache to its share of memory only
between runs, so `_limit_lines` (session.c) also gives the base and the GPU
check pipe no more cache lines than that share holds, and at least two beside
the two every pipe has. The share follows the Memory level.

Printing and soft proofing are in [engine/print.c](../../../engine/print.c):
printer profiles added to darktable's output list at run time, colorout's
soft proof mode (`softproof`, with every pipe recommitted from colorout and
the proof mixed into `session_frame_hash`), CUPS or Windows printers, and a print
job (`print`, tagged on the export thread) that renders through an in-memory
format, converts with the printer profile and writes a PDF for CUPS or a
file, or spools on Windows. A sheet of photos in cells (`print` with `pages`,
`print_sheet`) is composed a page at a time into one buffer, filenames
included, and goes out the same way. See [print.md](print.md).

Film Simulation's engine side is [engine/film.c](../../../engine/film.c). spektrafilm builds its
film and paper lists only in its GUI, so `film_spektra_stocks` reads the pack's
`profiles/*.json` headers itself with `sf_profile_load()`, from the pack
`sf_fetch_resolve_pack_dir(0, ...)` resolves for a new edit, and copies the
module's `_name_hash`, `_shorten_name` and `_nat_cmp` so names, order and
hashes match its combobox. `film_spektra_fetch` wraps darktable's own fetcher
(`sf_fetch_start(0, 0)`, `sf_fetch_status`, `sf_fetch_cancel`), which runs on
its own thread and posts nothing back without a GUI. The module notices a new
pack by `sf_fetch_generation()` and reloads at its next `process()`, but the
pipes' caches still hold the passthrough it rendered without one under the same
hashes, so `_sf_follow_pack` invalidates every pipe from spektrafilm's
`iop_order` when the generation moves. `_held_for_mode` (session.c) keeps the disabled
entries of the modules a conversion holds off (negadoctor's list, or
spektrafilm's tone mappers) through `_prune_off`.

#### Added film packs

darktable takes the stocks of a new edit from one pack: the one
`plugins/darkroom/spektrafilm/default_pack` names, else a pack its data
repository published. `film_spektra_packs` (`spektra_packs`) lists what is in
the packs folder, unpublished ones included, and sets that key when given
`use`. The page keeps the choice as `immage.filmPack`, and engine.rs passes it
as `--film-pack` (cli_process.rs copies it to a private engine). It is not a
`--conf`: an override wins over every later `dt_conf_set_string`. `film_use_pack`
takes the replaced string out of darktable's table without freeing it, as
`spektra_fetch.c` reads it on the pipes' threads without a copy.

`film_packs.rs` installs a zip, or an unpacked folder by its `pack.json`. It
takes only the files a pack is made of, within darktable's own size limits, and
checks the format, the identity (`pack_hash`), the tables and every profile. It
writes them to `.immage-incoming-*`, a name darktable's lookups pass over, and
renames that into place. No lock is held; the engine is asked for the folder
first and for the list afterwards. Two marks go with an added pack:

- `immage-pack.json` in its folder. Only a pack that has it is removed.
- A modification time of 1970. While darktable has read no manifest it uses the
  newest pack in the folder, and this keeps an added one from replacing its own,
  in darktable too.

An edit records its pack, so choosing another leaves it alone. A shipped preset
is given the default pack's identity (`presetValues`, from `spektra_stocks`'
`default_pack`) where darktable leaves it unbound: the render is the same, and
a later choice does not change it. darktable offers its presets only on a
published pack; `availablePresets` offers those whose stocks the pack has.

Verified: an engine export of a film edit matches `darktable-cli` on the same
XMP exactly (16-bit TIFF, CPU, "film|portrait" on the sample photo). It is the
slowest module Immage runs: a 1600x900 render with "film|portrait" took about
360 ms on an 8-core ARM CPU without OpenCL, against about 35 ms on AgX, so
drags lag. Drafts do not skip it, as they skip grain and diffuse, because it
is the photo's tone mapping.

The GUI case `film` (verify/gui) turns the simulation on, checks that Film and
Paper are menus of stock names, applies "film|portrait" from the Preset menu
with the keyboard and turns it off again. WebKitGTK fires `change` on each
arrow step of a closed select, so the Preset menu keeps the last preset as
its value; a menu that snapped back to its placeholder applied the first
preset on every step. The runner copies the installed pack into the run's
isolated profile.

[`engine/upright.c`](../../../engine/upright.c) is Upright: the
structure detection and fit of darktable's rotate and perspective
(`src/iop/ashift.c`). darktable runs these only from its GUI, so the
GUI-free parts are copied unchanged, with the outlier removal and fit
rewritten to take the lines rather than `gui_data`. Its header names the
ashift.c revision it was copied from. Compare the two when taking a new
darktable release. `upright` (`_cmd_upright` in main.c, `masks_upright` in masks.c) reads the image as it enters
rotate and perspective from the preview pipe (`_working_at` in masks.c,
`_STAGE_ASHIFT`). `points` maps points between the shown image and the
input, for Guided's guides. The crop tool's Auto (`runAutoStraighten` in
App.tsx) asks `upright` for the `level` fit and writes only `tf_rotate`,
converted by `rotateOf` in manifest.ts as `transformMap.read` does, so
`tf_upright` and the `tf_base_*` fit stay untouched; it is disabled while
Upright is on. In Simple mode, Crop owns the Upright and manual Transform
controls (including Guided), together with rotation and flip. Its straighten
drag shows the signed rotation delta that will be applied. Crop Reset restores
camera orientation, Original aspect and the whole frame, then clears rotation,
perspective, Upright and guides.

*Transform sampling invariant:* `masks_upright` reads `_STAGE_ASHIFT` through
`_working_at` before geometry. Rendering the current crop can request an input
region with nonzero `x`/`y` (including on EXIF-oriented portraits). Upright
forces that region's producer and later cache entries to rerender, accepts its
offset, and passes `x`/`y`/`scale` to `upright_detect` so detected lines stay
in sensor coordinates. Other working-space consumers keep their origin-zero
check—do not relax it for mask sampling, as a stale zoom region would clamp
mask samples. Verify after engine builds with
`python3 verify/transform-sampling.py` (`--write-corpus benchmarking/corpus`
retains the synthetic photos).

Color mapping's acquire buttons (Advanced card, `clusters` marker) are `colormapping_acquire {which, n}`
(`_cmd_colormapping_acquire`, `cmap_acquire` in [cmapping.c](../../../engine/cmapping.c)). darktable acquires only in
its GUI: `process()` copies the preview pipe's Lab input into `gui_data`, and `process_clusters()` on the preview
pipe's finish runs `capture_histogram`, `invert_histogram` and `kmeans` and writes the params. The engine has no
GUI data, so the command reads the module's input with `masks_working_colormapping` (`_working_at`,
`_STAGE_COLORMAPPING`: the last enabled piece before colormapping, 768 px on its long side, converted to Lab),
runs the same three functions (copied, with darktable's `dt_points_get` random start) and replies the clusters and
a content hash. It writes no params. The card then sets the engine field `cm_source` or `cm_target` to that hash,
an ordinary `set_params` edit: `cmap_write` restores the arrays and HAS_SOURCE or HAS_TARGET from the sets the
engine has seen (`_seen`, kept per session), 0 clears them as `gui_changed` does, and `cmap_read` hashes the params'
arrays. Undo and the card's snapshot therefore carry two numbers rather than 4000 floats. `source_mean[k][j]` and
the other float2 elements are opaque to introspection, so `cmap_read` and `cmap_write` own those paths too.

[`engine/hdrmerge.c`](../../../engine/hdrmerge.c) is HDR Merge:
darktable's HDR merge of raw brackets into a float DNG, which darktable
runs only as a lighttable job on its selection
(`src/control/jobs/control_jobs.c`). The merge is copied from there
with only its messages changed, and calls darktable's own alignment
(`src/common/hdr_alignment.cc`, with OpenCV); its header names the
revision it was copied from. Compare the two
when taking a new darktable release. `export_hdr_merge` in export.c imports the
DNG; a tagged one runs on the export thread (`export_run`), as it reads
each bracket through an export pipe.
The float writer receives no EXIF; `hdr_merge` then merges it through
`rendered_metadata` so the generated DNG tags and CFA pattern survive, and
stamps the source camera orientation explicitly because the TIFF writer's
top-left default is not the camera's orientation.
An EXIF-write failure removes the temporary output instead of importing it.
The RAW regression in `verify/panorama.test.mjs` checks HDR as well as panorama
thumbnails, rendering and reopening after engine restart.

The standalone denoise path's `_denoise_write` in ai.c calls the CFA or linear DNG writer
without EXIF, then uses `rendered_metadata` and `denoised_metadata` in
`strip.cc`. The latter reads existing metadata before stamping the source
camera orientation and adding the `Xmp.darktable.neural_restore` marker,
preserving DNG tags and previews while preventing automatic denoise presets.
Either metadata failure deletes the output.
The DNG keeps the camera's own Make and Model (`own_camera` FALSE): exiv2 picks
the maker note's reader by Make, and darktable's name for it ("Fujifilm" for
"FUJIFILM") finds none. Without maker notes `exif_highlight_preservation` is 0
and the exposure module no longer puts back what a DR200 or DR400, Active
D-Lighting or Low Key shot held back. Only a converted positive keeps its own.

`denoised_metadata` also carries the source's embedded lens correction
(`_lens_opcodes`). exiv2 does not write a RAW's makernote into a DNG, so the
Olympus and Fuji data darktable reads there would be lost, and
`dt_exif_read_blob` drops a source DNG's `OpcodeList3`; Sony and Panasonic
survive through darktable's own numeric IFD0 copies. The rest are written
as an `OpcodeList3` of WarpRectilinear (and, for Fuji and DNG sources,
VignetteRadial), which darktable's lens module applies as
`CORRECTION_TYPE_DNG`. A DNG source's terms are copied exactly; Olympus and
Fuji are least-squares fits (weighted by r², over r ≤ 1) of the curves
lens.cc's `_init_coeffs_md_v2` builds. Olympus distortion is exactly a
polynomial of that form; Fuji's linear splines fit to about 1.2 px at a
3000 px half-diagonal. The list goes in IFD0, not the raw SubIFD: exiv2
cannot add a tag to an existing SubIFD, and darktable falls back to IFD0
(exif.cc, `_check_dng_opcodes`). Other programs may not read it there.

[`engine/pano.cc`](../../../engine/pano.cc) is Panorama Merge, which
darktable doesn't have: OpenCV's stitching pipeline (`cv::detail`, as
its `stitching_detailed.cpp` sample runs it), kept linear, with the
blend log-encoded into the 15 bits OpenCV's blender takes. Exposure is
matched by Hugin's photometric model rather than OpenCV's one gain a frame
(`_photo`): `_sample_pairs` picks flat, unclipped point pairs from each
overlap of quarter-megapixel float copies, and `_fit` solves for three log
gains a frame and one vignetting polynomial `1 + v0 r² + v1 r⁴ + v2 r⁶`
shared by the frames (Levenberg-Marquardt, Huber loss). `_correct` divides
each frame by its fit before the seams are found and before the blend.
Fits with too few samples fall back to OpenCV's `GainCompensator`; an
implausible vignetting fit falls back to gains alone. Before seam finding,
`_trim_border_mismatches` trims frame-edge regions that strongly disagree with
an overlapping frame (such as a film holder or light-table border and its
penumbra) from each frame's seam mask without reducing overall coverage.
Before feeding `MultiBandBlender`, `_encode` extrapolates kept pixels (`wm > 0`)
into discarded ones (`wm == 0`) from the nearest valid block via
`distanceTransform` so rejected borders cannot bleed across the seam in coarse
Laplacian bands.
`python3 verify/pano-photometric.py` stitches synthetic frames with known
exposures, tints and vignetting and checks the sky for bands and for color
shifts at the overlaps, including a bright pass that fills the top of the
blend's log codes (`_BLEND_CODE_MAX`, where overflowing 16-bit accumulators
once turned overlaps yellow-green) and a bordered pass with dark 10% side
borders. `_pano_frame`
in export.c renders each raw through an export pipe with only the modules
before `colorin` (`_pano_keep`) and its white balance divided out, so
the panorama stays in the camera's color;
[`engine/dng.c`](../../../engine/dng.c) writes it as a 16-bit float
LinearRaw DNG with the first raw's matrix and white balance as shot,
which darktable opens as a raw. Selections containing non-RAW images instead
render into common linear Rec.2020 with white balance applied, write the DNG
in that space and use `_positive_import` for neutral starting history.
Both paths merge source EXIF through `rendered_metadata`, which reads the
generated TIFF metadata first and preserves its DNG identification, calibration,
orientation and software tags. Do not use `dt_exif_write_blob` here: it drops
the generated DNG tags, causing RAW-camera decoders to be selected instead.
A raw panorama uses `stitched_metadata`: the camera's own Make and Model too, so
its maker notes give the same highlight compensation, but without what they say
of one frame's framing and lens (`_one_frame`). The camera's aspect ratio would
crop the panorama. `verify/generated-dng-exposure.py` checks both.
Metadata-write failures remove the incomplete output. Run
`IMMAGE_TEST_RAW=/path/to/photo.ORF node --test verify/panorama.test.mjs`
to check RAW-merge tags, thumbnails, rendering and reopening after engine restart.
`export_pano_merge` imports it; a tagged one
runs on the export thread. Both are built only when OpenCV's stitching
module is found (`HAVE_PANO`, `engine/CMakeLists.txt`).

`pano_preview` uses the same `export_pano_merge` input validation and `_pano_frame`
lens-corrected export pipe, with every input rendered into linear Rec.2020
at a maximum long edge of 1280 pixels. `pano_preview` in pano.cc shares
`_stitch` with the full merge: feature matching, camera estimation, Auto
projection selection, warping, seams and blending. Its output warper bounds
the canvas to about 1600 pixels on the long edge. It returns sRGB RGBA8
(base64 `rgba`, `width`, `height`), the resolved `projection`, `used` count
and `[x, y, width, height]` `crop` from the same coverage-based `_auto_crop`.
Empty pixels have zero alpha. This branch writes no DNG and imports nothing;
full-resolution merges keep their existing color and output paths. Preview
geometry and color are approximate, especially when reduced features differ
from the full-resolution alignment; no creative tone mapper is applied.

The Rust `pano_preview` command uses the tagged export queue and existing
merge cancellation. PanoDialog debounces projection changes, serializes
requests across mounts, cancels obsolete work and ignores late replies.
Successful previews are cached per selection and projection for that dialog;
Auto Crop redraws the returned rectangle locally without engine work. A new
projection clears the old preview while loading so it cannot be mistaken for
the new result. Errors offer Retry and keep Merge available; builds without
stitching disable Merge and explain that preview is unavailable. Stopping
occurs at the next photo or stitch stage; an individual alignment stage can
take time to finish.

Verification: `node --test verify/panorama.test.mjs` exercises all four preview
choices, resolved Auto, RGBA dimensions, transparent coverage and crop bounds,
no-file preview behavior, duplicate input rejection and the final DNG color
round trip. `node verify/panorama-ui.mjs` checks canvas cropping, cached
switches, stale responses, cancellation, retry and Merge settings in Chromium.
Run `cmake --build build --target darktable-engine`, `npm run build --prefix app`
and `cargo check --offline --manifest-path app/src-tauri/Cargo.toml` for the
engine, frontend and bridge respectively.


Whether a photo is edited is darktable's own test, `dt_image_altered()`:
the history hash against its basic and automatic baselines, which the
sidecar carries. `open` replies `fresh` when the photo had no history
before loading, or only darktable's automatic one: loading or exporting a
photo writes that to the library at once, while the client's defaults are
saved only with the first edit. `_maybe_automatic` and `_automatic_history`
(`engine/session.c`) tell it from a saved baseline or an edit
(`verify/new-photo-reopen.test.mjs`). The client then applies its new-photo
defaults, and every
`session_save` stamps them as the automatic baseline (`history_auto_hash`) until
`baseline_end`, which `Session.endBaseline()` sends ahead of the user's
first recorded change. So the defaults never mark a photo edited, in
Immage or in darktable.

`session_open_image` copies the image cache's colorspace into the session after
`synch_all`. Colorin marks a photo with an sRGB or Adobe RGB input profile
as `USER_RGB`, in the cache only; darktable's import thumbnails do that
before the darkroom loads a photo, the engine's import does not. Without
the copy, a JPEG's first session scaled its input without gamma correction
and rendered unlike every later session, so a batch paste's undo could not
match it (`verify/batch-paste.test.mjs`, "a fresh photo renders the same").

| Section (file) | Main functions |
|---|---|
| Session, open, close (session.c) | `session_open_image`, `session_close_session`, `library_import`, `_compress_history` |
| Set and get params (session.c, masks.c) | `session_set` (fields by introspection, `instance`, `mask`, `after`/`before` moves), `session_get`, `session_write_field`, `masks_named_instance` |
| Render (session.c) | `session_render` (and the `render` command's `skip`; with `have`, a frame of no size naming the client's frame of the hash it would get), `session_write_rgba`, `session_ppipe_ready`, `session_preview` (when it made module instances it frees them again; every pipe drops its nodes only and keeps its cache, the followers rebuilding theirs at their next frame through `iop_gen`) |
| Library (library.c) | `library_folder`, `library_import_files` (a tagged `import` on the import thread, `library_import_run`), `library_thumb` (a tagged `thumb` on the thumbnail threads, `library_thumb_run`, routed there by `_read_requests`), ordered by `library_thumb_order` (a `thumb` with `foreground`, the grid culling lightbox's shown photo, first and without `_background_yield()`; grid thumbnails and `meta` next; `analysis_preview` last; first come first served within a rank), `library_prefetch` (raws decoded ahead, a few at once, on a thread pool of its own), `library_image_json`, `library_meta_set`, `library_keywords_set`, `library_copy`, `library_remove_copy`, `library_sidecars`, `library_forget` (a deleted file's rows, so a new file at its path imports fresh), `library_refresh_changed` (before `open`, a prefetch decode and a thumbnail whose file answered: a file whose size, modified time or inode differs from what the engine last saw (first recorded when `library_import` first imports it) has its EXIF re-read and its cached pixels dropped, as darktable's caches are keyed by image id alone; pixels in use, such as the open photo's, stay (with the thumbnail levels, which would be rebuilt from them) and are dropped at a later check, and a thumbnail made meanwhile is replied with `stale`, which Rust does not keep in its cache; also before an export, print or HDR or panorama merge reads a photo; darktable's `dt_cache_try_remove` (the patch) drops an entry without waiting; `python3 -I verify/external-edit.py`, headless) |
| HDR Merge (export.c) | `export_hdr_merge` (hdrmerge.c's `hdr_merge`, on the export thread when tagged) |
| Panorama Merge (`HAVE_PANO`, export.c) | `export_pano_merge`, `_pano_frame` (pano.cc's `pano_stitch`, dng.c's `dng_write_linear_half`, on the export thread when tagged) |
| Export (export.c) | `export_export` (darktable's export with flags, then `strip_metadata` in [strip.cc](../../../engine/strip.cc), with exiv2, for what the flags do not reach: serial numbers, camera info, place names, and the source's own text fields, keywords and people's names in EXIF, XMP and IPTC, and always a shared DNG's recipe); `_frame_style` (borders and a watermark SVG as a temporary style; a fixed canvas as one last border, sized so the file comes out exactly W x H); the AI upscale proxy format (`_upscale_ctx`) |
| Masks (masks.c) | `masks_mask` (shapes into a darktable flexi mask group, prefixed `immage: `, with its ranges as parametric elements in a product group, prefixed `immage ranges: `; `_flatten` reads any flexi tree back to shapes; an AI object with `pixels` is one `DT_MASKS_OBJECT` form (`_object_pixels`: the `dt_dtdata_ref_t`, then the clicks as prompts, one member, a subtracted one with `DT_MASKS_STATE_DIFFERENCE`, `feather` as the member's element blur; with a `backdrop` as the mask's first added shape, a grown copy of the entry ∩ the hue shape ∪ the entry eased, as [masks.md](masks.md) describes) and is read back as `{type: "object", pixels, ai, paths}` when it has an Immage recipe chunk (`_pixel_object_json`: the outline is traced from the entry once per entry, `_pixel_paths_json`, a file read on the request thread, skipped for a held drive; `missing` when the entry is gone); a pixel or raster form is read as `{type: "pixel"|"raster", id, name}`, with no sidecar read, and written back by putting the same form in the group again with its old opacity and refinement, never recreated), `masks_masks` (with `merged_in`), `masks_mask_delete`, `masks_mask_rename`, `masks_attach_mask`. The [mask anchor](masks.md#where-the-instances-run), `colorbalancergb`, is where every mask's instances run, so a range sampled at its output holds for all of them. `masks_combine`: a flexi sum of the masks' groups, each at its opacity (prefixed `immage combined: `), with the members' ranges, driving a shared instance, which `masks_attach_mask` attaches only to a combined mask; `_combined_member_changed` keeps it current when a member is reshaped or deleted. `_prune_off` keeps a mask's own switched-off instances (`_holds_mask_settings`). `masks_named_instance` places a mask's own instance after the shared ones of its module |
| AI (`HAVE_AI`, ai.c, device.c) | `_ai_object` (SAM), `_ai_mask` (sky, subject, ...; kind `face` runs `_ai_face`, and only with a tag (`ai_select` refuses an untagged one, since its cache is the AI thread's; every other selection without a tag, as the command line sends, runs on the AI thread too while the main loop waits, so `_ai_release` never frees a model that is running): `parts`, and `points` for picked faces, or `find` alone for the boxes of the faces it could mask (`_ai_face_find`, the page's `ai_faces`), over the `mask-face-parsing` folder's `yunet.onnx` and `model.onnx`; the faces found and each face's parsing are cached per photo, size, geometry and guide in `_face_cache` (`_ai_key_t`, and the guide it detected on), whose key the main loop reads under `_ai_cache_lock` and whose data only the AI thread touches; both models unload after each run, and the parsings go with the other models after 30 s idle (`_ai_release`); the errors `no-face`, `face-too-small` and `no-face-here` are codes the page translates), `_ai_depth` (with a tag, the main loop renders the model's input unless its last result holds, `_ai_job`, and answers; the model runs on the AI thread, `ai_run`, which answers again with the tag); outlines are traced at `_TRACE_SIZE` against the photo rendered at it (`_guide`, which the models' inputs are made from), moved onto its edges first by `_snap_edges`, a guided filter kept to where the model is unsure (`_trace_json`). With the request's `pixels` (tagged, `dt_dtdata_enabled()`, not Depth Range; with a backdrop found, its `backdrop` goes beside them), `_ai_job` makes the store grid on the main loop (`_pixel_map`: darktable's `dt_masks_pixel_store_size` and the distort transform of `dt_masks_pixel_store`, run on `_s.dev` and `_s.ppipe`, since those read `darktable.develop`) and the AI thread samples the soft mask through it and writes one `.dtdata` entry (`_pixels_json`, `dt_dtdata_write_gray`; refused when `drives_path_held`), replying `pixels` and a coarse outline (`ai_outline_json`); the page's `dtdata_sweep` command (sent when it drops its undo steps: a photo switch, compress history; never on a save) queues `ai_sweep` on the same thread, which runs `library_dtdata_sweep` (library.c): under `session_dtdata_lock` and then darktable's lock of the image, whose history rows a render rewrites, the mask and patch entries whose name is in no history or mask row of the photo go, but only for a photo that is not open and whose sidecar and `.dtdata` are still, by size and time, as they were at this engine's last whole write (`_written`; `library_sidecar_behind` clears it when the library changes without the sidecar). darktable's own `dt_dtdata_sweep` does nothing under Immage's `write_sidecar_files=never`; `ai_denoise` (darktable's raw denoise into a DNG, repeating `src/libs/neural_restore.c`'s job on its public calls; with a tag, the main loop snapshots the edit and answers, and the denoise runs on its own thread, `ai_denoise_run`, answering again with the tag), `ai_denoise_preview` (its 1:1 before and after, as the lib's raw preview makes them, or with `mask` where a module acts there); on Linux, `device_ort_exports` keeps darktable from probing a GPU provider the bundled ONNX Runtime lacks, and `main()` sets the provider to CPU when it has none |
| Spots (masks.c) | `masks_spots_set`, `masks_spots_json`, `masks_spot_source` (the retouch module) |
| Ranges and zones (masks.c) | `masks_sample` (at the mask anchor, or with `stage` "negadoctor" at negadoctor's input), `masks_range_map`, `masks_zones`, `masks_mask_map`, `masks_tone_key`, `masks_agx_auto` |
| Looks (looks.c) | `looks_look`, `looks_look_amount` (a darktable style, its instances scaled) |
| Save (session.c, library.c) | `session_save` (history to the database, compressed, history hash and `darktable\|changed`, XMP sidecar written). Every engine sidecar write goes through `_write_xmp_whole`: darktable's `dt_exif_xmp_write` empties the file and leaves its writes unchecked, so it writes into a copy (`<name>.xmp.immage-tmp`, seeded with the old sidecar so unknown keys survive), checks the packet's end, fsyncs, and renames it over the old one. The error names the file and the reason. `library_sidecar_error()` returns a borrowed string from `GPrivate` storage owned by the calling thread, so main-loop and export/denoise writers cannot free one another's errors; readers copy it immediately on the same thread. Each attempt clears its thread's slot, including the outer reset wrapper's early returns. `verify/sidecar-safety.py` and the reset early-failure case in `verify/capture-metadata.py` test this |

The commands in the `_commands[]` table, each a `_cmd_<name>` handler in main.c that calls the feature code in its file:

| Group | Commands |
|---|---|
| Session | `open`, `history`, `module_state`, `save`, `baseline_end`, `before`, `close`, `quit`, `version`, `unpack`, `ai_accel`, `opencl`, `parity`, `fonts`, `export_formats`, `spektra_stocks`, `spektra_packs`, `spektra_fetch` |
| Library (no photo needed) | `folder`, `import`, `thumb`, `prefetch`, `rest`, `meta`, `meta_set`, `location_set`, `capture_times`, `keywords`, `keywords_set`, `copy`, `remove_copy`, `sidecars`, `forget`, `export`, `export_hold`, `export_release`, `hdr_merge`, `pano_merge` |
| Backup | `data_backup` (`library_data_backup` in library.c): `VACUUM data INTO` a new file, with darktable's data.db attached as schema `data` |
| Edit | `set`, `get`, `render`, `preview`, `look`, `look_amount` |
| Advanced mode (session.c) | `module_schema {op}` (`session_module_schema`): darktable's introspection of a module in the open photo's pipe, so a client draws its parameters without a map: `op`, `name`, `version` (params version), `params_size`, `groups` (default groups), `flags` (`one_instance`, `deprecated`, `hidden`, `supports_blending`, `no_masks`, `no_history`, `no_switch`) and `fields`, the params' leaves in struct order, each with the `path` `set` and `get` take (`exposure`, `look.slope`, `tonecurve_nodes[0]`), `type` (float, int, uint, bool, enum, string, array, ...), `min` and `max` (null: unbounded), `default` (from default_params), `description` (darktable's $DESCRIPTION) and, for an enum, `values` (`name`, `value`, `description`). An array is one entry with `dims`, `element` and, up to 64 numbers, `defaults`; one of structs adds `members` with paths relative to an element (`x` of `curve[1][3].x`) and, up to 64 elements, `member_defaults`: one object per element in row-major order, keyed by those paths (`[{"x":0,"y":0}, ...]`; array and string members are left out). It needs an open photo (`no image open` otherwise) and the module in its pipe (any instance). `instances` (`session_instances`): the open photo's modules in pipe order, each `{ op, priority (multi_priority), name (the user's label, "" for none), hand_edited, enabled, default_enabled, iop_order, owner }`; `owner` is `mask`, `shared` or `look` for the instances Immage's tools manage (`masks_instance_owner`: a mask's own, `immage local: ` shared, `look: `), null for the user's, so a client hides the others. `set` takes `priority` to name an existing instance (0 or absent: the first, as before; an unknown one is an error, as is one with `instance`), and `get` the key `op@N` beside `op#name`. `presets {op, priority}` (`session_presets`): the presets darktable's module preset menu lists for that instance, `{ presets: [{ name, description, builtin, applicable, active }] }` (the library's `data.presets` filtered by this photo's camera, lens and exposure, built-ins last unless `modules/default_presets_first`; `name` keeps darktable's `\|` levels; `applicable` is false for another module version). `module_state` takes `preset` (a name from `presets`) beside `enabled`, `reset` and `restore` (`_apply_preset`: as `dt_gui_presets_apply_preset`, on the session's instance; a preset with a drawn or raster mask is refused). In Rust: `module_schema`, `instances` and `presets` in edit_cmds.rs, `priority` in `ModuleEdit` |
| Module order (session.c) | `order_info` (`_cmd_order_info`): the open photo's enabled modules in pipe order, and for each the ranges it may move within; `order` (`_cmd_order`) takes the new order for this photo, or reset to darktable's default, and is one edit step. Locked modules (masks, looks, pipe-fixed) stay put. In Rust: `order_info` and `order_set` in edit_cmds.rs, the dialog in [ModuleOrderDialog.tsx](../../src/ModuleOrderDialog.tsx) |
| Masks and spots | `mask`, `combine`, `masks`, `mask_rename`, `mask_delete`, `mask_map`, `range_map`, `sample`, `spots`, `spots_enable`, `spot_source`, `liquify_get`, `liquify_set` |
| Tone | `tone_key`, `agx_auto`, `match_camera`, `zones` |
| Lens Corrections | `lenses` (`session_lens_menu` in session.c: the matched lens and the camera's Lensfun lenses with `other` false, then every other lens with `other` true that has a profile Lensfun will use on the generic camera (`_covers`: Lensfun 0.3.x `MatchScore` drops a profile whose crop factor is above the camera's / 0.96; names are deduplicated, Lensfun picks among same-named profiles by crop factor), and `generic`, the Generic camera model they use; from [lenses.cc](../../../engine/lenses.cc), which loads its own lfDatabase the way lens.cc's `init_global()` does); the virtual field `lens_pick` of the `lens` module (`_write_lens_pick` and `session_read_field` in session.c): 0 is the EXIF match (default params), else `lenses_hash()` of the chosen lens, written as the params' `lens` name and `target_geom`, with `method` set to Lensfun (a raw with embedded correction defaults to the embedded method, which ignores the database); 0 restores the default params' lens, camera, crop, geometry and method, unless the lens and camera are already the defaults (Simple writes its whole lens map each edit, and `lens_method`, the module's `method`, must survive that); Simple's Correction method (`lens_method`, the `method` field) shows when the photo's default `method` is embedded (`Session.lensEmbedded`). Other mounts: Lensfun lists some lenses only for other mounts, and the lens module looks lenses up by the camera's mount (`FindLenses`), so they never apply. `lenses_generic` picks the Lensfun "Generic" camera (its mount takes any lens) nearest the photo's crop factor (the database camera's, else `exif_crop`), within 6%, as darktable's own lens menu stores one (params `camera` and `crop`). Picking a lens that `lenses_fits` rejects writes that camera and crop; a lens that fits, or Auto, restores the defaults'. `lens_pick` reads as a pick when the lens or the camera differs from the defaults. With no generic camera, nothing is `other`. No darktable change. The read-only virtual field `lens_lensfun` (`lenses_has_profile` in lenses.cc: the camera is known and a lens of the default params' name fits it) lets the map's `read` prefer Lensfun for a module never set (`has_been_set` 0, read from the defaults), so the first Simple write carries it; nothing is written at open. Shown by [LensPicker.tsx](../../src/LensPicker.tsx) (`matchLenses` filters by words), which refetches when the photo or the pick changes |
| AI | `ai_object`, `ai_mask`, `ai_depth`, `ai_denoise`, `ai_denoise_preview`, `enhance_check`, `enhance_apply`, `enhance_recipe`, `remove_inplace`, `removal_masks` |

It relies on these parts of darktable (paths inside `darktable/`):

| Area | Files |
|---|---|
| Develop and history | `src/develop/develop.c` |
| Pipes and their cache | `src/develop/pixelpipe_hb.c`, `pixelpipe_cache.c` |
| Module params, by name | `src/develop/imageop.c`, `src/common/introspection.h` |
| Masks and blending | `src/develop/masks/`, `src/develop/blend.c` |
| Module order | `src/common/iop_order.c` |
| Image buffers | `src/common/mipmap_cache.c` |
| Images, film rolls, database | `src/common/image.c`, `film.c`, `database.c` |
| Looks and the export frame | `src/common/styles.c` |
| Export | `src/imageio/` |
| Metadata | `tags.c`, `metadata.c`, `ratings.c`, `colorlabels.c` |
| AI | `src/ai/` (backend), `src/common/ai/` (segmentation, restore) |

The engine has no build options of its own. It is built by
[`engine/CMakeLists.txt`](../../../engine/CMakeLists.txt) whenever
darktable is, and it has AI features when darktable is configured with
`USE_AI`.

## darktable additions

| File | Responsibility |
|---|---|
| `src/CMakeLists.txt` | `add_subdirectory(${IMMAGE_ROOT}/engine)`, from [patches/darktable-engine.patch](../../../patches/darktable-engine.patch). |
| `src/develop/pixelpipe_hb.c` | `important_input` also holds without a GUI, for the module the engine's `session_set` names in `history_last_module`, so a GPU drag's frames start from the cached input of the dragged module rather than the raw. darktable only does this for the focused module of its GUI. |
| `src/common/exif.cc`, `src/imageio/imageio_tiff.c` | Photos are read, not memory-mapped: exiv2 parses a file read whole (`_open_read`), and libtiff opens with `"rbm"`. A mapped file on a network share that drops, as when the computer sleeps, kills the engine with SIGBUS; a read only fails. verify's [trapmap.c](../../../verify/trapmap.c) checks it. |

## How an operation moves through the app

1. **Open a photo.**
   1. `openFile` in App.tsx calls `Session.open`.
   2. That sends `open_image`, which reaches the engine's `open`: import into the in-memory library (reading an existing sidecar), `dt_dev_load_image`, build the main pipe on the full raw.
   3. It then calls `get_params` for every mapped field, and each `ModuleMap.read` turns them into control values. `history`, `masks` and `spots` follow.
   4. A never-edited raw then gets the new-photo defaults: tone mapper, profile, exposure compensation (an exposure instance of its own), color noise reduction, the new-photos preset.
2. **Move a slider.**
   1. `Slider` calls `change()`, which records an undo step, updates `values` and calls `Session.set`.
   2. During pointer/wheel interaction, `Session` waits until the next display frame before dispatching; discrete keyboard/undo edits dispatch immediately. Release cancels the queued callback and requests the latest exact frame, including when no draft has been shown. A frame whose view changed while it rendered (a draft finishing after release) is discarded and sets `needRender`, so the pump renders the current view: a click on a track, let go while its draft was in flight, left the edit unrendered until the next input. `pump()` sends `render` for `currentView()` with each dirty module's edit (`edits`), which Rust sends to the engine as `set`s ahead of the render: one call from the page however many modules moved, as a call cost 20 ms or more on Linux while the page drew. Moves made meanwhile only mark modules dirty, so the next round sends the latest values once.
   3. In the engine, `session_set` writes the fields and adds a history item, then `session_render` calls `dt_dev_pixelpipe_process`. Only modules from the changed one onwards run; the rest come from the pipe cache.
   4. The frame is written to `frame.rgba`, read back by Rust and returned with its header (on Windows and Linux, in shared memory beside it).
   5. `drawFrame` puts it on the canvas and computes the histogram. See [the sequence diagram](diagrams/slider-sequence.svg).
3. **Drag and release.**
   1. While a control is held, `currentView` asks for half-size drafts.
   2. On release, one full frame is rendered.
   3. After 500 ms of quiet (300 ms zoomed in), `scheduleBase` asks for the whole image at up to 3072 px, which becomes the base layer, the navigator and the histogram. The navigator does not wait for it: it is drawn from every whole image the viewer shows (`drawNavigator`: the opening picture, a fitted drag's drafts, a pad's blend, a hovered preview), and zoomed in from a 400 px `preview` once editing pauses (`quickNavigator`).
   4. An edit made while that base renders sends `cancel_base` (`Session.pump`). Rust writes it to the engine's stdin without the engine lock, the engine's reader thread stops the base pipe at its next module, and the base comes back "canceled". `scheduleBase` asks again once editing pauses.
4. **Masks.**
   1. A shape goes into the session's mask list, and `pump()` sends `mask_shapes` (the engine's `mask`: a darktable mask group).
   2. A local slider sets its `localMaps` module on an instance named for the mask (`set_params` with `instance` and `mask`), placed after the anchor.
   3. For a `merge` module, `planMerge` decides which masks share. Their own instances are sent switched off, holding their settings, and the shared ones follow: `combine` for each combined mask's members, then `set_params` on its instance (`immage local: <op> <k>`). Only what changed since the last plan is sent. A photo's first mask edit sends every mask again, which turns a photo from before sharing into one that shares; opening it or the Before view does not (`Session.edited`). During a drag, the mask being edited is lifted out of the combined masks onto its own instances (`Session.lifted`), and it joins again before the frame at release. Its own instances run after the shared ones (`masks_named_instance`), so a drag frame reruns only them and what follows, while the other masks' combined mask stays in darktable's drawn mask cache.
   4. AI masks first ensure the model (`ai_model_ensure`, event `ai-model`), then `ai_mask` / `ai_object` return paths that become shapes. The model runs on the engine's AI thread, so editing goes on meanwhile; an outline that comes back after the photo was left is dropped (`runAi`). A model the engine cannot load is deleted and downloaded again once (`withModel`, `ai_model_reinstall`).
5. **Save.**
   1. 600 ms after the last edit, `Session.scheduleSave` sends `save`. The engine writes history to the database, compresses it and writes the XMP sidecar beside the photo. Every save of the session goes through `Session.saveNow`: one at a time, with the edit marked unsaved again when it fails, so the next edit or `close()` retries. `close()` waits for a save under way, repeats until nothing is unsaved, and throws when it cannot save. The engine's edits name no photo, so a session being left takes no more of them: `openFileNow` calls `hold()` when it clears the old picture (edits refused, queued ones still sent, `release()` when the photo stays open), and a `close()` that succeeded is final, with nothing sent afterwards. Every method of the session that edits starts with the `closing` check; edits sent outside the pump go through `direct()`, which a close waits for. In App.tsx, `isLive(s)` is asked after every wait that leads to an edit: `session.current` stays the old photo's until the next one is open. An edit the user asked for just before the switch, whose values were still being worked out (`turn`, `negAreaFromCrop`), is registered with `pendingEdit()`: `openFileNow` waits for it before the close, and it reaches the held session through `finishEdit()`.
   2. `onSaved` refreshes the filmstrip thumbnail.
6. **Export.**
   1. `ExportDialog` asks what it needs, then `runExport` ([background.ts](../../src/background.ts)) calls `export_images` and the dialog closes.
   2. Rust sends `export_hold`: the engine takes a snapshot of the open photo's edit (a darktable duplicate at a version from `_SNAPSHOT_VERSION` up, which listings leave out), and of each other photo as it is opened (`_hold_open`) or reached. Each photo is exported as it was edited when the export was asked for.
   3. Each photo is a tagged `export` on the engine's export thread (`export_run`), outside the engine mutex, so editing goes on. Just before, on a blocking thread, `export_target` claims a file name in `AppState.export_claims` and looks at the disk again after that, because the file appears under its name only when it is complete. A name that already has a file is not claimed, only checked for a running export. A name that this or another running export has claimed gets a number, also with Replace it or Skip it set; only a Replace it answered in the dialog for that photo takes it. `ClaimEntry` lets an export's names go when it ends. The lock is a leaf: never held with another lock, a disk look or an engine request. The command line gives `export_target` its own set of names, so it does not see the app's. The frame and captions become a temporary darktable style (borders plus a watermark SVG), and AI upscale wraps the chosen format. `export_release` then drops what is left of the job's snapshots.
   4. For Immich, Rust uploads each file and adds it to the album. Each export renders into its own folder in the cache's `immich-export/` (`immich_folder`), which goes when the export ends; a new export first deletes what a killed app left there over a day before. Progress comes as `export-progress`, shown on the activity line with a Stop (`export_cancel`) and then a summary.
7. **Import a folder.**
   1. `openFolder` calls `open_folder`. For a folder read before, Rust first sends the folder's snapshot (`known`): its photos as the last whole read found them, from the runtime folder, so the filmstrip fills before the folder is even listed. Each known photo shows its last thumbnail (`thumb_known`, by its path alone, without looking at the file, which on a network share is a round trip each) and its rating, labels and capture time, through the filters, in the order the read will end with (`withKnown`), and opens on a click.
   2. Rust walks the folder, skipping packages and sidecars, from the listing alone (`listing.rs`, no look at each file), keeping each file's size and time (`cache::Listed`), and sends engine `import` in batches sized to take about 150 ms, reported as `folder-progress` at most once a second (`Progress`; the payload is JSON in a string, `emit_progress`, as an event runs as script in the page and a large folder's rows are far quicker through `JSON.parse`): each event redraws the filmstrip, a cell for every file. The batches are tagged and read on the engine's import thread (`library_import_run`), so editing goes on meanwhile. Known photos no longer listed go; a photo read takes its known cell's place, and its thumbnail is then checked against the file's size and time as listed (`thumb_cached`), else rendered again. A thumbnail rendered takes the file as it is then (`cache::refresh_sizes`), so an edit saved here is not checked against the listing's sidecar.
   3. A newer folder request cancels the older one through `folder_token`. A whole read writes the folder's snapshot. Each batch carries the token as `job` and a `budget` of twice `IMPORT_TARGET`; the engine's `library_import_files` stops before its next file once the request reader has queued another read's batch (`library_import_latest`, the newest job rather than the highest, as the client's tokens restart on reload) or the budget has passed after at least one file, and replies with `done`, the files it went through. Rust sends the rest in the next batch. Without this, a network share's batches left queued on the single import thread, each holding `_import_lock` per file, held up the next folder's import and `open` (whose `library_import` takes the same lock) for minutes on wifi. `[engine] import` in `engine.log` is logged as a batch is queued, `[engine] imported k of n in t ms` as it finishes. The import thread's queue is sorted (`library_import_order`): a tagged import marked `background` waits behind the ones the user waits on, equal ones in arrival order. Rust marks an on-demand import `background` when the request it imports for is (`Tagged::prepare`): Smart search's `meta` and `analysis_preview`, the metadata refresh, and `thumb` with `background` (the page's off-screen thumbnails and the edited previews rendered ahead). Each tagged import's reply carries `ms`, its own time from the thread's start of it, without its wait in the queue. Rust's `Slow` (engine.rs) marks a network drive (`network_mount`, from the mount table; never a local disk) slow for 60 s once an on-demand import there (`Tagged::prepare`, for a cached photo) takes 5 s or more by `ms`, and unmarks it after one under 1 s. Folder-read batches and thumbnail renders report no `ms` to it, so a share whose photos are all imported already is not marked; an import that times out in Rust (30 s, queue included) records nothing either. While it is slow, a `background` request for a photo there fails at once with `busy` (the `thumb` command before its cache-name stat, `Tagged::request` before anything is sent, and `prepare` before an import; ThumbLoader asks again, as the user's, for a thumbnail that came on screen meanwhile), and Smart search defers its rows (`deferred`, before `photo_fingerprints` stats them). Background imports on one network drive also take turns through its lane, a mutex taken before the photo's import gate and never under it or under the Engine mutex, so normally one at a time is queued on the import thread; after a Rust timeout the abandoned import may still be queued when the next is sent. `python3 verify/import-priority.py` (headless) checks the order and `ms` with `IMMAGE_TEST_SLOW_DIR`, which makes each read under that folder take 2 s. Foreground first: the import and thumbnail threads call `_background_yield()` before each file or thumbnail and wait while the main loop is inside `_handle`, has requests queued, or finished one under 300 ms ago (`_foreground`, `_fg_busy`, `_fg_last`), for at most 2 s so a batch still progresses and stays inside Rust's 30 s timeout. A zoom or edit render therefore does not compete with a folder read for CPU or `_import_lock`. Exports, merges and prints yield the same way before each photo (`export_run`, `_sheet_take`, each HDR bracket in `_merge_step`, each panorama frame), prefetch before each decode, and AI Denoise once before its model starts (darktable's `dt_restore_raw_*` take no per-tile hook). Those threads also call `_background_priority()` once: nice 10 on Linux, `QOS_CLASS_UTILITY` on macOS, `THREAD_PRIORITY_BELOW_NORMAL` on Windows. Their pools are exclusive, since GLib shares non-exclusive pools' threads and Linux cannot raise a thread's nice back; imports, thumbnails and `ai_run` (AI selections the user waits on) keep normal priority. On Linux libgomp builds each thread's OpenMP team from that thread, so an export's workers inherit nice 10 (seen in `/proc/<pid>/task/*/stat` during an export); macOS libomp shares workers and Windows threads do not inherit priority, so there only the background thread itself is lowered (unmeasured). `python3 verify/background-priority.py --load export` measured, in the Linux VM (8 vCPU, CPU only, 4 raw exports): busy zoom render median 587 -> 375 ms, edit 310 -> 152 ms; the export under foreground work 1.37x -> 2.02x its time alone; output pixels identical. Verify with `python3 verify/background-priority.py` (headless, no GUI): it times 100% zoom renders of an edited photo idle and while 120 files import and thumbnail, and fails if the median slows more than 1.5x; before the change it measured 1.59x, after 1.04x. Under back-to-back renders the background work waits its 2 s cap per file, so it finishes slowly until the user pauses. Verify headlessly by queuing a large batch with one `job`, then a small one with another: the first replies with `done` below its file count, and a 1 ms `budget` imports one file per batch. The budget and job checks only run between files, so a read that blocks inside one file (a half-dead SMB share held one for 129 s, with `_import_lock` held) is cut short differently: `library_import_files` first has `_file_answers()` read the file's first bytes and its `.xmp`'s on a throwaway thread, waited on for `probe_ms` (default 5 s, `_PROBE_TIMEOUT_US`) before `library_import` takes the lock. A file that does not answer is left out of `images` and listed in the reply's `unanswered`, and its folder is skipped at once for 30 s (`_quarantine`); the abandoned thread ends when the mount answers or fails. On a drive other than the system disk (drives.c) the whole drive is held instead, with no timer: while a read given up on (a probe, or an ORF metadata task past 30 s) has not returned, or a `library_import` on it has run past 30 s, `library_import` refuses its files before taking `_import_lock` and `library_import_files` lists them as `unanswered` without a probe, with the drive's mount in the reply's `held`. The hold lifts when the stuck read returns, which an unplugged drive's does with an error. Thumbnails and analysis previews (`library_thumb_run`, `_thumb_unanswered`) of a photo on such a drive are refused while it is held, and otherwise first pass the same 5 s probe, unless darktable's memory cache already has the thumbnail, the engine has checked the file since it was imported (`_stamp_unsure`) and the request has no `recheck` (Rust sets it when its own cached thumbnail of the photo is under another name, so the file or sidecar changed: the engine then probes, checks the file and serves the memory copy, replied as `stale`, only if the probe does not answer); a stuck decode cannot be abandoned, so a stuck drive's photos are not started. The request reader answers an import whose every file is held, and a `thumb` or `analysis_preview` whose `path` is held, itself (`library_import_held_reply`, `library_thumb_held_reply`), so nothing waits behind a worker stuck on that drive. `python3 verify/stuck-drive.py` (headless) checks the hold, the instant answers, thumbnails, another drive and the lift. Rust keeps the mounts from any reply's `held` for 10 s (`Holds` in engine.rs, `Tagged::held`): `Tagged::prepare` fails a cached photo on such a drive without sending its import (and maps an `unanswered` reply to the same "is not answering" error rather than "no longer available"); the `thumb` command fails before its cache-name stat, which now runs on the blocking pool, and sends the photo's `path` so the reader can answer; local analysis skips the drive's rows before `current()` stats them; and `open_folder` keeps its batch size after a `held` reply, as the rest of that drive is answered at once. Rust drops to batches of one after an `unanswered` and returns the list from `open_folder`; skipped files come back when the folder is read again. `python3 verify/import-stall.py` (headless, POSIX) uses a FIFO sidecar as the stall and checks the skip, the quarantine, that `open` is not blocked and that other folders import.
   4. Thumbnails follow from `ThumbLoader` (engine `thumb`) while the editor is idle. With a photo open in the editor (not the grid), App holds the rest of the folder (`holdOffscreen`): only cells on screen and those asked for first load, until the session has been `idle` for 10 s; working on the photo again holds it again. The filmstrip's progress bar hides while held. With the timeline on, App gives what waits the grid's newest-first order (`reorder`), so the photos at the top of the grid are not the last of a large folder to be cached. A photo's saved thumbnail shows by its path alone (`thumb_known`), at the size its tile wants when there is one; once on screen it is checked against the file (`checkOwn`, `thumb_known_current`) beside the other loads, and stays on show until another is made. With nothing to show, the engine makes the tile's size at once, and Rust saves the standard size from it (`cache::standard_thumb`). When the memory for thumbnails is nearly full, photos off screen that have one saved (`thumbs_saved`) are left on disk until scrolled to (`skipSaved`).
8. **Edit In.**
   1. Edit In checks the selected files and destination folders. The chooser runs the saved action when eligible or asks the user to choose. Native handoff commands launch the configured application by ID.
   PhotoCraft and custom editors share a directory listing across selected
   photos in the same folder for each chooser preflight. The listing is
   discarded at the end of the request.
   2. Rust polls the output folder and emits `plugin-returned` for each finished file, saved in `plugin-returns.json`.
   With no explicit results folder, a custom RAW preprocessor watches each
   source directory and its DxO subfolder. Preflight accepts either writable
   destination. An explicit results folder limits matching to that directory.
   The chooser is covered by [edit-in-choice.test.mjs](../../../verify/edit-in-choice.test.mjs) and the [GUI case](../../../verify/gui/specs/edit-in-choice.mjs).
   3. Opening a returned file applies the plugin's return values, for example lens corrections off after PureRAW.
9. **Immich browse.**
   1. App runs Find's Immich search through `immich_search` when `needsSearch` is true.
      The result's FileMenu shows Import Parent Folder only while `immichBase`
      confirms a configured server URL and stored API key. The action is enabled
      when `remote.localPath` is available (disabled otherwise).
      `importImmichParent` cancels debounced searches, calls
      `addPathToLibrary` to add/unhide the parent or expand its existing root,
      opens the Folders card and Library panel, and calls `showFolder` in grid
      view. Normal subfolder settings apply; cached downloads never supply a
      parent. Verify unopened and opened mapped results, a parent already under
      a library root, and unmapped/downloaded results (disabled action).
   2. Each asset becomes an `ImageEntry`. Opening one calls `immich_resolve`: the local file through the path map if it exists, otherwise the original downloaded into the cache.
   3. **Save local copy…** in Detail waits for the active edit's save
      acknowledgment before planning a copy. A transfer source with both
      `imgid` and `asset` resolves to the engine path in that asset's cache
      directory. The transfer uses the engine's XMP and mask sidecar list and
      checks the cached RAW against Immich's original metadata. The existing
      transfer worker keeps the cache files and reports the placed path and
      source IDs, including the path chosen for Keep Both. The editor opens
      the matching edit version and shows AI Denoise if the source session
      still owns the view. The denoise command continues to reject cache paths.

## Keyword suggestions

The Keywording card and the grid's Keywords dialog suggest keywords; a click
adds one through the usual `keywords_set` path, and nothing is added without
one. `suggestFor` (keywordRanking.ts) ranks, at most 12 per photo and
without the photo's own, dismissed, hidden or edited-photo keywords, `Pick` or
`darktable|` tags:

1. built-in words that match the leaf of a keyword already used, as that
   keyword (5);
2. keywords of at least 25% (and at least 2) of the other photos the page holds
   from the same folder, captured within two hours (3); no CLIP needed;
3. recent keywords the picture scored (2);
4. the other built-in words, by score.

`mergeSuggestions` makes one list for a selection, each keyword with the photos
it fits. Dismissals are the setting `immage.dismissedKeywordSuggestions`
(path, version and keyword, newest 1000).

`keyword_scores` ([keyword_suggest.rs](../../src-tauri/src/keyword_suggest.rs))
runs in `spawn_blocking` and only looks up: no model, queue or lock of its own.
A photo's vector is, in this order: `CatalogIndex::visible_embedding` (the copy's
own current `edited` analysis, else the `original` one); Auto Cull's cached
embedding for the file's present size and time (cull_store.rs `embedding`);
under the Accelerator's folder, its stored embedding. Immich gives no
vector. A score is the softmax over all words of 100 x cosine, added up for
rows with one label ("wading bird" is heron, crane, stork and egret); words from
0.05 are returned. The words share one total, so a general word (`bird`,
`flower`, `insect`, `boat`, `person`) takes the sum of its words and is returned
from 0.15, and a specific one only with 0.6 of that sum. People words (`+person`)
skip that last rule, as several can be true at once. A request holds up to 200 photos. The page asks
in chunks of 20, one in flight (keywordScores.ts `readScores`, shared by the
chips, for selections of up to 2,000 photos, and Keyword keepers).

**Keyword keepers** (CullKeywordsDialog.tsx, rules in cullKeywords.ts,
`verify/cull-keywords.test.mjs`) is opened from the Auto Cull review bar. It
takes the plan's keepers and their entries once: a row per set, then photos with
no set in rows split at gaps over 60 minutes. Scores are asked for the
thumbnails on screen first. Nothing is written before Apply, which writes four
photos at a time: each photo's keywords are read just before, only the missing
ones are added through App.tsx `writeKeywordChanges` (the Keywording card's
path, so entries, the open photo and search stay in step), and those pairs alone
are what Undo removes. cullStore.ts `keywordUndo` holds that Undo until the
review closes or the next Apply: the toast and **More** run it, and so does the
Undo key when no review edit or grid preset came after it (`keywordUndoNext`,
`undoLast`). It takes no lock and yields between requests.

The words are `app/scripts/keywords/words.tsv` (stable id, English label,
English prompt, and optionally the general word it counts towards). The labels'
other languages are in `app/src/keywordWords.json`: keywordLanguage.ts
`keywordScores` translates each answer to the language chosen in Preferences
(keywordWords.ts `translateScores`), keeping the English word to match the
user's own keywords. A new label needs a name in every catalog's language.
After editing the list, or moving the CLIP model revision, run
`python3 app/scripts/keywords/generate.py <models>/clip-models/<revision>`
(tokenizers 0.23.x), which writes `src-tauri/data/keyword_words.tsv` (revision,
ids, labels) and `keyword_vectors.f32` (512 little-endian floats per word). A
Rust test fails when they disagree with the list or the pinned revision. On
1,000 COCO photos the list was right for 85 to 89% of the labelled words it
offered, at 2.9 words a photo.

## Look pad and Colors

Basic has two views, chosen by tabs under Treatment, right above the Look
section (`viewSwitch`, `BasicView` in PanelView.tsx, `immage.basic.view`, default `sliders`): **Sliders** leaves the Look section
out, **Look** shows it, with Colors under the pad. The view is only what is
shown: the pad's instances render in both, and **Sliders** names a pad that
adds something (`look-elsewhere`).

Basic's **Look** section holds two mapped controls, `look_x` (Soft -100 to
Sharp +100) and `look_y` (Dark -100 to Bright +100). Being mapped controls they
get undo, Copy Settings (`basic:Look`, labelled Look pad beside the applied
look's `look` row; a selection saved as a bare list before the pad gets it
ticked: `readCopyGroups` in CopySettings.tsx), presets and batch paste with no extra
code. Their share renders in named instances `op#look` (manifest.ts, the
`#look` maps, `LOOK_OPS`), never in the user's own instances, so the user's
sliders read back unchanged on reopen. A third mapped control, `look_strength`
(50 to 200, neutral 100, the **Strength** slider under the pad), scales every amount `lookAdds` gives. It
is kept in the `exposure#look` instance's `deflicker_percentile` (unused in
manual mode) as half the percent, so that instance is on whenever the pad is
off center (at 0 EV when only `look_x` moved) or Strength is not 100% (then
neutral). Reading it first lets the
anchors divide by it: `lookYFromExposure` and `lookXFromClarity` take the
strength. An instance from before Strength holds darktable's default 50, which
reads as 100%. Reset sets it back to 100.

The map's renders go through `PreviewCache` (Presets.tsx), shared with the
preset tiles: `invalidate()` drops the queued jobs (built for the old size and
values), `clear()` also drops a render still running for the previous photo,
and neither renders while the Before view or a peek is on (`Session.comparing`).
A bitmap replaced by a new render or dropped by `clear()` is closed at once
(a drag's set is nine frames of up to 1800 px); a Look pad drag `hold`s the frames it
blends, and those are closed when the drag ends.
A map render that creates the `#look` instances rebuilds the engine's pipes
afterwards (`session_preview`), so the next slider change after it takes
longer than usual.

- `exposure#look` (exposure and black level from `look_y` alone) and
  `contrastntexture#look` (medium and fine details from `look_x` alone) are the
  anchors: their `read` inverts the param to the pad position.
- `colorbalancergb#look` (contrast, vibrance, saturation, highlights
  brilliance for Whites), `toneequal#look` (Highlights and Shadows),
  `hazeremoval#look` and `vignette#look` follow both axes; their `read` returns
  the position the anchors gave (they are read after them, at the end of
  `modules`), so none is taken as foreign.
- The instances work as a mask's sliders do over the whole photo (`localMaps`):
  the tone mapper cannot run as a second instance, so Contrast, Whites and
  Saturation use color balance rgb rather than AgX or sigmoid. At the center
  every instance is neutral and off; the engine prunes it on save.
- A converted negative turns them off (`NEG_OFF`) and greys the pad.
- Basic's Auto (`runAutoTone` in App.tsx, the new-photo Auto in
  pasteDefaults.ts and the assistant's in mcp/tools.ts) sets the pad to the center with the sliders it zeroes,
  measures, and puts the position back in the same undo step (`lookHeld`,
  `lookCentered`), so the pad's exposure and tone are not measured as the
  photo's and undone by Auto. A photo left before App's Auto ends gets the
  pad and the sliders back as they were (`dropAutoTone`, `AutoToneRun` in
  autoTone.ts), while it still takes edits.

The slider markers (`layer` on `SliderWidget`) are `lookLayer`: the pad
instance's own amounts in each slider's units. A slider has one knob at its
own value plus the share, orange while there is a share, with a bar from 0 to
it and the sum in the readout; hovering tells the two parts
(`fields.look.layerTitle`). The bar is painted in the range input's track
(grown to the thumb's height, with the 3px line drawn in it), so the knob, the
bar and the line share one center. Preferences' **Filled sliders**
(`filledSliders.ts`, `useFilledSliders`) only fills the knobs and marks 0 on
the track (`zeroed`).

Every input (drag, wheel, keys, the value editor, adjust mode)
works on that shown value and sends it less the share (`ownValue`).
`shownRange` lengthens the track by the share, so the whole of the slider's
own range stays in reach; `onStep` puts the range input on a whole step, since
WebKit ignores the arrow keys from a value off one; `shownControl` moves the typed limits the same way.

During a blended drag PanelWidget feeds them the dot's live
position (`onLive`). **Reset** under the pad (`lookResetEntries`) sets the pad
to 0, 0 at 100% and the HSL sliders the Main colors squares moved back to the
values they had before the squares first moved them on that photo this
session, as one undo step. Only sliders still at the value a square last
wrote are put back: one changed since by hand, a reset of the photo, undo or
a paste is left alone (`noteSquareWrite` / `squaresResetEntries` in
palette.ts, kept in memory by ColorSquares.tsx).

The live map is 3 x 3 renders in two `PreviewCache`s inside LookPad.tsx: small
ones for the pad's surface (`surfaceSize`), then a set for a drag's blend at the
long side the photo is shown at (App's `lookViewSize`, 800 to 1800 px, in 200 px
steps). One set serves both when the sizes match (`Session.preview` with `look_x`/`look_y` replaced; the engine
rolls back named instances a preview makes), those around the dot first. The pad's surface is one photo at its own screen size, each pixel the
look the dot would give at that point: the four frames around it mixed by
`blendAt`, the weights a drag's `drawBlend` uses, so the looks run into each
other without seams. An SVG over it draws dashed center lines and a line from
the center to the dot, so the photo shows every look at once in place; a frame
not in yet counts as the center frame, and **Preparing live preview** counts
them. Once all nine are fresh (`PreviewCache.isFresh`) and of the edit now
(`editKey`: every value but the pad's position), a drag sends
nothing to the engine: `drawBlend` mixes the four frames around the dot
(`blendAt`, in the pad's eased units) with canvas alpha, once per animation
frame, and App's `lookShow` paints it into the hover-preview canvas over the
photo. On release the position goes to the session as one edit, and the blend
stays until the visible edit is drawn (`Session.settled(true)`), whatever still
renders in the background. Before the nine are in, or after another edit, a drag
edits live as any slider does. A drag ends with its photo and makes no edit then.
The map's own key (`lookMapKey`) is what changes the photo's shape or treatment:
the photo, crop and transform, Treatment, tone mapper, profile, the look and its
strength, masks, spots, instances and Custom HSL. A slider or the dot never
renders it again. PanelView makes it only
while Basic is open on its Look tab (it keeps the tab, `basicView`), and for
Color Grading while it is open, as its Mood tab has the same pad. The map runs only while the Basic
panel and its Look section are open and the window is visible. No locks,
threads or Rust commands: the queue holds the engine for at most one preview at
a time, each job waits for `Session.idle`, so it yields to every edit, drag,
hover preview and render; `invalidate`/`clear` drop pending jobs and an
in-flight result is discarded by version.

Colors (ColorSquares.tsx, palette.ts) is a view of the HSL sliders, not state:
a square at hue h writes its two nearest bands' `hsl_lum_*` and `hsl_sat_*`
(the nearer band the full amount, the other its share by `hueBandWeights`) as
one `changeMany` labelled Main colors, and reads back the nearer band. The colors
come from the histogram's small frame (`Histogram.small`): `extractPalette`
counts each colorful pixel once (by chroma, a large faint sky buried a small
vivid subject) and shows each square as the chroma-squared mean of its hue
window. They are found again with every frame after a photo opens, or its
Profile or Treatment changes, for at least 2 s and until the session is idle,
so they come from the photo with its saved edit, and no longer once a square
of that photo has been used; squares added with **+** live in
memory per photo. Hidden in B&W.

## Match Camera

Profile's **Match Camera** (`PROFILE_MATCH`, `manifest.ts`) is AgX with settings
fitted to the photo's own camera JPEG. Only AgX parameters are written, so the
rendering is darktable's.

**The fit** is `match_camera` in `engine/match.c`:

- The JPEG is the file beside the raw (`_beside`), when `metadata_same_shot`
  (strip.cc) finds the same Model, DateTimeOriginal and Software in both (an
  exported JPEG has another Software), else the embedded preview
  (`library_camera_jpeg`, sRGB or Adobe RGB only).
- The raw is rendered once at 480 px on a hidden snapshot with its history
  removed, as a new photo, up to AgX's input. Other tone mappers and the crop are
  off. The page sends the exposure module as Exposure 0 leaves it, with the
  photo's own `exp_bias` and `exp_comp`.
- The two are aligned by their edges (turns, crop, zoom). Below `MIN_LIKENESS`
  the answer is "the camera JPEG does not match".
- A damped least squares in Lab runs AgX's own `process_plain` on up to 3000
  samples. The brightness is a shift of the black and white relative exposure
  together, equal to an exposure change with the pivot kept, which is why the
  Exposure slider stays where it is. A gray JPEG fits the tone knobs only.
- The request is numbered with the base renders, so `cancel_base` stops it
  (`engine_match_wanted`, asked before each slow step). Only a raw decode already
  under way is not interrupted.
- Leaving the photo stops it for good: `Session.stopMatch` before anything the
  switch or the quit reads from the engine, and `Session.closeNow`. A fit still
  waiting its turn then is never sent.
- An edit stops it too (`Session.yieldMatch`), so no slider waits for a fit.
  `Session.matchCamera` asks again once editing pauses.
- In `App.tsx`, `profilePick` drops a fit whose result would land on a newer
  profile, preset, tone mapper, undo or reset. A new photo's Auto runs after the
  fit, and not at all when the user edited meanwhile.
- `match_camera` (Rust) asks `volumes::answering` first, as the fit reads files.

**The record.** The fitted settings are the photo's hidden values `cam_*`
(`CAMERA_IDS`), stored in an AgX instance named `match` that is never on (the
`agx#match` map, `readOff`). The engine keeps it (`_holds_named_instance`) and
reports its owner as `camera`, so no module list or copy shows it. AgX's profile is
recognized by comparing its settings with the record, and `agxBase` gives the
sliders the record as their zero. `look_lift` is not fitted: in the record it holds
`CAMERA_MARK`. Picking another profile keeps the record, and `Session.matchCamera`
uses it instead of fitting again.

**Where it runs.** `Session.matchCamera` returns what picking it sets. The profile
menu and presets apply that as one step (`change`, `applyPreset` in App.tsx). A new
photo shows first and is fitted after (`matchNewPhoto`), as its starting point
while nothing is edited. That fit waits until the photo has been open for
`MATCH_DWELL_MS`, and is kept in the page for the next visit this run
(`openingMatches`, by the raw, the JPEGs beside it (`match_stamp`: size and
time) and the starting exposure), as an unedited photo stores
nothing. A clip or a preset names only the profile, and
`Session.withCameraMatch` fits each photo it lands on (`runPaste`,
`preparePastePhoto`, the assistant's tools). A photo with no JPEG to match keeps its
tone mapper and profile, and the paste counts it (`unmatched`). `copyAgx` carries
only what was changed on top of the match: the range as a shift, added to each
photo's own (`Clip.agxRange`), and the settings no slider has. An edit on the AgX
card that the profile no longer says is still the match when most fitted settings
stand (`builtOnCamera`). A Treatment in the clip or preset wins over the one a gray
JPEG sets (`withCameraLook`). Auto keeps the fitted range and takes
the match's brightness off the exposure it finds (`cameraRange`).

Test: `verify/camera-match.test.mjs` (real engine, a synthetic raw and JPEGs).

## Mood (Color Grading)

Color Grading's **Mood** tab (`MoodPanel.tsx`) is a pad, Rich to Muted across
and Airy to Deep down, the photo's colors as balls, Black and White, and a
light on a picked subject. Every control is a mapped value (`moodControls`,
the `#mood` maps in `manifest.ts`), so undo, the compare eye, reset, presets,
Copy Settings and the assistant treat them as sliders. The formula is pure in
`moodModel.ts`; the engine proof of it, its renders and the design review are
in `notes/mood/`.

Modules, all after `agx` and named `mood` unless noted:

| Instance | Does |
|---|---|
| `colorequal#mood` | per-hue saturation and hue for the pad and the balls (`colorequalParams`): eight nodes at fixed OKLab hues, `sat = 1 + (desired - 1) / 2` |
| `colorbalancergb#mood` | Rich's vibrance and chroma, Black and White's warmth (`colorbalanceParams`) |
| `rgbcurve#mood` | the tone curve (Deep, Airy, Black, White) on channel 0; channels 1 and 2 hold the **record** |
| `colorequal#moodmute` | the mute, moved here and masked to the surround when a subject exists and `mood_own` is 1 |
| `exposure#moodlight`, `exposure#mooddark` | after `exposure`: +EV on the subject, -EV on the surround (inverted mask, refine feather 40 and no blur: a blur on the inverted mask haloes the subject) |
| `colorbalancergb#moodharm` | Color harmony's tint (`harmonyParams`): the partners' center in the shadows and midtones, the primary in the highlights; masked to the surround while there is a subject |

The record: every Mood value, normalized by `RANGE`, as the y of
`rgbcurve#mood`'s channel 1 and 2 nodes, with `RECORD_MAGIC` in slot 0. The
instance is on only when its tone curve does something, so the engine keeps it
while off (`session.c`, `_holds_named_instance`), and the map is read while
off (`ModuleMap.readOff`). An `rgbcurve#mood` without the magic is foreign and
left alone. With every instance disabled a render is byte-identical to Mood
off.

Color harmony: `mood_harm_rule` (off, complementary, split, analogous),
`mood_harm_hue` (the primary, OKLab degrees), `mood_harm_spread` and
`mood_harm_shift` (the user's changes to the rule's angles, made by dragging
a partner), `mood_harm_bal` and `mood_harm_amt`. `harmonyGeometry` places the
partners in OKLab, so skin pairs with teal and blue rather than an artist's
green. In `nodeStrengths`, `harmonySat` moves saturation between the primary's
family and the partners' by Balance and mutes hues in neither, and
`harmonyPull` turns those hues up to 20 degrees toward the nearest harmony
color; the muting goes to `colorequal#moodmute` (`muteNodes`) while the
subject keeps its color. The tint's OKLab hue becomes color balance rgb's
angle through `cbAngleOf`, which inverts `colorgrading.ts` `displayHue`.
`suggestHarmony` picks a starting rule from the measured balls: complementary
when two families are about opposite, analogous otherwise, with skin as the
primary when the photo has it. The eyedropper is `moodSubject.tsx`'s
`primary` mode (`primaryEntries`).

Measuring: Mood needs the photo's L22, L50 and chroma 98.5, and its main
hues. `moodMeasure.ts` takes them from a 320 px `Session.preview` with every
Mood value neutral, when the tab first shows for a photo, held in page memory
(`measureMood`) and written with the first gesture (`measuredValues`), so a
photo nobody moves the pad on gets no edit. They are not taken again after an
exposure or white balance change; **Start over** clears them.

The subject (`moodSubject.tsx`): Pick, Add, Smaller, Bigger and Clear are the
only writers of the mask `MOOD_MASK` and the value `mood_subject`, each one
History step (App's `record` and `holdRecord`). The click goes to
`commands.aiObjectCandidates` (`ai_cmds.rs`, `ai_object_candidates`), which
asks the engine's `ai_object` for `candidates`: `ai.c` `_ai_candidates` takes
every mask SAM's decoder gives for the click (`dt_seg_compute_masks`, added
in `patches/darktable-engine.patch`), drops near-duplicates and slivers, and
sorts them by area; Smaller and Bigger step through them in page memory. The
mask holds only shapes; Mood's maps attach to it through `ModuleMap.mask`,
and `Session.moduleEdit` leaves an instance off while its mask is missing.
A photo whose record names a subject without that mask (an edit saved
without it) opens with `mood_subject` neutral (`Session.open`), so the tab
offers Pick subject rather than a Light on subject with nothing to light.
The mask travels in the edit itself, so a render's edits carry it as
`set_params` does (`ModuleEdit::request` in `typed_session.rs`); without it
the editor would light the whole photo while a batch paste lit the subject.
`masks.c` `masks_instance_owner` returns no owner for those instances, so they
are not shown as a mask's. The mask is hidden from the Masks panel, the
overlay, Copy Settings (`makeClip`), the assistant (`mcp/masks.ts`
`listedMasks`), and a paste keeps it (`replaceMasks`' `keep`); undo restores
it as any mask.

Paste: the **Mood** copy group (`MOOD_GROUP`) carries the user's values and
the ball hues, not the measurements or the subject. `runPaste` measures each
target under the rest of the paste (`editOnlyMode` returns null) and maps each
copied ball to the target's ball nearest in hue (`pasteMoodValues`).

The pad reuses `LookPad.tsx` with Mood's axes (`moodAxes`); one counter,
`mapRenders`, lets only one pad's live map render at a time.

History: the first change on a photo writes its measurements with it, and
every later Mood change sends the held measurements again (`heldMeasures`),
unchanged. A step is keyed by the settings a change names (`editGroup`), so
without them a drag's first change and the rest would be two steps.

The subject picker's box (`moodBox` in `App.tsx`) is placed over the photo
by `placeLayers` like the other picker boxes; without it the click reaches
the canvas and zooms.

Verification: `verify/mood-model.test.mjs` (the formula, the record, paste
remapping, copy groups; no engine) and `verify/mood-engine.test.mjs` (the
page's code on the real engine: the center renders as Mood off to the byte,
the wheels and HSL are untouched, the subject mask does not move with the
pad, a ball or the light, and reopen, export and paste keep the look; a
subject picked by the Select Object model, through `ai_object_candidates`
as `moodSubject.tsx` asks it, is lit while the rest goes down, Bigger is a
larger candidate, and the pick survives a reopen).
`MOOD_PHOTOS=<folder>` runs it on copies of every photo there and
`MOOD_OUT=<folder>` keeps the renders and `metrics.json`. The AI case needs
`mask-object-sam21-small` in `build/ai-models` (or `IMMAGE_TEST_MODELS`) and
is skipped without it. `verify/shim.mjs` answers `ai_object_candidates` as
`ai_cmds.rs` does.

The Look pad and Mood's pad draw the whole photo inside the pad (`LookPad.tsx`'s
surface, `surfaceSize` for the fitted frame), both 3:2 (`.look-pad`): a photo of another shape leaves
bars of the pad's background, which are pad all the same.

Mood's pad is keyed as the Look pad is (`lookKey` in `PanelView`): the
balls, the light and Color harmony do not render its map again, so the pad's
picture stays still while they move and only the photo follows them. The
large frames a drag blends over the photo do depend on them, so `dragKey`
(every Mood value but the dot's place, with the measurements the first Mood
edit saves) renders those nine again once editing pauses.

## Shared edited thumbnails

The Immage Accelerator makes thumbnails of unedited originals only: it has no
darktable. `edited_thumbs.rs` uploads the thumbnails Immage renders of edited
photos and virtual copies, and asks for one before anything is read on the share
or rendered. The setting is `native.morfphoto.shareEdited` (on unless `false`).

**Who decides that one is current.** The server, at every request. A thumbnail is
stored with the SHA-256 of the sidecar and of its `.dtdata`, and the photo's size
and mtime; the server compares them with the files on its own disk and answers
`GET /api/v1/thumbnail/edited` with the picture, 304 for the ETag sent, or 404
`thumbnail_not_found`. The client states no freshness. `RENDERER` is the least
renderer number it accepts (see [darktable-pin.md](darktable-pin.md)).

**Reading** (`askSharedThumb` in library.ts, command `edited_thumbnail`). The
saved copy shows first, by path. `ThumbLoader` then asks the server about it
instead of looking at the files on the share; only when the server has none does
`thumb_known_current` stat them. With no saved copy it asks before `thumb_cached`
and the engine. An edit waiting for its refresh in this session is never asked
about. The reply is a JPEG, the byte 1 (the copy is current), the byte 0 (folder
not served, or sharing off: the page leaves that folder alone for a minute), or
nothing. A picture smaller than the tile's size, or than the copy here, counts as
none, so the photo is rendered and its larger thumbnail replaces it.

**Cache entries.** A downloaded picture is `shared-<hash>.jpg` in the thumbnail
cache, pointed to by the photo's known name. A `.share` file beside the known name
holds the thumbnail it is about and either the server's ETag or `ok` (may be
uploaded). One that names another thumbnail says nothing.

**Uploading.** `thumb` asks the engine with `shareable: true`, and only a
thumbnail whose reply says `shareable` is ever uploaded. That takes two things:

- It is of the edit in the sidecar (`_edit_in_sidecar`, library.c). The engine
  reads a sidecar at import, so it can hold an edit from before another
  computer's save, and would render that under the new sidecar's name. darktable's
  history hash (settings, module order, masks) in the library and in the sidecar
  must be equal, looked at before the render. Two that differ also make the
  thumbnail `stale`: shown, not kept. Pixels in memory from an earlier edit are
  dropped first (`dt_history_hash_is_mipmap_synced`), as an import leaves them.
- It needs no file another computer may lack (`files_edit_needs_file`: watermark,
  overlay, raster mask file, color profile file, missing LUT or film pack).

`rendered` and `found_current` queue them; one saved before Immage shared
thumbnails was never vouched for and stays here. The `edited-thumbs` thread takes
one 5 s after it was made, once photo work has been quiet for 2 s and the drive
answers (`volumes::answering`). It compares the cache name's stamps with the files
before and after hashing the sidecar, so an edit in between drops the upload, then
sends `PUT /api/v1/thumbnail/edited`. A 409 (the server's files differ) is tried
again after 10 s, three tries in all.

**Offline copies** (`sync_offline`). With **Sync thumbnails** on, the mirror's
thread pages through `GET /api/v1/thumbnail/edited/changes?feed=&since=&limit=`
before its sweep of the unedited ones, and fetches each picture with the ordinary
GET, at 400 px. They go to `morfphoto-offline/`, as the ETag, a newline and the
JPEG, named by server, path and version. The place in the list is a `.place` file
beside them: clearing the copies starts it over, and it moves on by whole pages.
`feed` names a run of the server, so after its restart everything is listed once
more and found here by its ETag. `thumb_known` and `thumbs_saved` read them for the
240 px size when this computer has no thumbnail of its own, and `ask` then sends
their ETag. A synced picture also replaces one here that carries another ETag; one
made here and not uploaded yet stays.

**Filling in while idle** (`edited_thumbs/fill.rs`, setting
`native.morfphoto.fillEdited`, off unless `true`). When no upload is due and photo
work has been quiet for 2 minutes, the upload thread takes one photo a turn from the
mirror's edited versions, the last changed first, in groups of 64 that each computer
orders its own way. `If-None-Match: *` asks whether the server has a current one. If
not, the saved one is offered, or `idle_thumb` (library_cmds.rs) has the engine
render it at background priority, which does not count as photo work. It stops at a
server with no `room` (90% of its budget), a refused upload or no answer. A failed
render is tried once more. `.share` says `no` for an edit the engine would not share,
so it is not rendered again. What was looked at is remembered in memory until the
photo changes in the catalog.

**Locks.** `queue` and `health` are leaves, never held together or over file or
network work. `offer` only adds to the queue (500 at most, one per photo and size,
in memory only), so nothing the user waits on waits for an upload.

**Failures.** No answer rests the server for 30 s. A 404 without
`thumbnail_not_found` is a server without the route: 10 minutes. 401 or 403 on an
upload ends uploads, and reading goes on, until the settings are saved again.
Each falls back to the thumbnail made here. `Health.epoch` counts the changes of
settings, so a late answer to an old key or server does not hold up the new one.
A downloaded thumbnail cannot be checked without the server: while only the server
is away, such photos are rendered here when next shown. With the photos' drive away
too, the saved or offline copy stays.

## Where data lives

In a release the runtime folder is the app data folder; in a dev build it is
`build/app-runtime`. Tauri picks the folders from the identifier `app.immage`:

| Folder | Linux | macOS | Windows |
|---|---|---|---|
| App data | `~/.local/share/app.immage` (`$XDG_DATA_HOME`) | `~/Library/Application Support/app.immage` | `%APPDATA%\app.immage` |
| App cache | `~/.cache/app.immage` (`$XDG_CACHE_HOME`) | `~/Library/Caches/app.immage` | `%LOCALAPPDATA%\app.immage` |
| App config | `~/.config/app.immage` (`$XDG_CONFIG_HOME`) | `~/Library/Application Support/app.immage` | `%APPDATA%\app.immage` |

**In Backup** says whether Preferences > General > Backup carries the data to
another computer. Do not sync the app data folder between running copies: it
holds open SQLite databases. A new store gets a row here, and a decision on
whether it belongs in `COMPONENTS` ([backup.rs](../../src-tauri/src/backup.rs)).

| Data | Location | Lifetime | In Backup |
|---|---|---|---|
| Edits (history, masks, spots, looks) | the photo's XMP sidecar, written by the engine's `save` | permanent, beside the photo | with the photos |
| Photo locations | the photo's XMP sidecar, written by the engine's `location_set` for bulk Geotag (the Metadata editor uses `meta_set`) | permanent, beside the photo | with the photos |
| Bulk-geotag drafts, outcomes and metadata Undo | module memory in [geotagStore.ts](../../src/geotagStore.ts); no settings or data file | session only; a page reload clears them, and the next ordinary Apply replaces the previous Undo entry | no |
| darktable's library | in memory (`--library :memory:`) | the engine's run; rebuilt from sidecars on import | no |
| Preferences, layout, library folders, export settings | `settings.json` in the runtime folder, written only by Rust ([settings.rs](../../src-tauri/src/settings.rs)); keys `immage.*` from the page (for example `immage.preview`, `immage.export`, `immage.library`) and `native.*` from Rust only. The page reads and writes it through [settings.ts](../../src/settings.ts). On first start the web view's `localStorage` is copied in once (marked `immage.settings-migrated`) and left as it was | permanent; survives a reset of the web view's storage | yes: Preferences & library |
| Develop presets | `presets.json` in the runtime folder | permanent | yes: Edit presets |
| Export presets | `export-presets.json` in the runtime folder; shared files from Import…/Export… | permanent | yes |
| Edit In plugins and their applications | `plugins.json` in the runtime folder, written only by Rust; an old `immage.plugins` list in the settings store is handed over once, when the file does not exist, then removed | permanent | yes |
| Edit In results | `plugin-returns.json` in the runtime folder | permanent | no |
| Custom Focus Stacker temporary TIFFs | `focus-stacker-inputs/` under the app cache directory | Seven days minimum. The startup worker cleans up after draining Macro Studio receipts. The handoff worker also cleans up before staging new TIFFs. | no |
| Backups in progress and restore copies | `backups/` in the runtime folder: `pre-restore-<time>/` copies of what a restore replaced (the three newest kept), plus staging and snapshot folders while a backup or restore runs | the pre-restore copies until removed by hand or by the next three restores; the rest only during the operation | no |
| Who is using the runtime folder | `instance.lock` and `app.lock` in the runtime folder, empty files held with an OS lock | permanent; never deleted | no |
| Macro Studio jobs | `plugin-jobs/` in the runtime folder: each job's manifest and receipt, and `pending.json` | until every stack is saved or closed, or 30 days | no |
| Engine config, cache, log | `config/`, `cache/`, `engine.log` in the runtime folder (`build/app-runtime` in dev, the app data folder in a release) | permanent; the log restarts past 5 MB | `config/data.db` only: Keywords & darktable data |
| Frames, thumbnails, previews, maps | `frame.rgba`, `thumb-<tag>.rgba`, `preview.rgba`, `range.bin` in `/dev/shm/immage-engine-XXXXXX` on Linux (the runtime folder if it can't be made; shared-memory objects on the Mac and Windows) | overwritten per request; a thumbnail's deleted once read; the folder goes when the app quits, and one a killed app left (no lock held on its `owner.lock`) at the next start | no |
| Frames handed to the page (Linux) | `/dev/shm/immage-frame-<token>-<id>` | until the page reads it; left over past a minute, deleted at the next start | no |
| AI models | `models/` in the runtime folder, one subfolder per kind: `darktable/` (darktable's models and the extra ones such as LaMa; `build/ai-models` in a dev build), `clip/`, `faces/`, `faces-eyes/`, `faces-arcface/`. `model_dirs.rs` moves the folders of releases before 0.53.0 in at startup | until deleted | no; download again |
| Library and Immich thumbnails and originals | `cache/thumbs`, `cache/immich-thumbs`, `cache/immich-originals`: separate directories retain their existing formats and edited Immich originals stay protected; one shared byte budget evicts the oldest eligible entries across these three and `morfphoto-thumbs` | cache | no; **edited Immich originals and their XMP exist only here** |
| Folder snapshots | `folders/` in the runtime folder: each folder's photos as its last whole read found them | permanent; written again at each read | no; rebuilt |
| Import catalog, Immich key | the immporter's SQLite catalog (`catalog.sqlite`, including `precull_marks` for pre-cull flags and ratings) under the app data folder (`immporter/`); the key in the system keychain | permanent | no |
| spektrafilm data packs | `<user data>/darktable/spektrafilm/packs/<hash>/` (`~/.local/share` on Linux), downloaded by darktable's `spektra_fetch.c` from darktable-org/darktable-spektrafilm; a hand-installed pack in `<user data>/darktable/spektrafilm` wins | permanent, shared with darktable | no; download again |
| Added film packs | the same folder, with `immage-pack.json` inside | until removed in the Film Simulation panel | the user's; edits need them |
| Benchmark results | `benchmarking/results/` (see [benchmarking guide](../../../benchmarking/README.md)) (GUI reports under `gui/` in a dev build, `<app data>/benchmarks` in a release) | permanent, tracked | no |
| Looks the user added | `looks/` in the runtime folder | permanent | yes |
| AgX presets loaded into the Profile menu, and those following Advanced mode's AgX presets | `agx-profiles.json` in the runtime folder | permanent | no |
| ICC profiles and watermarks the user installed | `config/color/in`, `config/color/out`, `config/watermarks` in the runtime folder | permanent | no |
| Auto Cull sessions and reviews | `cull/` in the runtime folder: `session-<id>.json`, `session-<id>.review.json`, `counter`; `analysis/` is an evictable measurement cache. Keyed by path, version, size and modification time. Applied decisions are in the sidecars | the newest session of each scope, and any still applied | no |
| Auto Cull learning | `cull/learning.sqlite` in the runtime folder | until **Forget** | yes |
| Library Index | `catalog.sqlite` in the runtime folder (not the immporter's catalog; also holds variant metadata, warm folder cache, and Smart search embeddings) | rebuildable by a scan | no |
| Accelerator mirror | `morfphoto-mirror.sqlite` in the runtime folder | synced again from the server | no |
| Accelerator thumbnails | `morfphoto-thumbs/` (fetched while browsing, within the shared byte budget) and `morfphoto-offline/` (synced, no limit) in the app cache. The grid shows the saved copy first (`morf_photo_thumbnail` with `ask: saved`), then `ThumbLoader.checkSaved` asks the server about the photos on screen, two at a time and once per folder opened (`ask: changed`) | cache | no |
| Faces and People | `faces.sqlite` in the runtime folder; models in `models/faces/` and `models/faces-eyes/` | opened on first use | no |
| Smart search model | `models/clip/` in the runtime folder; `clip-inputs/` holds working files | until deleted | no; download again |
| Map tiles, Immich export staging | `map-tiles/`, `immich-export/` in the app cache | cache | no |
| Window size and position | `.window-state.json` in the app config folder | permanent | no |
| Tethering recovery and trace | `om-preview-recovery.json`, `tethering.log` in the runtime folder | diagnostic or short-lived | no |
| Page log | `webview.log` in the runtime folder | diagnostic | no |
| Web view storage (Linux) | `localstorage/`, `storage/`, `WebKitCache/`, `CacheStorage/` and similar in the app data folder, written by WebKit | not the settings store | no |
| API keys and the camera pairing | the system keychain, service `app.immage` | permanent | no; enter again |
| Source photos | wherever the user keeps them | never written, except the sidecar | with the photos |

## Tests and reference tools

| File | Coverage |
|---|---|
| `#[cfg(test)]` in main.rs, the `*_cmds.rs` files, [engine.rs](../../src-tauri/src/engine.rs) | `cargo test` in `app/src-tauri`: model release lookup, folder listing, sha256, the `-d perf` parser, the window renderer's selection (including Automatic with NVIDIA loaded and both vendors installed), persistence and inherited environment handling. |
| [test_release_assets.py](../../../scripts/test_release_assets.py) | Release assembly checks: both Linux downloads and updater entries, missing bundles or signatures, duplicate architectures and mismatched versions. Run by the build workflow. |
| `npm run build` in `app/` | Type checking (`tsc --noEmit`) and the production bundle; there is no front-end unit test runner (the release checks run the front end's `Session`). |
| `scripts/check_web_sinks.sh` | CI `checks` job and locally: fails on `innerHTML`, `dangerouslySetInnerHTML`, `eval(`, `new Function` and `document.write` in `app/src` and `immporter/src`. |
| [verify/](../../../verify/README.md) | The release checks: the app's `Session` run under Node against the engine (`harness.mjs`, with `shim.mjs` for Tauri's invoke), every slider and mask slider measured, an edit saved and opened again, old edits rendered, a check per bug fixed and per decision about Immage's behavior, and the benchmark's main timings against the last run. |
| [verify/sharp-cancel.py](../../../verify/sharp-cancel.py) | A sharp frame stopped by `cancel_render` with Capture Sharpening on: a cancel sent first fails its render, one sent mid-demosaic stops it, and the next frame matches one from an engine never stopped. Needs a RAW (`--raw` or `IMMAGE_TEST_RAW`), copied to a temporary folder; the mid-render stop is skipped when the frame takes under 1 s, as it may end before the cancel lands. |
| [verify/reduced-raw.py](../../../verify/reduced-raw.py) | Drafts from the reduced copy of a RAW of 6144 px or more (`session_drag_ready`): a `reduced` draft reports the full RAW's size, stays close to a draft from the full RAW and follows an edit; a `quick` frame too large for the copy is drawn smaller, and a zoomed one is declined; demosaic is held on the CPU for a drag of a later module and not for one before it (read from the engine's `-d perf` log); with a second RAW (`--raw2` or `IMMAGE_TEST_RAW2`), a newly opened photo gets its own copy. Needs a large RAW (`--raw` or `IMMAGE_TEST_RAW`); CPU only. |
| [verify/detail-mask-map.py](../../../verify/detail-mask-map.py) | Cached warped-scharr fast path for whole-image detail-only `mask_map` previews (`_detail_mask_map` in `engine/masks.c`): checks monotonic positive/negative `blend.details` response, match against the exact zoomed pixelpipe `mask_map`, crop cache invalidation, and `0`/disabled errors on a synthetic Bayer DNG (or optional `--raw`). |
| [verify/print.py](../../../verify/print.py), [verify/print.test.mjs](../../../verify/print.test.mjs) | Print and soft proof: printer profiles, the proof's and gamut warning's pixels and frame hashes, PDF output and refused requests against the engine; the page layout and `Session.redraw()` after a proof through the app's code ([print.md](print.md)). |
| [verify/command-line.py](../../../verify/command-line.py) | `immage process` with a real engine and no display: the photos folder unchanged, looks, sidecars, conflicts, a damaged photo, beside a running engine, after a kill, `--save-edits` runs excluding each other, `presets list`, built-in and user presets (an ambiguous name), and the new-photo defaults; presets and defaults pixel-identical to the page's code under Node (`command-line-parity.mjs`). Needs the bundle (`npm run build:cli`). |
| [verify/command-line-parity.mjs](../../../verify/command-line-parity.mjs) | The app's half of that parity check: `runPaste` and `preparePastePhoto` through verify/shim.mjs, exported as `process` exports. |
| [verify/mcp-protocol.py](../../../verify/mcp-protocol.py) | `immage mcp` with a real engine and no display: handshake, both framings, the tools (JPEG size, statistics, new-photo defaults), `export` (size, numbering, refusals), `save_edits` (off, nothing to save, app open, written, stale) on a copy, errors, end of input and `shutdown` removing the private copy, piped requests with the input closed at once (all answered), and no file beside the photo. Needs the bundle; refuses to start while a debug Immage serves the assistant from `build/app-runtime`. |
| [verify/mcp-film.test.mjs](../../../verify/mcp-film.test.mjs) | The MCP film simulation tools without an engine: what a film, paper or preset sends, and the refusals. |
| [verify/mcp-host-allowlist.test.mjs](../../../verify/mcp-host-allowlist.test.mjs) | `cli/host.ts` `COMMANDS` lists none of the engine commands that write beside a photo or to the app's data (`save` and `meta_set` excepted by name, as `process` uses them); the MCP page files (`cli/mcp*.ts`) call none, and `module_schema` and `toneequal_auto` are the read-only additions for the MCP tools. |
| [verify/engine-protocol.py](../../../verify/engine-protocol.py) | The engine's protocol, headless: sends every command in four states (no photo, photo open, unsaved, closed) and records the replies to a file (`--record FILE`) or compares them with one (`--compare FILE`), so a change to the engine's structure shows as a changed reply. |
| [verify/geotag-model.test.mjs](../../../verify/geotag-model.test.mjs), [verify/geotag-apply.test.mjs](../../../verify/geotag-apply.test.mjs), [verify/geotag-wire.test.mjs](../../../verify/geotag-wire.test.mjs), [verify/photo-drag-map.test.mjs](../../../verify/photo-drag-map.test.mjs) | Engine-free coordinate/target/draft/store, wire adaptation, ordered Apply/Stop/Retry/re-read/Undo, and map-drop/cancellation checks. [location_set.json](../../src-tauri/tests/engine-replies/location_set.json) is the typed engine-reply fixture; [verify/location.test.mjs](../../../verify/location.test.mjs) covers real-engine XMP round trips, elevation, failed-write restoration and restart identity. |
| [verify/session-switch.test.mjs](../../../verify/session-switch.test.mjs) | Every editing method of the page's Session on a held and on a closed photo: nothing changes and nothing is sent to the engine, whose next photo keeps its sidecar. Every method of the class is listed there as an edit or not, so a new one must be added. |
| [verify/engine-turn.test.mjs](../../../verify/engine-turn.test.mjs) | The queue's order, and App.tsx read as source: nothing opens, closes or replaces the engine's photo outside a turn, and no turn waits for another, which would never end. No engine needed (it is in CI). |
| [verify/quitting.test.mjs](../../../verify/quitting.test.mjs) | The page's part of quitting: the save takes its turn and keeps it, a batch goes first, a failed save asks, Quit anyway. The waits and limits are tested in quit.rs. No engine needed (it is in CI). |
| [verify/capabilities.test.mjs](../../../verify/capabilities.test.mjs) | Every method the page calls on its Tauri window has its permission in `src-tauri/capabilities/`. No engine needed (it is in CI). |
| [verify/pending-auto-mix.test.mjs](../../../verify/pending-auto-mix.test.mjs) | The B&W Mix's Auto asked for just before a photo is left does not reach the next one. No engine needed (it is in CI). |
| [verify/session-save.test.mjs](../../../verify/session-save.test.mjs) | The page's Session on a real engine when saving goes wrong: a failed autosave retried on close, a close that waits for a save under way, an edit made during a save, an engine error with edits queued, a folder that cannot be written. |
| [verify/quit-save.py](../../../verify/quit-save.py) | An edit the page has not saved yet survives the engine's end, by `quit`, by its input closing or by an app crash, for each kind of edit, and a stuck engine is gone in five seconds; a request that only reads saves nothing. A command that sometimes edits and sometimes reads (`module_state`, `hsl_custom`) sets `_s.unsaved` where it edits; the others carry `_CMD_EDITS`. Headless. |
| [verify/numbered-neighbor.py](../../../verify/numbered-neighbor.py) | darktable reads `a_01.tif.xmp` as version 1 of `a.tif` even when `a_01.tif` is a photo of its own. `library.c` (`_import_own`) removes that version, or resets the row when it is the photo's only one, does not re-read a known photo that has no sidecar, and numbers a new copy past such photos (`library_copy`). Checked in either import order, over restarts and within one session, against the same photo alone in a folder. Headless. |
| [verify/preview-pipes.test.mjs](../../../verify/preview-pipes.test.mjs) | A mask's map straight after a photo opens and after a small `preview`: the map commits its temporary module to `ppipe`, never to the pipe the last preview used. Also that the pad's turn is offered only to a photo with a reduced raw. `PREVIEW_RAW=<large RAW>` adds the case that uses `spipe`. |
| [verify/raf-metadata.cc](../../../verify/raf-metadata.cc) | Every Exif, XMP and IPTC field, the size and the previews of given Fujifilm RAFs, read from the start of their parts (`_read_raf_prefix`) and by Exiv2 from the whole file. Its head has the build command. |
| [verify/model-install.test.mjs](../../../verify/model-install.test.mjs) | `modelInstall.ts`: the download of every missing model, its failures and Stop, and when a reindex is offered. |
| [verify/thumb-shareable.py](../../../verify/thumb-shareable.py) | Which thumbnails the engine says can be shared (`shareable` of a `thumb`): with a watermark on and off, a LUT present and missing, a color profile file, a virtual copy, a rating, and an edit another engine saved over, before and after it is read again. Headless. |
| [verify/edited-thumbs-server.py](../../../verify/edited-thumbs-server.py) | Runs the ignored client test of `edited_thumbs.rs` against a real Accelerator started on 127.0.0.1 over a temporary folder: upload, download by a second cache, 304, and a changed sidecar. Takes the server's executable. |
| [verify/idle-render-caches.py](../../../verify/idle-render-caches.py) | After 60 s without a request the main loop cuts each of the open photo's pipes to 1/64 of darktable's memory (`_rest` in main.c, which keeps what the next edit starts from in the main and drag pipes: the input of the module edited last and the scaled picture, `_demote_but_next`; a cut under memory pressure keeps only the former); the page asks for the same (`rest`) after 5 s in the grid. The photo stays open and renders the same after it. darktable never evicts lines it marks important, so a pipe can hold 64 lines whatever its limit; `_demote_lines` lets them go, oldest first, here and under memory pressure. `session_settle` does the like for the base and check pipes after each frame. Freed memory stays the engine's on macOS until the C library gives it back (`engine_trim_memory`): `_rest` always does, and `_give_back_after_work` does it for the thumbnail, analysis, export, CLIP, face and subject workers, which only count their finished jobs (`engine_trim_later`), once the main loop is quiet, no thumbnail or export job is left and none has ended for a tick of 2 s, or every 10 s in a long run. On macOS 27 the call returned in 0.0 ms and gave nothing back that we could see: Apple's newer allocator (xzone malloc) answers it with 0 and hands freed blocks back by itself, within minutes. |
| [verify/drag-scaled-picture.py](../../../verify/drag-scaled-picture.py) | A long slider drag, or one at another frame size, does not make the next slider demosaic the raw again (`_keep_scaled` in `engine/session.c`), read from the engine's cache trace; the frame is the one a fresh engine draws. Needs a raw from benchmarking/corpus |
| [verify/decoded-pixels-release.py](../../../verify/decoded-pixels-release.py) | Decoded photos leave the engine's memory. darktable limits its full and float caches by count, not size, so `library_snapshot_remove` evicts what an export decoded, and `library_pixels_release` drops what nobody reads after 20 s without a request, or under memory pressure. While a photo is open, it and the photos last asked for by `prefetch` stay, except under pressure. Groups `export`, `browse`. |
| [verify/model-idle-release.py](../../../verify/model-idle-release.py) | The denoise, upscale and CLIP models go once idle, never while they run, and give the same result loaded again. The main loop releases them when no request has come for 2 s (`ai_denoise_idle_release`, `export_upscale_idle_release`: unused for 30 s; `clip_idle_release`: the text model 5 minutes, as a search pays about a second to load it, the vision one 30 s): denoise while no one holds `_dn_busy`, which is only claimed on the main loop; the others with nothing queued, taken out under their queue's lock and freed after it. Groups `raw`, `rgb`, `clip`, `upscale`, `others`; one without its model says SKIP. On Linux [model-thread-tables.c](../../../verify/model-thread-tables.c), preloaded, stands in for ONNX Runtime's per-thread tables on an M4, and each group checks that no thread that ran a model is left. |
| [verify/ai-idle-release.py](../../../verify/ai-idle-release.py) | The idle release of the AI selection models never frees one that is running, for a request with and without a tag (`IMMAGE_TEST_AI_IDLE_MS` shortens the idle time). Needs the Subject model; SKIP without it. |
| [verify/upscale-depth.py](../../../verify/upscale-depth.py) | An AI upscaled export is the same picture as PNG, TIFF and JPEG XL at 8 and 16 bits: `export.c` (`_up_row`) fills the buffer the format's `bpp()` asks for. Uses a stand-in model it writes itself, on the CPU through `IMMAGE_TEST_UPSCALE_CPU`. Headless, needs ImageMagick. |
| [verify/xmp-read.py](../../../verify/xmp-read.py) | `xmp_read` (`immage process --xmp`): the given edit is exported and saved, although opening a known photo reads its sidecar again (`_given_edits` in library.c), and the photo's metadata stays |
| [verify/engine-commands.test.mjs](../../../verify/engine-commands.test.mjs) | `node --test`, no engine needed (it is in CI): every command the Rust layer, the release checks and the benchmarks send is in the engine's `_commands[]` table. |
| [verify/look-pad.test.mjs](../../../verify/look-pad.test.mjs) | `node --test`, no engine (in CI): `lookAdds` at the center and corners, the anchors' inverses and monotony, the `#look` maps' reads, the map's order, layout and blend, the squares' split and read, and palette extraction on a synthetic frame. |
| [benchmarking/](../../../benchmarking/README.md) | The engine benchmark (driven with the app's own manifest), the GUI benchmark's reports, the dashboard. |
| `build/spike/*.py` | Untracked, local scripts that drive the engine headless, one per feature (masks, zones, frames, spots, AI). Useful patterns, not a suite. |
| `darktable/src/tests/integration/` | darktable's pixel tests; run them when a change reaches the pixelpipe or `src/iop/`. |
| `darktable-cli` | darktable's own headless render, for comparing against the engine. |

## Build, packaging and documentation

| File | Responsibility |
|---|---|
| `cmake --build build` | darktable, `libdarktable` and `build/bin/darktable-engine`. |
| [package.json](../../package.json) | `npm run tauri dev` (dev build, engine from `build/bin`), `npm run tauri build`. |
| [build_libgphoto2.sh](../../scripts/build_libgphoto2.sh) | Builds pinned libgphoto2 and stages its USB and PTP modules, dependencies and notices for the macOS app and Linux AppImage. The patched module lookup resolves relative to the loaded library. |
| [check_libgphoto2.py](../../scripts/check_libgphoto2.py) | Checks the staged libgphoto2 runtime and repeats the check inside the finished macOS app before creating the disk image. Loads the USB and camera modules and runs autodetection on macOS. Zero cameras is a valid result. |
| [webext/frames.c](../../src-tauri/webext/frames.c) | The Linux web extension for shared-memory frames, built by [build_appimage.sh](../../scripts/build_appimage.sh) into `src-tauri/resources/webext` (gitignored). |
| [bundle_engine.py](../../scripts/bundle_engine.py), [build_dmg.sh](../../scripts/build_dmg.sh) | The engine and its libraries copied into `src-tauri/resources/darktable` (gitignored) and made relocatable; the macOS disk image. |
| [fetch_lensfun_db.py](../../scripts/fetch_lensfun_db.py) | Downloads the current lensfun database from lensfun's site into `build/lensfun-db`; both bundle scripts ship it as `share/lensfun` instead of the package copy (0.3.4, from 2023, which lacks newer cameras such as the Sony ZV-1). HTTPS only, three tries. It fails the build if the download fails, the archive holds anything but plain files, or `ZV-1` is missing, and writes `timestamp.txt` (the snapshot's date); tested by `scripts/test_fetch_lensfun_db.py`. |
| [build_engine_windows.sh](../../scripts/build_engine_windows.sh), [bundle_engine_windows.sh](../../scripts/bundle_engine_windows.sh), [WINDOWS.md](../../WINDOWS.md) | The Windows (MSYS2 UCRT64) build. |
| [prune_target.mjs](../../scripts/prune_target.mjs) | Frees `src-tauri/target` of earlier builds, which cargo never removes: keeps what the last two builds of each profile use, as cargo lists it. npm runs it before and after every `npm run tauri ...`. |
| [build_opencv.sh](../../scripts/build_opencv.sh) | OpenCV for HDR Merge's alignment and Panorama Merge: the five modules darktable links and stitching, which the engine links, static, into `build/opencv/install`, which `scripts/build.sh` and `build_engine_windows.sh` hand darktable as `OpenCV_ROOT`. |
| [fetch_immporter.sh](../../scripts/fetch_immporter.sh), [immporter.rev](../../immporter.rev) | The importer, cloned into the gitignored `immporter/` at a pinned commit. |
| [app/docs/](../README.md) | The user guide, for photographers. |
| [benchmarking/README.md](../../../benchmarking/README.md) | Performance suite, results and findings. |
| [darktable/dev-doc/](../../../darktable/dev-doc/README.md) | darktable's own developer docs: the module API, pixelpipe, introspection. Read them before changing the engine's calls into darktable. |

For MinGW, `engine/CMakeLists.txt` excludes the five static OpenCV archives
from `lib_darktable`'s automatic DLL exports. Otherwise the engine's import
library supplies OpenCV symbols before its own stitching/core archives are
linked, producing duplicate definitions. Darktable's own symbols remain
exported. Verify the Windows engine link succeeds as well as the configure
check and panorama smoke test below.

Windows engine configuration also sets `OpenCV_STATIC=ON`: OpenCV's Windows
root package otherwise searches for shared libraries and can miss the installed
`x64/mingw/staticlib` package. `IMMAGE_REQUIRE_PANO=ON` makes missing stitching
a configuration error instead of shipping an engine without panorama support.
Verify the Windows configure log says `Panorama Merge enabled`, then select two
overlapping local photos and check the projection preview and Merge action.


## Quitting

Closing the main window, Quit in the menu (on macOS our own item, not the native
role) and `RunEvent::ExitRequested` all call `quit::ask`, which holds the exit and
does the waiting on a blocking thread:

1. New shots are refused, and a shot under way is waited for (180 s).
2. The page gets `quit-asked` (`save`) and says what it does with `quit_step`:
   `opening` while another turn has the engine's photo, `busy` while that is a batch
   or a question to the user, `saving`, then `done`, or `failed`.
3. The camera is shut down (20 s for live view) and `app.exit(0)` runs, which passes.

| Wait | Limit | Then |
|---|---|---|
| The page has not registered (`quit_ready`), or was reloaded | none | quit |
| The page answers at all | 2 s | quit |
| `busy`: a batch or a question | none | the dialog's **Quit anyway** |
| `opening` | 15 s | quit |
| `saving`, counted again when the save is sent | 15 s | quit |
| `failed` | none | **Quit anyway**, or **Keep Immage open**, which allows shots again |

Quitting again during `busy` or `failed` asks the page whether it is `still` there: a
page that died does not answer within 2 s, and Immage quits.

`RunEvent::Exit` is the backstop, and all that macOS's Dock > Quit and logout reach:
`Link::quit_within` sends the engine `quit` without the engine lock and waits 3 s for
its answer, which comes after its save. `supervise` parks its thread rather than
return, because on Linux an engine it restarted dies with the thread that started it.

A relaunch (`RESTART_EXIT_CODE`) cannot be held. Its callers (Preferences, the
Performance Tuner, the updater) ask `camera_finish`, then save and stop the engine in
one turn (`stopEngine` in App.tsx).

## Module options and metadata editing

`MODULE_CHOICES` in [manifest.ts](../../src/manifest.ts) is the source of truth
for the alternatives, preferred defaults, global controls and local controls.
The `preferred` options generally follow darktable's AgX workflow. Blacks
prefers `exposure`. Clarity and Texture prefer `contrastntexture` for its OpenCL path
(GPU check: 8 ms against diffuse's 17 on an Apple M4). A new raw no longer
gets `capture` set on open (App.tsx `openFile`), and Reset all leaves it at
its neutral 0; `verify/harness.mjs` opens photos the same way. Reset all
(`resetAll` in App.tsx) keeps the other module settings (`isModuleSetting`:
the tone mapper) but sets each `MODULE_CHOICES` control to
`Session.preferredModules()`, the Preferences pick, in the same
`changeMany`, so the panels show that module's sliders after a reset.
`MASK_MODULE_CHOICES` filters these to the alternatives implemented by
`localMaps`; masked Contrast offers color balance rgb (default) and atrous,
and masked Saturation color balance rgb (default) and satcurvergb, excluding
AgX because tone mappers cannot be masked. Their color balance rgb option is
the shared `localBalanceMap`, which has no choice of its own, so both are
special-cased there and in Session (`MASK_SHARED_SLIDER`: the slider that
says the tool is used, and the fallback to 1 for a mask with neither
module's instance).
[moduleChoice.ts](../../src/moduleChoice.ts) resolves global and mask scopes
separately: `immage.modules.choices` and `immage.modules.choices.masks` in
the settings store share the `immage.modules.mode` Default/Custom switch.
[ModulePrefs.tsx](../../src/ModulePrefs.tsx) renders Global and Masks chevrons
using the `focusMode` prop passed by PreferencesDialog. Focus mode initially
opens Global only; opening either group closes the other. Alt-click keeps
both open. With focus mode off, groups toggle independently; Alt-click opens
one alone (or closes it if it is already the only open group).

[AdvancedPanel.tsx](../../src/AdvancedPanel.tsx) is Advanced editing mode
(`loadEditMode` / `storeEditMode` in Preferences.tsx; App holds the state and
passes it to `PanelView` and the Preferences dialog). In Advanced, `PanelView`
renders `AdvancedGroup` in place of the sliders (same title row, folding and
Focus mode through `togglePanel`, no More controls icon). App adds the
Technical group (`TECHNICAL_ID`, open state in `openPanels`) and
`AdvancedSearch` above the groups. The search and the Technical group are still
placeholders. Session keeps `instances` (loaded once per photo) and `advanced`,
each card's darktable fields by `op#priority`. `setField` and
`setAdvancedEnabled` queue `set_params` with `priority`, which the pump sends
after Simple's edits and module states; a priority-0 edit rereads Simple's
sliders, and a Simple edit rereads the cards on that module. Reset uses
`module_state`, and undo snapshots `advanced` and restores it after module
states. Headless check: `node --test verify/advanced-modules.test.mjs`.

[InstanceMenu.tsx](../../src/InstanceMenu.tsx) is the card's instance menu. It
calls the engine's `instance` command with an action: `new`, `duplicate`,
`rename`, `move`, `delete` or `restore` (undo). `delete` switches the instance
off and hides it from `instances`; the save drops its history entries. The
first instance cannot be deleted.

`AdvancedGroup` loads every instance whose op has a layout for the group
(`layoutFor` in [advancedLayout.ts](../../src/advancedLayout.ts)) and shows a
card when it is on, `in_history` (the engine's `instances` reply, history up
to its end) or in `Session.cardsShown` (changed or added this session); cards
sort by `layoutRank`, the `LAYOUTS` order, stably over pipe order.
[AddModuleMenu.tsx](../../src/AddModuleMenu.tsx) lists the group's layouts;
`Session.addModule` switches priority 0 on. `switchable` is darktable's
`!hide_enable_button`: false greys the entry and the card's switch. Layout
fields may name an array element (`red[0]`, resolved by `schemaField` in
ModuleCard.tsx), a notebook `tab` and a `section` heading; a `%` slider over a
hard range within 10 shows the value times 100, as
`dt_bauhaus_slider_set_format` does. The card menus share placement and
dismissal through `useCardMenu` in [cardMenu.ts](../../src/cardMenu.ts). `FAMILIES` in
AdvancedPanel.tsx groups modules that share a card (the tone mappers): an off
member hides while another is on, and [FamilySwitch.tsx](../../src/FamilySwitch.tsx)
calls `Session.switchModule`, the old instance off and the other module's
priority 0 on. A layout's `choices` names an int field's hand-filled combobox
(`dt_bauhaus_combobox_add`).

[PresetMenu.tsx](../../src/PresetMenu.tsx) is the card's module presets
menu. It loads the engine's `presets` list when opened (darktable's order,
shipped presets then the user's, a check on the active one) and applies a pick
with `Session.applyPreset`, which sends `module_state` with the raw preset name;
undo restores the instance like a reset. The same menu saves and deletes user
presets in `data.presets`. Saving waits for queued edits so it captures the
current instance. `presetLabel` formats built-in names for display. The pump reloads `instances` after
a preset or restore, since darktable relabels the instance from its preset.

Denoise (profiled) requests its six native noise coefficients with the card
fields. The engine’s `session_get` includes the existing pinned darktable
matching noise profile list and automatic coefficients as
`noise_profiles`. When highlight preservation shifts the ISO, the reply
contains both native automatic variants. The card selects the variant for
the current compensation setting and recognizes darktable’s automatic
`a[0] == -1` sentinel. The card selects all six fields in one edit, so History
and instance resets use the same native parameters.

The Advanced cards' custom widgets, each chosen by a marker in [advancedLayout.ts](../../src/advancedLayout.ts) and drawn by [ModuleCard.tsx](../../src/ModuleCard.tsx):

| File | Responsibility |
|---|---|
| [ModuleBands.tsx](../../src/ModuleBands.tsx) | `bands`: the wavelet curve editor of denoiseprofile and rawdenoise, one curve per channel over the module's bands, dragged by pulling the bands near the pointer (the wheel changes the radius); double-click resets the channel. No histogram behind it, as darktable draws none (math in bands.ts). |
| [LowlightCurve.tsx](../../src/LowlightCurve.tsx) | Lowlight vision's six-node transition curve (`transition_x[6]` and `transition_y[6]`), reusing `bands.ts` Catmull-Rom spline evaluation and Gaussian pull, plus bottom triangle handles for adjusting inner node x positions and wheel radius sizing. Its initial radius is locally `1 / BANDS` (1/6), matching `lowlight.c gui_init`, rather than the denoise editors' shared `startRadius` rule of `1 / (bands * 2)`. |
| [ColorCorrectionGrid.tsx](../../src/ColorCorrectionGrid.tsx), [colorcorrection.ts](../../src/colorcorrection.ts) | Color correction's 8×8 Lab a/b grid (`ccCells`) with shadow (`loa`/`lob`) and highlight (`hia`/`hib`) handles, wheel saturation adjustment, handle/full double-click resets, and keyboard arrow nudging. |
| Color calibration CAT controls | [channelmixerrgb.ts](../../src/channelmixerrgb.ts) ports `dt_xyY_to_Lch` / `dt_Lch_to_xyY` and `illuminant_xy_to_RGB` gradients for custom illuminant Hue/Chroma sliders in `ModuleCard.tsx`, synced with `wb_illuminant_custom_changed` in `wb.c`. Chroma keeps raw percent units and a dynamic 100% soft track, with explicit typed hard limits 0..300 matching `dt_bauhaus_slider_set_hard_max`; upstream applies percent formatting before raising that hard max, so its factor stays 1. `channelmixerrgb_pick` samples module RGB input and solves the neutral illuminant (`wb_channelmixerrgb_pick_xyz`), switching to Custom illuminant. |
| [ModuleCurves.tsx](../../src/ModuleCurves.tsx) | `curves`: the point curve of basecurve, tonecurve and rgbcurve: channel tabs where applicable, the graph, interpolation method, `tonecurve_pick` / `rgbcurve_pick` sampled range/mean overlays (`PointCurve.tsx`), and `rgbcurve_set_values` area-to-curve builder (flat, positive with Ctrl, negative with Shift). Base curve maps only channel 0. |
| Framing & Watermark photo pickers | `borders_pick` and `watermark_pick` share `_srgb_input_pick` in `engine/masks.c` to sample the sRGB module input (after `colorout`) for `ModuleCard.tsx`'s border/frame line (`color` and `frame_color`) and watermark (`color`) pickers, matching darktable's sRGB `[0..1]` params and respecting `frameReason` disabling. |
| Lab input pickers and Contrast & texture previews | `colorchecker_pick` and `colorbalance_lgg_pick` share `_lab_range_pick` in `engine/masks.c`: the module's Lab input min, mean and max, as `self->picked_color*` in `colorchecker.c` and `colorbalance.c`. `contrastntexture_mask` (`mode` 0 coarse, 1 medium, 2 fine, 3 low pass) is a render diagnostic like `colorzones_mask`: `immage_contrastntexture_display_mask` (in `patches/darktable-engine.patch`) sets the piece's preview band for one CPU follower render, mutually exclusive with the other diagnostics, and the previews never reach a saved parameter, export or thumbnail. |
| Color zones controls | `ColorZonesCurve.tsx` adds `colorzones_pick` (sampling Lab input into normalized LCh mean/min/max markers on `PointCurve.tsx`), `czEditByArea` Gaussian area-drag with wheel-adjustable radius (`PointCurve.tsx` `areaEdit`), and `colorzones_mask` per-page selection mask preview (`immage_colorzones_display_mask`). |
| Saturation curve controls | `ModuleCard.tsx` and `SaturationCurve.tsx` add derived guided-filter protection center/width sliders (`satProtectFromTo` / `satProtectToFromTo` mapping to `gf_protect_from` / `gf_protect_to` in `manifest.ts`), `satcurvergb_pick` (`immage_satcurvergb_pick`) marker sampling, and `satcurvergb_mask` preview (`immage_satcurvergb_display_mask`). |
| Tone equalizer diagnostics | The Advanced curve reads the pinned 256-bin exposure histogram from the selected instance's input on the whole-image analysis preview. The Masking tab renders a separate CPU frame from the drag follower using the pinned luminance mask display and passthrough. The engine keys that frame separately, restores the follower's display settings after each render, and targets the open photo and named module instance. Neither read changes edits or history. |
| Tone equalizer mask compensation | The epoch-guarded module readout samples the selected instance's preview input. The pinned Tone equalizer adapter computes the exposure mask and its statistics. Each action applies one compensation field through the existing Advanced history path. |
| Unbreak input profile levels | The instance-scoped RGB reader uses the default box for `profilegamma_auto` and maps the viewer selection to module input for `profilegamma_pick`. Individual black and white picks use the saved middle gray, and the white pick also uses the saved black exposure. The editor applies the reply through the existing Advanced history path. |
| Exposure area mapping | The Advanced card uses the shared Session area picker and the selected Exposure instance. The async `exposure_pick` command samples its input using the native input profile and pinned exposure compensation. Measure updates the temporary target lightness; Correction applies the returned field batch as one edit. `exposure_info` refreshes the camera highlight bias and calculated automatic exposure readout when available. |
| RGB levels pickers | The async `rgblevels_pick` command samples module input for point picks or computes the pinned module’s automatic level rules over its input region. The returned active channel triplet is applied as one edit. |
| Filmic RGB diagnostics | Empty field requests return the pinned Filmic spline sampled for look and linear mapping graphs, the legacy saturation curve, dynamic range mapping at integer scene EVs and spline nodes. The card transforms coordinates for logarithmic mapping and lays out the scene and display EV zones. The async `filmic_pick` command uses the shared denoised module-input area picker and working profile, then calls the Filmic adapter to calculate scene endpoints, gray and hardness. The card applies the returned fields together. Reconstruction mask previews render the pinned CPU mask on the diagnostic follower with a per-piece display setting. |
| Color harmonizer | `colorharmonizer.ts` ports darktable's 720-entry UCS↔RYB hue LUTs, harmony node angles, and sRGB swatch/gradient tracks. The async `colorharmonizer_pick` and `colorharmonizer_auto` commands sample the module's RGB input to pick a UCS hue or score harmony rules over a 360-bin chroma-weighted hue histogram. |
| Graduated density | The async `graduatednd_pick` command samples module input RGB and converts via `rgb2hsl` to set both `hue` and `saturation`. `graduatednd_points` maps `(rotation, offset)` ↔ shown-image endpoints `(xa, ya, xb, yb)` through `dt_dev_distort_*_plus` for `GraduatedNdOverlay.tsx`. A drag records its undo step with the drag's gesture number, before the first change it sends. |
| AgX input exposure | Session waits for queued edits and abandons the readout on pipe activity, view changes or a new engine epoch. The async command checks the epoch under the existing engine lock and samples the input of the named AgX instance on the open photo. The card applies both values for Auto tune or the selected endpoint for an area picked through `agx_pick`. Pivot picks use the same denoised area mean and the instance’s working profile. The AgX plugin adapter reuses the pinned SDR curve to calculate the output pivot. The output picker applies both pivot values in one undo step. Advanced endpoint edits keep the pivot at its previous exposure within the edited interval. Basic Auto keeps its existing command. An empty field request for the named AgX priority returns the SDR preview curve sampled by the pinned plugin and the four metadata-based exposure fields using the preferred enabled Exposure instance. The graph refreshes after edits settle, and Read exposure applies the four fields together. The Primaries reset menu applies the pinned module’s three configurations in one field batch. Set from above copies the before-tone-mapping adjustments into the reversal sliders. |
| [MonochromeFilter.tsx](../../src/MonochromeFilter.tsx) | Advanced Monochrome’s virtual Lab filter reads and writes the instance’s existing a, b and size fields. The drag groups position edits into one undo step. The photo-area picker samples the chosen instance’s Lab input and applies the position and size together. |
| [ToneEqualizerCurve.tsx](../../src/ToneEqualizerCurve.tsx), [toneEqualizer.ts](../../src/toneEqualizer.ts) | Advanced tone equalizer graph over the nine Simple band fields and stored smoothing sigma. A pointer gesture applies incremental Gaussian-weighted EV changes, resamples the fitted curve into the nine fields, and records one undo step. Curve weights are derived from module parameters using the pinned darktable Cholesky fit. The smoothing slider converts its display position to sigma only on edit. |
| [ColorBalanceRangeGraph.tsx](../../src/ColorBalanceRangeGraph.tsx) | The Color balance rgb Masks tab plots the pinned module’s opacity equations in perceptual luminance. It reads the two fall-offs and mask middle-gray fulcrum from the instance. |
| Color balance rgb photo pickers | `colorbalance_pick` reads the targeted module input and converts area mean or channel maxima to Ych with the current pipe profile. Session applies the returned one- or two-field edit as a single undo step. |
| Color equalizer photo pickers | Both commands reuse the instance-scoped RGB input reader and area mapping. `colorequal_white_pick` converts the RGB maxima using the pipe profile and returns log₂ luminance for the card’s existing undoable field edit. `colorequal_hue_pick` uses denoised JzCzhz statistics and returns graph positions for the transient hue marker. |
| Color equalizer guided-filter previews | ModuleCard maps Hue, Saturation and Brightness to the pinned adjustment and weighting modes. Session sends the photo and instance identity with `colorMask`. The engine enables the pinned diagnostic on the CPU drag follower for one render, flushes its cache, namespaces the piece hash and restores the diagnostic and display state after rendering. |
| Color Balance RGB mask previews | ModuleCard holds the selected tonal range and checker settings locally. Session sends them with `colorBalanceMask` through the existing module reader. The diagnostic CPU follower applies the pinned checkerboard compositing to one piece and restores that piece after rendering. |
| [ColorEqualizerCurve.tsx](../../src/ColorEqualizerCurve.tsx) | The Color equalizer graph uses the active ModuleCard tab in both HSL / Color and B&W. It plots the periodic RBF in [colorequal.ts](../../src/colorequal.ts) with the stored hue shift and hue smoothing, and writes the same eight fields per channel as the control sliders. |
| Retouch in [advancedLayout.ts](../../src/advancedLayout.ts), [AdvancedPanel.tsx](../../src/AdvancedPanel.tsx) and [ModuleCard.tsx](../../src/ModuleCard.tsx) | The Detail card appears only for existing instances. A scale-count edit clamps the merge start in the same field edit. Engine `session_set` mutates those scalar fields on the addressed instance and leaves the `rt_forms` array and saved shapes intact. The wavelet preview uses the existing render command with the instance priority and requested layer. The engine uses the drag follower and a diagnostic hash and restores the piece and pipe display state after the CPU render. The card draws those bytes directly. The card reads and writes shape assignments by native form ID. The Session pump returns forms to scale zero before a pending Basic spot replacement, then moves outgoing forms to their new scales. Basic replacement scopes deletion by omission to observed form IDs. The pump refreshes the Basic projection after a scale move. History tracks Basic edits independently of projection refresh, uses optimistic scale-zero assignments for forms recreated before the card reloads, and replays intermediate scale crossings in order. |

The Retouch engine can also read `shape_scales` for an instance. It expands
the request into `shape_scale:<form ID>` entries. Writing one of those fields
resolves the form in the addressed instance and updates its existing
`rt_forms` scale. The native shape, opacity and group order stay intact.
The card does not yet use this interface for shape editing.
The Basic Heal/Clone projection includes the native form ID. A Basic
write preserves that ID and the shape's place in the group. When the
projected geometry is unchanged, the write retains the native form. A
mode edit updates the algorithm and an opacity edit updates the group
point. The writer skips submitted forms on a nonzero scale.

| [ModuleGraph.tsx](../../src/ModuleGraph.tsx) | `graph`: Simple's contrast equalizer or saturation curve, or the color zones curves ([ColorZonesCurve.tsx](../../src/ColorZonesCurve.tsx)), on an Advanced card. It reads the card's params into the graph's values and writes an edit back through the module's manifest map (graphMaps.ts), so both modes edit the same params the same way. |
| [ModuleLevels.tsx](../../src/ModuleLevels.tsx) | `levels`: rgblevels' black, gray and white handles over a grid, with R, G and B tabs only for independent channels (math in levels.ts). |
| [colorbalance.ts](../../src/colorbalance.ts) | The old Color balance picker math ported from `colorbalance.c`: `hueSaturation` / `blockFromHsl` (set_HSL_sliders, HSL_CALLBACK), `neutralize` (apply_*_neutralize), `factorFromLuma` (apply_*_auto), `contrastFulcrum` (apply_autogrey), `optimizeLuma` (apply_autoluma, 100 rounds), `optimizeColor` (apply_autocolor, 1000 rounds), and the patch memory (`Patches`, USER/AUTO flags, gui_reset). Inputs are the module input's Lab min/mean/max from `colorbalance_lgg_pick`. Results are clamped to the params' hard ranges. |
| [ColorBalanceTools.tsx](../../src/ColorBalanceTools.tsx) | `useColorBalanceTools` and the pieces `ModuleCard.tsx` places between the old Color balance sliders: the color control choice (HSL, RGBL, both; kept in settings `immage.colorbalance.controls`, default both), `ColorBalanceHueSat` (a held hue and saturation shown until the factors change elsewhere), pick buttons and `ColorBalanceOptimizers`. A pick is one drag; the patches clear on a photo change, card close or module reset. |
| [ModulePatches.tsx](../../src/ModulePatches.tsx) | `patches`: color look up table's patch grid (after colorchecker.c): a click selects a patch, double-click puts its target back, right-click deletes it; sliders for the target and a relative or absolute target menu (math in colorchecker.ts). The pipette button (`colorchecker_pick`, Lab mean) selects the nearest patch and holds the sample for shift+click replace or add; one pick is one drag, the sample clears on a photo change. |
| [ModuleChecker.tsx](../../src/ModuleChecker.tsx) | The Color calibration checker: `CheckerViewer` is a context App.tsx supplies (the viewer host, the active card, the photo), `ModuleChecker` the card, with a draggable `checker_box` overlay (`checkerBoxPaths`, eight coordinates, arrow keys nudge) drawn over the photo and a chart and optimization choice. Renders only while a photo is open. |
| [ModuleAlign.tsx](../../src/ModuleAlign.tsx) | `align`: the 3x3 alignment grid of Composite and Watermark, nine toggle buttons over the int `alignment` (a click always selects its button, as `_alignment_callback` does); the index mapping is alignment.ts. |
| [ModuleClusters.tsx](../../src/ModuleClusters.tsx) | `clusters`: Color mapping's source and target cluster previews and the two acquire buttons; a press analyzes the photo at the module's input and stores the clusters in the module (swatch math colormapping.ts; the engine side is cmapping.c). |
| [ModuleFile.tsx](../../src/ModuleFile.tsx) | `file`: LUT 3D's file chooser (a button over the 3D LUT folder, a menu of neighboring files) and Watermark's marker menu; the module keeps the name, the engine's `lut_files` and `watermarks` (files.c) list the choices; the folder setting is lutFolder.ts. |
| [ModulePhoto.tsx](../../src/ModulePhoto.tsx) | `photo`: Composite's photo choice, a thumbnail with Choose photo (lists the open folder's photos, passed as `photos`) and Clear; the write is `files_overlay_write`. |
| [ModuleRasterFile.tsx](../../src/ModuleRasterFile.tsx) | `raster`: External raster masks (`rasterfile`) card UI showing `.dtdata` sidecar entry status (`W × H · bpc-bit` or missing warning), legacy folder file, or none, with **Import…** (`rasterfile_import`) and **Clear** (`rasterfile_clear`). Both go through `Session.rasterfileEdit`, which reads the raw module state before and after and records one undo step, since the card fields hold no text. |
| [LiquifyControls.tsx](../../src/LiquifyControls.tsx) | `liquify`: Advanced Liquify card UI for switching between **Edit**, **Point**, **Line**, and **Curve** tools, viewing node counts, finishing active paths, editing selected node warp/node types and radius/strength/hardness sliders, and deleting nodes/paths/clearing all via `Session.setLiquify`. |

[adjustMode.ts](../../src/adjustMode.ts) holds the adjust mode's pure helpers:
`ADJUST_KEYS` (letter to slider id and its keyboard step), `adjustIdForCode`,
`adjustStep` (along the track for a control with a `slider` mapping) with
`FINE_FACTOR` and `COARSE_FACTOR`, and the typed-value parsing (`isTypedKey`,
`typedAfter`, `parseTyped`). [AdjustBar.tsx](../../src/AdjustBar.tsx) draws the
bar at the photo's bottom edge. App.tsx owns the mode state, key and wheel
handling, and turns the mode off when another tool opens.

[ModuleSwitch.tsx](../../src/ModuleSwitch.tsx) is the icon and fixed-position
menu beside a tool's name, for a `MODULE_CHOICES` entry with two or more
options. `PanelView` (PanelView.tsx) finds each choice's host with `switchHosts`:
the first of `choiceCovers` that `choiceShows`, or `ce_0_0` / `sc_pn` when the
equalizer or saturation curve replaces the slider (their headings take a
`module` prop). It passes `moduleChoice`, `moduleValue` and `onModule` as
primitives and stable callbacks so `SliderWidget` stays memoized. A pick
calls the hidden `mod_*` control's `onChange`, which reuses the Session
render path above. In masks, `MasksPanel` builds its own `switchHosts` from
`MASK_MODULE_CHOICES` and the mask's `localControls`, and a pick is
`setLocal(mask, mod_*, v)`. **Set as default** calls `storeModuleMode("custom")`
and `storeModuleChoice` (global or masks scope). GUI case: `module-switch`.
Choice and toggle controls (Black & White's `bw_mode`) host no icon yet.

Session preserves used global choices in `chooseModules` and infers each
loaded mask's choices from its module instances in `loadMasks`. New masks
start with the mask preferences in `Mask.values`. Closing Preferences calls
`Session.adjustedModules` lists, live, every module of a tool that holds edits: those `chooseModules` found on open (`usedModules`, while the opened module stays shown), those whose own sliders (`ModuleOption.controls`) are off neutral, and the shared-slider module holding a value the shown module hides (`sharedHolder`, set in `set()`); headless check `verify/module-others.test.mjs`. `ModuleSwitch`'s `adjusted` prop draws the icon dot (any module but the shown one) and a dot per module in the menu (masks: `maskAdjusted`, from `localControls`). `refreshModuleChoices`, updating unused global and mask tools and notifying
the UI without replacing used adjustments. Mask rendering, `planMerge` and
MasksPanel resolve choices from mask values before global values; mask modules
no longer select the global tool's module. `setLocal` accepts module-choice
controls as well as adjustment controls so undo and copied masks retain them.
[ContrastEqualizer.tsx](../../src/ContrastEqualizer.tsx) replaces global Contrast
when `mod_contrast` is 2. `equalizerMap` maps 30 `ce_<channel>_<band>` values to
`atrous`'s `y[channel][band]`: five channels, six bands, range 0–1. The first
three channels are neutral at 0.5, noise channels at 0. Reset restores every
channel; the module is disabled at neutral. The graph's viewBox pads the 260×140 plot by
a handle's reach (`PAD`), so end and top/bottom points draw whole; pointer
positions map back to plot units through `plot`. A press focuses the point it grabs:
its `preventDefault` otherwise left focus where it was, and the arrows went
there. The same map and graph support
masked Contrast when the mask's `mod_contrast` is 2. Local curve values retain
their 0.001 precision on reload. Each mask has its own atrous instance; it does
not participate in shared-instance merging. Color balance rgb continues to
carry the mask's Whites, Hue, Saturation and Color Grading, with its Contrast
neutralized while atrous is selected.
[SaturationCurve.tsx](../../src/SaturationCurve.tsx) replaces global Saturation
when `mod_saturation` is 2 (`MOD_SATCURVE`; `choiceShows` hides the slider).
`satcurveMap` maps `sc_pn`, `sc_p<k>x/y` (saturation) and `sb_*` (brilliance),
up to 20 points each as the tone curve's point ids, to `satcurvergb`'s
`channel[c].curve_num_nodes` and `channel[c].curve[k].x/y`; slots past the last
point are written as 0, as darktable leaves them. y is half the factor
satcurvergb applies (`curve_to_factor`), so the neutral curve is flat at 0.5
and unused control slots hold (1, 0.5). The formula, curve type and guided
filter keep darktable's defaults. The graph is `PointCurve` with
`guide="flat"`, drawn with `monotone` (Fritsch-Carlson, as darktable's
MONOTONE_HERMITE); there is no saturation histogram. Color balance rgb's
global Saturation is `active` only on its own option, or AgX's on a photo on
sigmoid, so it never runs beside the curve. Masks reuse the same ids on their
own satcurvergb instance (not merged) when the mask's `mod_saturation` is 2;
MasksPanel draws the curve in Presence, hidden in black and white, and
`localBalanceMap` writes the mask's Saturation at neutral meanwhile.
`detailMap` uses separate `contrastntexture` instances for Clarity and Texture,
with local counterparts; [DetailControls.tsx](../../src/DetailControls.tsx)
shows everything except Medium and Fine details only while the panel's advanced
toggle is on ([advanced.tsx](../../src/advanced.tsx) holds that state). Whites on
AgX writes AgX's shoulder power and color balance rgb's highlights
brilliance; `whites_brilliance` scales the brilliance (100% as before), and
its map reads after the tone mappers so the share reads against their
Whites. An edit from before it reads as the share it rendered with. Global
Defringe uses `cacorrectrgb` globally and in masks, with no module choice:
darktable deprecates `defringe`. A mask saved with the old `defringe` option
keeps that instance in its history, which still renders and is disabled when
the mask is deleted, but no slider reads or writes it.

Verification: `node verify/contrast-equalizer.test.mjs` checks parameter round
trips, independent preference scopes and mask choices in shared rendering.
`node verify/mask-modules.mjs` uses the built engine and a temporary sample
photo to check global AgX alongside masked atrous, preservation of used mask
choices, and rendering, saving and reloading the mask's curves and module
selection. `node --test verify/saturation-curve.test.mjs` checks the
saturation curve's choice, its single active Saturation module, both curves'
round trips and its mask option; `node verify/saturation-curve-engine.mjs`
renders, saves and reloads global and masked curves with the built engine
and checks that they raise the frame's chroma. `npm run build --prefix app`
checks TypeScript and the front-end bundle.

[CaptureTimeDialog.tsx](../../src/CaptureTimeDialog.tsx) builds before/after
entries for a shared offset, skipping invalid recorded times. App.tsx retains
the last batch for confirmed restoration. Rust `capture_times` forwards to
engine `library_capture_times`, which checks expected times before writing sidecars.
[LocationEditor.tsx](../../src/LocationEditor.tsx) saves its single-photo and
Metadata-batch GPS edits through `meta_set` and shares its coordinate parser
with `geotagModel.ts`; manual bulk geotagging uses the separate `location_set`
path below. [map_tiles.rs](../../src-tauri/src/map_tiles.rs) supplies the
optional map tiles from a seven-day disk cache, with one shared HTTP client, a
lock per tile (so a tile asked for twice is fetched once) and at most two
downloads at a time.

### Map view

App.tsx gives [MapPanel.tsx](../../src/MapPanel.tsx) `mapImages`: the grid's
photos after its filters, a stack as its cover. A place picked on the map is
`tripStore`'s `pick`, a set of photo ids beside the filters and never in them,
so the map keeps its other pins. `mapPick` applies it to the grid, with the
files stacked under a picked cover, only while the panel is open and no Auto
Cull shows its own photos. A new folder clears it, and so does a filter or search unless an area
made the pick.

`tripStore`'s `area` is the circle that made the pick. Setting any other `pick`
drops it. Photos that arrive or move, and a changed filter or search, pick again
from it, and the view stays; only another folder clears it. While it
changes only the map redraws; the grid is filtered when the pointer lets go.
The dots outside are dimmed by a feature property, `inside`, that clusters
aggregate. A press on the circle's line or handles, with **Shift**, or after
`armArea` calls `preventDefault` on MapLibre's `mousedown`, which keeps the
map's own drag from starting; every other press is the map's.

A hovered dot's photos are ordinary elements over the canvas, so MapLibre hears
the pointer leave. They stay while the pointer is on them (`holdHover`) or in
the layout's `keep` box, and close when the map moves. Geotag has no hover and
no area: there a click or drop stages a location.

`tripStore` starts `large` from `immage.mapLarge`, large when it was never set.
Only the size button writes it (`keepMapSize`); **Show in grid** makes it small
for now. A newly opened photo starts on Adjustments, which closes the panel and
drops its pick. When the grid is left with the panel still open (the photo was
already open), the large map makes room and returns with the grid
(`largeMapWaits` in App.tsx).

`MapSearch` matches the stops' names on the page and calls `map_search`
(Geoapify) only on Enter.

The page's CSP lets it reach no server, so MapLibre asks for `immage-map://`
addresses, which `tripScene.ts` answers through `map_source_tile` in
[map_tiles.rs](../../src-tauri/src/map_tiles.rs). The command takes a source and
numbers, never an address. It reads the disk first (four at a time), downloads
at most six at a time, and gives an outdated copy when a server does not answer.
A server that lets a request time out is left alone for 30 seconds. A tile's lock
is taken before the index's, never after.
Each source keeps 256 MB on disk. Vector tiles are OpenFreeMap's; Satellite is
EOX's 2016 layer, as the later ones are not free to use. Labels are drawn from
the app's own font, so there is no font server.
[place_names.rs](../../src-tauri/src/place_names.rs) finds the nearest town in
`data/places.tsv`, a cut of GeoNames that `app/scripts/places/build_places.py`
makes.

#### Manual bulk geotagging

`App.tsx` owns `mapMode`, the selection, `mapPointReader`, staging and result
publication. The `mapImages` above remains the Places input. Geotag receives
the unfiltered `images` for target resolution, the displayed `shown` rows for
out-of-view counts, and the `filtered` view for the large-map target strip, so
a filter or collapsed stack cannot silently remove a selected target or hide
its out-of-view count. Selection reconciliation also uses the unfiltered
listing in Geotag, preserving filter-hidden and collapsed-stack versions;
other modes reconcile against the grid's `shown` list. Stack toggles leave the
exact Geotag IDs, anchors and keyboard focus untouched while changing only the
view.

For ordinary actions, the ref-backed `ordinaryPhotoScope` and
`ordinarySelectedPhotos` constructors gate on `mapOpenRef`, `mapModeRef` and
`gridRef`. In Geotag's grid they build base targets from `shown` and intersect
by exact `imgid` before intentional `withPartners`, `originalOf` or rename
stack expansion. A hidden `from` or open-photo fallback produces no ordinary
base target, and an empty pure selection produces none. Places and the editor
retain their folder-wide behavior. The shared constructors cover drag/P,
rating and photo menus, Move/Copy, virtual copies, Paste and Previous, Rotate,
HDR/panorama, Metadata/Capture Time, keyword writes, Cmd-click seeding and
Export. `currentEntry` remains the editor's unfiltered identity;
`ordinaryCurrentEntry` scopes the inspected fallback and is memoized by mode,
grid, displayed listing and open-photo identity so progress-only renders do not
rebuild its visible-ID set; Export retains its `oldestFirst` ordering. GridCulling receives a separate `keywordScope` only for
ordinary **K** targets; `allImages` still supplies cull identity, decisions and
stack backing.

Explicit menu, dialog, chosen-paste and editing-preset targets are snapshots:
they are not intersected with a later filter at write time. Intentional stack
partners are added after base scoping, and captured keyword-dialog targets are
not scoped again. Geotag staging and reconciliation deliberately remain on the
full exact `imagesRef` plus `selectionRef` selection. Entering Geotag clears the
Places pick and suppresses automatic map refitting. The target strip is portaled
into the large map and uses the existing thumbnail cache directly, not a second
Filmstrip visibility owner.

| File | Responsibility |
|---|---|
| [GeotagPanel.tsx](../../src/GeotagPanel.tsx) | The presentational Geotag coordinate form, selection summary, independent draft-place cards, per-target eligibility/outcomes, Review, Retry, Re-read metadata, Done and Undo location changes actions, and `GeotagTargetStrip`. Reusable path+version indexes feed eligibility and rows; independent Apply/Retry summaries describe the offered action, and an ambiguous shared hint is omitted when those actions differ. Measured windows mount only visible draft, Review and retained-Undo rows plus overscan, preserve offsets against the actual DOM extent and subtract Review's resize-observed leading header from row windows and measurement anchors across remounts, center whole rows or reveal an oversized row's action without edge overshoot, and retry action-specific pending focus after layout. The Review window is owned by the panel and retained by group while its dialog is closed. Done searches post-dismiss draft and retained-Undo actions, excludes permanent remote/video Re-reads, skips disabled, ARIA-disabled or inert fallback controls, and retains panel focus when no action remains. The target strip draws the filmstrip's tile (`PhotoTileFace`) with the Geotag badge, place and status added. It derives its inline offset from physical rectangles in both LTR and RTL. Window scrolling moves focus to the list's scroller when the focused child would unmount. Counts and actions cover every row; temporarily unavailable stale pending Undo rows remain visible with Re-read. It sends actions through props and reads draft state through `useGeotag`; it does not write photos itself. |
| [geotag.css](../../src/geotag.css) | Geotag summary, form, draft/target rows, progress and large-map target-strip layout. Theme tokens and logical properties support the existing themes and RTL; coordinates remain left-to-right. |
| [geotagModel.ts](../../src/geotagModel.ts) | Pure coordinate parsing shared with `LocationEditor.tsx`, coordinate-only comparison, exact target selection and path+version identity, eligibility categories, draft/outcome types, and ordinary/reviewed attempt rules. Shared intrinsic-skip classification and first-write-wins photo indexes keep UI, recovery and Apply planning consistent and avoid repeated folder scans. No React, engine, filesystem or network access. |
| [geotagStore.ts](../../src/geotagStore.ts) | The module-level in-memory store behind `useSyncExternalStore`: independent draft groups and target snapshots, run candidates/results, reviewed flags, unknown re-reads, and the latest metadata-Undo entry. Observed conflict values stay separate from the authorized `expected`/`after` write baseline, which moves only through explicit review. Listeners publish immutable state transitions; drafts are not persisted. |
| [geotagWire.ts](../../src/geotagWire.ts) | The only adapter between Rust/engine `location_set` wire outcomes and normalized store outcomes. It preserves nullable full geolocation values and reason codes, and normalizes the known XMP sidecar failure to the translated `write-failed` code while preserving other diagnostics. `skipped` is produced by the client, never by the wire. |
| [geotagApply.ts](../../src/geotagApply.ts) | The ordered Apply/Retry and metadata-Undo coordinators. They own candidate selection, concurrency 1, Stop between operations, unknown/run-epoch termination, target-only stale-row continuation, stale-run identities and per-item progress, with no React, filesystem, network or direct engine calls. |

**Staging and target identity.** The form and `LocationEditor.tsx` share
`parseCoordinates`. Every input then calls `geotagTargets`: a form or map click
uses the whole current selection from the unfiltered list, including selected
photos hidden by the filter; a drag from a selected photo uses `markScope`'s
selection, and a drag from an unselected photo uses that photo alone. It never
calls `withPartners`, so RAW+JPEG partners and other versions are not added
silently. `assignGeotagDraft` stores path, version, engine epoch, the expected
baseline and a place-group id. Equal coordinates reuse a group, different
coordinates create an independent group, and reassignment gives the moved
target a fresh pending snapshot. Selection and filter changes do not retarget
it. Asynchronous map clicks capture their exact targets before cluster reads;
a mode, data, style or scene-destruction generation change prevents a late
commit, while a selection-only change cannot retarget the captured click.
`replaceExisting` starts false. `refreshGeotagEpoch` is a deprecated
compatibility no-op: engine `ready` never rewrites a snapshot's epoch or
reauthorizes its old baseline. The post-restart recovery below revalidates the
exact path+version identity at the current epoch before any write.

[photoDrag.ts](../../src/photoDrag.ts) supplies the map's `over`/`drop` target
without file paths or an OS handoff. Escape, pointer cancellation, window blur,
leaving the window, or release outside the map ends the drag without a drop;
`TripScene.setDragSuspended` suspends MapLibre's own handlers meanwhile.
[tripModel.ts](../../src/tripModel.ts) validates and wraps map coordinates.
`TripScene.pointAt` requires a point on the canvas and a successful
project/unproject round-trip, rejecting MapLibre's outside-globe horizon snap;
a Globe read below zoom 3 is marked approximate. One click dispatcher separates
draft pins, saved pins/clusters and empty map. Every visible glow, room, count
and label layer keeps its pin's identity, so a drop on a badge cannot fall
through to the empty map underneath. Exact staging resolves scene-owned photo,
draft, stop and cluster-leaf records by ID, never quantized rendered geometry;
rendered geometry remains only an approximate camera-expansion center. Every
photo, draft and stop feature carries its source revision; photo clusters
aggregate the maximum leaf revision with `clusterProperties`. Dispatch rejects
a rendered feature or leaf whose revision differs from the synchronous lookup
maps, closing the interval while MapLibre's `setData` replacement is still
asynchronous. A cluster
is a place only when all its leaves have equal original coordinates; otherwise
the click zooms in. Saved-place keyboard choices group representatives through
nine neighboring twice-tolerance coordinate buckets and mount at most 24 choices
per page. Their bounded `place_names` lookups use each displayed place's own
coordinates, with six-decimal fallbacks and suffixes that distinguish duplicate
names. Previous/Next buttons keep the complete set, including undated photos,
keyboard reachable.

**Apply, publication and recovery.** The write path is:

1. `runGeotagJob` in [background.ts](../../src/background.ts) supplies the
   activity row and page-side `stopping` flag. `runGeotagApply` recomputes
   eligibility and ordinary or reviewed attempts, then awaits each one-photo
   write before starting the next: **concurrency 1**, in draft order. Stop is
   checked between operations, so the in-flight reply settles and no later
   operation starts. The first `unknown`, a not-attempted engine-restart write
   refusal, or a genuine change of the run epoch ends the run and marks only the
   remaining candidates not attempted. A row whose own snapshot is stale is
   recorded not attempted and skipped, but later rows from the run epoch continue.
2. `recordGeotagOutcome` records each target independently. Applied and
   unchanged targets leave the draft; failed, conflicted, unknown, not-attempted
   and skipped targets retain their outcomes. Done dismisses the run summary,
   not those outcomes, and resets reviewed flags. Ordinary Apply continues to
   block failed/conflicted/unknown targets. Review marks a failure reviewed;
   conflict review moves `expected` to the current value shown. Retry then uses
   `reviewedAttempt` and the same replacement rule. Unknown targets instead
   require the re-read below. Authoritative reads update only the observed
   current value: draft `expected` and Undo `after` remain the authorized write
   baselines until explicit review, even across repeated restarts. An unreviewed
   conflict is never planned, including by an explicit Undo selection.
3. For each target, `App.tsx` calls
   `commands.locationSet(path, version, epoch, expected, after, restoring, false)`.
   Each item's promise is added individually to `pendingSearchMetadata`;
   `localSearch` awaits a snapshot of those **per-item search promises**, not a
   promise for the whole Apply. Applied and unchanged replies publish `after`,
   conflicts publish `current`, and failed, not-attempted and unknown replies
   publish nothing; an absent field never becomes a null location. Replies enter
   `geotagPublication`, which resolves the current row by path+version and groups
   **UI patches** into `patchImages` at most every 250 ms, with a final flush. One patch updates
   `folderEdits`, `imagesRef`/`images` and `openCell`. Undo uses the same ordered
   coordinator and grouped publication.
4. Rust `location_set` in [library_cmds.rs](../../src-tauri/src/library_cmds.rs)
   first validates path/version/nonzero epoch and obtains the cached handle and
   known `Photo`. `location_drive` then runs `volumes::answering` in
   `spawn_blocking` **before** `request_in_epoch`; an unavailable drive returns
   not-attempted, and the drive-check wait holds no import or engine lock.
   `request_in_epoch` next runs `Tagged::resolve`'s import gate without the
   engine mutex. Reply-waiter registration and removal briefly take
   `conn.waiting` under that gate as a leaf. The import write takes `conn.stdin`
   under that gate and releases it before the reply wait; the gate itself can remain held for the
   existing 30 s import wait. After the gate is released, the path takes the
   engine mutex, refuses a stale epoch before sending, maps the handle to the
   current id with `prepare_cached`, and sends one `location_set`. That request
   write takes `conn.stdin` under the engine mutex and releases it before reply
   waiting and bookkeeping. The mutex is released between photos, never held
   across the batch. [typed_library.rs](../../src-tauri/src/typed_library.rs) carries the
   full nullable geolocation and outcome types; [bindings.rs](../../src-tauri/src/bindings.rs)
   registers `location_set` and `location_get`. `LibraryIds` keeps location-only
   handles separate from IDs advertised to ordinary library clients: only an
   explicitly advertised handle translates real IDs in unrelated replies, while
   exact location resolution validates its own handle, path, version and current
   real ID without depending on that ordinary translation map.
5. [main.c](../../../engine/main.c) dispatches to `library_location_set` in
   [library.c](../../../engine/library.c). The engine reads the full previous
   geolocation, including elevation, rather than reconstructing it from
   `ImageEntry`. Coordinates alone are compared with approximately 1e-6 degree
   tolerance, null remains distinct from coordinates, and unchanged is checked
   before the expected-value conflict. A write uses
   `_write_sidecar_location(imgid, TRUE, force)`; failure restores the complete
   previous in-memory and open-image values. Applied replies return full
   before/after values. An ordinary write that changes coordinates leaves
   elevation unset, clearing the old position's elevation; a coordinate-only
   unchanged reply returns before mutation. Undo sends `after` as expected and
   full `before` as the restoring value, preserving elevation when it was
   captured; it does not delete an Apply-created sidecar.
6. Only an `applied` reply makes `LibraryIds::changed` in
   [library_ids.rs](../../src-tauri/src/library_ids.rs) return the affected
   photo. After the engine mutex is released, `update_catalog_index` invalidates
   those catalog rows. Back in `location_set`, an applied reply also defers the
   Accelerator mirror override through `mirror_notes::fields` and schedules
   `queue_search_metadata_refresh` on a blocking thread. That refresh takes its
   index snapshot there, then uses the bounded analysis queue for a second
   tagged `meta` read and a guarded metadata commit; the write result does not
   wait for it. [morf_mirror.rs](../../src-tauri/src/morf_mirror.rs) maps the
   override's coordinates with no elevation, which remains in the engine and
   sidecar. The resulting order is **drive check (lock released) → import gate
   → engine mutex/request → engine release → applied-only catalog invalidation
   → mirror override and search-index refresh scheduling**.
7. For re-reads and recovery, `location_get` repeats the path+version identity,
   drive check, import gate and epoch-checked request, but sends the existing
   engine `meta` read and returns the full current in-engine geolocation with
   path, version, imgid and epoch. It is not an independent fresh XMP/disk
   verification. `rereadGeotagTarget` classifies an unknown target's proposed
   coordinates as applied, expected coordinates as failed/not written, and
   anything else as conflicted. `recoverGeotagDraftTarget` revalidates a stale
   non-unknown snapshot without fabricating an applied write or Undo, and
   `rereadGeotagUndoTarget` compares complete Undo values, including elevation.
   Recovery checks offline status before row lookup, resolves present rows
   through the cached exact path+version photo index rather than repeated
   folder scans, preserves recorded remote and mounted-video fast paths, and
   re-reads an online missing row or a row whose earlier index-only state is no
   longer current. Recovery ownership and the engine epoch are checked before
   and after every read, so engine down/failed revocation stops later requests
   and late replies. Thus an offline drive
   dominates a missing-row result, while a drive that becomes writable can be
   recovered without treating its old skip as permanent. Automatic recovery
   otherwise skips intrinsically unwritable rows without an engine read. A
   same-epoch per-photo failure leaves that target blocked and is reported once
   while later draft and Undo rows continue; an epoch change still aborts
   immediately. The panel offers Re-read metadata for unknown and conflicted
   rows and epoch-stale drafts except permanent remote/mounted-video skips, so
   an interrupted automatic recovery can be resumed one writable or temporarily
   unavailable target at a time without re-staging. Stale pending Undo rows stay
   visible with Re-read when recovery is meaningful but are excluded from the
   main Undo write count/action; permanent remote/video rows offer no read action.
   An unknown target joins Undo only when its full old value is known. When a
   re-read finds the requested original value, the target leaves retained Undo
   and its owning settled run records the corresponding undone/unchanged
   result, so conflicted counts cannot remain stale; a different run owner is
   never rewritten. Metadata
   Undo covers the latest ordinary Apply and any following Retry, remains after
   Done, and is replaced by the next ordinary Apply; unresolved drafts and
   retained Undo outcomes are preserved, with explicit per-target
   Review/Re-read/Retry actions.

**Window lifetime and focus.** The row window binds the actual scroll element,
not a stable ref object, so conditional lists are measured when they mount. The
outer draft and retained-Undo `PanelCard`s use `keepMounted` (and inert folded
content), so their window state survives Collapse's 240 ms unmount delay. Offset
restoration belongs only to element attachment and an explicit reset; later
extent changes clamp the element's actual position against its real DOM scroll
extent, including the Review header, instead of reapplying an older render's
offset. Row-window ranges and measurement anchors subtract that leading header
extent because their prefix offsets begin at the first row, not at the scroller's
top. A `ResizeObserver` on the `thead` re-reads that extent after wrapping or
column-width changes without reopening Review. A pending reset remains explicit until applied, and a
zero-height frame waits for `ResizeObserver` without accepting a hidden scroll
event as zero. First measurements are recorded even when they equal the 30 px
estimate. Each ref-callback batch captures one pre-measurement offset and prefix
layout, accumulates only rows above that fixed anchor, and applies the summed
delta once after the commit; native scroll anchoring is disabled to avoid a
competing adjustment. The Review dialog's window belongs to the always-mounted
panel, retains the last non-empty group's keys while closed, restores the same
group on attachment, and resets for a different group. Done derives outstanding
Review/Re-read/retained-Undo actions from the post-dismiss snapshot, prioritizing
the completed run's list, and keeps action-specific pending focus requests over
the full row model until every mounted row's DOM height matches its measurement
and the target rectangle is inside the scrollport. Reveal centers both row
boundaries; when a row exceeds the viewport, its action button's real rectangle
is used instead. Edge alignment adds no extra overshoot pixel, so a row near the
viewport's height cannot oscillate between clipped positions. Done fallbacks
skip disabled, ARIA-disabled, inert, hidden and zero-rectangle controls,
including affected ancestors; if none is focusable, the `tabIndex=-1` apply region
retains focus. Offset and measurement revisions retry that request, so a
replacing row cannot silently move focus to the body. A new Undo entry starts at
offset zero. The large-map strip measures physical spacer/scroller rectangles:
**scroller left − spacer left** in LTR and the corresponding right-edge delta in
RTL, so scrolling and End navigation keep the correct window mounted. If scrolling would unmount the focused row or cell, focus moves to the list's `tabIndex=0` scroller instead of the document body, so strip arrows and End continue and vertical-list users retain a logical focus target.

This path is manual only. Immich reference suggestions and GPX/interpolation
have no staging or write path. Remote Immich entries, videos, and index-only or
missing rows remain visible as ineligible and are skipped with per-target
reasons. Mounted-video classification is local to Geotag's strict negative-ID
floor; the shared `isRemote` predicate and other photo-only scan consumers keep
their established contract. The reusable photo index is weakly keyed by listing
array, and App explicitly clears those indexes when Geotag closes so a map-only
close cannot retain the old listing.

A video is drawn by the page and encoded by Rust, as WebKitGTK has no encoder.
[tripVideo.ts](../../src/tripVideo.ts) redraws its map itself in place of
waiting for animation frames, which stop in a hidden window, and sends each
frame as a JPEG. [trip_export.rs](../../src-tauri/src/trip_export.rs) has one
worker thread, which owns the encoder (OpenH264) and a temporary file beside the
chosen name. Its one lock, `RUNNING`, is held only to take or clone what is in
it. Frames wait in a channel of two, so a slow encoder slows the page and memory
stays flat. The file gets its name only when whole; Stop, an error, 30 seconds
without a frame, a reloaded page and a quit all delete it.
The page waits for the map's style before it asks for the file, as a hidden window
would never load it, and hears Stop whatever it is waiting for. Four frames in a
row without their map end the video.
[trip_mp4.rs](../../src-tauri/src/trip_mp4.rs) writes the MP4.

In the Library grid, App passes MetadataPanel the selected local photos as
`batch` (more than one; none when a video is selected). Every text field then
prompts through [BatchMetadataDialog.tsx](../../src/BatchMetadataDialog.tsx)
(unless `immage.skipBatchMetadataConfirmation` is set via
`shouldConfirmBatchMetadata` in [metaBatch.ts](../../src/metaBatch.ts)) and
commits through `onBatchText` on Enter or blur, but only when the user changed
the text (a dirty flag in `TextRow`), so an untouched field never writes. Canceling
the dialog drops the pending edit and bumps `revertTick` so the input reverts
without writing. The
shown values come from [metaBatch.ts](../../src/metaBatch.ts): `batchText` and
`batchLens` return the shared value or an empty "Mixed" field; `batchRating`,
`batchLabels` and `batchStarMeta` do the same for stars and labels. Stars and
labels go through `rateSelection`, the path of the rating keys (a label is set
on all unless all have it). App sends one `meta_set` per photo, waits with
`Promise.allSettled`, and patches only successful results in one image-list
update. Failures report the number of photos not updated. A single selected
photo continues through the existing text commit path.
Location in batch: MetadataPanel passes the batch to `LocationEditor`, which
shows `batchLocation` (metaBatch.ts: the shared coordinates from the image
list's `location`, or Mixed) instead of reading `meta`, and hands Apply and
Remove to MetadataPanel's `confirmFirst`, the same confirmation as the text
fields, then to `onBatchLocation`; App's `setLocationForSelection` writes
`location` with one `meta_set` per photo and patches the successful ones.

Rust `positive_export` (`kind` "negative" or "film") exports a converted
negative or a film simulation as a losslessly compressed 16-bit float DNG or
32-bit float TIFF, `<name>-positive` or `<name>-film`, with the engine's
`export` flag `positive_copy` (`negative_copy` is still accepted). Engine
`_positive_import` gives the baked image a persistent neutral starting
history. App.tsx's generated-result
handling observes Open generated photos for merges, AI denoise, positives and
the first plugin result, and clears incompatible Immich filtering so the result
can be edited. Successful activity notifications expire after 30 seconds.

Folder reads use a token to reject stale progress/results and time out an
engine batch after 30 seconds. FolderTree loads expanded branches independently.
Folding the Folders card unmounts FolderTree, so App keeps the lists it read
(`HeldFolders`); unfolding reads only folders with no list, an empty one, or one
from before the last refresh. Unfolding also opens the tree down to the folder
shown, or the open photo's inside it (`unfoldTarget`), and scrolls to it once the
card has its height.
Engine shutdown in Rust is bounded to five seconds even without a quit reply;
on Linux an app crash or a logout sends it SIGTERM (`kill_with_parent`), and it
saves the open photo and is gone in five seconds at most (`_end_soon` in main.c).

## Batch settings paste

`App.pasteSettings` freezes the clip and exact selected local imgids (or the
open photo when selection is empty). It does not expand paired photos; virtual
copies retain their own ids. `Previous` still calls the single-photo path.
The modal plus synchronous busy ref block overlapping edits/shortcuts and
navigation. The viewer leaves Before, drains/saves its Session and clears base
and copy timers before relinquishing the engine. The same photo is reopened
in `finally` without clearing the selection or the UI undo stacks.
`Session.inheritUndo` retains earlier native-module opening states across that
reload. Each batch appears as one `Snap.batch` edge; multi-step History jumps
cross batch edges sequentially, and discarded edges release their snapshots.
Undo remains scoped to the current editor history, not a persistent library log.

Grid Transform saves rotations and flips through the same batch sessions.
After a save, the engine evicts the photo's in-memory thumbnail levels from
largest to smallest before acknowledging it. A smaller level can be generated
from a larger one. Eviction can wait for an overlapping thumbnail render to
release its entry. The save holds no image or history lock at that point,
and thumbnail workers yield before acquiring a cache entry. Darktable's
on-disk mipmap cache is disabled in the engine.

`batchPaste.applyClip` uses the same `Session.setMany`, look, negative-module
and mask operations as single-image Paste. Masks replace the target collection,
including resetting values absent from a same-named source mask. An unavailable
look path fails rather than removing the look silently. Each target opens a
background Session: normal per-image mappings and mask transports run, but
previews and delayed autosaves do not. Explicit close drains all pending work
(including native module changes), propagates background pump failures and
saves before advancing. Each target is opened once, as opening is the
batch's main cost (a full raw decode and pipe sync). In that same session,
`pasteDefaults.preparePastePhoto` first establishes an unedited baseline for a
never-opened photo using the frozen new-photo profile, exposure compensation,
capture sharpening, preset, camera JPEG crop and Auto preferences, saved as its
baseline; the
batch's `rebase` then retakes that photo's undo snapshot, so undo returns to
the defaults. Existing saved edits are untouched. A new photo's raw is always
decoded: rawspeed measures many raws' black levels from their masked pixels,
and its first history records them (rawprepare's defaults). Auto may request a
small measurement preview; ordinary target edits do not render full previews.

A photo already edited is opened for its edit alone when the clip allows
(`batchPaste.editOnlyMode`, `Session.open`'s `editOnly`, `open_image`'s
`edit_only`): the engine's `open` with `"pipe": "none"` loads the history and
the modules' params from the image cache's record, with no raw decode and no
pipe (`session.c`, `_open_edit_only`; about 9 ms against 170 ms for a 20 MP
CR2), and replies `pipeless`. Such a session serves only `set`, `get`, `save`,
`baseline_end`, `look`, `look_amount`, `module_state` (a pasted tone mapper
switches the others off), `close` and the requests that need no open photo,
besides `parity`, `softproof` and `rawoverexposed` (`main.c`, `_pipeless_serves`);
Session reads no masks or spots and skips the shape reload after a framing
edit. A clip that clears custom HSL colors opens a photo that has them again
with its pipe, as Session reads them there alone. The record a decode leaves in the image cache (a loader set) makes the
modules' defaults what a full open gives them, so `"decoded"` (needs_decoded)
covers every map; the library's record alone has no per-channel black levels,
white balance coefficients, camera matrix or sensor crop, so `"any"` covers
only maps outside `RAW_RECORD` (white balance, profile, raw-level and
framing modules, B&W, Vignette), and never a DNG, whose baseline exposure
only an EXIF read fills (exposure's defaults add it). Either needs the
record's sizes: a file changed on disk since its decode has them zeroed
(`library_refresh_changed`) but keeps the old decode's other fields, so it
opens in full. Masks, non-empty Advanced copies, Auto WB on Paste (its
estimate renders previews) and conversions always open the photo fully. `verify/batch-paste.test.mjs`
compares the sidecars of both opens, with `IMMAGE_TEST_RAW` naming a raw to
check besides the sample JPEG. Decoding the next targets ahead (`prefetch`)
gained nothing measurable, so the loop does not.

The Rust `paste_batch` command serializes each engine request. Engine
`session_paste_batch` supports `begin`, `rebase`, `commit`, `undo`, `redo`, `abort`, `release`.
Begin validates all ids/paths/duplicates before taking private native history
snapshots with `library_snapshot`. Commit records the completed state. Restore copies
full history, module order and mask data, restores baseline/current hashes and
the edited tag, invalidates mipmaps and explicitly writes XMP. Sidecar failures
are returned per image; failed recovery keeps the token so Undo can retry.
Stale undo/redo is checked for the whole target list before any restore. Snapshot
versions are excluded from library listings and released with their UI entries
or at engine shutdown. These tokens do not survive an engine restart.

History snapshots use the same hidden rows through the `snapshot` command
(`session_snapshot`, session.c; Rust `snapshot`): `take`, `restore`, `delete`,
`list`. `take` needs the photo open, saves it as `begin` does, and keeps its
history hash; at most 10 per photo, ids never reused in a run. The hidden row
(`snap`) renders through `thumb` with no `path`, so nothing is cached under the
photo's key; `take` gives that row a hash of its own, or darktable would show an
unedited snapshot as the camera's embedded preview. `restore` closes the photo
and copies the edit back with the code paste undo uses (`_paste_put_edit`); the
page wraps it in a `paste_batch` for Undo. Nothing goes in the sidecar.
Snapshots go when deleted, when their photo is removed or forgotten (move,
rename, trash), and at quit or an engine restart. A row with a pixel mask has
its own `.dtdata` beside the photo, which `sidecars` leaves out; a folder move
carries it along, and a killed engine leaves it behind. Check:
`verify/snapshots.py`.

In the page (App.tsx), a click on a row makes the snapshot the Before layer's
source (`compareSnapshot`): `Session.showBefore` is not used, so the edit's
pipes are undisturbed and `captureBefore` and late Before frames are ignored.
The picture is `fetchThumb(snap)` after `candGate`, at the viewer's size and
once at full resolution when `placeLayers` would upscale it; a reply for
another comparison or session is dropped. Edits keep the comparison
(`editLeavesBefore`); whatever turns the before/after view off ends it.
`takeSnapshot` saves first (`Session.saveForSnapshot`, a new photo's defaults
included) and `restoreSnapshot` is a `paste_batch` step. The lists are cleared
when the engine dies, and checked against `list` when a photo is opened.

The History card's start over (`startOver` in App.tsx) uses the same tokens
on the open photo alone: `pauseForPaste`, `begin-reset`, then the engine's
`history_discard` (`session_history_discard`: darktable's
`dt_history_delete_on_image_ext` with the auto-applied presets cleared, the
edited tag off, the sidecar written and then removed if redundant, below;
refused while the photo is open), then
`preparePastePhoto` in a background Session for the new-photo defaults, and
`commit`. Grid resets use the same `begin-reset` action. It validates every
target's real metadata row before allocating a token or snapshots, so a named
preflight failure needs no abort write; `history_discard` repeats the check
before deleting each photo's history. Its undo entry carries the token, so
`stepHistory` undoes and redoes it as a paste. Ctrl+click on compress
(`truncateHistory`) only drops the client's redo steps; it needs no engine call.

`library_write_reset_sidecar` writes the sidecar of a discarded history, then
removes it if importing the file without it would give the same photo.
`_sidecar_redundant` snapshots the photo, clears the snapshot's metadata,
labels and keywords, reads the file's own metadata into it as an import does,
and writes that to a temporary sidecar; `sidecar_adds_nothing` (strip.cc)
compares the two without darktable's history and timestamps. A sidecar stays
when anything differs (entries of other programs included), when the photo has
virtual copies (the next import would take a copy's sidecar for the original's)
or when another program's `<name>.xmp` is beside it (darktable imports that when
its own sidecar is missing). Redo of a reset does the same; undo writes it again.

`history_discard` takes the batch's `token` and two options, which
`resetOptions` (App.tsx) builds. `automatic` is what Preferences adds to edited
photos: its keywords are detached before the sidecar is written, and a creator
or copyright equal to it, on a file with none of its own, is put on the snapshot
before the comparison, then cleared from the photo if the sidecar goes.
`drop_metadata` (the dialog's **Also delete the sidecar**) reads the photo's
metadata again from the file (`_metadata_as_imported`) and removes the sidecar,
unless `_sidecar_alone` finds virtual copies; the reply's `sidecar_kept` says
so. The batch keeps the options for redo, and the removed sidecar's bytes for
undo, as other programs' entries are nowhere else. Undo restores the changed
fields (`_paste_metadata_patch`) and `library_reset_restore` the keywords that
differ between the two snapshots, so metadata changed since survives. Opening a
reset photo again changes its history hash, so undo accepts it while it reads as
unedited. Replies
and updates of a reset carry `keywords`; `pasteSaved` then leaves out
`syncEditedKeywords` and `fillEditedMeta`, which would write the sidecar again.
Checks: `verify/engine-0460.py`, `verify/batch-reset.test.mjs`.

Verification: `node --test --test-isolation=none verify/batch-paste.test.mjs`
runs production Session/mapping/batch code through `verify/shim.mjs` and the real
engine in isolated temporary photo/runtime directories. It covers targeting,
native look parameters/strength, rendered undo/redo, untouched groups, virtual copies, mask/crop preservation,
persistence, undo/redo, stale edits and failed sidecar recovery, one open per
target, and edit-only opens saving what full opens save. The separate
`batch-paste` visible-app case uses actual Copy/Paste controls and modifier
selection, then checks values, look amount, rendered output, both sidecars,
undo/redo, reopening and an unselected image. See the GUI coverage ledger for
execution status; writing the case is not a GUI pass.

## Content security policy

`app.security.csp` in [tauri.conf.json](../../src-tauri/tauri.conf.json) limits
what the page may load, and `devCsp` is the same plus Vite's server and
websocket for `npm run tauri dev` (and `'unsafe-inline'` scripts, for React
refresh's inline preamble). `freezePrototype` freezes `Object.prototype`, so
no dependency may patch a built-in prototype. The policy is an object of
directive to sources. Scripts and workers come from the page's own origin
only; there is no `eval`, WebAssembly or inline script. Tauri adds nonces and
hashes to `script-src` and `style-src` only for inline `<script>` and
`<style>` in the built HTML; the built pages have none, which keeps
`'unsafe-inline'` in `style-src` effective for the `style` attributes React
writes. Adding an inline `<style>` or `<script>` to `index.html` or
`splash.html` would break that: check the built `dist/*.html`.

Connections are `ipc:` and `http://ipc.localhost` (Tauri's commands), plus
the importer's `preview` protocol (`preview:` / `http://preview.localhost`) for
lightbox fetches; the importer's `thumb`, `media`, and `preview` protocols are
in `img-src`, and `media` is in `media-src` (`thumb://localhost` on Linux and
macOS, `http://thumb.localhost` on Windows, which holds while `useHttpsScheme`
is unset). Images made from bytes use `blob:` and `data:`.

Each violation is logged: [cspLog.ts](../../src/cspLog.ts), called from
`main.tsx` and `Splash.tsx`, listens for `securitypolicyviolation`, drops
repeats of one directive and target, stops after 50, and calls `csp_violation`
in app_cmds.rs, which appends a line to `webview.log` in the runtime folder (capped
at 1 MB). Custom commands need no capability for the splash window. To add a
source, widen the one directive in both `csp` and `devCsp`, and say why in the
commit; a clean run shows no `csp violation` lines in `webview.log`.

## Keeping this current

- Update the entry when a file is added, moved or changes its job, here
  and in its one line in [code-map.md](code-map.md).
- Refer to code by symbol, not line number.
- Contracts belong in comments beside the code. Measured results belong in [benchmarking/](../../../benchmarking/README.md), and decisions about darktable internals belong in darktable's `dev-doc/`. This file only says where things are and how they connect.
- After changing a diagram's spec in [`diagrams/build_diagrams.py`](diagrams/build_diagrams.py), rerun it so the `.excalidraw` and `.svg` files agree.

Support bundle: [scrub.rs](../../src-tauri/src/scrub.rs) replaces private values
(`Known` from `known_from_system()` plus the page's folders, photo names and
Immich host; then path, URL, email and serial patterns) with stable placeholders.
Names in a path below `~`, a known folder or a Windows drive are replaced one by
one (`private_names`), except generic and system folders and what is inside
Immage's and darktable's own. The page leaves out what the user wrote (`WRITTEN`,
`WRITTEN_FIELD` in SupportBundleDialog.tsx): a preference that holds such text
goes into one of them. Folders that preferences name are sent as known.
[support_bundle.rs](../../src-tauri/src/support_bundle.rs) scrubs engine.log,
a system block (`machine_block` in app_cmds.rs, plus versions) and the page's
`immage.*` preferences from the settings store with one `Scrubber`, keeps the text in
`BundleState`, and writes a zip from it. The page
([SupportBundleDialog.tsx](../../src/SupportBundleDialog.tsx)) only receives
lines and returns removed line indexes, never text. `support_bundle_add_benchmark`
scrubs a report picked from the GUI benchmark folder with the same scrubber.

Stall watch: [stall_watch.rs](../../src-tauri/src/stall_watch.rs) writes
`[stall]` lines into engine.log when the interface stops answering. A watcher
thread posts a probe to the window's event loop every 500 ms and notes a loop
silent for over 2 s (with the sync command running on it, if any) and its
recovery; `bindings::handler` times each dispatch on the loop and notes one
over 250 ms. The page ([commands.ts](../../src/commands.ts)) wraps every
command, and `watchStalls` (started by boot.tsx) sends `stall_beat` each
second with the calls pending over 2 s, those that came back after over 1 s,
and any time its timer was held up over 1.5 s (its script blocked) with the
calls started just before; no beat for 3 s while the loop answers is noted
too. Always on: it writes only when something is slow. Its lock is a leaf and
no file is written on the event loop.

GUI benchmark resource sampling: [resources.rs](../../src-tauri/src/resources.rs)
records CPU, process memory, Linux threads and available GPU counters on a
background worker; `App.tsx` attaches phase timestamps to report version 5.
The GUI dashboard plots these alongside timing summaries.

[detailPreview.ts](../../src/detailPreview.ts) identifies controls eligible for
native loupe rendering. Detail and grain drags start directly in the loupe at
the display scale, without probing whole-image rendering first. Disabling the
loupe keeps eligible detail drags at full visible preview resolution. Release renders the exact full view.

`renderLoupe(id)` in `App.tsx` builds each loupe; every mounted display
registers in `loupeDisplays` by id and is redrawn from the shared
`loupeCanvas`. The main panel passes `detail` and `presence`; MasksPanel
takes `presenceLoupe` (id `mask-presence`) and shows it atop its Presence
group. The point pick runs in the viewer's pointer-down capture phase
(`onLoupePickDown`), ahead of MaskOverlay's handles and brush, which stop
propagation.

In headless screen pipes, the engine pixelpipe patch retains the last edited
module's input and the scaled output of `demosaicscale`, identified at the next
active piece. Three recent scaled checkpoints survive ordinary replacement;
upstream invalidation and memory cleanup still apply. On the drag pipe,
`session_settle` (`_keep_scaled`) also keeps them out of the cleanup after each
frame, newest first and in at most half the pipe's limit: a long drag that
starts past them otherwise aged them out, and the next slider's first frame
demosaiced the whole raw. Idle and memory pressure still free them. This does
not retain full-resolution GPU demosaiced pixels. Ordinary darktable GUI pipes
keep their module-requested checkpoints.

Histogram/scope inputs coalesce before copying at 12.5 Hz during interaction.
Release flushes pending input, and final frames bypass the cadence delay.
Copies are deferred until after drawing, with separate histogram and clipping
workers. Surface generations reject stale results after a frame, photo or crop
change. Workers support synchronous fallback and dispose on cleanup.

Adaptive cached preview interpolation was removed after latency and visual
quality regressed.

### Rejected-photo deletion

`deleteRejected` in `App.tsx` hides confirmed targets through `updateImages`
before awaiting navigation or `trash_files`. Originals hide their virtual
copies too; deleting a copy hides only that copy. An original stays while any
other version of its file is not rejected: the page leaves it out of the list
(`splitKept`, `trashPlan.ts`), and `plan_trash` (`library_cmds.rs`) checks again
against every version the engine's `import` reports, before it removes anything.
`trash_files` answers what it deleted and what it kept (`TrashReply`); a file it
kept that the page did not expect reads the folder again. Pending deletion predicates
filter library updates so refreshes cannot restore thumbnails during the job.
The open session saves and closes before the Rust command moves files and
sidecars to Trash. Failed navigation aborts deletion. On error, release the
pending filter and refresh only if the same local folder is still displayed,
recovering actual disk state even after a partially successful batch.

Verify with slow Trash operations: thumbnails should disappear immediately,
including copies of deleted originals. Refresh while pending, test a deletion
failure, and switch folders before completion to verify recovery stays in the
correct folder. Check that sidecars are saved before files move.

### Thumbnail scheduling while scrolling

Filmstrip's IntersectionObserver tracks the actual viewport, clearing its
visible IDs when rebuilt or unmounted. ThumbLoader partitions its queue by
current visibility on every scheduling pass, including after asynchronous disk
reads and render completions. Visible cache checks run first, in batches of
eight; visible cache misses then take the two engine slots before off-screen
cache checks. Already running reads and renders finish normally. A rendering
ID set prevents repeat viewport requests from queueing duplicate renders.

Verify on an uncached large folder: scroll far down while thumbnails load,
then back up. The next free render slots should serve the current viewport
before the previous region; also check horizontal filmstrip scrolling and
switching between grid and filmstrip. Cached thumbnails should still appear
without rendering, and folder thumbnail progress should eventually finish.

Loupe grid behavior: `App.tsx` suppresses requests from completed frames and
preferences in grid view. The session’s `detailView` callback returns null
while `gridRef.current` is true, preventing queued loupe work from starting;
frame delivery also ignores late loupe results. The grid-dependent effect
cancels point picking on entry and requests a refresh on exit when enabled.
Verify by browsing grid selections with the loupe enabled: no new loupe
renders should start, and leaving the grid should refresh the selected area.
Native rendering uses the full-resolution buffer loaded when opening the
session; loupe updates add processing but do not independently reopen the file.

### Unreadable photo metadata

`camera_source_metadata` validates length-bearing Exiv2 values before returning C
strings. Its control-byte scan never reads past an explicit length; `-1` keeps
stop-at-NUL C-string behavior. The library JSON writer checks darktable's text,
numbers and keywords.
`Exiv2::ErrorCode::kerFileContainsUnknownImageType` from `ImageFactory::open`
does not mark damage: Immage can read a format whose metadata Exiv2 does not
support. The exemption applies only to that factory-open error; read and parse
failures, including a truncated JPEG, still mark `exif`.
An unreadable field uses the existing unknown value in the reply. The image
keeps its identity and carries `metadata_incomplete` plus sorted field IDs in
`metadata_incomplete_fields`. The engine reports the path and a field once per
photo per process. The folder view counts unique paths and shows filenames after
loading. Failed imports return basenames in `skipped` separately from unanswered
drives and editable images. The log deduplication mutex covers only the set of
paths and is released before writing. Folder snapshots keep incomplete rows and
their markers; an unanswered file preserves the last fully answering snapshot,
while a skipped file does not block a new one. Search metadata writes still
reject incomplete rows. Display substitutions are never written back; sidecar
writes use the engine image.

Exactly `0000:00:00 00:00:00` or `    :  :     :  :  ` is an unset camera
clock, not damage: the raw capture value stays empty and the existing file-mtime
fallback supplies the date. Other malformed dates remain incomplete.

After the held-drive check, import uses `g_stat`, which follows symlinks.
Missing and non-regular files return their basenames in `skipped`; permission,
symlink-loop and other stat errors return the exact path in `unanswered`. A
drive held while `g_stat` waited is also reported in `held`. No path conversion
is introduced.

Smart search records the original and edited fingerprints of a metadata reply
that remains incomplete. Incomplete photos are registered with their real
fingerprints but no partial JSON or capture values. After fingerprint
invalidation, `finish_incomplete_metadata` uses a compare-and-swap to restore
the real edited fingerprint, rejects stale replies, and removes the old edited
analysis when the fingerprint changes. Last-good JSON and capture values survive
only when the fingerprint is unchanged; a changed fingerprint clears them so a
folder read cannot accept them as current. The refresh early return also
restores an invalidated row's real fingerprint through the existing publication
job, allowing CLIP and the backlog to make progress without rereading metadata.
Scan, backlog counts and availability probes suppress only the metadata need for
the same fingerprints; CLIP work remains eligible, and changed fingerprints are
retried. The map holds at most one entry per variant seen. Its mutex is a leaf
lock over memory only: it is never held while taking a cache, availability or
engine lock, or during filesystem, SQLite or engine work.

`MetaImage` and `LibraryImage` preserve both markers. Preferences metadata and
keyword writes and preset writes check the field IDs, so an unrelated bad EXIF
value does not suppress a valid default. A successful explicit edit clears only
its own ID. An older reply with only the boolean fails closed for automatic
writes. Preferences metadata and keyword writes always await a fresh engine
`meta` reply and decide only from that reply's values and markers; folder rows,
server rows and render-time refs cannot authorize a write with stale data.
`pasteSaved` waits for a fresh `meta` reply when metadata changed, and
`currentEntryOf` reads the synchronously patched open cell before the listed
entry for its follow-up patches. A missing or failed fresh read fails closed.
Remote resolution carries the fresh markers into the open cell, or marks them
incomplete when that read fails.

After a writer failure, `library_invalid_metadata_error` reads the real
`main.meta_data` row with `sqlite3_column_blob`, `sqlite3_column_bytes` and UTF-8
validation. It returns stable field IDs without changing the row or taking
another lock. Metadata, keyword, capture-time and session saves propagate that
named error, as do ordinary paste undo/redo and History snapshot restore.
`begin-reset` checks every selected row before creating a token, and
`history_discard` repeats the check before deleting history, so a preflight
failure cannot leave a half-done reset or trigger an unnecessary abort write.
`metadataErrorText` turns only the marked IDs into localized Metadata panel
labels, preserves rollback/recovery suffixes, and leaves unrelated errors
unchanged.

Paste and reset replies build a new metadata object from valid string members;
the raw patch remains unchanged for stale checks and restore. `metadata_changed`
comes from that raw patch, so it stays true even when every reply member was
omitted and the page rereads `meta`. Finally, `engine_reply` validates the
generated bytes with their explicit length before writing. An invalid reply is
replaced by a fresh error preserving `rid` and `tag`, rather than leaving the
caller with undecodable JSON or no answer.

### Camera body filtering

`engine/library.c::library_image_json` sends `exif.body_serial` for folder and metadata
replies. `engine/strip.cc::camera_body_serial` reads the original with Exiv2,
under darktable's Exiv2 mutex: standard `Exif.Photo.BodySerialNumber`, then
DNG `Exif.Image.CameraSerialNumber`, then Exiv2's camera serial easy accessor
for recognized maker notes. It never searches arbitrary serial tags (which
could identify a lens). Missing, unsupported, all-zero and common unknown
values return an empty string. Strings preserve leading zeros.

The request/import threads share a mutex-protected cache of up to 4096 source
paths by modification time, change time and size, avoiding repeated EXIF reads for metadata requests and
virtual copies. Sidecars do not determine body identity. The optional field in
`library.ts::Exif` tolerates old folder snapshots and Immich results; normal
folder progress replaces snapshots with current engine metadata.

`filter.ts::bodyOf` uses a JSON tuple of make, model and complete serial as
the identity, or the empty string for **Serial not recorded**. `passes`,
`facets`, `popupCount` and `needsRead` include `bodies`; selections use OR
within the category and AND with other categories. `FindPanel.tsx` places
Camera body below Camera, applies it live like the other filters with faceted
counts, and wraps long serial labels. Immich server search is unchanged; Camera body is a local-only category, so a
Both search marks its row as hiding Immich results.

Verify with `node --test verify/camera-body.test.mjs` after building the engine.
The checks cover standard and DNG serial extraction, leading zeros, lens-only
metadata, unknown values, identical models with swapped lenses, combined
filters and facet counts. Run `npm run build` in `app` for frontend validation.

### Linux WebKitGTK packaging

WebKitGTK release versions (for example, 2.52 or the pinned 2.54.2) are separate
from the API/ABI package name `webkit2gtk-4.1`. Here `4.1` identifies the GTK 3 /
libsoup 3 API used by both runtime modes, not an older engine release. See the
[WebKitGTK API documentation](https://webkitgtk.org/reference/webkit2gtk/2.42.1/).
The bundled mode pins 2.54.2; system mode uses the installed distribution version
if compatibility checks pass. Do not document Mint's version as 2.52 without
runtime/package evidence. User-facing instructions should say "system-installed
WebKitGTK" or "bundled WebKitGTK 2.54.2" instead of "WebKitGTK 4.1".

The normal Linux jobs in `.github/workflows/build.yml` build x86-64 and ARM64
AppImages on Ubuntu 22.04 (glibc 2.35), retaining compatibility with Linux Mint
22.x. The image libraries from `build_linux_deps.sh` are installed first so
ARM64 has JPEG XL available. `.github/ubuntu-packages.txt` lists WebKit's
GTK3 build dependencies explicitly, including LibXslt development headers. Do not install Jammy's broad WebKit
source build dependencies or `libgstreamer-plugins-bad1.0-dev`: they pull in
distribution OpenCV, VTK and FFmpeg, conflicting with the image-library PPAs
and ARM64's source-built OpenEXR/Imath. WebKit keeps video and WebAudio enabled;
MPEG-TS and GStreamer WebRTC are disabled. The pinned WebKit source is patched
by `patches/webkitgtk-optional-mpegts.patch` so its CMake component list honors
`USE_GSTREAMER_MPEGTS=OFF` with video enabled; upstream's C++ code already guards
the MPEG-TS includes and calls with that flag. Either WebKit plays media
through the host's GStreamer: without gst-plugins-good it finds no
`autoaudiosink` and its web process aborts on any video element, muted or
not, so `video_playback_ready` (video.rs) looks for `libgstautodetect.so` in
the plugin folders once, and `VideoMedia.tsx` makes no video element when it
is missing. Apply the patch to the pinned
tarball and check CMake component resolution with the flag both off and on when
updating WebKit. The patch hash participates in the staged WebKit cache key.
CI pins libunwind runtime and headers to Ubuntu together and removes conflicting LLVM 14 development headers.
Verify both Linux package-install steps before checking compilation and the
packaging tests; local shell checks cannot establish APT resolution. With those installed,
`app/scripts/build_webkitgtk.sh` builds SHA-256-pinned WebKitGTK 2.54.2 using
GTK 3, JavaScriptCore and matching helpers, then installs them into `/usr`
for Tauri to bundle. Both architectures use GCC 14 from the Ubuntu toolchain
PPA; GCC 12 rejects ANGLE's assertion in a discarded template branch. A C++23 compiler probe runs
before source download to catch this immediately. The compiler name is included
in the staged installation cache key. Non-release CI caches the staged
installation by Ubuntu baseline, architecture and script/patch hashes. Release
jobs can reuse these caches when dispatched on the branch that owns them; see
[Releasing](releasing.md).
WebKit compilation uses two jobs and the Linux job allows six hours.

To isolate Linux CI from Launchpad PPA outages, SourceForge downloads, and
10 GB Actions cache eviction of WebKitGTK, `docker/linux-ci.Dockerfile` and
`.github/workflows/ci-image.yml` build and publish a multi-arch (`amd64` +
`arm64`) Ubuntu 22.04 image (`ghcr.io/<repo>/linux-ci`) with the PPA packages,
`build_linux_deps.sh`, WebKitGTK 2.54.2 (with its `NOTICE` under
`/usr/share/doc/immage-webkitgtk/NOTICE`), pre-extracted `gst-plugins-bad`
files, and prebuilt OpenCV, `gst-libav`, and `libgphoto2` staged under
`/opt/immage-deps/`. The build scripts (`build_opencv.sh`, `build_gst_libav.sh`,
`build_libgphoto2.sh`, `bundle_gstreamer.py`, `notices.mjs`) reuse those
pre-staged artifacts when present and matching, and fall back to building or
downloading when absent.

Video in the bundled runtime: the bundled WebKit links the build system's
GStreamer (1.20 on ARM64; 1.24 from the savoury PPA on x86-64) and GLib 2.72,
and a newer host's plugins need functions those lack (on Ubuntu 24.04, 99 of the 103 base and good plugins), so videos showed
no frame and the player stalled. `app/scripts/bundle_gstreamer.py` copies an
allowlist of the build system's plugins (base, good, and three plugins-bad files
extracted from its package without installing it) and `gst-plugin-scanner`
into the AppDir before the repack, with linuxdeploy deploying their
libraries. `app/scripts/build_gst_libav.sh` builds gst-libav 1.20.3 against
an FFmpeg 4.4 with only the decoders camera and phone videos use and no
external libraries (about 5 MB), as Ubuntu's FFmpeg packages conflict with
the image libraries on ARM64. In bundled mode the launcher sets `GST_PLUGIN_SYSTEM_PATH_1_0` to
them, unsets the host's plugin paths and keeps a registry of its own in
`~/.cache/immage`; system mode leaves GStreamer to the host.
`app/scripts/check_gstreamer_bundle.py` makes every element WebKit's player
and the camera formats need from the bundled plugins only, and fails the
build otherwise.

After packaging, `app/scripts/check_webkit_bundle.py` requires both bundled
libraries to report 2.54.2 and checks for WebKitWebProcess, WebKitNetworkProcess
and the injected bundle. `--max-glibc 2.35` scans undefined dynamic symbols in
all packaged ELF files, including helpers and engine libraries, and rejects
newer glibc imports. These checks run before artifact upload. Run the script
with the AppDir path, `2.54.2` and `--max-glibc 2.35` to repeat them. They
establish library versions and the glibc baseline, not a complete desktop
compatibility test; launch the resulting AppImage on Mint and benchmark it.
Packaging regressions run with `python3 -I scripts/test_webkit_bundle.py`,
including missing helpers/libraries, mismatched JavaScriptCore and newer glibc
imports. The AppImage also includes private `libstdc++.so.6` and `libgcc_s.so.1`
files required by the engine and its C++ dependencies; bundled WebKitGTK uses
them through AppDir symlinks. System WebKitGTK continues to use host libraries.
The host still supplies glibc, so the glibc symbol check remains necessary.
GUI reports obtain the runtime version through `tauri::webview_version()`.
The published 0.41.0 bundled runtime showed a Mint/X11/NVIDIA regression;
selecting Mesa after an initial launch with
`GDK_BACKEND=x11 WEBKIT_DISABLE_DMABUF_RENDERER=1 ./Immage.AppImage` was the
confirmed workaround for that release. Starting with 0.41.1, automatic system
WebKit selection and the GBM default described below resolve the reported
Mint startup and rendering issue without requiring Mesa. Manual testing also
confirmed normal launch on Ubuntu/Wayland. These observations do not establish
performance on every NVIDIA system. Automatic window renderer selection still
uses system EGL selection, independently of the launcher's WebKit selection.

Starting with 0.41.1, Linux runtime selection is installed by
`app/scripts/prepare_appimage_launcher.py` after Tauri deploys the AppDir.
`AppRun.bundled` preserves the generated launcher and GTK hook. The new
`AppRun` selects `IMMAGE_WEBKIT=auto|system|bundled` before either runs.
An explicit single `GDK_BACKEND` wins over `XDG_SESSION_TYPE`, then Wayland/DISPLAY
presence is used only if the session type is unavailable. Backend lists are
uncertain and retain the bundle. Known backends are pinned for launch.
Automatic system selection requires X11 and a loaded NVIDIA driver, detected
through DRM driver links or `/proc/driver/nvidia/version`; hybrid systems can
qualify even if NVIDIA is not driving the window.

System mode bypasses both bundled AppRun and its GTK environment. A separate
`usr/bin/immage-system` copy has its ELF RPATH/RUNPATH removed. Its entire UI
library closure comes from the host, avoiding mixed GLib/GTK/WebKit/JSC stacks.
The existing frame extension in `usr/lib/Immage/webext` also has its private
search path removed: it uses the WebKit/JSC already loaded by either runtime,
with AppRun supplying bundled search paths only in bundled mode. Its resource
location stays unchanged, so the launcher can be applied to an existing release
without recompiling the app. The engine retains its own resource library
RPATHs; photo processing is unchanged. The launcher clears inherited loader,
GTK module/schema and WebKit helper overrides in system mode, checks `ldd -r`
for missing dependencies/symbols or bundled UI paths, and checks host WebKit
helpers and injected bundle adjacent to the resolved host library or in
`/usr/libexec/webkit2gtk-4.1`. Host WebKit uses its compiled helper paths;
matching helper override paths are also exported for builds supporting them.
This validates dynamic symbol availability, including the frame extension's JSC
typed-array calls; it does not prove rendering performance or runtime ABI behavior.
Auto falls back before app startup if checks fail; forced system stops with an
error. An app failure after startup is never retried automatically.

Once system preflight succeeds, X11 plus NVIDIA defaults
`WEBKIT_DMABUF_RENDERER_DISABLE_GBM` to `1` only if the variable is unset.
Explicit `0` enables GBM, explicit `1` disables it; all supplied values are
preserved. The setting is applied before exec and inherited by WebKit helpers
and relaunch. Wayland (including forced system mode), non-NVIDIA hosts, bundled
mode and preflight fallback get no automatic GBM override. The system launch
message records `GBM-disable`. This follows a manual Mint report: confirmed
`WebKit=system backend=x11` still aborted with NVIDIA selected, while adding
`WEBKIT_DMABUF_RENDERER_DISABLE_GBM=1` launched quickly. Ubuntu testing also
succeeded. The user subsequently confirmed the updated automatic launcher
works on both Mint/X11 and Ubuntu/Wayland. These are manual results on the
reported machines, not automated GUI passes or measurements across hardware.
The launcher tests cover scoped defaults, explicit on/off overrides and no
changes on Wayland, non-NVIDIA, ambiguous backend or fallback paths.

With the NVIDIA driver loaded (`/proc/driver/nvidia`), `renderer::init` sets
`WEBKIT_SKIA_ENABLE_CPU_RENDERING=1` before GTK starts, unless the webview is
pointed at Mesa or the user set the variable. WebKit 2.52 paints page tiles
with Skia on the GPU, and each GPU-painted picture waits on a fence through
`eglWaitSync`, which NVIDIA's driver answers with an `anon_inode:sync_file`
descriptor it never closes: about 25 per page of new pictures, measured with
the 580 driver on a GTX 1080 under X11. The web process inherits a desktop
launch's soft `RLIMIT_NOFILE` of 1024, so it hit `EMFILE` and the window
stopped responding. With tiles painted on the CPU none leaked, and the window
is still composited on the GPU, so CSS 3D transforms and WebGL keep working.
`WEBKIT_DISABLE_DMABUF_RENDERER=1` also stopped the leak but flattened CSS 3D;
`__NV_DISABLE_EXPLICIT_SYNC=1` did not help. `main()` also raises the soft
`RLIMIT_NOFILE` to the hard limit before GTK starts (`raise_fd_limit`), so
WebKit's processes inherit headroom on every Linux launch, including
`npm run tauri dev`.

`repack_appimage.sh` installs the selector and repacks with the AppImage output
plugin, reusing the base image's runtime instead of downloading another.
`build_appimage.sh` uses Tauri's cached output plugin and regenerates updater
signatures over the final bytes.
It fails if a release configuration lacks signing credentials. The normal
bundled copy and packaged 2.54.2 verification remain intact. Headless launcher
and ELF search-path regressions run with
`python3 -I scripts/test_appimage_launcher.py`; no real app or GUI is started.
Compare forced system and bundled runs on Mint/X11/NVIDIA with matching photos,
renderer settings and scale, then verify Wayland retains the bundle. Confirm the
reported WebKit version, frame delivery and helper processes, as well as speed.
The user guide and README provide explicit Mint/X11/system/GBM-off and
Ubuntu/Wayland/bundled launch recipes. Verify normal launch and the renderer's
in-app Relaunch against these recipes, with no inherited shell overrides, then
check explicit `WEBKIT_DMABUF_RENDERER_DISABLE_GBM=0` and `=1` take precedence.
Manual result: the user confirmed run 41391144072's x86_64 artifact (launcher
commit cb4f987) works on both reported systems. Detailed helper/frame checks,
individual override combinations and broader hardware coverage are not established
by those confirmations. No local GUI automation was run.

Fractional-scale drag compensation (`scale.rs`, `pixelRatio.ts`, `draftK` in
`App.tsx`) remains active: at 125% on a GTK 2x surface, reduced drafts use a
0.625 scale multiplier. Full-quality release frames keep the GTK pixel size.
The adaptive cached-preview experiment remains removed; native previews and
scaled GPU checkpoint retention remain in use. Verify the scaling behavior
with the existing `decisions` check and placement with `verify/preview-placement.py`.

### Visible-app GUI verification

`verify/gui/run.mjs` launches the checkout's release app and real engine through
Tauri WebDriver on a visible Linux desktop. XDG directories isolate app state
and the webview profile; a cross-worktree desktop lock serializes input. Only
that session's main app URL/window can receive actions or screenshots. Config
contains paths, never injected scripts; checked-in observation functions read
DOM/CSS/geometry/canvas pixels without calling Tauri or changing application state.

`paintFrame` marks the sharp canvas with `data-render-quality` (`draft` or `final`)
when it presents a frame. The suite combines that read-only marker with stable
pixels to avoid accepting a drag draft after release. It drags Exposure using
WebDriver pointer actions, checks displayed and range values and brightness in
both directions, and resets through a label double-click. Expected mean pixel
error after reset is below 1/255. See `verify/gui/README.md` for setup, evidence,
coverage limits and remaining scenarios. Results stay in `verify/results/gui/`;
fixture originals and the user's running app are not test state.

`verify/gui/specs/ai-models-moved.mjs` checks that models staged where releases
before 0.53.0 kept them are moved and still installed, and
`verify/gui/specs/marks-in-stack.mjs` checks the bottom bar's marks for an open
photo inside a collapsed stack. `verify/gui/support/raster-fixture.mjs` has a
headless engine import a raster mask before the `rasterfile-loaded` launch.
`verify/gui/specs/generative-remove.mjs` exports two separately registered solo
cases. `generative-remove` covers ordinary brush and explicit AI-object Remove
previews, stale replies, invalidation and AI disarm. `generative-remove-raw.mjs`
registers a calibrated two-bird RAW case: two pointer detections accumulate a
counted overlay, one combined `lama_remove` covers both mask regions and changed
pixels, and one Apply reuses that raster to create exactly one DNG. The reopened
derivative's final render must also match local surrounding RGB at both birds.
`generative-remove-virtual-copy` starts a fresh app/engine process, creates and
saves its own selected normal Heal spot, then covers same-path/different-imgid
virtual copies, a distinct Exposure edit and in-flight AI reset/stale-reply behavior. Separate launches prevent the original
case's accumulated inferences from consuming the virtual-copy engine's memory.
`verify/gui/support/run-lifecycle.mjs` supplies the runner's first-error-wins
abort controller and unfinished-case finalization; `run.mjs` connects it to the
memory/process monitor, and `support/webdriver.mjs` makes bounded waits and
direct pauses interruptible by default. The mirror-cleanup flush explicitly opts
out so cleanup finishes after an abort. Driver identity loss or resource pressure
therefore cannot leave an active case in an ordinary wait after its driver exits;
an already executing WebDriver request remains bounded by its own timeout.

`verify/gui/specs/segmented-fit.mjs` registers one solo case per shipped
language. Each case chooses the language through Preferences, relaunches the
isolated app, and exercises every selector converted to the shared segmented
row, plus the Navigator zoom row's responsive wrapping. `verify/gui/specs/zoom.mjs`
also sweeps the Navigator from 220–560 px with docked and pinned panels, uses
the same text-level fit assertions and checks that the pin stays at the
panel's right edge after the zoom ratios. `verify/gui/support/segmented-fit.mjs` checks the computed tray and
active pill, catalog labels, text rectangles, scrolling overflow, button/text overlap,
container containment and wrapping; a multi-line option is valid only when it
occupies the full tray width. `verify/gui/support/disk.mjs` records read-only
space counters alongside the runner's independent memory admission policy.

The 0.52.0 coverage integration adds visible-app cases for the Edit In program
overhaul, the Library Index, Find over the index, Statistics, the Import backup
toggle and the shared UI interaction commits. The cases live in
`verify/gui/specs/edit-in-plugin-prefs.mjs` (Preferences > Plugins cards and
Add Program discovery, the latter behind an isolated `HOME` the runner
provides), `verify/gui/specs/edit-in-program-choosers.mjs` (program choosers
with seeded launch recorders), `verify/gui/specs/edit-in-refresh.mjs` (external
save refresh through the plugin document watch), `verify/gui/specs/import-backup.mjs`,
`verify/gui/specs/library-index.mjs` (index icons, popover, Pause/Resume/Stop,
remove-source dialog), `verify/gui/specs/local-search.mjs` (`local-search-index`:
Find over the Library Index with corrupt-header photos judged by sidecars),
`verify/gui/specs/statistics.mjs` and `verify/gui/specs/ui-interactions.mjs`
(SegmentedControl ARIA, focus rings, 24px hit targets, keyboard readout and
point-curve editing, modal focus trap, tooltip-first Escape, thumbnail
backgrounds, preset error copy, job notices). Two shared helpers support them:
`verify/gui/support/formatting.mjs` (`assertLabelFormatting`, read-only visible
text-rectangle overlap checks with clipping recorded separately) and
`verify/gui/support/export-formats-probe.py` (a bounded headless engine probe of
`export_formats` for the Export format case), and
`verify/gui/support/retouch-native-fixture.py` (a headless, render-verified
TIFF/XMP pair with four darktable-native Retouch forms). Cases that seed profile state,
restart with seeded plugins or depend on notice timers run alone; `run.mjs`
enforces this and throws when they are mixed. New cases remain
`liveValidated: false` until a retained run passes. Focused passes at HEAD
`2e68bb78` now include CAT, Color correction, Lowlight, hit-targets,
clipping-mode and both WB branches, with run ids recorded in
`verify/gui/suites.mjs` and `verify/gui/COVERAGE.md`. The earlier CAT and
Lowlight failures are resolved; the histogram failure was a harness origin-sign
error. Preferences help's 22px target and Advanced module-tab crowding were
separate app fixes approved by the user. Native WB compositor trails remain a
manual check. Tethering and Immich integrations are excluded from this
integration, and the Immich-mapping `library-index-away` variant is not in
scope. `heal-native-forms` passed with `--fixture retouch-native` in run
`2026-12-19T06-21-43.911Z_70ec8fa1_c43a5938`; the full matrix remains paused
and has not started.

Local retrieval uses `local_search.rs`, `search_filters.rs` and
`local_search_cmds.rs`: exact cosine ranking in 256-row batches with a bounded
page heap, strict known-value filters, component-aware folder/library scopes,
model-versioned image queries excluding the source asset and its virtual copies,
and opaque query/revision cursors. Cache changes invalidate pagination; malformed
vectors are skipped. Metadata-only queries avoid vector reads and model loading.
A reserved foreground worker shares queue admission while background work is
paused or blocked. Four request tickets bound overlapping searches; cancellation
retains admission until work exits and guards publication. Search UI integration
and automatic embedding generation remain separate work.

Smart search picks a CLIP provider per folder in `clip_providers.rs`:
morfPhoto, then Immich, then local CLIP, each only while it is enabled and
serving. morfPhoto counts only while its preference is on with a valid mapping
(`mapped_root`); Immich only while Preferences > Immich > **Use Immich** is on,
read from the importer's catalog by `immich_search_connection`. The importer's
own `immich_connection` ignores that switch, so search code must not call it.
A provider that fails is recorded for `FAILURE_TTL` and the query falls through
to the next enabled one.

Local analysis previews use a separate develop and the thumbnail worker pool.
`analysis_preview` renders an sRGB JPEG at up to 1024 pixels on the long edge.
Original analysis passes darktable’s `history_end=0` (no longer queued: only edited
analyses are, and Find always searches `edited`); edited analysis uses the
current saved history. Neither path replaces the open editor or writes source
sidecars. Export metadata’s history switch does not control rendered edits.

`search_analysis.rs` polls locally installed model availability every five seconds
and submits a bounded keyset scan (32 variants) to the shared background queue.
It takes its work from `variants`. An opened folder writes those rows; for indexed
folders nobody opened, `search_discovery.rs` does, as one job per Library Index
source on the same queue (`search:discover:<id>`): at startup, after a source's
metadata job, and after a clear, whose `cancel()` drops it. It lists the folders the
scan recorded, writes only versions whose fingerprints are new or changed, 200 rows
at a time in the writer's low-priority lane inside `Job::commit`, and stops at a
cancel or a drive that no longer answers; a pause holds the jobs not yet started.
Missing metadata is imported on separate bounded jobs after model opt-in;
discovery alone does not import photos. Row identity and fingerprint
compare-and-swap prevent metadata backfill recreating cleared or changed records. Original jobs deduplicate by asset, edited jobs by variant.
The scan wraps its keyset so failed rows cannot permanently starve later rows.
Models are verified before any photo import. Live source/edit stamps are checked
before rendering, after rendering and after inference; database fingerprint and
queue generation checks guard publication. Inputs and JPEG frames are removed
on failure as well as success. There is no download in this path. Foreground
metadata reads refresh disposable metadata, making invalidated rows eligible again.

Precise capture metadata shares `camera_source_metadata`’s existing Exiv2 read
with body serial extraction. Cached source stamps include subsecond mtime/ctime
on Unix. JSON carries raw fractional capture text and the recorded UTC offset;
Rust stores nanosecond instants only when a valid offset exists. The current
sidecar-adjusted date takes precedence when it differs from the source date.

Manual cache microbenchmarks run with:
`cargo test --offline --locked --bin immage benchmark_ -- --ignored --nocapture --test-threads=1`
from `app/src-tauri`. These use disposable synthetic metadata and normalized
vectors, report first-query and warm medians separately, and state whether the
build has debug assertions. They isolate cache lookup/listing and retrieval;
they do not measure model inference, cold filesystem I/O or full folder loading.

Schema 6 invalidates old metadata JSON once to acquire richer capture fields,
while retaining cache IDs and reusable visual embeddings.

Saved-edit and previous-photo metadata refreshes use background scheduler slots
independently of optional models, preserving the reserved foreground query slot
and respecting Pause. Queue keys include each invalidation fingerprint,
so a post-open refresh is not suppressed by an older save job. Snapshot validation,
filesystem stamps and JSON preparation happen outside `Job::commit`; only the
SQLite compare-and-swap runs inside its publication guard. Tagged `meta` uses the
thumbnail worker pool and background yield; untagged `meta` keeps the normal
foreground path. Source stat runs before taking the global Exiv2/cache lock.

## Library file rename

The grid snapshots its local selection in display order. Each physical file
gets one proposed stem. Stacked files share the original's new stem and sequence
number; each made from the RAW keeps its own ending (`renamedStem`). The dialog uses the Export filename expander for token patterns and
submits the same proposed stems for validation and execution. The dialog
displays one example, while validation checks the full batch.

The typed `rename_preview` and `rename_files` commands resolve each handle
against its expected path on a blocking worker. Both check the photo, versioned
XMP files, edit-data sidecars, and destination names. The execution path runs
after the frontend saves and closes any affected editor session and rediscovers
sidecars at that point. It uses the existing Move reservations and platform
no-replace operations. Case-only changes pass through a temporary name in the
same folder.

Execution verifies each destination's file type, size, and modification stamp
before accepting the group. A group failure reverses completed steps in reverse
order, reports any paths that could not be restored, and stops the rest of the
batch. Previously completed groups remain renamed. A process interruption can
leave an operation between steps.

The reservation table mutex is released before file or database work. A
verified search relocation preserves asset and variant IDs and CLIP analyses,
and rewrites cached paths and filenames. If the fingerprints fail verification,
the ordinary import path rebuilds the renamed entry. The frontend reloads the
folder or Find query and resolves the selection and editor by path and version.
The thumbnail cache naturally uses new keys because its keys include the path.

Run the rename and transfer tests with `cargo test --locked move_cmds` from
`app/src-tauri`. The tests cover no-overwrite behavior, rollback, sidecar
contents, and search relocation with stored original and edited embeddings.
