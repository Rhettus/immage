// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Which built-in words fit a photo, for Keywording's suggestions. A lookup only:
//! the words' CLIP text vectors ship with the app (app/scripts/keywords), and the
//! photo's vector is one Smart search or the Accelerator already stored. Nothing
//! here runs a model, renders, starts an analysis or downloads anything. The
//! ranking with the user's own keywords is keywordSuggestions.ts.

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

static LABELS: LazyLock<Vec<&'static str>> = LazyLock::new(|| {
    WORDS.lines().filter(|l| !l.starts_with('#')).filter_map(|l| l.split('\t').nth(1)).collect()
});

static MATRIX: LazyLock<Vec<f32>> =
    LazyLock::new(|| VECTORS.as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)).collect());

/// Softmax over every word of 100 * cosine (both sides are unit vectors).
fn score(photo: &[f32]) -> Vec<KeywordScore> {
    let logits: Vec<f32> = MATRIX
        .as_chunks::<512>()
        .0
        .iter()
        .map(|word| 100.0 * word.iter().zip(photo).map(|(a, b)| a * b).sum::<f32>())
        .collect();
    let max = logits.iter().copied().fold(f32::MIN, f32::max);
    let shares: Vec<f32> = logits.iter().map(|l| (l - max).exp()).collect();
    let total: f32 = shares.iter().sum();
    let mut words: Vec<KeywordScore> = LABELS
        .iter()
        .zip(shares)
        .filter(|(_, share)| share / total >= CUT_OFF)
        .map(|(word, share)| KeywordScore { word: (*word).into(), score: share / total })
        .collect();
    words.sort_by(|a, b| b.score.total_cmp(&a.score));
    words
}

/// Smart search's stored vector of this copy, when it still describes the file.
fn cached_vector(cache: &crate::search_cache::SearchCache, photo: &KeywordPhoto) -> Option<Vec<f32>> {
    let path = Path::new(&photo.path);
    let (original, edited) = crate::cache::listed_metadata_fingerprints(&Mutex::new(crate::cache::Listed::default()), path, photo.version)?;
    let copy_key = if photo.version == 0 { String::new() } else { format!("version:{}", photo.version) };
    cache.visible_embedding(&photo.path, &copy_key, &original, &edited).ok().flatten()
}

fn lookup(app: &AppHandle, photos: &[KeywordPhoto]) -> Vec<KeywordScores> {
    let state = app.state::<crate::AppState>();
    let providers = state.clip_providers.resolve(app, &state.runtime);
    let morf = crate::morf_photo::load(&state.runtime);
    // asked once, and only if a photo is the Accelerator's
    let metrics = std::cell::OnceCell::new();
    photos
        .iter()
        .map(|photo| {
            let path = Path::new(&photo.path);
            if !crate::volumes::answering(path) {
                return KeywordScores::default();
            }
            // Immich gives no vector, so its photos take the local path
            let vector = if providers.for_path(path) == ClipProvider::MorfPhoto {
                (photos.len() <= ACCELERATOR_MAX)
                    .then(|| metrics.get_or_init(|| morf.metrics().ok()).as_ref())
                    .flatten()
                    .and_then(|m| morf.seed_embedding(path, m).ok().flatten())
                    .filter(|v| crate::local_search::validate_vector(v).is_ok())
            } else {
                state.search_cache.as_deref().and_then(|cache| cached_vector(cache, photo))
            };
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

    #[test]
    fn shipped_words_match_their_vectors_and_the_pinned_model() {
        assert_eq!(WORDS.lines().next(), Some(format!("# revision {}", crate::clip_models::REVISION).as_str()));
        assert_eq!(VECTORS.len(), LABELS.len() * 512 * 4);
        assert!(LABELS.len() >= 500);
        for vector in MATRIX.as_chunks::<512>().0 {
            crate::local_search::validate_vector(vector).unwrap();
        }
        let unique: std::collections::HashSet<String> = LABELS.iter().map(|l| l.to_lowercase()).collect();
        assert_eq!(unique.len(), LABELS.len());
        // the generator's source and what it wrote are the same list
        let source: Vec<(&str, &str)> = include_str!("../../scripts/keywords/words.tsv")
            .lines()
            .filter(|l| !l.starts_with('#'))
            .filter_map(|l| {
                let mut fields = l.split('\t');
                Some((fields.next()?, fields.next()?))
            })
            .collect();
        let shipped: Vec<(&str, &str)> = WORDS.lines().filter(|l| !l.starts_with('#')).filter_map(|l| l.split_once('\t')).collect();
        assert_eq!(source, shipped);
        let ids: std::collections::HashSet<&str> = shipped.iter().map(|(id, _)| *id).collect();
        assert_eq!(ids.len(), shipped.len());
    }

    #[test]
    fn a_word_s_own_vector_ranks_it_first() {
        let words = score(&MATRIX[..512]);
        assert_eq!(words[0].word, LABELS[0]);
        assert!(words.iter().all(|w| w.score >= CUT_OFF));
    }
}
