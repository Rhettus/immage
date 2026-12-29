// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The Library Index as a source for Find: the photos of `catalog.sqlite` that
//! Immage's own search cache has never read (no folder of theirs was opened), so
//! a search finds them too, with their drive away as well. The cache's row wins
//! where both have a photo: it knows the edits made in Immage and its virtual
//! copies. Photos of the Accelerator's folder come from its copy
//! (mirror_query.rs), never from here.
//!
//! `search_filters::passes` decides every match. The SQL only leaves out rows it
//! would refuse. A photo whose header is not read yet has a name and nothing
//! else: it matches a name or a file type, and no other filter.
//!
//! Threads and locks. A read-only connection of its own and no lock; callers run
//! it on a blocking thread and give a `cancelled` check, polled per batch. No
//! photo, folder or share is touched.

use crate::{
    camera_names,
    catalog_db::{CatalogDb, FILE},
    catalog_sources::join_path,
    immich_search::SearchArgs,
    local_search::LocalSearchArgs,
    morf_photo::{library_image, ExifFields, VersionFields},
    catalog_index::CatalogIndex,
    search_filters::{self as sf, GridFilter},
    stats_sources::{index_roots, CatalogRoot},
    typed_library::LibraryImage,
};
use rusqlite::{params_from_iter, types::Value, Connection};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};

const BATCH: usize = 512;

pub(crate) struct Source {
    runtime: PathBuf,
    roots: Vec<CatalogRoot>,
}

/// What the index knows of a photo.
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Known {
    /// the name alone: its header was not read yet, or could not be
    Name,
    /// no header Immage can parse, so what is there came from its sidecar and what is not there is unknown
    Sidecar,
    All,
}

pub(crate) struct Row {
    pub(crate) id: i64,
    pub(crate) known: Known,
    pub(crate) image: LibraryImage,
}

/// A query's filters (`GridFilter` in its `canonical` form) and what they ask of a
/// photo not fully read, worked out once for all its rows.
pub(crate) struct Judge<'a> {
    filter: &'a GridFilter,
    remote: &'a SearchArgs,
    names_only: bool,
    asks_for_absence: bool,
}

impl<'a> Judge<'a> {
    pub(crate) fn new(filter: &'a GridFilter, remote: &'a SearchArgs) -> Self {
        let f = filter;
        Judge {
            filter,
            remote,
            names_only: names_only(filter, remote),
            asks_for_absence: f.unrated || f.no_keywords || f.unlabeled || f.gps == "none" || f.edited == "unedited",
        }
    }

    /// Whether the photo matches, as `search_filters::passes` decides.
    pub(crate) fn passes(&self, row: &Row) -> bool {
        (match row.known {
            Known::Name => self.names_only,
            Known::Sidecar => !self.asks_for_absence,
            Known::All => true,
        }) && sf::passes(&row.image, None, self.filter, self.remote)
    }
}

/// Whether nothing but a file type is chosen: all that can be said of a photo
/// that was not read. Hiding rejects does not hide it, as it is not known to be one.
fn names_only(f: &GridFilter, r: &SearchArgs) -> bool {
    let mut f = f.clone();
    f.kinds.clear();
    // the 35 mm switch alone filters nothing
    if f.min_focal == 0.0 && f.max_focal == 0.0 {
        f.focal35 = false;
    }
    for (value, off) in [(&mut f.rejected, ["all", "hide"]), (&mut f.edited, ["all", ""]), (&mut f.gps, ["any", ""])] {
        if off.contains(&value.as_str()) {
            value.clear();
        }
    }
    if f.text_query.trim().is_empty() {
        f.text_query.clear();
        f.text_field.clear();
    }
    let blank = |s: &Option<String>| s.as_ref().is_none_or(|s| s.trim().is_empty());
    serde_json::to_value(&f).ok() == serde_json::to_value(GridFilter::default()).ok()
        && r.min_rating.unwrap_or(0) == 0
        && [&r.make, &r.model, &r.lens, &r.taken_from, &r.taken_to].into_iter().all(blank)
}

#[derive(Default)]
struct Where {
    clauses: Vec<String>,
    params: Vec<Value>,
}

impl Where {
    fn and(&mut self, clause: impl Into<String>, params: impl IntoIterator<Item = Value>) {
        self.clauses.push(clause.into());
        self.params.extend(params);
    }
}

impl Source {
    /// The index's folders, or None without an index (one is never made here).
    pub(crate) fn open(runtime: &Path, accelerator: Option<&Path>) -> Option<Source> {
        let roots = index_roots(runtime, accelerator);
        (!roots.is_empty()).then(|| Source { runtime: runtime.to_owned(), roots })
    }

    /// Adds the index's folders to the ones Find searches. One already under a
    /// folder of the list is searched with it.
    pub(crate) fn add_roots(&self, roots: &mut Vec<PathBuf>) {
        for root in &self.roots {
            let path = PathBuf::from(&root.root);
            if !roots.iter().any(|r| path.starts_with(r)) {
                roots.push(path);
            }
        }
    }

    // the folders a query covers, as a clause; None when it covers no source
    fn scope(&self, args: &LocalSearchArgs) -> Option<(String, Vec<Value>)> {
        let folder = (args.scope == "folder").then(|| Path::new(args.folder.as_deref().unwrap_or("")));
        let mut parts = Vec::new();
        let mut params = Vec::new();
        for root in &self.roots {
            let base = Path::new(&root.root);
            let below = match folder {
                Some(f) if f.starts_with(base) => {
                    let rel = f.strip_prefix(base).ok()?.to_string_lossy().replace('\\', "/");
                    (!rel.is_empty()).then_some(rel)
                }
                Some(f) if args.recursive && base.starts_with(f) => None,
                Some(_) => continue,
                None => None,
            };
            params.push(Value::Integer(root.id));
            match below {
                None => parts.push("p.source_id = ?".to_owned()),
                Some(rel) => {
                    parts.push("(p.source_id = ? AND p.rel_path >= ? AND p.rel_path < ?)".to_owned());
                    params.extend([Value::Text(format!("{rel}/")), Value::Text(format!("{rel}0"))]);
                }
            }
        }
        (!parts.is_empty()).then(|| (format!("({})", parts.join(" OR ")), params))
    }

    /// Every photo of the query's folders after row `after`, in the index's
    /// order, that `cache` has not read, until `each` answers false. `narrow`
    /// leaves out, by SQL, rows the filter would refuse.
    pub(crate) fn rows(
        &self,
        args: &LocalSearchArgs,
        narrow: Option<(&GridFilter, Option<&str>)>,
        after: i64,
        cache: Option<&CatalogIndex>,
        cancelled: &dyn Fn() -> bool,
        each: &mut dyn FnMut(Row) -> bool,
    ) -> Result<(), String> {
        let Some((scope, params)) = self.scope(args) else { return Ok(()) };
        let db_path = self.runtime.join(FILE);
        let conn = CatalogDb::reader(&db_path).map_err(|e| e.to_string())?;
        let inline_read = cache.is_some_and(|c| c.same_db(&db_path));
        let mut w = Where::default();
        w.and(scope, params);
        if inline_read {
            w.and(
                "NOT EXISTS (SELECT 1 FROM variants v WHERE v.photo_id = p.id AND v.copy_key = '' AND v.metadata_json IS NOT NULL)",
                [],
            );
        }
        if let Some((filter, name)) = narrow {
            compile(&mut w, filter, name);
        }
        let sql = format!("{SELECT} AND {} AND p.id > ? ORDER BY p.id LIMIT {BATCH}", w.clauses.join(" AND "));
        let mut statement = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let mut names = Names::default();
        let mut after = after;
        loop {
            if cancelled() {
                return Err("Search cancelled".into());
            }
            let params = w.params.iter().cloned().chain([Value::Integer(after)]);
            let stored = statement
                .query_map(params_from_iter(params), Stored::from)
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            let Some(last) = stored.last() else { return Ok(()) };
            after = last.id;
            let full = stored.len() == BATCH;
            let paths: Vec<String> = stored.iter().map(|s| self.path(s)).collect();
            let known = if inline_read {
                vec![false; paths.len()]
            } else {
                match cache {
                    Some(cache) => cache.read_originals(&paths)?,
                    None => vec![false; paths.len()],
                }
            };
            let mut keywords = keywords_of(&conn, &stored)?;
            for ((photo, path), known) in stored.into_iter().zip(paths).zip(known) {
                if known {
                    continue;
                }
                let words = keywords.remove(&photo.id).unwrap_or_default();
                let Some(row) = photo.row(path, words, &mut names) else { continue };
                if !each(row) {
                    return Ok(());
                }
            }
            if !full {
                return Ok(());
            }
        }
    }

    fn path(&self, photo: &Stored) -> String {
        let root = self.roots.iter().find(|r| r.id == photo.source).map_or("", |r| r.root.as_str());
        join_path(root, &photo.rel_path)
    }
}

// NOT INDEXED: walked by row id, so a batch starts where the last one ended. By an index of the source, SQLite
// would sort the whole source again for every batch.
const SELECT: &str = "SELECT p.id, p.source_id, p.rel_path, p.name, p.meta_state, p.make, p.model, p.lens, p.body_serial,
        p.rating, p.rejected, p.label, p.edited, p.width, p.height, p.focal, p.aperture, p.exposure, p.iso,
        p.exposure_bias, p.taken_at, p.gps_lat, p.gps_lon, p.mtime_ns, p.size, p.focal35
    FROM photos p NOT INDEXED WHERE p.status = 'present'";

// only conditions that a photo `passes` takes always meets: it stays the judge
fn compile(w: &mut Where, f: &GridFilter, name: Option<&str>) {
    // LIKE folds ASCII case alone
    if let Some(needle) = name.filter(|n| n.is_ascii() && !n.is_empty()) {
        let escaped = needle.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_");
        w.and("p.name LIKE ? ESCAPE '\\'", [Value::Text(format!("%{escaped}%"))]);
    }
    if f.min_rating > 0 {
        w.and("p.rating >= ?", [Value::Integer(f.min_rating.into())]);
    }
    if f.rejected == "only" {
        w.and("p.rejected = 1", []);
    }
    if f.edited == "edited" {
        w.and("p.edited = 1", []);
    }
    if f.labels != 0 && !f.unlabeled {
        w.and("(p.label & ?) != 0", [Value::Integer(f.labels.into())]);
    }
    // whole days: `passes` compares the minutes
    let day = |bound: &str| Some(sf::date_bound(bound)?.0.and_hms_opt(0, 0, 0)?.and_utc().timestamp());
    if let Some(from) = day(&f.taken_from) {
        w.and("p.taken_at >= ?", [Value::Integer(from)]);
    }
    if let Some(to) = day(&f.taken_to) {
        w.and("p.taken_at < ?", [Value::Integer(to + 86_400)]);
    }
}

struct Stored {
    id: i64,
    source: i64,
    rel_path: String,
    name: String,
    state: i64,
    make: Option<String>,
    model: Option<String>,
    lens: Option<String>,
    serial: Option<String>,
    rating: Option<i64>,
    rejected: Option<i64>,
    label: Option<i64>,
    edited: Option<i64>,
    width: Option<i64>,
    height: Option<i64>,
    focal: Option<f64>,
    focal35: Option<f64>,
    aperture: Option<f64>,
    exposure: Option<f64>,
    iso: Option<f64>,
    bias: Option<f64>,
    taken_at: Option<i64>,
    gps: Option<(f64, f64)>,
    mtime_ns: i64,
    size: i64,
}

/// The one spelling of cameras and lenses, looked up once for each written one.
#[derive(Default)]
struct Names {
    cameras: HashMap<(String, String), (String, String)>,
    lenses: HashMap<String, String>,
}

impl Stored {
    fn from(r: &rusqlite::Row) -> rusqlite::Result<Stored> {
        Ok(Stored {
            id: r.get(0)?,
            source: r.get(1)?,
            rel_path: r.get(2)?,
            name: r.get(3)?,
            state: r.get(4)?,
            make: r.get(5)?,
            model: r.get(6)?,
            lens: r.get(7)?,
            serial: r.get(8)?,
            rating: r.get(9)?,
            rejected: r.get(10)?,
            label: r.get(11)?,
            edited: r.get(12)?,
            width: r.get(13)?,
            height: r.get(14)?,
            focal: r.get(15)?,
            focal35: r.get(25)?,
            aperture: r.get(16)?,
            exposure: r.get(17)?,
            iso: r.get(18)?,
            bias: r.get(19)?,
            taken_at: r.get(20)?,
            gps: r.get::<_, Option<f64>>(21)?.zip(r.get::<_, Option<f64>>(22)?),
            mtime_ns: r.get(23)?,
            size: r.get(24)?,
        })
    }

    // the photo as every other source gives it; None for a file the grid would not list
    fn row(self, path: String, keywords: Vec<String>, names: &mut Names) -> Option<Row> {
        let file = Path::new(&path);
        if !crate::library_cmds::library_candidate(file) {
            return None;
        }
        // catalog_db.rs, `v2_metadata`: 3 and 5 are files the extractor cannot read
        let known = match self.state {
            1 | 4 => Known::All,
            3 | 5 => Known::Sidecar,
            _ => Known::Name,
        };
        let written = (self.make.unwrap_or_default(), self.model.unwrap_or_default());
        let (maker, model) = match names.cameras.get(&written) {
            Some(known) => known.clone(),
            None => {
                let spelled = camera_names::make_model(&written.0, &written.1);
                names.cameras.insert(written, spelled.clone());
                spelled
            }
        };
        let lens = self.lens.unwrap_or_default();
        let lens = match names.lenses.get(&lens) {
            Some(known) => known.clone(),
            None => {
                let spelled = camera_names::lens(&lens);
                names.lenses.insert(lens, spelled.clone());
                spelled
            }
        };
        let positive = |v: Option<f64>| v.filter(|v| v.is_finite() && *v > 0.0).unwrap_or(0.0);
        let pixels = |v: Option<i64>| v.and_then(|v| u32::try_from(v).ok()).unwrap_or(0);
        let rejected = self.rejected == Some(1);
        // the camera's clock, kept as if it were UTC
        let taken_at = self
            .taken_at
            .and_then(|t| chrono::DateTime::from_timestamp(t, 0))
            .map(|t| t.format("%Y-%m-%dT%H:%M:%S").to_string());
        // none recorded, or a receiver without a fix
        let gps = self.gps.filter(|(lat, lon)| lat.is_finite() && lon.is_finite() && (*lat != 0.0 || *lon != 0.0));
        let exif = ExifFields {
            maker,
            model,
            lens,
            body_serial: self.serial.unwrap_or_default(),
            shutter: positive(self.exposure),
            aperture: positive(self.aperture),
            iso: positive(self.iso),
            focal: positive(self.focal),
            focal35: positive(self.focal35),
            bias: self.bias.filter(|v| v.is_finite()).unwrap_or(0.0),
            mtime: Some(self.mtime_ns / 1_000_000_000),
            size: Some(self.size),
            width: pixels(self.width),
            height: pixels(self.height),
            exposure_program: String::new(),
            metering_mode: String::new(),
            sensor_width: 0,
            sensor_height: 0,
        };
        let version = VersionFields {
            version: 0,
            copy: false,
            rating: if rejected { 0 } else { self.rating.unwrap_or(0).clamp(0, 5) as u8 },
            rejected,
            labels: (self.label.unwrap_or(0) & 31) as u32,
            edited: Some(self.edited == Some(1)),
            taken_at,
            latitude: gps.map(|g| g.0),
            longitude: gps.map(|g| g.1),
            keywords,
            text: Default::default(),
        };
        let mut image = library_image(file, &self.name, &exif, version).ok()?;
        // not the Accelerator's photo, and the index reads no captions
        image.morfphoto_preview = None;
        image.metadata = None;
        Some(Row { id: self.id, known, image })
    }
}

fn keywords_of(conn: &Connection, photos: &[Stored]) -> Result<HashMap<i64, Vec<String>>, String> {
    let ids = serde_json::to_string(&photos.iter().map(|p| p.id).collect::<Vec<_>>()).map_err(|e| e.to_string())?;
    let mut statement = conn
        .prepare_cached(
            "SELECT DISTINCT photo_id, keyword FROM keywords
             WHERE photo_id IN (SELECT value FROM json_each(?1)) ORDER BY photo_id, keyword",
        )
        .map_err(|e| e.to_string())?;
    let mut rows = statement.query([ids]).map_err(|e| e.to_string())?;
    let mut out: HashMap<i64, Vec<String>> = HashMap::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let (id, word) = (row.get(0).map_err(|e| e.to_string())?, row.get(1).map_err(|e| e.to_string())?);
        out.entry(id).or_default().push(word);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local_search::{retrieve_with_provider, ProviderMetadata};
    use rusqlite::params;

    struct Library {
        dir: tempfile::TempDir,
        _db: CatalogDb,
        cache: CatalogIndex,
    }

    /// An index of /pics: photos by (name under it, state, rating, taken day of 2024-05).
    fn library(photos: &[(&str, i64, i64, i64)]) -> Library {
        let dir = tempfile::tempdir().unwrap();
        let db = CatalogDb::open(&dir.path().join(FILE)).unwrap();
        let photos: Vec<(String, i64, i64, i64)> = photos.iter().map(|p| (p.0.to_owned(), p.1, p.2, p.3)).collect();
        db.exec(move |c| {
            let e = |e: rusqlite::Error| e.to_string();
            c.execute_batch(
                "INSERT INTO sources(id,name,kind,volume_key,mount_path,rel_root,created_at)
                   VALUES(1,'Mine','local','pending:/pics','/pics','',1);
                 INSERT INTO dirs(id,source_id,rel_path) VALUES(1,1,'');",
            )
            .map_err(e)?;
            for (i, (rel, state, rating, day)) in photos.iter().enumerate() {
                let name = rel.rsplit('/').next().unwrap();
                let taken = chrono::NaiveDate::from_ymd_opt(2024, 5, *day as u32).unwrap().and_hms_opt(10, 30, 0).unwrap();
                let read = *state == 1;
                c.execute(
                    "INSERT INTO photos(id,source_id,dir_id,name,rel_path,ext,size,mtime_ns,discovered_at,seen_at,meta_state,
                                        make,model,rating,taken_at,iso)
                     VALUES(?1,1,1,?2,?3,'jpg',1,1,1,1,?4,?5,?6,?7,?8,?9)",
                    params![
                        i as i64 + 1, name, rel, state,
                        read.then_some("SONY"), read.then_some("ILCE-7M4"), read.then_some(*rating),
                        read.then(|| taken.and_utc().timestamp()), read.then_some(400)
                    ],
                )
                .map_err(e)?;
            }
            c.execute("INSERT INTO keywords(photo_id,keyword) VALUES(1,'places|lake')", []).map_err(e)?;
            Ok(())
        })
        .unwrap();
        let cache = CatalogIndex::open(&dir.path().join("search.sqlite")).unwrap();
        Library { dir, _db: db, cache }
    }

    fn search(l: &Library, args: &LocalSearchArgs) -> crate::local_search::LocalPage {
        let mut roots = Vec::new();
        let index = Source::open(l.dir.path(), None).unwrap();
        index.add_roots(&mut roots);
        let mut provider = ProviderMetadata::default();
        provider.index = Some(index);
        retrieve_with_provider(&l.cache, args, &roots, &[], None, &provider, || false).unwrap()
    }
    fn names(l: &Library, args: &LocalSearchArgs) -> Vec<String> {
        search(l, args).items.into_iter().map(|h| h.image.filename).collect()
    }
    fn find(filters: GridFilter) -> LocalSearchArgs {
        LocalSearchArgs { mode: "filename".into(), filters, ..Default::default() }
    }

    #[test]
    fn finds_by_name_and_by_what_the_index_read() {
        let l = library(&[("a.jpg", 1, 5, 1), ("trip/b.jpg", 1, 2, 2), ("trip/c.jpg", 0, 0, 3), ("notes.txt", 1, 5, 1)]);
        assert_eq!(names(&l, &find(GridFilter::default())), ["a.jpg", "b.jpg", "c.jpg"]);
        let named = LocalSearchArgs { text: "B.JP".into(), ..find(GridFilter::default()) };
        assert_eq!(names(&l, &named), ["b.jpg"]);
        assert_eq!(names(&l, &find(GridFilter { min_rating: 4, ..Default::default() })), ["a.jpg"]);
        assert_eq!(names(&l, &find(GridFilter { keywords: vec!["places".into()], ..Default::default() })), ["a.jpg"]);
        let dates = GridFilter { taken_from: "2024-05-02".into(), taken_to: "2024-05-02".into(), ..Default::default() };
        assert_eq!(names(&l, &find(dates)), ["b.jpg"]);
        let minutes = GridFilter { taken_from: "2024-05-01T10:31".into(), ..Default::default() };
        assert_eq!(names(&l, &find(minutes)), ["b.jpg"]);
    }

    #[test]
    fn a_photo_not_read_yet_matches_a_name_or_type_and_nothing_else() {
        let l = library(&[("a.jpg", 0, 0, 1), ("b.jpg", 2, 0, 1)]);
        let both = ["a.jpg", "b.jpg"];
        assert_eq!(names(&l, &find(GridFilter { kinds: vec!["JPG".into()], ..Default::default() })), both);
        assert_eq!(names(&l, &find(GridFilter { rejected: "hide".into(), edited: "all".into(), gps: "any".into(), ..Default::default() })), both);
        for f in [
            GridFilter { unrated: true, ..Default::default() },
            GridFilter { no_keywords: true, ..Default::default() },
            GridFilter { unlabeled: true, ..Default::default() },
            GridFilter { gps: "none".into(), ..Default::default() },
            GridFilter { edited: "unedited".into(), ..Default::default() },
        ] {
            assert!(names(&l, &find(f)).is_empty());
        }
    }

    #[test]
    fn a_file_that_cannot_be_parsed_is_not_said_to_lack_anything() {
        let l = library(&[("a.jpg", 3, 0, 1), ("b.jpg", 5, 0, 1)]);
        l._db.exec(|c| c.execute("UPDATE photos SET rating = 4 WHERE id = 2", []).map(|_| ()).map_err(|e| e.to_string())).unwrap();
        assert_eq!(names(&l, &find(GridFilter::default())), ["a.jpg", "b.jpg"]);
        // what its sidecar says is known
        assert_eq!(names(&l, &find(GridFilter { min_rating: 4, ..Default::default() })), ["b.jpg"]);
        for f in [
            GridFilter { unrated: true, ..Default::default() },
            GridFilter { no_keywords: true, ..Default::default() },
            GridFilter { unlabeled: true, ..Default::default() },
            GridFilter { gps: "none".into(), ..Default::default() },
            GridFilter { edited: "unedited".into(), ..Default::default() },
        ] {
            assert!(names(&l, &find(f)).is_empty());
        }
    }

    #[test]
    fn a_caption_the_index_cannot_know_is_not_called_missing() {
        let l = library(&[("a.jpg", 1, 5, 1)]);
        assert!(names(&l, &find(GridFilter { no_metadata_text: true, ..Default::default() })).is_empty());
    }

    #[test]
    fn a_folder_takes_its_own_photos() {
        let l = library(&[("a.jpg", 1, 5, 1), ("trip/b.jpg", 1, 2, 2), ("trip/day/c.jpg", 1, 2, 2), ("trip2/d.jpg", 1, 2, 2)]);
        let inside = |folder: &str, recursive| LocalSearchArgs {
            scope: "folder".into(),
            folder: Some(folder.into()),
            recursive,
            ..find(GridFilter::default())
        };
        assert_eq!(names(&l, &inside("/pics/trip", false)), ["b.jpg"]);
        assert_eq!(names(&l, &inside("/pics/trip", true)), ["b.jpg", "c.jpg"]);
        assert_eq!(names(&l, &inside("/pics", false)), ["a.jpg"]);
        assert!(names(&l, &inside("/elsewhere", true)).is_empty());
    }

    #[test]
    fn the_cache_wins_and_pages_go_on_without_repeats() {
        let photos: Vec<(String, i64, i64, i64)> = (0..30).map(|i| (format!("p{i:02}.jpg"), 1, 3, 1)).collect();
        let l = library(&photos.iter().map(|p| (p.0.as_str(), p.1, p.2, p.3)).collect::<Vec<_>>());
        // p05 was opened in Immage and lost its stars there
        let stored = serde_json::json!({
            "imgid": 0, "path": "/pics/p05.jpg", "filename": "p05.jpg", "rating": 0, "rejected": false, "labels": 0,
            "edited": false, "width": 1, "height": 1, "location": null, "keywords": [], "version": 0, "copy": false,
            "exif": { "maker": "", "model": "", "lens": "", "exposure": 0, "aperture": 0, "iso": 0, "focal_length": 0,
                      "exposure_bias": 0, "focus_distance": 0, "datetime": "" }
        });
        let variant = l.cache.upsert_variant("/pics/p05.jpg", "", "source", "", None, None, None).unwrap();
        l.cache.store_metadata(variant.id, &stored.to_string()).unwrap();
        let rated = find(GridFilter { min_rating: 3, ..Default::default() });
        let found = names(&l, &rated);
        assert_eq!((found.len(), found.contains(&"p05.jpg".to_owned())), (29, false));
        let mut args = LocalSearchArgs { size: 7, ..find(GridFilter::default()) };
        let mut all = Vec::new();
        loop {
            let page = search(&l, &args);
            all.extend(page.items.into_iter().map(|h| h.image.filename));
            let Some(next) = page.next else { break };
            args.next = Some(next);
        }
        assert_eq!((all.len(), all[0].as_str()), (30, "p05.jpg"));
        all.sort();
        all.dedup();
        assert_eq!(all.len(), 30);
    }

    #[test]
    fn the_lists_count_the_index_with_the_cache() {
        let l = library(&[("a.jpg", 1, 5, 1), ("b.jpg", 1, 2, 2), ("c.jpg", 0, 0, 3)]);
        let args = crate::find_facets::FindFacetsArgs::default();
        let reply = crate::find_facets::facets(Some(&l.cache), l.dir.path(), &Default::default(), &args, None, &|| false).unwrap();
        assert_eq!(reply.kinds, [("JPG".to_owned(), 3)]);
        assert_eq!(reply.iso, [("400".to_owned(), 2)]);
        assert_eq!(reply.months, [("2024-05".to_owned(), 2)]);
        assert_eq!(reply.keywords, [("places".to_owned(), 1), ("places|lake".to_owned(), 1)]);
        assert_eq!(reply.cameras.iter().map(|c| c.1).collect::<Vec<_>>(), [2]);
        // only the photos with the chosen person count
        let ann = crate::faces_store::PathSets { allow: Some(["/pics/a.jpg".to_owned()].into()), deny: Default::default() };
        let hers = crate::find_facets::facets(Some(&l.cache), l.dir.path(), &Default::default(), &args, Some(&ann), &|| false).unwrap();
        assert_eq!((hers.kinds, hers.cameras[0].1), (vec![("JPG".to_owned(), 1)], 1));
        // a camera from the list finds its photos
        let camera = reply.cameras[0].0.clone();
        assert_eq!(names(&l, &find(GridFilter { cameras: vec![camera], ..Default::default() })), ["a.jpg", "b.jpg"]);
    }

    #[test]
    fn without_an_index_there_is_no_source() {
        let dir = tempfile::tempdir().unwrap();
        assert!(Source::open(dir.path(), None).is_none());
        assert!(!dir.path().join(FILE).exists());
    }

    #[test]
    fn videos_without_capture_time_are_excluded_under_date_filters() {
        let l = library(&[("a.jpg", 1, 5, 2)]);
        l._db
            .exec(|c| {
                c.execute(
                    "INSERT INTO photos(id,source_id,dir_id,name,rel_path,ext,size,mtime_ns,discovered_at,seen_at,meta_state,
                                        make,model,rating,taken_at,iso)
                     VALUES(2,1,1,'clip.mp4','clip.mp4','mp4',100,1,1,1,1,NULL,NULL,0,NULL,NULL)",
                    [],
                )
                .map_err(|e| e.to_string())?;
                Ok(())
            })
            .unwrap();
        let all = names(&l, &find(GridFilter::default()));
        assert!(all.contains(&"clip.mp4".to_owned()), "unfiltered search includes undated video: {all:?}");
        let by_date = find(GridFilter { taken_from: "2024-05-01".into(), taken_to: "2024-05-03".into(), ..Default::default() });
        assert_eq!(names(&l, &by_date), ["a.jpg"], "date filter excludes video with NULL taken_at");
    }

    /// `cargo test --release bench_index_find -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn bench_index_find() {
        let photos: Vec<(String, i64, i64, i64)> = (0..300_000).map(|i| (format!("d{}/p{i}.jpg", i / 500), 1, i % 6, 1 + i % 28)).collect();
        let l = library(&photos.iter().map(|p| (p.0.as_str(), p.1, p.2, p.3)).collect::<Vec<_>>());
        let time = |what: &str, f: &dyn Fn() -> usize| {
            let t = std::time::Instant::now();
            let n = f();
            println!("{what}: {n} in {:?}", t.elapsed());
        };
        time("first page", &|| names(&l, &find(GridFilter::default())).len());
        time("no match, by name", &|| names(&l, &LocalSearchArgs { text: "nowhere".into(), ..find(GridFilter::default()) }).len());
        time("no match, by iso", &|| names(&l, &find(GridFilter { iso: vec!["123".into()], ..Default::default() })).len());
        time("every list", &|| {
            crate::find_facets::facets(Some(&l.cache), l.dir.path(), &Default::default(), &Default::default(), None, &|| false).unwrap().kinds.len()
        });
    }
}
