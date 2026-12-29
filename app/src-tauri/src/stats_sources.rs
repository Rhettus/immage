// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Where Statistics' photos come from: the Catalog's container (catalog_container.rs), then Immage's search
//! cache for the rest. A photo is read from one place only, so none is counted twice:
//!
//! 1. under the Immage Accelerator's folder: its local copy (the mirror), with what Immage changed itself and
//!    the server has not indexed yet laid over it. A copy that is not complete is left out, and its folder is
//!    not read from anywhere else: Statistics waits for the sync instead of counting part of it.
//! 2. under a Catalog source: catalog.sqlite's photo rows (the header reader filled them; no photo is opened).
//! 3. anywhere else: the search cache's row, as before.
//!
//! Each place makes `stats::Parsed` rows; `stats::Index::build` is the same for all of them. Only originals
//! count, never a virtual copy. Everything here reads local databases: no photo, folder or share is touched.

use crate::{
    catalog_container::KIND as ACCELERATOR,
    catalog_db::{CatalogDb, FILE as CATALOG_FILE},
    catalog_sources::{availability, join_path, list_sources, system_uuid_of, MountTable},
    immich_search::SearchArgs,
    mirror_overrides::Overrides,
    mirror_query,
    morf_photo::Config,
    catalog_index::CatalogIndex,
    search_filters::GridFilter,
    stats::{self, Parsed},
    typed_library::LibraryImage,
};
use std::path::{Path, PathBuf};

const PAGE: u32 = 2048;

/// What a load reads from.
pub struct Inputs<'a> {
    pub runtime: &'a Path,
    pub cache: Option<&'a CatalogIndex>,
    /// A copy of the mirror's overrides, taken before the load.
    pub overrides: Overrides,
}

/// The photos of every place, and the folders the Catalog adds to the library.
pub struct Loaded {
    pub parsed: Vec<Parsed>,
    /// Paths known but not read yet (no metadata), for coverage.
    pub pending: Vec<String>,
    /// The Catalog's folders: its sources and the Accelerator's folder. Statistics' library is the Folders list
    /// and these, so a folder added to the Catalog alone still counts.
    pub roots: Vec<String>,
}

/// One Catalog source's folder, as the stored state has it (`catalog_stats::root_of`).
pub(crate) struct CatalogRoot {
    pub(crate) id: i64,
    pub(crate) root: String,
}

fn catalog_path(runtime: &Path) -> PathBuf {
    runtime.join(CATALOG_FILE)
}

/// The Catalog's own sources (not the Accelerator's row, which holds no photos), or none when there is no
/// catalog.sqlite yet: Statistics never creates one.
fn catalog_roots(runtime: &Path) -> Vec<CatalogRoot> {
    let Ok(conn) = CatalogDb::reader(&catalog_path(runtime)) else { return Vec::new() };
    let Ok(sources) = list_sources(&conn) else { return Vec::new() };
    let table = MountTable::current();
    sources
        .iter()
        .filter(|s| s.kind != ACCELERATOR)
        .map(|s| CatalogRoot { id: s.id, root: crate::catalog_stats::root_of(s, &availability(&table, s, &system_uuid_of)) })
        .filter(|r| !r.root.is_empty())
        .collect()
}

/// The Catalog's folders whose photos are its own: one inside the Accelerator's folder (added before that was set
/// up) is left out, as the Catalog does not scan it either. Find reads the same ones (index_query.rs).
pub(crate) fn index_roots(runtime: &Path, accelerator: Option<&Path>) -> Vec<CatalogRoot> {
    catalog_roots(runtime)
        .into_iter()
        .filter(|r| accelerator.is_none_or(|a| crate::catalog_container::accelerator_overlap(Some(a), Path::new(&r.root)).is_none()))
        .collect()
}

/// A mirror photo as Statistics reads it: convert directly from `LibraryImage`
/// without a JSON serialize/deserialize round-trip.
fn parse_image(image: &LibraryImage) -> Option<Parsed> {
    let e = &image.exif;
    let taken = stats::parse_local(&e.datetime)
        .or_else(|| stats::parse_local(&e.capture_time_raw))
        .and_then(stats::valid_taken);
    let focal = pos(e.focal_length.as_f64());
    let crop = e.crop_factor.as_f64().unwrap_or(0.0);
    let focal = if focal > 0.0 && crop.is_finite() && (0.5..=12.0).contains(&crop) { focal * crop as f32 } else { focal };
    let gps = image
        .location
        .as_ref()
        .and_then(|l| Some((l.latitude.as_f64()?, l.longitude.as_f64()?)))
        .filter(|&(lat, lon)| lat.is_finite() && lon.is_finite() && lat.abs() <= 90.0 && lon.abs() <= 180.0 && (lat != 0.0 || lon != 0.0));
    Some(Parsed {
        path: image.path.clone(),
        maker: stats::norm_maker(&e.maker),
        model: e.model.trim().to_string(),
        lens: stats::norm_lens(&e.lens),
        serial: e.body_serial.trim().to_string(),
        rating: if image.rejected { 0 } else { image.rating.min(5) },
        rejected: image.rejected,
        labels: (image.labels & 31) as u8,
        edited: image.edited,
        width: image.width,
        height: image.height,
        focal,
        aperture: pos(e.aperture.as_f64()),
        shutter: pos(e.exposure.as_f64()),
        iso: pos(e.iso.as_f64()),
        taken,
        gps,
    })
}

/// A catalog row. `meta_state` 1 is read, 4 too (only its sidecar changed since); 2 (failed), 3 and 5 (nothing to
/// read) still count as photos, with no details; 0 is not read yet.
#[derive(Default)]
struct CatalogRow {
    path: String,
    meta_state: i64,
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
    iso: Option<i64>,
    taken_at: Option<i64>,
    gps: (Option<f64>, Option<f64>),
}

fn pos(v: Option<f64>) -> f32 {
    v.filter(|v| v.is_finite() && *v > 0.0).map_or(0.0, |v| v as f32)
}

fn parse_catalog(r: CatalogRow) -> Parsed {
    let rejected = r.rejected == Some(1);
    let gps = match r.gps {
        (Some(lat), Some(lon)) if lat.is_finite() && lon.is_finite() && lat.abs() <= 90.0 && lon.abs() <= 180.0 && (lat != 0.0 || lon != 0.0) => {
            Some((lat, lon))
        }
        _ => None,
    };
    // 35 mm equivalent when the file said so, else the real length (as the search cache does without a crop factor)
    let focal = if pos(r.focal35) > 0.0 { pos(r.focal35) } else { pos(r.focal) };
    Parsed {
        path: r.path,
        maker: stats::norm_maker(r.make.as_deref().unwrap_or("")),
        model: r.model.unwrap_or_default().trim().to_string(),
        lens: stats::norm_lens(r.lens.as_deref().unwrap_or("")),
        serial: r.serial.unwrap_or_default().trim().to_string(),
        rating: if rejected { 0 } else { r.rating.unwrap_or(0).clamp(0, 5) as u8 },
        rejected,
        labels: (r.label.unwrap_or(0) & 31) as u8,
        edited: r.edited == Some(1),
        width: r.width.unwrap_or(0).max(0) as u32,
        height: r.height.unwrap_or(0).max(0) as u32,
        focal,
        aperture: pos(r.aperture),
        shutter: pos(r.exposure),
        iso: pos(r.iso.map(|v| v as f64)),
        // the wall clock read as UTC, as Statistics files every photo
        taken: r.taken_at.and_then(stats::valid_taken),
        gps,
    }
}

fn read_catalog(runtime: &Path, roots: &[CatalogRoot], parsed: &mut Vec<Parsed>, pending: &mut Vec<String>) -> Result<(), String> {
    if roots.is_empty() {
        return Ok(());
    }
    let conn = CatalogDb::reader(&catalog_path(runtime)).map_err(|e| e.to_string())?;
    let e = |e: rusqlite::Error| e.to_string();
    let mut st = conn
        .prepare(
            "SELECT rel_path, meta_state, make, model, lens, body_serial, rating, rejected, label, edited, width, height,
                    focal, focal35, aperture, exposure, iso, taken_at, gps_lat, gps_lon
             FROM photos WHERE source_id=?1 AND status='present' ORDER BY id",
        )
        .map_err(e)?;
    for root in roots {
        let rows = st
            .query_map([root.id], |r| {
                Ok(CatalogRow {
                    path: join_path(&root.root, &r.get::<_, String>(0)?),
                    meta_state: r.get(1)?,
                    make: r.get(2)?,
                    model: r.get(3)?,
                    lens: r.get(4)?,
                    serial: r.get(5)?,
                    rating: r.get(6)?,
                    rejected: r.get(7)?,
                    label: r.get(8)?,
                    edited: r.get(9)?,
                    width: r.get(10)?,
                    height: r.get(11)?,
                    focal: r.get(12)?,
                    focal35: r.get(13)?,
                    aperture: r.get(14)?,
                    exposure: r.get(15)?,
                    iso: r.get(16)?,
                    taken_at: r.get(17)?,
                    gps: (r.get(18)?, r.get(19)?),
                })
            })
            .map_err(e)?;
        for row in rows {
            let row = row.map_err(e)?;
            if row.meta_state == 0 {
                pending.push(row.path);
            } else if matches!(row.meta_state, 1 | 4) {
                parsed.push(parse_catalog(row));
            } else {
                parsed.push(parse_catalog(CatalogRow { path: row.path, meta_state: row.meta_state, ..Default::default() }));
            }
        }
    }
    Ok(())
}

/// Every original in the mirror's copy of the Accelerator's folder, with the overrides laid over it. None when
/// the copy is not complete.
fn read_mirror(runtime: &Path, config: &Config, root: &Path, inputs: &Inputs, parsed: &mut Vec<Parsed>) -> Result<bool, String> {
    if !mirror_query::Source::ready(runtime, config) {
        return Ok(false);
    }
    let source = mirror_query::Source {
        runtime: runtime.to_owned(),
        config: config.clone(),
        scopes: vec![(root.to_owned(), true)],
        overrides: crate::library_cmds::with_video_mirror_overrides(runtime, config, inputs.overrides.clone()),
    };
    let (filter, remote) = (GridFilter::default(), SearchArgs::default());
    let mut after = None;
    loop {
        // Hidden folders are filtered uniformly in stats::resolve_scope so unhiding a folder
        // under the Accelerator does not leave its photos missing until the next rebuild.
        let page = source.page(&filter, &remote, &[], None, after.as_ref(), PAGE as usize, &|i| i.version == 0 && !i.copy, &|| false)?;
        let Some((last, _)) = page.last() else { break };
        after = Some(last.clone());
        let full = page.len() == PAGE as usize;
        parsed.extend(page.iter().filter_map(|(_, image)| parse_image(image)));
        if !full {
            break;
        }
    }
    Ok(true)
}

/// Whether the Catalog already gave a path.
pub type Taken<'a> = dyn Fn(&str) -> bool + Sync + 'a;
/// The cache's photos and its known-but-unread paths, outside what `Taken` holds.
pub type CacheRows<'a> = dyn Fn(&Taken) -> Result<(Vec<Parsed>, Vec<String>), String> + 'a;

/// Reads every place. `cache_rows` reads the search cache in pages (stats_cmds.rs parses them on its workers);
/// it is given the test that leaves out the paths the Catalog already gave.
pub fn load(inputs: &Inputs, cache_rows: &CacheRows) -> Result<Loaded, String> {
    let mut parsed = Vec::new();
    let mut pending = Vec::new();
    let mut roots = Vec::new();

    // 1. the Accelerator's folder, from its local copy
    let config = crate::morf_photo::load(inputs.runtime);
    let accelerator = config.configured_root();
    if let Some(root) = &accelerator {
        read_mirror(inputs.runtime, &config, root, inputs, &mut parsed)?;
        roots.push(root.to_string_lossy().into_owned());
    }

    // 2. the Catalog's sources
    let catalog = index_roots(inputs.runtime, accelerator.as_deref());
    read_catalog(inputs.runtime, &catalog, &mut parsed, &mut pending)?;
    roots.extend(catalog.iter().map(|r| r.root.clone()));

    // 3. the search cache, for every photo neither gave
    let acc_root = accelerator.as_ref().map(|a| a.to_string_lossy().into_owned());
    let taken = |path: &str| {
        acc_root.as_deref().is_some_and(|a| stats::under(path, a)) || catalog.iter().any(|r| stats::under(path, &r.root))
    };
    if inputs.cache.is_some() {
        let (more, waiting) = cache_rows(&taken)?;
        parsed.extend(more);
        pending.extend(waiting);
    }
    for r in &mut roots {
        let trimmed = r.trim_end_matches(['/', '\\']);
        if !trimmed.is_empty() && trimmed.len() != r.len() {
            *r = trimmed.to_string();
        }
    }
    roots.sort();
    roots.dedup();
    Ok(Loaded { parsed, pending, roots })
}

/// Changes when any place's photos may have changed: the cache's revision, the catalog's and the mirror's files,
/// and the overrides. Cheap: a few `stat`s of local database files.
pub fn revision(inputs: &Inputs) -> Result<String, String> {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    if let Some(cache) = inputs.cache {
        cache.revision()?.hash(&mut h);
    }
    for file in [CATALOG_FILE, crate::morf_mirror::FILE] {
        for suffix in ["", "-wal"] {
            let meta = std::fs::metadata(inputs.runtime.join(format!("{file}{suffix}"))).ok();
            meta.as_ref().map(|m| m.len()).hash(&mut h);
            meta.and_then(|m| m.modified().ok()).hash(&mut h);
        }
    }
    crate::morf_photo::load(inputs.runtime).configured_root().hash(&mut h);
    format!("{:?}", inputs.overrides).hash(&mut h);
    Ok(format!("{:x}", h.finish()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_catalog_row_reads_as_the_cache_reads_a_photo() {
        let p = parse_catalog(CatalogRow {
            path: "/p/a.arw".into(),
            meta_state: 1,
            make: Some("SONY".into()),
            model: Some(" ILCE-7M4 ".into()),
            lens: Some("FE 24-70mm F2.8 GM II".into()),
            rating: Some(4),
            rejected: Some(0),
            label: Some(1 | 4 | 64),
            edited: Some(1),
            width: Some(7008),
            height: Some(4672),
            focal: Some(35.0),
            focal35: None,
            aperture: Some(2.8),
            exposure: Some(0.004),
            iso: Some(400),
            taken_at: Some(1_700_000_000),
            gps: (Some(47.6), Some(-122.3)),
            ..Default::default()
        });
        assert_eq!((p.maker.as_str(), p.model.as_str()), (stats::norm_maker("SONY").as_str(), "ILCE-7M4"));
        assert_eq!((p.rating, p.rejected, p.labels, p.edited), (4, false, 5, true));
        assert_eq!((p.focal, p.aperture, p.shutter, p.iso), (35.0, 2.8, 0.004, 400.0));
        assert_eq!((p.taken, p.gps), (Some(1_700_000_000), Some((47.6, -122.3))));
    }

    #[test]
    fn a_reject_has_no_rating_and_the_35mm_length_wins() {
        let p = parse_catalog(CatalogRow { rating: Some(3), rejected: Some(1), focal: Some(23.0), focal35: Some(35.0), ..Default::default() });
        assert_eq!((p.rating, p.rejected, p.focal), (0, true, 35.0));
    }

    #[test]
    fn null_island_and_bad_numbers_are_no_values() {
        let p = parse_catalog(CatalogRow { gps: (Some(0.0), Some(0.0)), aperture: Some(f64::NAN), iso: Some(-1), ..Default::default() });
        assert_eq!((p.gps, p.aperture, p.iso), (None, 0.0, 0.0));
        let p = parse_catalog(CatalogRow { gps: (Some(95.0), Some(10.0)), ..Default::default() });
        assert_eq!(p.gps, None);
    }

    #[test]
    fn a_mirror_photo_parses_like_the_cache_row_it_matches() {
        let image: LibraryImage = serde_json::from_value(serde_json::json!({
            "imgid": 1, "path": "/nas/Photos/a.nef", "filename": "a.nef", "rating": 5, "rejected": false, "labels": 2,
            "edited": false, "width": 6000, "height": 4000, "location": { "latitude": 48.85, "longitude": 2.35 },
            "exif": { "maker": "NIKON CORPORATION", "model": "Z 8", "lens": "NIKKOR Z 50mm f/1.8 S", "exposure": 0.01,
                      "aperture": 1.8, "iso": 100.0, "focal_length": 50.0, "exposure_bias": 0, "focus_distance": 0,
                      "datetime": "2024:05:01 10:00:00" },
            "keywords": [], "version": 0, "copy": false
        }))
        .unwrap();
        let p = parse_image(&image).unwrap();
        assert_eq!((p.path.as_str(), p.rating, p.labels, p.width), ("/nas/Photos/a.nef", 5, 2, 6000));
        assert_eq!((p.focal, p.aperture, p.iso), (50.0, 1.8, 100.0));
        assert_eq!(p.gps, Some((48.85, 2.35)));
        assert!(p.taken.is_some());
    }

    fn catalog(dir: &Path) -> CatalogDb {
        let db = CatalogDb::open(&dir.join(CATALOG_FILE)).unwrap();
        db.exec(|c| {
            let e = |e: rusqlite::Error| e.to_string();
            c.execute(
                "INSERT INTO sources(id,name,kind,volume_key,mount_path,rel_root,created_at) VALUES(1,'Mine','local','pending:/pics','/pics','',1)",
                [],
            )
            .map_err(e)?;
            c.execute("INSERT INTO dirs(id,source_id,rel_path) VALUES(1,1,'')", []).map_err(e)?;
            for (i, (name, state, status)) in
                [("a.jpg", 1, "present"), ("b.jpg", 0, "present"), ("c.jpg", 2, "present"), ("gone.jpg", 1, "missing"), ("d.jpg", 4, "present")].iter().enumerate()
            {
                c.execute(
                    "INSERT INTO photos(id,source_id,dir_id,name,rel_path,ext,size,mtime_ns,status,discovered_at,seen_at,meta_state,make,rating)
                     VALUES(?1,1,1,?2,?2,'jpg',1,1,?3,1,1,?4,'Canon',3)",
                    rusqlite::params![i as i64 + 1, name, status, state],
                )
                .map_err(e)?;
            }
            Ok(())
        })
        .unwrap();
        db
    }

    #[test]
    fn the_catalog_gives_its_photos_and_the_cache_only_the_rest() {
        let dir = tempfile::tempdir().unwrap();
        let _db = catalog(dir.path());
        let inputs = Inputs { runtime: dir.path(), cache: None, overrides: Overrides::default() };
        let roots = catalog_roots(dir.path());
        assert_eq!(roots.iter().map(|r| r.root.as_str()).collect::<Vec<_>>(), vec!["/pics"]);
        let (mut parsed, mut pending) = (Vec::new(), Vec::new());
        read_catalog(dir.path(), &roots, &mut parsed, &mut pending).unwrap();
        // a.jpg is read, d.jpg too though its sidecar changed, c.jpg failed but is a photo, b.jpg waits; the missing
        // file does not count
        parsed.sort_by(|a, b| a.path.cmp(&b.path));
        assert_eq!(parsed.iter().map(|p| p.path.as_str()).collect::<Vec<_>>(), vec!["/pics/a.jpg", "/pics/c.jpg", "/pics/d.jpg"]);
        assert_eq!((parsed[0].rating, parsed[1].rating, parsed[1].maker.as_str(), parsed[2].rating), (3, 0, "", 3));
        assert_eq!(pending, vec!["/pics/b.jpg"]);
        // the cache is asked only for paths outside the Catalog
        let asked = std::cell::RefCell::new(Vec::new());
        let loaded = load(&inputs, &|taken| {
            for p in ["/pics/a.jpg", "/pics/sub/x.jpg", "/elsewhere/y.jpg", "/pics2/z.jpg"] {
                asked.borrow_mut().push((p, taken(p)));
            }
            Ok((vec![], vec![]))
        })
        .unwrap();
        assert!(asked.borrow().is_empty(), "no cache: nothing is asked");
        assert_eq!(loaded.roots, vec!["/pics".to_string()]);
        assert_eq!(loaded.parsed.len(), 3);
        let cache = CatalogIndex::open(&dir.path().join("c.sqlite")).unwrap();
        let inputs = Inputs { cache: Some(&cache), ..inputs };
        load(&inputs, &|taken| {
            for p in ["/pics/a.jpg", "/pics/sub/x.jpg", "/elsewhere/y.jpg", "/pics2/z.jpg"] {
                asked.borrow_mut().push((p, taken(p)));
            }
            Ok((vec![], vec![]))
        })
        .unwrap();
        assert_eq!(
            *asked.borrow(),
            vec![("/pics/a.jpg", true), ("/pics/sub/x.jpg", true), ("/elsewhere/y.jpg", false), ("/pics2/z.jpg", false)]
        );
    }

    #[test]
    fn without_a_catalog_file_nothing_is_created() {
        let dir = tempfile::tempdir().unwrap();
        assert!(catalog_roots(dir.path()).is_empty());
        assert!(!dir.path().join(CATALOG_FILE).exists());
    }
}
