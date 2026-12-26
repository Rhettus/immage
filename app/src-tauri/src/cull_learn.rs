// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Auto Cull's learning from the user's reviews. Pure: no files, no locks (`cull_learn_log.rs` keeps the examples).
//!
//! Each reviewed set records its frame measurements, the best frame according to the built-in
//! planner and the best frame the user confirmed. The user can confirm either the original
//! suggestion or their own choice.
//!
//! The model is a conditional logit within a set: a frame's utility is the planner's own merit (a fixed offset) plus
//! a weighted sum of its measurements, and the best frame is the one with the highest utility. With every weight
//! zero it ranks exactly as the planner does. The weights are fitted by ridge-regularized Newton steps, so a few
//! examples can only move them a little. The fitted model is used only when it passes a gate: on held-out sets
//! (5-fold) it must pick the user's frame clearly more often than the planner does. Otherwise nothing changes.

use crate::cull_measure::FrameReading;
use serde::{Deserialize, Serialize};

/// The version of the numbers below. An example logged under another version is not used (the log keeps it).
pub const LEARN_VERSION: &str = "learn-v2";

/// What one frame contributes: the log of each crispness measure (they span decades), the subject's, whether
/// there is one, tone and the subject's share of the frame.
pub const WIDTH: usize = 7;

/// How strongly the planner's merit counts in a frame's utility. It is a ranking number in 0..1; this turns its spread
/// (a few tenths between frames of a set) into a few logit units, so the weights have something to correct.
pub const MERIT_SCALE: f64 = 6.0;

/// Fewest reviewed sets of two or more frames before a model is fitted at all.
pub const MIN_SETS: usize = 40;

/// The most examples kept; the oldest go first.
pub const MAX_SETS: usize = 5000;

/// Ridge strength on the weights (their inputs are standardized).
const RIDGE: f64 = 3.0;

const FOLDS: usize = 5;

/// What the model must gain, on sets it did not train on, to be used: this share of the sets, and at least two sets.
const GATE_SHARE: f64 = 0.03;
const GATE_MIN_SETS: usize = 2;

/// The numbers of one frame the model reads.
pub fn features(r: &FrameReading) -> [f32; WIDTH] {
    let log = |v: f64| if v.is_finite() { v.max(0.0).ln_1p() as f32 } else { 0.0 };
    let subject = r.subject_crispness.filter(|v| v.is_finite());
    [
        log(r.crispness),
        log(r.crispness_centre),
        log(r.peak_crispness),
        subject.map_or(0.0, log),
        if subject.is_some() { 1.0 } else { 0.0 },
        if r.tone.is_finite() { r.tone.clamp(0.0, 1.0) as f32 } else { 0.0 },
        r.subject_share.filter(|v| v.is_finite()).map_or(0.0, |v| v.clamp(0.0, 1.0) as f32),
    ]
}

/// One reviewed set.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Example {
    /// the set's frame identities, hashed to deduplicate repeat reviews
    pub key: String,
    /// the originating cull session, for diagnostic context
    pub session: i64,
    /// seconds since the epoch
    pub at: i64,
    /// `LEARN_VERSION` and the planner's feature set when it was logged
    pub version: String,
    /// the planner's merit of each frame
    pub merit: Vec<f64>,
    /// `features` of each frame, in the planner's tie-breaking order
    pub x: Vec<[f32; WIDTH]>,
    /// the frame the built-in planner would choose as best, and the one the user left as best
    pub planned: usize,
    pub chosen: usize,
}

impl Example {
    pub(crate) fn usable(&self) -> bool {
        let n = self.merit.len();
        n >= 2
            && self.x.len() == n
            && self.chosen < n
            && self.merit.iter().all(|m| (0.0..=1.0).contains(m))
            && self.x.iter().flatten().all(|v| v.is_finite())
            && self.planned == pick(self, |i| self.merit[i])
    }
}

/// A fitted model, and how it did on sets it did not train on.
#[derive(Debug, Clone, PartialEq)]
pub struct Model {
    theta: [f64; WIDTH],
    scale: [f64; WIDTH],
    /// the sets it was fitted on
    pub sets: usize,
    /// of the held-out sets: how many the planner's pick matched the user's, and how many the model's did
    pub planner_right: usize,
    pub model_right: usize,
}

/// The state of the learning, for the page.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Standing {
    /// reviewed sets the learner could use
    pub sets: u32,
    /// of those, sets where the user left another frame as best
    pub changed: u32,
    /// a model passed the gate and ranks the next cull
    pub active: bool,
    /// held-out sets, and how many each of the planner and the model got right (0 until a model was tried)
    pub held_out: u32,
    pub planner_right: u32,
    pub model_right: u32,
}

impl Model {
    /// The utility of a frame, up to a constant shared by its set: higher is better.
    fn utility(&self, merit: f64, x: &[f32; WIDTH]) -> f64 {
        MERIT_SCALE * merit + (0..WIDTH).map(|k| self.theta[k] * f64::from(x[k]) / self.scale[k]).sum::<f64>()
    }

    /// A ranking number in 0..1 derived from the utility. With zero weights, this preserves the
    /// order of technical merit and maps mid-merit to 0.5.
    pub fn rank(&self, merit: f64, x: &[f32; WIDTH]) -> f64 {
        1.0 / (1.0 + (-(self.utility(merit, x) - MERIT_SCALE * 0.5)).exp())
    }
}

fn solve(mut a: [[f64; WIDTH]; WIDTH], mut b: [f64; WIDTH]) -> Option<[f64; WIDTH]> {
    for col in 0..WIDTH {
        let pivot = (col..WIDTH).max_by(|&i, &j| a[i][col].abs().partial_cmp(&a[j][col].abs()).unwrap_or(std::cmp::Ordering::Equal))?;
        if a[pivot][col].abs() < 1e-12 {
            return None;
        }
        a.swap(col, pivot);
        b.swap(col, pivot);
        let (top, below) = a.split_at_mut(col + 1);
        let pivot_row = top[col];
        for (offset, row) in below.iter_mut().enumerate() {
            let f = row[col] / pivot_row[col];
            for (cell, p) in row.iter_mut().zip(pivot_row.iter()).skip(col) {
                *cell -= f * p;
            }
            b[col + 1 + offset] -= f * b[col];
        }
    }
    let mut out = [0.0; WIDTH];
    for row in (0..WIDTH).rev() {
        let tail: f64 = (row + 1..WIDTH).map(|k| a[row][k] * out[k]).sum();
        out[row] = (b[row] - tail) / a[row][row];
    }
    Some(out)
}

/// The scale (standard deviation) of each measurement over every frame; 1 for one that never varies.
fn scales(examples: &[&Example]) -> [f64; WIDTH] {
    let mut sum = [0.0; WIDTH];
    let mut sq = [0.0; WIDTH];
    let mut n = 0.0;
    for e in examples {
        for x in &e.x {
            for k in 0..WIDTH {
                sum[k] += f64::from(x[k]);
                sq[k] += f64::from(x[k]) * f64::from(x[k]);
            }
            n += 1.0;
        }
    }
    let mut out = [1.0; WIDTH];
    if n > 1.0 {
        for k in 0..WIDTH {
            let mean = sum[k] / n;
            let sd = (sq[k] / n - mean * mean).max(0.0).sqrt();
            if sd > 1e-6 {
                out[k] = sd;
            }
        }
    }
    out
}

/// The loss (negative log likelihood plus the ridge term), its gradient and Hessian at `theta`.
fn objective(examples: &[&Example], scale: &[f64; WIDTH], theta: &[f64; WIDTH]) -> (f64, [f64; WIDTH], [[f64; WIDTH]; WIDTH]) {
    let mut loss = 0.5 * RIDGE * theta.iter().map(|t| t * t).sum::<f64>();
    let mut grad = [0.0; WIDTH];
    let mut hess = [[0.0; WIDTH]; WIDTH];
    for k in 0..WIDTH {
        grad[k] = RIDGE * theta[k];
        hess[k][k] = RIDGE;
    }
    for e in examples {
        let z: Vec<[f64; WIDTH]> = e.x.iter().map(|x| std::array::from_fn(|k| f64::from(x[k]) / scale[k])).collect();
        let u: Vec<f64> = (0..z.len()).map(|i| MERIT_SCALE * e.merit[i] + (0..WIDTH).map(|k| theta[k] * z[i][k]).sum::<f64>()).collect();
        let top = u.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        let w: Vec<f64> = u.iter().map(|v| (v - top).exp()).collect();
        let total: f64 = w.iter().sum();
        let p: Vec<f64> = w.iter().map(|v| v / total).collect();
        loss -= p[e.chosen].max(1e-300).ln();
        let mut mean = [0.0; WIDTH];
        for (i, zi) in z.iter().enumerate() {
            for k in 0..WIDTH {
                mean[k] += p[i] * zi[k];
            }
        }
        for k in 0..WIDTH {
            grad[k] += mean[k] - z[e.chosen][k];
        }
        for (i, zi) in z.iter().enumerate() {
            for a in 0..WIDTH {
                for b in 0..WIDTH {
                    hess[a][b] += p[i] * (zi[a] - mean[a]) * (zi[b] - mean[b]);
                }
            }
        }
    }
    (loss, grad, hess)
}

/// The ridge-regularized maximum-likelihood weights, by damped Newton steps (a step is halved until it lowers the loss).
fn fit_weights(examples: &[&Example], scale: &[f64; WIDTH]) -> [f64; WIDTH] {
    let mut theta = [0.0; WIDTH];
    for _ in 0..50 {
        let (loss, grad, hess) = objective(examples, scale, &theta);
        if grad.iter().map(|g| g * g).sum::<f64>().sqrt() < 1e-7 {
            break;
        }
        let Some(step) = solve(hess, grad) else { break };
        let mut t = 1.0;
        let mut moved = false;
        for _ in 0..30 {
            let next: [f64; WIDTH] = std::array::from_fn(|k| theta[k] - t * step[k]);
            if objective(examples, scale, &next).0 < loss {
                theta = next;
                moved = true;
                break;
            }
            t *= 0.5;
        }
        if !moved {
            break;
        }
    }
    theta
}

fn pick(e: &Example, score: impl Fn(usize) -> f64) -> usize {
    (0..e.merit.len()).fold(0, |best, i| if score(i) > score(best) { i } else { best })
}

/// The held-out result of 5-fold cross-validation: sets tried, and how many the planner's pick and the model's matched.
fn held_out(examples: &[&Example]) -> (usize, usize, usize) {
    let (mut tried, mut planner, mut model) = (0, 0, 0);
    for fold in 0..FOLDS {
        let train: Vec<&Example> = examples.iter().copied().enumerate().filter(|(i, _)| i % FOLDS != fold).map(|(_, e)| e).collect();
        let scale = scales(&train);
        let theta = fit_weights(&train, &scale);
        let m = Model { theta, scale, sets: train.len(), planner_right: 0, model_right: 0 };
        for (_, e) in examples.iter().copied().enumerate().filter(|(i, _)| i % FOLDS == fold) {
            tried += 1;
            planner += usize::from(e.planned == e.chosen);
            model += usize::from(pick(e, |i| m.rank(e.merit[i], &e.x[i])) == e.chosen);
        }
    }
    (tried, planner, model)
}

/// What `fit` found: the standing of the learning and the model when it passed the gate.
pub fn fit(examples: &[Example]) -> (Standing, Option<Model>) {
    let usable: Vec<&Example> = examples.iter().filter(|e| e.version == version() && e.usable()).collect();
    let mut standing = Standing { sets: usable.len() as u32, changed: usable.iter().filter(|e| e.planned != e.chosen).count() as u32, ..Standing::default() };
    if usable.len() < MIN_SETS {
        return (standing, None);
    }
    let (tried, planner, model) = held_out(&usable);
    standing.held_out = tried as u32;
    standing.planner_right = planner as u32;
    standing.model_right = model as u32;
    let needed = ((tried as f64 * GATE_SHARE).ceil() as usize).max(GATE_MIN_SETS);
    if model < planner + needed {
        return (standing, None);
    }
    let scale = scales(&usable);
    let theta = fit_weights(&usable, &scale);
    standing.active = true;
    (standing, Some(Model { theta, scale, sets: usable.len(), planner_right: planner, model_right: model }))
}

/// The version string a logged example carries.
pub fn version() -> String {
    format!("{LEARN_VERSION}/{}", crate::cull_plan::FEATURE_SET_VERSION)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Rng(u64);
    impl Rng {
        fn next(&mut self) -> f64 {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            ((self.0 >> 33) as f64) / ((1u64 << 31) as f64)
        }
    }

    /// A set of `n` frames with random measurements; the planner's merit is the whole-frame crispness only.
    fn set(rng: &mut Rng, n: usize, taste: impl Fn(&[f32; WIDTH]) -> f64) -> Example {
        let x: Vec<[f32; WIDTH]> = (0..n)
            .map(|_| {
                let mut x = [0.0f32; WIDTH];
                x[0] = (rng.next() * 3.0 + 3.0) as f32;
                x[1] = (rng.next() * 3.0 + 3.0) as f32;
                x[2] = (rng.next() * 3.0 + 3.0) as f32;
                x[5] = (0.6 + 0.4 * rng.next()) as f32;
                x
            })
            .collect();
        let merit: Vec<f64> = x.iter().map(|v| f64::from(v[0]) / 6.0 * 0.5).collect();
        let planned = (0..n).fold(0, |b, i| if merit[i] > merit[b] { i } else { b });
        let chosen = (0..n).fold(0, |b, i| if taste(&x[i]) > taste(&x[b]) { i } else { b });
        Example { key: format!("{}", rng.next()), session: 1, at: 0, version: version(), merit, x, planned, chosen }
    }

    fn sets(count: usize, taste: impl Fn(&[f32; WIDTH]) -> f64 + Copy) -> Vec<Example> {
        let mut rng = Rng(7);
        (0..count).map(|_| set(&mut rng, 4, taste)).collect()
    }

    #[test]
    fn with_no_weights_the_ranking_is_the_planners() {
        let m = Model { theta: [0.0; WIDTH], scale: [1.0; WIDTH], sets: 0, planner_right: 0, model_right: 0 };
        let x = [0.0; WIDTH];
        let ranks: Vec<f64> = [0.1, 0.3, 0.5, 0.9].iter().map(|&v| m.rank(v, &x)).collect();
        assert!(ranks.windows(2).all(|w| w[0] < w[1]), "{ranks:?}");
        assert!((m.rank(0.5, &x) - 0.5).abs() < 1e-12);
        assert!(ranks.iter().all(|r| (0.0..=1.0).contains(r)));
    }

    #[test]
    fn a_taste_for_the_middle_of_the_frame_is_learned_and_passes_the_gate() {
        let examples = sets(120, |x| f64::from(x[1]));
        let (standing, model) = fit(&examples);
        let model = model.expect("a clear taste, with enough sets, passes the gate");
        assert!(standing.active && standing.changed > 30, "{standing:?}");
        assert!(standing.model_right > standing.planner_right + 20, "{standing:?}");
        // the learned model picks the user's frame on fresh sets far more often than the planner
        let fresh = sets(200, |x| f64::from(x[1]));
        let right = |f: &dyn Fn(&Example) -> usize| fresh.iter().filter(|e| f(e) == e.chosen).count();
        let learned = right(&|e| pick(e, |i| model.rank(e.merit[i], &e.x[i])));
        let planner = right(&|e| e.planned);
        assert!(learned > planner + 40, "learned {learned}, planner {planner}");
    }

    #[test]
    fn a_user_who_agrees_with_the_planner_changes_nothing() {
        // the user's frame is always the planner's: confirmations only
        let examples: Vec<Example> = sets(120, |x| f64::from(x[0])).into_iter().map(|mut e| { e.chosen = e.planned; e }).collect();
        let (standing, model) = fit(&examples);
        assert!(model.is_none() && !standing.active, "{standing:?}");
        assert_eq!(standing.changed, 0);
        assert!(standing.held_out > 0);
    }

    #[test]
    fn noise_is_not_learned() {
        // a user whose picks bear no relation to the measurements: the gate stays shut
        let mut rng = Rng(99);
        let mut examples: Vec<Example> = sets(150, |x| f64::from(x[0]));
        for e in &mut examples {
            e.chosen = (rng.next() * e.merit.len() as f64) as usize % e.merit.len();
        }
        let (_, model) = fit(&examples);
        assert!(model.is_none());
    }

    #[test]
    fn too_few_sets_fit_nothing() {
        let examples = sets(MIN_SETS - 1, |x| f64::from(x[1]));
        let (standing, model) = fit(&examples);
        assert!(model.is_none() && standing.sets as usize == MIN_SETS - 1 && standing.held_out == 0);
    }

    #[test]
    fn examples_of_another_version_or_with_broken_numbers_are_not_used() {
        let mut examples = sets(100, |x| f64::from(x[1]));
        for e in examples.iter_mut().take(60) {
            e.version = "learn-v0".into();
        }
        examples[70].merit[0] = f64::NAN;
        examples[71].chosen = 99;
        examples[72].x[0][0] = f32::INFINITY;
        examples[73].planned = (examples[73].planned + 1) % examples[73].merit.len();
        let (standing, _) = fit(&examples);
        assert_eq!(standing.sets, 36);
        assert!(fit(&examples).1.is_none(), "36 usable sets is under the minimum");
    }

    #[test]
    fn the_features_are_finite_for_any_reading() {
        let r = FrameReading { crispness: f64::NAN, crispness_centre: -3.0, peak_crispness: f64::INFINITY, tone: f64::NAN, subject_crispness: Some(f64::NAN), subject_share: Some(2.0), ..Default::default() };
        let x = features(&r);
        assert!(x.iter().all(|v| v.is_finite()), "{x:?}");
        assert_eq!(x[4], 0.0, "a subject without a usable crispness counts as none");
        let r = FrameReading { crispness: 100.0, subject_crispness: Some(400.0), subject_share: Some(0.2), tone: 0.9, ..Default::default() };
        let x = features(&r);
        assert_eq!(x[4], 1.0);
        assert!((f64::from(x[3]) - 401f64.ln()).abs() < 1e-5 && (f64::from(x[6]) - 0.2).abs() < 1e-6);
    }

    #[test]
    fn scales_keeps_constant_features_at_one_and_solve_rejects_singular_matrix() {
        let mut ex = sets(4, |x| f64::from(x[1]));
        for e in &mut ex {
            for row in &mut e.x {
                row[4] = 1.0; // constant across every frame
            }
        }
        let refs: Vec<&Example> = ex.iter().collect();
        let s = scales(&refs);
        assert_eq!(s[4], 1.0, "a constant feature must keep scale 1.0 rather than 0");
        assert!(s[1] > 0.1, "varying feature should have non-trivial scale: {s:?}");

        // Singular matrix (all-zero column) returns None
        let mut singular = [[0.0; WIDTH]; WIDTH];
        for i in 1..WIDTH {
            singular[i][i] = 2.0;
        }
        assert!(solve(singular, [1.0; WIDTH]).is_none());

        // Non-singular diagonal system solves exactly
        let mut diag = [[0.0; WIDTH]; WIDTH];
        let mut rhs = [0.0; WIDTH];
        for i in 0..WIDTH {
            diag[i][i] = (i + 1) as f64;
            rhs[i] = ((i + 1) * (i + 1)) as f64;
        }
        let sol = solve(diag, rhs).expect("diagonal system solves");
        for (i, v) in sol.iter().enumerate() {
            assert!((v - (i + 1) as f64).abs() < 1e-12, "sol[{i}] = {v}");
        }
    }
}
