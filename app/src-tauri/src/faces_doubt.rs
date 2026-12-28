// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Which found faces are probably no faces. The detector also reports faces on animals, statues and wheels: a
//! face it is unsure of, in a photo that Smart search's stored CLIP vector does not read as one of people, is
//! set aside from grouping (faces_service.rs). Nothing is deleted.

/// Only a face with a detector score below this can be doubtful.
pub const SCORE_BELOW: f32 = 0.80;
/// A photo with a person share below this is not read as one of people.
pub const SHARE_BELOW: f32 = 0.20;
/// An SFace embedding shorter than this before normalising may join a group but not start one.
pub const STRENGTH_MIN: f32 = 5.5;

/// The text vectors of `app/scripts/faces/person_prompts.py`, the `PEOPLE` prompts about people first.
static PROMPTS: &[u8] = include_bytes!("../data/face_prompts.f32");
const PEOPLE: usize = 8;
const DIMS: usize = 512;
/// CLIP's own scale from cosine to logit.
const SCALE: f32 = 100.0;

fn prompts() -> impl Iterator<Item = Vec<f32>> {
    PROMPTS.as_chunks::<{ DIMS * 4 }>().0.iter().map(|row| crate::faces_store::emb_from(row))
}

/// How much a photo's CLIP vector (unit length) reads as one of people, 0 to 1: the share of the people
/// prompts in the softmax over all prompts.
pub fn person_share(photo: &[f32]) -> f32 {
    let logits: Vec<f32> = prompts().map(|p| SCALE * crate::faces_detect::cosine(photo, &p)).collect();
    // shifted by the largest, so the exponentials do not overflow
    let top = logits.iter().copied().fold(f32::MIN, f32::max);
    let weights: Vec<f32> = logits.iter().map(|l| (l - top).exp()).collect();
    weights.iter().take(PEOPLE).sum::<f32>() / weights.iter().sum::<f32>()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn there_are_eighteen_unit_vectors() {
        assert_eq!(PROMPTS.len(), 18 * DIMS * 4);
        for p in prompts() {
            let length: f32 = p.iter().map(|x| x * x).sum::<f32>().sqrt();
            assert!((length - 1.0).abs() < 1e-4, "{length}");
        }
    }

    #[test]
    fn a_people_prompt_reads_as_people_and_the_food_one_does_not() {
        let all: Vec<Vec<f32>> = prompts().collect();
        assert!(person_share(&all[0]) > 0.9, "{}", person_share(&all[0]));
        assert!(person_share(&all[10]) < 0.1, "{}", person_share(&all[10]));
    }
}
