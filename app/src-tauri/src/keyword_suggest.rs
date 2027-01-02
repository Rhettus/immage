// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Which built-in words fit a photo, for Keywording's suggestions. A lookup only:
//! the words' CLIP text vectors ship with the app (app/scripts/keywords), and the
//! photo's vector is one Smart search, Auto Cull or the Accelerator already
//! stored. Nothing here runs a model, renders, starts an analysis or downloads anything. The
//! ranking with the user's own keywords is keywordRanking.ts.

use std::path::Path;
use std::sync::{LazyLock, Mutex};

use tauri::{AppHandle, Manager};

use crate::clip_providers::ClipProvider;

/// The model the vectors were made with is in the first line.
const WORDS: &str = include_str!("../data/keyword_words.tsv");
/// 512 little-endian floats per word, in the words' order.
const VECTORS: &[u8] = include_bytes!("../data/keyword_vectors.f32");

/// A word is offered from this share of the softmax over the whole list.
const CUT_OFF: f32 = 0.05;
/// A general word ("bird") is offered from this share of all its words together.
const GENERAL_CUT_OFF: f32 = 0.15;
/// The share of its general word's total a specific word needs to be offered.
const WINS: f32 = 0.6;
/// The most photos one request answers.
const PHOTOS_MAX: usize = 200;
/// The most photos whose vector is asked of the Accelerator, one request each.
const ACCELERATOR_MAX: usize = 20;

#[derive(Clone, serde::Deserialize, specta::Type)]
pub struct KeywordPhoto {
    pub path: String,
    pub version: i64,
}

#[derive(Debug, serde::Serialize, specta::Type)]
pub struct KeywordScore {
    pub word: String,
    pub score: f32,
}

#[derive(Debug, Default, serde::Serialize, specta::Type)]
pub struct KeywordScores {
    /// A stored analysis of the photo as it is now was found.
    pub analyzed: bool,
    /// The fitting words, best first.
    pub words: Vec<KeywordScore>,
}

struct Vocabulary {
    /// The words offered, each once.
    labels: Vec<&'static str>,
    /// Each vector's label.
    label: Vec<usize>,
    /// The general word each vector also counts towards.
    general: Vec<Option<usize>>,
    /// The general word a label competes within ("heron" within "bird").
    within: Vec<Option<usize>>,
}

static VOCABULARY: LazyLock<Vocabulary> = LazyLock::new(|| {
    let rows: Vec<Vec<&str>> = WORDS.lines().filter(|l| !l.starts_with('#')).map(|l| l.split('\t').collect()).collect();
    let mut labels: Vec<&'static str> = Vec::new();
    for row in &rows {
        if !labels.contains(&row[1]) {
            labels.push(row[1]);
        }
    }
    let find = |name: &str| labels.iter().position(|l| *l == name);
    let label: Vec<usize> = rows.iter().filter_map(|r| find(r[1])).collect();
    let general: Vec<Option<usize>> = rows.iter().map(|r| find(r[2].trim_start_matches('+'))).collect();
    let mut within = vec![None; labels.len()];
    for ((row, &label), &general) in rows.iter().zip(&label).zip(&general) {
        if !row[2].starts_with('+') && general != Some(label) {
            within[label] = general;
        }
    }
    Vocabulary { labels, label, general, within }
});

static MATRIX: LazyLock<Vec<f32>> =
    LazyLock::new(|| VECTORS.as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)).collect());

/// Softmax over every vector of 100 * cosine (both sides are unit vectors),
/// added up per label. The words share one total, so a bird that could be any of
/// several species leaves little for each: a general word takes what all of its
/// words got, and one of those is offered only when it holds most of it.
fn score(photo: &[f32]) -> Vec<KeywordScore> {
    let v = &*VOCABULARY;
    let logits: Vec<f32> = MATRIX
        .as_chunks::<512>()
        .0
        .iter()
        .map(|word| 100.0 * word.iter().zip(photo).map(|(a, b)| a * b).sum::<f32>())
        .collect();
    let max = logits.iter().copied().fold(f32::MIN, f32::max);
    let shares: Vec<f32> = logits.iter().map(|l| (l - max).exp()).collect();
    let total: f32 = shares.iter().sum();
    let mut own = vec![0.0f32; v.labels.len()];
    let mut summed = vec![0.0f32; v.labels.len()];
    for ((share, &label), general) in shares.iter().zip(&v.label).zip(&v.general) {
        own[label] += share / total;
        if let Some(general) = *general {
            summed[general] += share / total;
        }
    }
    let mut words: Vec<KeywordScore> = (0..own.len())
        .filter(|&i| {
            summed[i] >= GENERAL_CUT_OFF
                || own[i] >= CUT_OFF && v.within[i].is_none_or(|general| own[i] >= WINS * summed[general])
        })
        .map(|i| KeywordScore { word: v.labels[i].into(), score: own[i].max(summed[i]) })
        .collect();
    words.sort_by(|a, b| b.score.total_cmp(&a.score));
    words
}

/// Smart search's stored vector of this copy, when it still describes the file.
#[cfg(test)]
fn cached_vector(cache: &crate::catalog_index::CatalogIndex, photo: &KeywordPhoto) -> Option<Vec<f32>> {
    let path = Path::new(&photo.path);
    let (original, edited) = crate::cache::listed_metadata_fingerprints(&Mutex::new(crate::cache::Listed::default()), path, photo.version)?;
    let copy_key = if photo.version == 0 { String::new() } else { format!("version:{}", photo.version) };
    cache.visible_embedding(&photo.path, &copy_key, &original, &edited).ok().flatten()
}

/// Auto Cull's stored vector of this copy, for the file as it is now.
fn cull_vector(store: &crate::cull_store::Store, photo: &KeywordPhoto) -> Option<Vec<f32>> {
    let (size, modified_ms) = crate::cull_apply::file_identity(Path::new(&photo.path))?;
    let target = crate::cull_store::CullTarget { path: photo.path.clone(), version: photo.version };
    store.embedding(&target, size, modified_ms).filter(|v| crate::local_search::validate_vector(v).is_ok())
}

/// Smart search's vector, else Auto Cull's, else `remote`'s. The first two are
/// local reads, so a photo the cull embedded costs the Accelerator no request.
#[cfg(test)]
fn stored_vector(
    cache: Option<&crate::catalog_index::CatalogIndex>,
    cull: Option<&crate::cull_store::Store>,
    photo: &KeywordPhoto,
    remote: impl FnOnce() -> Option<Vec<f32>>,
) -> Option<Vec<f32>> {
    cache
        .and_then(|cache| cached_vector(cache, photo))
        .or_else(|| cull.and_then(|store| cull_vector(store, photo)))
        .or_else(remote)
}

pub(crate) fn lookup(app: &AppHandle, photos: &[KeywordPhoto]) -> Vec<KeywordScores> {
    let state = app.state::<crate::AppState>();
    let providers = state.clip_providers.resolve(app, &state.runtime);
    let morf = crate::morf_photo::load(&state.runtime);
    // opened lazily only if a photo misses Smart search's cache
    let cull = std::cell::OnceCell::new();
    // asked once, and only if a photo is the Accelerator's
    let metrics = std::cell::OnceCell::new();
    let listed = Mutex::new(crate::cache::Listed::default());

    let answering: Vec<bool> = photos.iter().map(|p| crate::volumes::answering(Path::new(&p.path))).collect();
    let mut cached_vectors: Vec<Option<Vec<f32>>> = vec![None; photos.len()];
    if let Some(cache) = state.catalog_index.as_deref() {
        let mut req_idx = Vec::new();
        let mut req_owned: Vec<(String, String, String, String)> = Vec::new();
        for (i, photo) in photos.iter().enumerate() {
            if !answering[i] { continue; }
            let path = Path::new(&photo.path);
            if let Some((original, edited)) = crate::cache::listed_metadata_fingerprints(&listed, path, photo.version) {
                let copy_key = if photo.version == 0 { String::new() } else { format!("version:{}", photo.version) };
                req_idx.push(i);
                req_owned.push((photo.path.clone(), copy_key, original, edited));
            }
        }
        let req_refs: Vec<(&str, &str, &str, &str)> = req_owned
            .iter()
            .map(|(p, k, o, e)| (p.as_str(), k.as_str(), o.as_str(), e.as_str()))
            .collect();
        if let Ok(vecs) = cache.visible_embeddings_batch(&req_refs) {
            for (i, v) in req_idx.into_iter().zip(vecs) {
                cached_vectors[i] = v;
            }
        }
    }

    photos
        .iter()
        .enumerate()
        .map(|(i, photo)| {
            if !answering[i] {
                return KeywordScores::default();
            }
            let path = Path::new(&photo.path);
            let vector = cached_vectors[i].take().or_else(|| {
                let store = cull.get_or_init(|| crate::cull_store::Store::open(&state.runtime.join("cull")).ok()).as_ref();
                store.and_then(|s| cull_vector(s, photo))
            }).or_else(|| {
                // Immich gives no vector
                if providers.for_path(path) != ClipProvider::MorfPhoto || photos.len() > ACCELERATOR_MAX {
                    return None;
                }
                let metrics = metrics.get_or_init(|| morf.metrics().ok()).as_ref()?;
                morf.seed_embedding(path, metrics)
                    .ok()
                    .flatten()
                    .filter(|v| crate::local_search::validate_vector(v).is_ok())
            });
            match vector {
                Some(vector) => KeywordScores { analyzed: true, words: score(&vector) },
                None => KeywordScores::default(),
            }
        })
        .collect()
}

/// The fitting built-in words of each photo, in the order asked. More than
/// `PHOTOS_MAX` photos answer as none analyzed.
#[tauri::command]
#[specta::specta]
pub async fn keyword_scores(app: AppHandle, photos: Vec<KeywordPhoto>) -> Result<Vec<KeywordScores>, String> {
    if photos.len() > PHOTOS_MAX {
        return Ok(photos.iter().map(|_| KeywordScores::default()).collect());
    }
    tauri::async_runtime::spawn_blocking(move || lookup(&app, &photos)).await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(text: &'static str) -> Vec<Vec<&'static str>> {
        text.lines().filter(|l| !l.starts_with('#')).map(|l| l.split('\t').collect()).collect()
    }
    /// The unit sum of these words' vectors: a photo that fits them equally.
    fn photo_of(ids: &[&str]) -> Vec<f32> {
        let shipped = rows(WORDS);
        let mut sum = vec![0.0f32; 512];
        for id in ids {
            let at = shipped.iter().position(|r| r[0] == *id).unwrap();
            for (s, v) in sum.iter_mut().zip(&MATRIX[at * 512..]) {
                *s += v;
            }
        }
        let norm = sum.iter().map(|v| v * v).sum::<f32>().sqrt();
        sum.iter().map(|v| v / norm).collect()
    }
    fn offered(ids: &[&str]) -> Vec<String> {
        score(&photo_of(ids)).into_iter().map(|w| w.word).collect()
    }

    #[test]
    fn shipped_words_match_their_vectors_and_the_pinned_model() {
        assert_eq!(WORDS.lines().next(), Some(format!("# revision {}", crate::clip_models::REVISION).as_str()));
        let shipped = rows(WORDS);
        assert!(shipped.len() >= 500);
        assert_eq!(VECTORS.len(), shipped.len() * 512 * 4);
        for vector in MATRIX.as_chunks::<512>().0 {
            crate::local_search::validate_vector(vector).unwrap();
        }
        let unique: std::collections::HashSet<String> = VOCABULARY.labels.iter().map(|l| l.to_lowercase()).collect();
        assert_eq!(unique.len(), VOCABULARY.labels.len(), "labels that differ only by case");
        let ids: std::collections::HashSet<&str> = shipped.iter().map(|r| r[0]).collect();
        assert_eq!(ids.len(), shipped.len());
        // the generator's source and what it wrote are the same list
        let source: Vec<Vec<&str>> = rows(include_str!("../../scripts/keywords/words.tsv"))
            .into_iter()
            .map(|r| vec![r[0], r[1], r.get(3).copied().unwrap_or("")])
            .collect();
        assert_eq!(source, shipped);
        // every general word is a word of the list, counting towards itself
        for row in shipped.iter().filter(|r| !r[2].is_empty()) {
            let name = row[2].trim_start_matches('+');
            assert!(shipped.iter().any(|r| r[1] == name && r[2] == row[2]), "{name}");
        }
    }

    #[test]
    fn a_word_s_own_vector_ranks_it_first() {
        let words = score(&photo_of(&["forest"]));
        assert_eq!(words[0].word, "forest");
        assert!(words.iter().all(|w| w.score >= CUT_OFF));
    }

    #[test]
    fn a_bird_of_no_clear_species_is_a_bird() {
        let words = offered(&["swan", "goose", "duck", "gull"]);
        assert!(words.contains(&"bird".into()), "{words:?}");
        for species in ["swan", "goose", "duck", "gull"] {
            assert!(!words.contains(&species.into()), "{words:?}");
        }
        let words = offered(&["swan"]);
        assert!(words.contains(&"bird".into()) && words.contains(&"swan".into()), "{words:?}");
        // look-alikes share one word
        let words = offered(&["heron", "stork", "egret", "crane"]);
        assert!(words.contains(&"wading bird".into()) && words.contains(&"bird".into()), "{words:?}");
    }

    #[test]
    fn the_stored_vector_is_smart_search_s_then_the_cull_s_then_the_accelerator_s() {
        let unit = |axis: usize| {
            let mut v = vec![0.0f32; 512];
            v[axis] = 1.0;
            v
        };
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.jpg");
        std::fs::write(&file, b"one").unwrap();
        let photo = KeywordPhoto { path: file.to_string_lossy().into_owned(), version: 0 };
        let cache = crate::catalog_index::CatalogIndex::open(&dir.path().join("search.sqlite")).unwrap();
        let cull = crate::cull_store::Store::open(&dir.path().join("cull")).unwrap();
        let get = |remote: Option<Vec<f32>>| stored_vector(Some(&cache), Some(&cull), &photo, || remote);
        assert_eq!(get(None), None);
        assert_eq!(get(Some(unit(3))), Some(unit(3)), "the Accelerator's");

        let (size, modified_ms) = crate::cull_apply::file_identity(&file).unwrap();
        let target = crate::cull_store::CullTarget { path: photo.path.clone(), version: 0 };
        cull.embedding_put(&target, size, modified_ms, &unit(2)).unwrap();
        assert_eq!(stored_vector(Some(&cache), Some(&cull), &photo, || panic!("no request")), Some(unit(2)), "the cull's");

        let (original, edited) = crate::cache::listed_metadata_fingerprints(&Mutex::default(), &file, 0).unwrap();
        let variant = cache.upsert_variant(&photo.path, "", &original, &edited, None, None, None).unwrap();
        let bytes: Vec<u8> = unit(1).iter().flat_map(|v| v.to_le_bytes()).collect();
        assert!(cache
            .put_analysis(variant.id, "edited", &edited, crate::local_search::ANALYSIS_VERSION, crate::local_search::MODEL_VERSION, &bytes)
            .unwrap());
        assert_eq!(get(None), Some(unit(1)), "Smart search's");

        // the file changed: neither local vector describes it
        std::fs::write(&file, b"another picture").unwrap();
        assert_eq!(get(None), None, "stale");
        assert_eq!(get(Some(unit(3))), Some(unit(3)));
    }

    #[test]
    fn people_words_do_not_compete_with_each_other() {
        let words = offered(&["child", "portrait"]);
        assert!(words.contains(&"person".into()), "{words:?}");
        assert!(words.contains(&"child".into()) || words.contains(&"portrait".into()), "{words:?}");
    }
}
