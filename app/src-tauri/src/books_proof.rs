// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The editor's Proof: a book's pages drawn by books_render.rs, the renderer
//! the printer files use, at the size the screen shows them (or at print
//! resolution for the loupe). Photos come from the thumbnail cache, else the
//! engine renders them with their edits, as the grid's thumbnails are, and
//! are kept there. Drawn pages are kept by what they show (the page's boxes
//! and words, and each photo's file and sidecar as they are now), so an edit
//! redraws only the pages it changed.

use crate::books::Store;
use crate::books_layout::{self, Geometry};
use crate::books_media;
use crate::books_render;
use crate::cache::{self, Caches, DiskCache};
use crate::engine::Tagged;
use crate::frame_output::FrameOutput;
use crate::{bindings, AppState};
use image::RgbImage;
use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, VecDeque};
use std::hash::{Hash, Hasher};
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};
use tauri::ipc::Response;
use tauri::State;

/// 300 pixels per inch: the most a page is drawn at.
const MAX_PX_PER_MM: f32 = 300.0 / 25.4;
const KEPT_BYTES: usize = 160 << 20;
/// Photos are asked for in steps of this, so pages share the cache's pictures.
const STEP: u32 = 120;

type Kept = Mutex<VecDeque<(u64, Arc<Vec<u8>>)>>;

fn kept() -> &'static Kept {
    static K: OnceLock<Kept> = OnceLock::new();
    K.get_or_init(|| Mutex::new(VecDeque::new()))
}

/// A photo as edited, `size` px on its long edge: the cache's, else the engine's (then kept).
fn photo_rgb(tagged: &Tagged, frames: &FrameOutput, thumbs: &DiskCache, path: &str, version: i64, size: u32, name: Option<&str>) -> Option<RgbImage> {
    if let Some(jpeg) = name.and_then(|n| thumbs.read(n)) {
        if let Ok(img) = image::load_from_memory(&jpeg) {
            return Some(img.to_rgb8());
        }
    }
    let (img, stale) = books_media::engine_render(tagged, frames, path, version, size, true)?;
    // kept as the grid's thumbnails are, unless the photo changed meanwhile
    if let Some(n) = name.filter(|_| !stale) {
        let rgba: Vec<u8> = img.pixels().flat_map(|p| [p[0], p[1], p[2], 255]).collect();
        if let Ok(jpeg) = cache::encode_jpeg(&rgba, img.width(), img.height()) {
            if thumbs.write(n, &jpeg).is_ok() {
                thumbs.set_known(Path::new(path), version, size, n);
            }
        }
    }
    Some(img)
}

/// The size to ask for: the next step up, so nearby sizes share a picture.
fn stepped(px: u32) -> u32 {
    (px.div_ceil(STEP) * STEP).clamp(2 * STEP, books_render::MAX_PHOTO_PX)
}

/// What a drawn page shows, as a number: its boxes and words, its size, and
/// each photo's file as it is now (the cache name changes when the photo or
/// its sidecar does).
fn key_of(geo: &Geometry, page: u32, px_per_mm: f32, bleed: bool, names: &[(u32, Option<String>)]) -> Option<u64> {
    let pg = geo.pages.iter().find(|p| p.number == page)?;
    let mut h = DefaultHasher::new();
    serde_json::to_string(&pg.items).ok()?.hash(&mut h);
    (geo.width_mm.to_bits(), geo.height_mm.to_bits(), geo.bleed_mm.to_bits(), px_per_mm.to_bits(), bleed).hash(&mut h);
    names.hash(&mut h);
    Some(h.finish())
}

/// Page `page` of a book as a JPEG, drawn at `px_per_mm` (up to 300 ppi), at
/// the trim or with the bleed. An error for a page the book does not have.
#[tauri::command]
#[specta::specta]
pub(crate) async fn book_page_picture(state: State<'_, AppState>, caches: State<'_, Caches>, id: String, page: u32,
                                      px_per_mm: f32, bleed: bool) -> Result<bindings::Frame, String> {
    let store = Store::new(&state.runtime);
    let tagged = state.tagged.clone();
    let frames = state._frame_output.clone();
    let (thumbs, listed) = (caches.thumbs.clone(), caches.listed.clone());
    let jpeg = tauri::async_runtime::spawn_blocking(move || -> Result<Arc<Vec<u8>>, String> {
        let book = store.read(&id)?;
        let geo = books_layout::geometry(&book);
        let px_per_mm = px_per_mm.clamp(0.5, MAX_PX_PER_MM);
        let need = books_render::needs(&geo, &[page], px_per_mm);
        let folder = store.folder(&id).map_err(|e| e.to_string())?;
        let present = crate::books_cmds::presence(&book);
        // where each photo comes from: the book's own copy, else the original
        // (by its cache name as it is now); none for one that cannot be read
        let mut names = Vec::new();
        let mut copies = HashMap::new();
        for (&p, &px) in &need {
            let up = present.get(p as usize).copied().unwrap_or(false);
            let name = book.photos.get(p as usize).and_then(|r| {
                if let Some((tag, file)) = books_media::pick(&folder, r, px, up) {
                    copies.insert(p, file);
                    return Some(tag);
                }
                up.then(|| cache::refresh_sizes(&listed, Path::new(&r.path), i64::from(r.version), [stepped(px)]).map(|[name]| name)).flatten()
            });
            names.push((p, name));
        }
        let key = key_of(&geo, page, px_per_mm, bleed, &names).ok_or_else(|| format!("the book has no page {page}"))?;
        if let Some((_, j)) = kept().lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(k, _)| *k == key) {
            return Ok(j.clone());
        }
        let mut pix: HashMap<u32, RgbImage> = HashMap::new();
        for (p, name) in &names {
            if let Some(img) = copies.get(p).and_then(|f| books_media::load(f)) {
                pix.insert(*p, img);
                continue;
            }
            let (Some(r), Some(name)) = (book.photos.get(*p as usize), name) else { continue };
            if let Some(img) = photo_rgb(&tagged, &frames, &thumbs, &r.path, i64::from(r.version), stepped(need[p]), Some(name)) {
                pix.insert(*p, img);
            }
        }
        let img = books_render::page(&geo, page, px_per_mm, bleed, &|p| pix.get(&p).cloned()).ok_or_else(|| format!("the book has no page {page}"))?;
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 92).encode_image(&img).map_err(|e| e.to_string())?;
        let jpeg = Arc::new(jpeg);
        let mut k = kept().lock().unwrap_or_else(|e| e.into_inner());
        k.push_back((key, jpeg.clone()));
        while k.iter().map(|(_, j)| j.len()).sum::<usize>() > KEPT_BYTES && k.len() > 1 {
            k.pop_front();
        }
        Ok(jpeg)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(bindings::Frame(Response::new(jpeg.to_vec())))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::books_layout::{Item, PageGeom, Rect};

    #[test]
    fn a_page_is_known_by_what_it_shows() {
        let item = Item::Photo { slot: 0, photo: 0, rect: Rect { x: 0.0, y: 0.0, w: 10.0, h: 10.0 },
                                 crop: Rect { x: 0.0, y: 0.0, w: 1.0, h: 1.0 }, keep: 1.0, across: false, border: 0.0 };
        let geo = Geometry { width_mm: 100.0, height_mm: 100.0, bleed_mm: 3.0, adapted: vec![],
                             pages: vec![PageGeom { number: 2, layout: None, chosen: None, items: vec![item] }] };
        let a = key_of(&geo, 2, 2.0, false, &[(0, Some("x".into()))]);
        assert!(a.is_some());
        assert_eq!(a, key_of(&geo, 2, 2.0, false, &[(0, Some("x".into()))]));
        // the photo edited, another size, the bleed: each a different picture
        assert_ne!(a, key_of(&geo, 2, 2.0, false, &[(0, Some("y".into()))]));
        assert_ne!(a, key_of(&geo, 2, 3.0, false, &[(0, Some("x".into()))]));
        assert_ne!(a, key_of(&geo, 2, 2.0, true, &[(0, Some("x".into()))]));
        assert_eq!(key_of(&geo, 3, 2.0, false, &[]), None);
        assert_eq!(stepped(1), 240);
        assert_eq!(stepped(241), 360);
    }
}
