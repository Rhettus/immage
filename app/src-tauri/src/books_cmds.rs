// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The Books view's commands, over books.rs (the files) and books_layout.rs
//! (pages, edits, checks). Every command is async and does its file work on a
//! blocking thread: a book lock may be waited for, and a photo's folder may be
//! on a slow drive.

use crate::books::{Binding, Book, BookList, BookVersion, PhotoRef, Store, WriteError};
use crate::books_layout::{self, Check, Geometry, Op};
use crate::books_media::{self, MediaState};
use crate::AppState;
use serde::Serialize;
use specta::Type;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, State};

/// A book as the editor shows it: the plan, where everything goes, what to
/// know before printing, and which of its photos can't be found now.
#[derive(Serialize, Type)]
pub struct BookView {
    pub book: Book,
    pub geometry: Geometry,
    pub checks: Vec<Check>,
    /// indexes into `book.photos` with no copy in the book whose original can't be read
    pub missing: Vec<u32>,
    /// each photo's copy in the book (books_media.rs), by its index in `book.photos`
    pub media: Vec<books_media::Media>,
}

#[derive(Serialize, Type)]
pub struct BookApplied {
    pub view: BookView,
    /// the book had changed (an assistant) and the change was made on top of it
    pub rebased: bool,
    /// changes left out because what they were for is gone
    pub dropped: u32,
    /// what Immage fixed by itself after the change (books_smart.rs `normalise`), for one toast
    pub fixed: Vec<crate::books_smart::Fix>,
}

/// The ops on `current`, with what can be fixed without asking fixed: only what
/// the change itself brought in, so an earlier choice of the owner's stands.
fn apply_fixed(current: &Book, ops: &[Op], rebase: bool) -> Result<(Book, u32, Vec<crate::books_smart::Fix>), String> {
    let (mut next, dropped) = if rebase {
        let (b, d) = books_layout::rebase(current, ops);
        (b, d as u32)
    } else {
        (books_layout::apply_all(current, ops)?, 0)
    };
    let scope = crate::books_smart::Scope::between(current, &next, ops);
    let fixed = crate::books_smart::normalise(&mut next, Some(current), &scope);
    Ok((next, dropped, fixed))
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

/// Whether each photo can be read now: a folder that does not answer counts
/// its photos as offline without touching them.
pub(crate) fn presence(book: &Book) -> Vec<bool> {
    let mut folders: HashMap<PathBuf, bool> = HashMap::new();
    book.photos
        .iter()
        .map(|p| {
            let path = Path::new(&p.path);
            let parent = path.parent().map(Path::to_path_buf).unwrap_or_default();
            let up = *folders.entry(parent.clone()).or_insert_with(|| crate::volumes::answering(&parent));
            up && path.is_file()
        })
        .collect()
}

pub(crate) fn view_of(store: &Store, book: Book) -> BookView {
    let present = presence(&book);
    let media = match store.folder(&book.id) {
        Ok(folder) => books_media::states(&folder, &book, &present),
        Err(_) => Vec::new(),
    };
    // a photo the book has a copy of is never missing
    let readable: Vec<bool> = present.iter().enumerate().map(|(i, &p)| p || media.get(i).is_some_and(|m| m.state != MediaState::Missing)).collect();
    let missing = readable.iter().enumerate().filter(|(_, &p)| !p).map(|(i, _)| i as u32).collect();
    let checks = books_layout::checks(&book, &|p: &PhotoRef| {
        book.photos.iter().position(|q| q.path == p.path && q.version == p.version).map(|i| readable[i]).unwrap_or(false)
    });
    BookView { geometry: books_layout::geometry(&book), checks, missing, media, book }
}

/// Brings the book's copies of its photos up to date in the background.
fn save_photos(app: &AppHandle, state: &AppState, id: &str) {
    books_media::request(app, &state.runtime, &state.tagged, &state._frame_output, id);
}

fn store(state: &AppState) -> Store {
    Store::new(&state.runtime)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn books_list(state: State<'_, AppState>) -> Result<BookList, String> {
    let s = store(&state);
    blocking(move || Ok(s.list())).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn book_read(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<BookView, String> {
    let s = store(&state);
    let out = blocking(move || s.read(&id).map(|b| view_of(&s, b))).await?;
    save_photos(&app, &state, &out.book.id);
    Ok(out)
}

/// The book's revision now, for the editor's poll; null when it is gone.
#[tauri::command]
#[specta::specta]
pub(crate) async fn book_revision(state: State<'_, AppState>, id: String) -> Result<Option<u32>, String> {
    let s = store(&state);
    blocking(move || Ok(s.read(&id).ok().map(|b| b.revision))).await
}

/// A new book from `photos` in the order given, laid out with no assistant and
/// nothing left out (`book_create_smart` chooses).
#[tauri::command]
#[specta::specta]
pub(crate) async fn book_create(
    app: AppHandle,
    state: State<'_, AppState>,
    title: String,
    binding: Binding,
    size: Option<String>,
    photos: Vec<PhotoRef>,
) -> Result<BookView, String> {
    let s = store(&state);
    let out = blocking(move || {
        let mut draft = books_layout::first_draft(&title, binding, size.as_deref().unwrap_or(books_layout::DEFAULT_SIZE), &photos);
        crate::books_smart::normalise(&mut draft, None, &crate::books_smart::Scope::All);
        s.create(draft).map(|b| view_of(&s, b)).map_err(|e| e.to_string())
    })
    .await?;
    save_photos(&app, &state, &out.book.id);
    Ok(out)
}

/// The user's change, made on `base`. When an assistant changed the book
/// meanwhile, the change is made again on top of the current book: the user's
/// edit is never refused for that.
#[tauri::command]
#[specta::specta]
pub(crate) async fn book_apply(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    base: u32,
    ops: Vec<Op>,
    label: String,
) -> Result<BookApplied, String> {
    let s = store(&state);
    let out = blocking(move || {
        let current = s.read(&id)?;
        let rebased = current.revision != base;
        let (next, dropped, fixed) = apply_fixed(&current, &ops, rebased)?;
        match s.write(next, current.revision, &label, false) {
            Ok(b) => Ok(BookApplied { view: view_of(&s, b), rebased, dropped, fixed }),
            // changed again between the read and the write: one more try
            Err(WriteError::Stale { .. }) => {
                let current = s.read(&id)?;
                let (b, dropped, fixed) = apply_fixed(&current, &ops, true)?;
                let b = s.write(b, current.revision, &label, false).map_err(|e| e.to_string())?;
                Ok(BookApplied { view: view_of(&s, b), rebased: true, dropped, fixed })
            }
            Err(e) => Err(e.to_string()),
        }
    })
    .await?;
    save_photos(&app, &state, &out.view.book.id);
    Ok(out)
}

/// A whole book state (Undo and Redo), made on `base`; refused when the book
/// changed since, so the editor reads it again.
#[tauri::command]
#[specta::specta]
pub(crate) async fn book_put(app: AppHandle, state: State<'_, AppState>, book: Book, base: u32, label: String) -> Result<BookView, String> {
    // a book names its photos by absolute paths, as the library gives them
    if let Some(p) = book.photos.iter().find(|p| !plain_path(&p.path)) {
        return Err(format!("{} is not a photo's path", p.path));
    }
    let s = store(&state);
    let out = blocking(move || s.write(book, base, &label, false).map(|b| view_of(&s, b)).map_err(|e| e.to_string())).await?;
    save_photos(&app, &state, &out.book.id);
    Ok(out)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn book_duplicate(app: AppHandle, state: State<'_, AppState>, id: String, title: String) -> Result<BookView, String> {
    let s = store(&state);
    let out = blocking(move || s.duplicate(&id, &title).map(|b| view_of(&s, b)).map_err(|e| e.to_string())).await?;
    save_photos(&app, &state, &out.book.id);
    Ok(out)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn book_delete(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let s = store(&state);
    blocking(move || s.delete(&id).map_err(|e| e.to_string())).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn book_undelete(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let s = store(&state);
    blocking(move || s.undelete(&id).map_err(|e| e.to_string())).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn book_versions(state: State<'_, AppState>, id: String) -> Result<Vec<BookVersion>, String> {
    let s = store(&state);
    blocking(move || Ok(s.versions(&id))).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn book_restore(app: AppHandle, state: State<'_, AppState>, id: String, name: String, base: u32) -> Result<BookView, String> {
    let s = store(&state);
    let out = blocking(move || s.restore(&id, &name, base).map(|b| view_of(&s, b)).map_err(|e| e.to_string())).await?;
    save_photos(&app, &state, &out.book.id);
    Ok(out)
}

/// A copy of one of the book's photos (`media[i].key`), as JPEG: the screen
/// copy, or the print copy when `print` and there is one.
#[tauri::command]
#[specta::specta]
pub(crate) async fn book_photo(state: State<'_, AppState>, id: String, key: String, print: bool) -> Result<crate::bindings::Frame, String> {
    let s = store(&state);
    let bytes = blocking(move || {
        let folder = s.folder(&id).map_err(|e| e.to_string())?;
        books_media::read(&folder, &key, print).ok_or_else(|| "the book has no copy of that photo yet".to_string())
    })
    .await?;
    Ok(crate::bindings::Frame(tauri::ipc::Response::new(bytes)))
}

/// The sizes a book can have, for the size menu.
#[tauri::command]
#[specta::specta]
pub(crate) fn book_sizes() -> Vec<books_layout::BookSize> {
    books_layout::formats().sizes.clone()
}

/// The handle a book's photo goes by in the engine (as the grid's photos do;
/// the thumbnail command reads the file when it first needs it), so its
/// thumbnail can be drawn. Null when its drive does not answer or it is gone.
#[tauri::command]
#[specta::specta]
pub(crate) async fn book_photo_id(state: State<'_, AppState>, path: String, version: u32) -> Result<Option<i64>, String> {
    let engine = state.tagged.clone();
    blocking(move || {
        let p = Path::new(&path);
        if !plain_path(&path) || !crate::library_cmds::photo_candidate(p) || !p.parent().is_some_and(crate::volumes::answering) || !p.is_file() {
            return Ok(None);
        }
        Ok(Some(engine.cached_photo(&path, i64::from(version))))
    })
    .await
}

/// The book an assistant asked Immage to show (`open_in_immage`), if it asked
/// in the last two minutes; the app asks every few seconds.
#[tauri::command]
#[specta::specta]
pub(crate) async fn book_open_request(state: State<'_, AppState>) -> Result<Option<String>, String> {
    let runtime = state.runtime.clone();
    blocking(move || Ok(crate::books_mcp::take_open_request(&runtime, 120))).await
}

/// Preferences > General > AI assistant > Let assistants see your library: on only with a folder the user chose.
#[derive(Debug, Clone, serde::Serialize, specta::Type)]
pub(crate) struct AssistantLibrary {
    pub on: bool,
    /// the one folder (and its subfolders) assistants may see
    pub folder: Option<String>,
}

pub(crate) fn library_now(settings: &crate::settings::Settings) -> AssistantLibrary {
    let folder = settings.get(crate::books_mcp::LIBRARY_FOLDER).filter(|f| !f.is_empty());
    AssistantLibrary { on: settings.get(crate::books_mcp::LIBRARY_ACCESS).as_deref() == Some("on") && folder.is_some(), folder }
}

#[tauri::command]
#[specta::specta]
pub(crate) fn assistant_library(settings: State<'_, crate::settings::Settings>) -> AssistantLibrary {
    library_now(&settings)
}

/// Turning it on asks here, in Rust, never in the page: the user chooses the folder, then answers
/// a question that names it, and only Yes grants access. Off removes nothing else: books made by an
/// assistant stay. `native.` keys are Rust's alone, so no assistant can set them.
#[tauri::command]
#[specta::specta]
pub(crate) async fn assistant_library_set(app: tauri::AppHandle, settings: State<'_, crate::settings::Settings>, on: bool) -> Result<AssistantLibrary, String> {
    if !on {
        settings.set(crate::books_mcp::LIBRARY_ACCESS, "off")?;
        return Ok(library_now(&settings));
    }
    let start = settings.get(crate::books_mcp::LIBRARY_FOLDER).unwrap_or_default();
    let asked = tauri::async_runtime::spawn_blocking(move || {
        use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
        let mut pick = app.dialog().file().set_title("Choose the folder assistants may see");
        if std::path::Path::new(&start).is_dir() { pick = pick.set_directory(&start); }
        let folder = pick.blocking_pick_folder().and_then(|f| f.into_path().ok())?;
        let folder = folder.canonicalize().unwrap_or(folder);
        let yes = app.dialog()
            .message(format!("Let AI assistants connected to Immage see the photos in\n\n{}\n\nand its subfolders? They can look at these photos and make books from them. They cannot see any other folder, or change your photos.", folder.display()))
            .title("Let assistants see this folder?")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom("Allow".into(), "Don't Allow".into()))
            .blocking_show();
        yes.then_some(folder)
    })
    .await
    .map_err(|e| e.to_string())?;
    if let Some(folder) = asked {
        settings.set(crate::books_mcp::LIBRARY_FOLDER, &folder.to_string_lossy())?;
        settings.set(crate::books_mcp::LIBRARY_ACCESS, "on")?;
    }
    Ok(library_now(&settings))
}

/// An absolute path that does not climb with `..`: how the library names a photo.
fn plain_path(path: &str) -> bool {
    let p = Path::new(path);
    p.is_absolute() && !p.components().any(|c| matches!(c, std::path::Component::ParentDir))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::books::{Binding, PhotoRef};
    use crate::books_layout::{Op, PageRef};

    /// The Books harness's fixtures (app/harness/books-fixtures.json): one
    /// edited book in each binding, laid out by this code, so the harness
    /// shows what the app shows. `IMMAGE_WRITE_BOOK_FIXTURES=1 cargo test
    /// book_fixtures` writes them; plain runs check they are current.
    #[test]
    fn book_fixtures() {
        let photos: Vec<PhotoRef> = (1..=12)
            .map(|i| {
                let (w, h) = if i % 3 == 0 { (2000, 3000) } else { (3000, 2000) };
                PhotoRef { path: format!("/harness/photos/synth-{i:02}.jpg"), version: 0, asset: None, w, h, insight: None }
            })
            .collect();
        let mut out = serde_json::Map::new();
        for binding in [Binding::Hardcover, Binding::Layflat, Binding::Softcover, Binding::Zine] {
            let mut book = books_layout::first_draft("Autumn in the hills", binding, "any.8x10", &photos);
            book.id = "b-harness".into();
            book.revision = 3;
            book.created = "2026-12-20T10:00:00Z".into();
            book.updated = "2026-12-27T09:30:00Z".into();
            // fixed ids, so the file is the same on every run
            for (k, sp) in book.spreads.iter_mut().enumerate() {
                sp.id = format!("s-{k}");
            }
            let s = |k: usize| book.spreads[k].id.clone();
            let ops = vec![
                Op::SetSubtitle { subtitle: "October 2026".into() },
                Op::SetReason { spread: s(0), reason: "Open wide: the valley at first light sets the place.".into() },
                Op::SetAcross { spread: s(1), photo: Some(1) },
                Op::SetPage { page: PageRef::Side { spread: s(2), side: 0 }, layout: crate::books::Layout::Two, photos: vec![2, 4], text: None },
                Op::SetPage { page: PageRef::Side { spread: s(2), side: 1 }, layout: crate::books::Layout::Text, photos: vec![], text: Some("We walked until the light ran out.".into()) },
                Op::SetPage { page: PageRef::Side { spread: s(3), side: 0 }, layout: crate::books::Layout::Border, photos: vec![5], text: Some("The last warm afternoon".into()) },
                // the grids, the collage and a page placed by hand, one each
                Op::SetPage { page: PageRef::Side { spread: s(3), side: 1 }, layout: crate::books::Layout::Four, photos: vec![6, 7, 8, 9], text: None },
                Op::SetPage { page: PageRef::Side { spread: s(4), side: 0 }, layout: crate::books::Layout::Collage, photos: vec![3, 10, 0], text: None },
                Op::SetPage { page: PageRef::Side { spread: s(4), side: 1 }, layout: crate::books::Layout::Three, photos: vec![2, 6, 9], text: None },
                Op::SetFit { page: PageRef::Side { spread: s(4), side: 1 }, slot: 1, fit: Some(crate::books::Fit::Whole) },
                Op::SetAcross { spread: s(5), photo: None },
                Op::SetPage { page: PageRef::Side { spread: s(5), side: 0 }, layout: crate::books::Layout::Safe, photos: vec![7], text: None },
                Op::SetPage { page: PageRef::Side { spread: s(5), side: 1 }, layout: crate::books::Layout::Two, photos: vec![4, 5], text: None },
                Op::SetFrames { page: PageRef::Side { spread: s(5), side: 1 }, frames: vec![[30.0, 40.0, 120.0, 80.0], [80.0, 110.0, 90.0, 110.0]] },
                // a captioned page placed by hand keeps its caption
                Op::SetPage { page: PageRef::Side { spread: s(0), side: 1 }, layout: crate::books::Layout::Border, photos: vec![3], text: Some("Under the old oak".into()) },
                Op::SetFrames { page: PageRef::Side { spread: s(0), side: 1 }, frames: vec![[40.0, 30.0, 130.0, 90.0]] },
            ];
            let book = books_layout::apply_all(&book, &ops).unwrap();
            // the last photo stands for one whose drive is away
            let gone = book.photos.len() as u32 - 1;
            let present = |p: &PhotoRef| !p.path.ends_with("synth-12.jpg");
            let checks = books_layout::checks(&book, &present);
            // the harness has no copies: every photo is still being saved, but the one whose drive is away
            let media = (0..book.photos.len() as u32)
                .map(|i| books_media::Media { state: if i == gone { MediaState::Missing } else { MediaState::Saving }, key: String::new(), stamp: String::new() })
                .collect();
            let view = BookView { geometry: books_layout::geometry(&book), checks, missing: vec![gone], media, book };
            out.insert(binding.name().to_lowercase().replace(' ', ""), serde_json::to_value(&view).unwrap());
        }
        let text = serde_json::to_string_pretty(&serde_json::Value::Object(out)).unwrap() + "\n";
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../harness/books-fixtures.json");
        if std::env::var_os("IMMAGE_WRITE_BOOK_FIXTURES").is_some() {
            std::fs::write(&path, &text).unwrap();
        } else {
            assert_eq!(std::fs::read_to_string(&path).unwrap_or_default(), text, "run IMMAGE_WRITE_BOOK_FIXTURES=1 cargo test book_fixtures");
        }
    }
}
