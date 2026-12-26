// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The auto-cull planner: from
//! each photo's analysis it decides groups, keepers, rejects (with a reason
//! and plain decision factors) and highlights. Pure: no files, engine or
//! database, so it is tested with hand-made analyses. Nothing here changes a
//! photo; `cull_cmds` applies a plan through the library's own rating and
//! reject paths.
use crate::cull_features::{self as features, SimilarityMode};
use crate::cull_group;
use crate::cull_measure::{Fingerprint, FrameReading, Patch, BLUR_STEPS};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::HashMap;
use std::path::Path;

/// Bumped when the analysis changes what it stores, so cached numbers from an
/// older build are measured again.
///
/// v3 adds the color layout and capture time that the time-window grouping reads.
/// v4: a capture time that was only darktable's file-time fallback is not stored (v3 kept it).
/// v5: the reading is `cull_measure`'s (crispness, tone, merit, spots, fingerprint) and the record
/// also keeps the color histogram.
/// v6: a RAW is measured from its camera's embedded preview, not the engine's fast render (which read
/// two to four times softer), so readings kept for a RAW are made again.
/// v7: the reading also keeps the peak crispness and what the subject mask showed (`cull_subject`).
pub const FEATURE_SET_VERSION: &str = "culling-v7-immage";

/// How many frames of each duplicate set stay, and how different one must be to stay: More keeps
/// only the best frame (every other frame is rejected as a duplicate), Moderate also keeps a
/// frame that differs clearly from every frame already kept, Less one that differs a little.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub enum DuplicateRatio {
    More,
    Moderate,
    Less,
}

/// What a frame must show to stay beside the frames its set already keeps. Chosen on 212
/// grouped frames of the test folder (burst sets of birds, up to 29 frames): within a set the
/// CLIP cosine of two frames has a median of 0.973, so a cutoff at 0.975 keeps the frames a
/// real change of pose or position separates, and rejects the ones a second apart. The cutoffs
/// err towards keeping a frame when the two tests disagree (both must call it a duplicate).
struct Distinct {
    /// with embeddings: cosine to every kept frame below this, and ...
    clip_below: f64,
    /// ... color layout distance to every kept frame above this
    layout_above: f64,
    /// without embeddings the layout is all there is, so its floor is higher
    layout_only_above: f64,
    /// the most frames of a set that stay, as a share of the set (the old ratios: 20 % and 35 %)
    cap_share: f64,
}

impl DuplicateRatio {
    fn distinct(self) -> Option<Distinct> {
        match self {
            DuplicateRatio::More => None,
            DuplicateRatio::Moderate => Some(Distinct { clip_below: 0.975, layout_above: 0.03, layout_only_above: 0.04, cap_share: 0.20 }),
            DuplicateRatio::Less => Some(Distinct { clip_below: 0.98, layout_above: 0.02, layout_only_above: 0.03, cap_share: 0.35 }),
        }
    }

    /// the most frames of a set of `n` that stay: one for More, else the cap share of the set (one at least)
    pub fn keepers(self, n: usize) -> usize {
        match self.distinct() {
            Some(d) => ((n as f64 * d.cap_share).ceil() as usize).clamp(1, n.max(1)),
            None => 1,
        }
    }
}

/// How far the subject's own focus is looked at (`cull_subject`): a bird sharp against a smooth
/// background has a low whole-frame crispness and is not blurry, a bird soft against a busy one has a
/// high one and is. The mask model takes seconds a photo, so it is asked only where it can change the
/// answer, unless the user asks for every photo.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Default, Type)]
#[serde(rename_all = "camelCase")]
pub enum SubjectFocus {
    /// the whole frame decides, as before
    Off,
    /// a photo the whole frame calls soft is checked, and kept when its subject is sharp
    #[default]
    Rescue,
    /// every photo is checked: a sharp subject is kept, a soft one rejected, whatever the rest of the frame shows
    All,
}

/// the subject's limit as a share of the blur step's crispness limit
pub const SUBJECT_LIMIT_SHARE: f64 = 1.0;
/// a frame the whole-frame crispness calls soft is kept all the same when its sharpest tenth of blocks
/// reaches this many times the limit, as a sharp subject on a smooth background does
pub const PEAK_LIMIT_FACTOR: f64 = 3.0;

/// What made a single frame soft: the whole frame's crispness, or the subject's own
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum SoftWhy {
    Whole(f64),
    Subject(f64),
}

/// Whether a single frame is too soft at `limit`, and by which measure. With the check off the whole frame
/// decides, whatever a stored reading holds of the subject. A subject that was looked at decides alone, in
/// Rescue only for a frame the whole frame calls soft (as a run in Rescue would have looked at it); otherwise
/// the whole frame decides, unless its sharpest blocks are crisp (a sharp subject on a smooth background that
/// the mask could not tell: too small, or no model).
pub fn soft_verdict(r: &FrameReading, limit: f64, focus: SubjectFocus) -> Option<SoftWhy> {
    let asked = match focus {
        SubjectFocus::Off => false,
        SubjectFocus::Rescue => r.crispness < limit,
        SubjectFocus::All => true,
    };
    if let (true, Some(subject)) = (asked, r.subject_crispness) {
        return (subject < limit * SUBJECT_LIMIT_SHARE).then_some(SoftWhy::Subject(subject));
    }
    (r.crispness < limit && r.peak_crispness < limit * PEAK_LIMIT_FACTOR).then_some(SoftWhy::Whole(r.crispness))
}

/// the slider's fourth step, for both sliders (steps are stored 1 to 7)
fn default_step() -> u8 {
    cull_group::DEFAULT_STEP as u8 + 1
}
fn default_true() -> bool {
    true
}
fn default_ratio() -> DuplicateRatio {
    DuplicateRatio::Moderate
}
fn default_highlights() -> u8 {
    15
}
fn default_shoot() -> String {
    "general".to_string()
}

#[derive(Serialize, Deserialize, Debug, Clone, Type)]
#[serde(rename_all = "camelCase")]
pub struct CullSettings {
    /// "general", "portrait" or "wildlife". Kept with the session; the
    /// technical pass is the same for every type until subject detection exists.
    #[serde(default = "default_shoot")]
    pub shoot_type: String,
    /// how alike frames must be to be one set: the step of the slider, 1 (nearly identical) to 7
    /// (loosely alike); `cull_group` turns it into its score limit and time ceiling
    #[serde(default = "default_step")]
    pub look_alike_step: u8,
    /// how look-alikes are found (see `SimilarityMode`); a setting saved before it existed
    /// loads as the default tier
    #[serde(default)]
    pub similarity_mode: SimilarityMode,
    /// how soft a single frame must be to be rejected: the step of the slider, 1 (only the worst)
    /// to 7 (very strict), the crispness limit being `BLUR_STEPS[step - 1]`
    #[serde(default = "default_step")]
    pub blur_step: u8,
    #[serde(default = "default_true")]
    pub group_look_alikes: bool,
    #[serde(default = "default_true")]
    pub reject_blurry: bool,
    /// how far the subject's focus is looked at, when blur is
    #[serde(default)]
    pub subject_focus: SubjectFocus,
    /// reject a photo whose main face has closed eyes (a separate check, made only on photos that no other
    /// criterion has rejected; it needs the Faces and eye models)
    #[serde(default)]
    pub reject_closed_eyes: bool,
    /// with `reject_closed_eyes`: also reject eyes that look shut in one of their crops (someone looking down), on a
    /// less frontal face; see `cull_eyes::Sensitivity::LookingDown`
    #[serde(default)]
    pub eyes_down: bool,
    #[serde(default = "default_ratio")]
    pub duplicate_ratio: DuplicateRatio,
    /// the share of the keepers flagged as highlights, 0-100
    #[serde(default = "default_highlights")]
    pub highlight_percent: u8,
}

impl CullSettings {
    /// the slider position as an index into `cull_group::STEPS`
    fn look_alike_index(&self) -> usize {
        usize::from(self.look_alike_step.clamp(1, 7)) - 1
    }

    /// how far the subject is looked at in this run: not at all unless soft frames are rejected
    pub fn focus(&self) -> SubjectFocus {
        if self.reject_blurry { self.subject_focus } else { SubjectFocus::Off }
    }

    /// the crispness below which a single frame is rejected as soft
    pub fn blur_limit(&self) -> f64 {
        BLUR_STEPS[usize::from(self.blur_step.clamp(1, 7)) - 1]
    }
}

impl Default for CullSettings {
    fn default() -> Self {
        Self {
            shoot_type: default_shoot(),
            look_alike_step: default_step(),
            similarity_mode: SimilarityMode::default(),
            blur_step: default_step(),
            group_look_alikes: true,
            reject_blurry: true,
            subject_focus: SubjectFocus::default(),
            reject_closed_eyes: false,
            eyes_down: false,
            duplicate_ratio: DuplicateRatio::Moderate,
            highlight_percent: default_highlights(),
        }
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub enum CullStatus {
    Keep,
    Reject,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub enum CullReason {
    /// not in a set and sharp enough
    Unique,
    /// the best frame of a duplicate set
    BestInGroup,
    /// a lower-ranked frame of a set that the duplicate ratio keeps as well
    KeptInGroup,
    /// a single frame less crisp than the blur step's limit
    Blurry,
    /// a lower-ranked frame of a set (`bestPath` names the frame it lost to)
    DuplicateOf,
    /// the main face's eyes are closed; a frame nothing else rejected
    ClosedEyes,
    /// already rated with stars
    Starred,
}


/// What the closed-eyes check found for a photo, and why it found nothing when it did not. Pure data: `cull_cmds` fills it,
/// `plan_with_eyes` turns it into the **Why** line and, for `Closed`, into a rejection.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum EyeFinding {
    /// the check could not run (the Faces model or the eye model is not downloaded)
    Unchecked,
    /// no face was found
    NoFace,
    /// the main face is this many pixels wide, under the least the check reads
    Small(f32),
    /// the main face is too turned (this frontal score) to read
    Turned(f32),
    /// the main face is tilted too far to read
    Tilted,
    /// the eye model's crops disagreed too much to read an eye
    Unreadable,
    /// the eyes are open; the number is the model's score for the worse eye (or crop)
    Open(f32),
    /// the eyes are closed; the number is that score
    Closed(f32),
}

/// One line of "why this decision". `impact` is "reject", "supporting" or
/// "context".
#[derive(Serialize, Deserialize, Debug, Clone, Type)]
#[serde(rename_all = "camelCase")]
pub struct CullFactor {
    pub id: String,
    /// English, for a session stored before `variant` and `args`; the page words a factor from its
    /// `id`, `variant` and `args` (`cull.factor.<id>.label`, `cull.factor.<id>.detail[.<variant>]`) in the
    /// user's language. An argument whose name starts with `num` is a number to format for the locale
    pub label: String,
    pub detail: String,
    pub impact: String,
    #[serde(default)]
    pub variant: String,
    #[serde(default)]
    pub args: std::collections::BTreeMap<String, String>,
}

/// A decision line about the eyes. `id` is `eyes`, `eyesOpen`, `closedKept` or `eyesCheck.<variant>` (the page words them from
/// `cull.factor.<id>.*`; for `eyesCheck` the variant selects the sentence).
fn eye_factor(id: &str, label: &str, detail: &str, impact: &str, list: &[(&str, String)]) -> CullFactor {
    let (id, variant) = match id.split_once('.') {
        Some((a, b)) => (a, b),
        None => (id, ""),
    };
    CullFactor { id: id.into(), label: label.into(), detail: detail.into(), impact: impact.into(), variant: variant.into(), args: args(list) }
}

fn args(list: &[(&str, String)]) -> std::collections::BTreeMap<String, String> {
    list.iter().map(|(k, v)| (k.to_string(), v.clone())).collect()
}

/// How a run actually grouped, kept with the session so the review can say so: what was asked
/// for, what ran (they differ when the CLIP pack was missing) and how many photos had no
/// capture time (a file with no EXIF date, or only the file's modified time) and were grouped by
/// how they look among themselves, never with a timed photo.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub struct CullGrouping {
    pub requested: SimilarityMode,
    pub used: SimilarityMode,
    pub untimed: u32,
}

/// One photo to plan, with its measurements.
pub struct Input {
    pub path: String,
    pub starred: bool,
    pub reading: FrameReading,
    pub layout: Vec<u8>,
    /// the 64-byte color histogram `cull_group` compares
    pub histogram: Vec<u8>,
    /// the capture time in whole seconds, when the file has one
    pub captured: Option<i64>,
    /// the CLIP embedding, when the run asked for the Clip tier and could compute it
    pub embedding: Option<Vec<f32>>,
}

/// The original ranking context recorded with a decision for later explicit review.
#[derive(Serialize, Deserialize, Debug, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub struct LearningCandidate {
    /// The built-in pick in a set where the ranking can be replayed.
    pub baseline_best: bool,
    /// Whether the built-in and learned ordering can be compared from saved scores.
    pub eligible: bool,
    /// The original frame order used to break equal scores within the set.
    pub tie_order: usize,
    /// The original number of frames, for checking whether a reviewed set kept its membership.
    #[serde(default)]
    pub group_size: usize,
}

/// A planned decision, before it has a database id.
#[derive(Debug, Clone)]
pub struct Planned {
    /// the input it was planned from (its order is the input's)
    #[allow(dead_code)]
    pub path: String,
    pub proposed: CullStatus,
    pub reason: CullReason,
    /// the 1-based set this frame belongs to, if any
    pub group: Option<u32>,
    /// the frame this one lost to (`DuplicateOf`), or the set's best
    pub best_path: Option<String>,
    pub highlight: bool,
    pub merit: f64,
    pub learning: Option<LearningCandidate>,
    /// The score used within the set, for ordering eye checks of alternate frames.
    pub set_score: Option<f64>,
    pub learned_ranked: bool,
    pub factors: Vec<CullFactor>,
    /// where the frame is softest, for a frame rejected as soft
    pub soft_spot: Option<Patch>,
    pub reading: FrameReading,
    /// capture time in whole seconds, when the file has one (orders a set's frames)
    pub captured: Option<i64>,
}

fn name(path: &str) -> &str {
    Path::new(path).file_name().and_then(|n| n.to_str()).unwrap_or(path)
}

/// What the planner decided about one frame of a set; the index is the kept frame it most resembles.
enum Verdict {
    Best,
    Kept(usize),
    /// too like a kept frame to stay
    Like(usize),
    /// different enough, but the set already keeps as many frames as it may
    /// the second number is the set's cap
    Capped(usize, usize),
}

/// The CLIP cosine of two frames, when both have an embedding
fn similarity(a: &Input, b: &Input) -> Option<f64> {
    match (&a.embedding, &b.embedding) {
        (Some(x), Some(y)) if !x.is_empty() && x.len() == y.len() => Some(features::cosine(x, y)),
        _ => None,
    }
}

/// Whether `a` differs clearly from `b`: by CLIP and by color layout when both have embeddings
/// (both must agree, so a drifting exposure or a shifted bird alone keeps nothing), by the color
/// layout alone otherwise
fn differs(a: &Input, b: &Input, d: &Distinct) -> bool {
    let layout = features::layout_distance(&a.layout, &b.layout);
    match similarity(a, b) {
        Some(cos) => cos < d.clip_below && layout > d.layout_above,
        None => layout > d.layout_only_above,
    }
}

/// Greater when the frames look more alike (CLIP cosine, else the color layout's closeness)
fn alikeness(a: &Input, b: &Input) -> f64 {
    similarity(a, b).unwrap_or_else(|| 1.0 - features::layout_distance(&a.layout, &b.layout))
}

/// The frames of a set (best first), greedily: the best stays, and each next frame stays only if
/// it differs clearly from every frame kept so far and the set's cap is not reached. Ties in
/// alikeness go to the earlier (better) kept frame.
fn judge_set(members: &[usize], inputs: &[Input], ratio: DuplicateRatio) -> Vec<Verdict> {
    let mut kept: Vec<usize> = vec![members[0]];
    let mut out = vec![Verdict::Best];
    let cap = ratio.keepers(members.len());
    let distinct = ratio.distinct();
    for &m in &members[1..] {
        let nearest = kept
            .iter()
            .copied()
            .fold(kept[0], |best, k| if alikeness(&inputs[m], &inputs[k]) > alikeness(&inputs[m], &inputs[best]) { k } else { best });
        match &distinct {
            Some(d) if kept.iter().all(|&k| differs(&inputs[m], &inputs[k], d)) => {
                if kept.len() < cap {
                    kept.push(m);
                    out.push(Verdict::Kept(nearest));
                } else {
                    out.push(Verdict::Capped(nearest, cap));
                }
            }
            _ => out.push(Verdict::Like(nearest)),
        }
    }
    out
}

/// "similarity 0.98" or, with no embeddings, how far the color layouts are apart
fn alike_text(a: &Input, b: &Input) -> String {
    match similarity(a, b) {
        Some(cos) => format!("similarity {cos:.2}"),
        None => format!("colors differ by {:.0}%", features::layout_distance(&a.layout, &b.layout) * 100.0),
    }
}

/// `alike_text` as arguments: how alike two frames are, as a kind and a number
fn alike_args(a: &Input, b: &Input) -> [(&'static str, String); 2] {
    match similarity(a, b) {
        Some(cos) => [("alikeKind", "similarity".into()), ("numAlike", format!("{cos:.2}"))],
        None => [("alikeKind", "colors".into()), ("numAlike", format!("{:.0}", features::layout_distance(&a.layout, &b.layout) * 100.0))],
    }
}

/// Plans keepers, rejects and highlights over every analyzed photo.
/// Order: the input's, so a plan is stable for the same scope.
#[cfg(test)]
pub fn plan(inputs: &[Input], settings: &CullSettings) -> Vec<Planned> {
    plan_with_eyes(inputs, settings, &[])
}

/// `plan`, with what the eye check found (`eyes[i]` for `inputs[i]`; None when it was not asked about that photo, and
/// empty when the check was not made). Only a photo the plan would keep is rejected
/// for it, and a set is never left without a keeper (see the block below).
#[cfg(test)]
pub fn plan_with_eyes(inputs: &[Input], settings: &CullSettings, eyes: &[Option<EyeFinding>]) -> Vec<Planned> {
    plan_ranked(inputs, settings, eyes, &[])
}

/// Plans with optional learned ranks (0..1), used only for decisions within look-alike sets.
pub fn plan_ranked(inputs: &[Input], settings: &CullSettings, eyes: &[Option<EyeFinding>], ranks: &[f64]) -> Vec<Planned> {
    let merit: Vec<f64> = inputs.iter().map(|input| input.reading.ranked(settings.focus()).max(0.0)).collect();
    let mut score = merit.clone();
    let prints: Vec<Option<Fingerprint>> = inputs.iter().map(|input| input.reading.fingerprint()).collect();
    let items: Vec<cull_group::Item> = inputs
        .iter()
        .zip(&merit)
        .zip(&prints)
        .map(|((i, q), print)| cull_group::Item {
            quality: *q,
            hash: print.as_ref().map_or(&[][..], |p| &p.0[..]),
            layout: &i.layout,
            captured: i.captured,
            embedding: i.embedding.as_deref(),
            histogram: Some(&i.histogram),
            path: &i.path,
        })
        .collect();
    let groups: Vec<cull_group::Group> = if settings.group_look_alikes {
        let tier = match settings.similarity_mode {
            SimilarityMode::Hash => cull_group::Tier::Hash,
            SimilarityMode::Layout => cull_group::Tier::Layout,
            SimilarityMode::Clip => cull_group::Tier::Clip,
        };
        cull_group::group(&items, tier, settings.look_alike_index())
    } else {
        Vec::new()
    };

    let finding = |i: usize| if inputs[i].starred { None } else { eyes.get(i).copied().flatten() };
    let closed = |i: usize| matches!(finding(i), Some(EyeFinding::Closed(_)));
    struct Placement {
        group: u32,
        verdict: Verdict,
        best: usize,
        learning: LearningCandidate,
        learned_ranked: bool,
    }
    let mut placement: HashMap<usize, Placement> = HashMap::new();
    let mut tie_orders = vec![0; inputs.len()];
    for (g, group) in groups.iter().enumerate() {
        let baseline_best = group.members[0];
        // Eye replacement depends on which keepers the ranker selected and which alternatives
        // were checked. Keep the held-out comparison to sets the saved scores can replay.
        let eligible = !settings.reject_closed_eyes || !group.members.iter().copied().any(closed);
        let mut members = group.members.clone();
        members.sort_by(|&a, &b| cull_group::natural_cmp(&inputs[a].path, &inputs[b].path).then(a.cmp(&b)));
        let learned_ranked = ranks.len() == inputs.len() && members.iter().all(|&i| ranks[i].is_finite());
        for (tie_order, &member) in members.iter().enumerate() {
            tie_orders[member] = tie_order;
            if learned_ranked {
                score[member] = ranks[member].max(0.0);
            }
        }
        if learned_ranked {
            members.sort_by(|&a, &b| score[b].partial_cmp(&score[a]).unwrap_or(std::cmp::Ordering::Equal));
        } else {
            members.clone_from(&group.members);
        }
        for (&member, verdict) in members.iter().zip(judge_set(&members, inputs, settings.duplicate_ratio)) {
            placement.insert(member, Placement {
                group: g as u32 + 1,
                verdict,
                best: members[0],
                learning: LearningCandidate {
                    baseline_best: eligible && member == baseline_best,
                    eligible,
                    tie_order: tie_orders[member],
                    group_size: members.len(),
                },
                learned_ranked,
            });
        }
    }

    let mut planned: Vec<Planned> = inputs
        .iter()
        .enumerate()
        .map(|(index, input)| {
            let a = &input.reading;
            let mut factors = Vec::new();
            let place = placement.get(&index);
            let (proposed, reason, group, best_path) = match place {
                Some(Placement { group, verdict, best, .. }) => {
                    let best_input = &inputs[*best];
                    match verdict {
                        Verdict::Best => (CullStatus::Keep, CullReason::BestInGroup, Some(*group), None),
                        Verdict::Kept(nearest) => {
                            let near = &inputs[*nearest];
                            factors.push(CullFactor {
                                id: "distinct".into(),
                                label: "Different from the kept frames".into(),
                                detail: format!("Closest kept frame is {} ({})", name(&near.path), alike_text(input, near)),
                                impact: "supporting".into(),
                                variant: String::new(),
                                args: args(&[("name", name(&near.path).to_string()), alike_args(input, near)[0].clone(), alike_args(input, near)[1].clone()]),
                            });
                            (CullStatus::Keep, CullReason::KeptInGroup, Some(*group), Some(best_input.path.clone()))
                        }
                        Verdict::Like(nearest) | Verdict::Capped(nearest, _) => {
                            let near = &inputs[*nearest];
                            let detail = if let Verdict::Capped(_, cap) = verdict {
                                format!(
                                    "Different enough, but the set keeps at most {} frames and this one scores lower ({:.2}) than {} ({:.2})",
                                    cap,
                                    score[index],
                                    name(&near.path),
                                    score[*nearest]
                                )
                            } else {
                                format!(
                                    "Very similar to {} ({}), which scores higher ({:.2} against {:.2})",
                                    name(&near.path),
                                    alike_text(input, near),
                                    score[*nearest],
                                    score[index]
                                )
                            };
                            let mut list: Vec<(&str, String)> = vec![("name", name(&near.path).to_string()), ("numOwn", format!("{:.2}", score[index])), ("numNear", format!("{:.2}", score[*nearest]))];
                            list.extend(alike_args(input, near));
                            let variant = if let Verdict::Capped(_, cap) = verdict {
                                list.push(("numCap", cap.to_string()));
                                "capped"
                            } else {
                                ""
                            };
                            factors.push(CullFactor { id: "duplicate".into(), label: "Near duplicate".into(), detail, impact: "reject".into(), variant: variant.into(), args: args(&list) });
                            (CullStatus::Reject, CullReason::DuplicateOf, Some(*group), Some(near.path.clone()))
                        }
                    }
                }
                None if settings.reject_blurry && soft_verdict(a, settings.blur_limit(), settings.focus()).is_some() => {
                    let (variant, measured) = match soft_verdict(a, settings.blur_limit(), settings.focus()) {
                        Some(SoftWhy::Subject(c)) => ("subject", c),
                        _ => ("", a.crispness),
                    };
                    factors.push(CullFactor {
                        id: "crispness".into(),
                        label: "Soft frame".into(),
                        detail: if variant.is_empty() {
                            format!("Crispness {:.0}; frames below {:.0} are rejected at this setting", measured, settings.blur_limit())
                        } else {
                            format!("The subject's crispness is {:.0}; subjects below {:.0} are rejected at this setting", measured, settings.blur_limit() * SUBJECT_LIMIT_SHARE)
                        },
                        impact: "reject".into(),
                        variant: variant.into(),
                        args: args(&[("numCrisp", format!("{:.0}", measured)), ("numLimit", format!("{:.0}", settings.blur_limit() * if variant.is_empty() { 1.0 } else { SUBJECT_LIMIT_SHARE }))]),
                    });
                    (CullStatus::Reject, CullReason::Blurry, None, None)
                }
                None => (CullStatus::Keep, CullReason::Unique, None, None),
            };
            let keep = proposed == CullStatus::Keep;
            // the score names what it was made from: a run that looked at every photo ranks by the subject (`ranked`)
            let subject = match (settings.focus(), a.subject_merit, a.subject_crispness) {
                (SubjectFocus::All, Some(_), Some(c)) => Some(c),
                _ => None,
            };
            let (named, centre) = match subject {
                Some(c) => ("crispness of the subject", c),
                None => ("crispness in the middle of the frame", a.crispness_centre),
            };
            factors.push(CullFactor {
                id: "merit".into(),
                label: "Technical merit".into(),
                detail: format!(
                    "Score {:.2} from crispness {:.0}, {} {:.0} and tone {:.2} (1 means no clipped shadows or highlights)",
                    merit[index], a.crispness, named, centre, a.tone
                ),
                impact: if keep { "context" } else { "supporting" }.into(),
                variant: if subject.is_some() { "subject" } else { "" }.into(),
                args: args(&[
                    ("numMerit", format!("{:.2}", merit[index])),
                    ("numCrisp", format!("{:.0}", a.crispness)),
                    ("numCenter", format!("{:.0}", centre)),
                    ("numTone", format!("{:.2}", a.tone)),
                ]),
            });
            Planned {
                path: input.path.clone(),
                proposed,
                reason,
                group,
                best_path,
                highlight: false,
                merit: merit[index],
                learning: place.map(|p| p.learning),
                set_score: group.map(|_| score[index]),
                learned_ranked: place.is_some_and(|p| p.learned_ranked),
                factors,
                soft_spot: if reason == CullReason::Blurry { if matches!(soft_verdict(a, settings.blur_limit(), settings.focus()), Some(SoftWhy::Subject(_))) { a.subject_box } else { a.soft_patch } } else { None },
                reading: a.clone(),
                captured: input.captured,
            }
        })
        .collect();

    for (p, input) in planned.iter_mut().zip(inputs) {
        if input.starred && p.reason != CullReason::BestInGroup {
            p.proposed = CullStatus::Keep;
            p.reason = CullReason::Starred;
            p.best_path = None;
            p.soft_spot = None;
            p.factors.retain(|factor| factor.impact != "reject");
        }
    }
    // closed eyes: its own reason, for frames nothing above has rejected. When every frame a set would keep has closed
    // eyes, an open-eyed duplicate of the set (`EyeFinding::Open`, checked by the caller) takes over as its best, and
    // without one the best closed frame stays so the set is not emptied. A set whose best was rejected for its eyes
    // but still has a keeper gives the best to that keeper. Every photo the check looked at and that stays says
    // why it stayed
    if settings.reject_closed_eyes && eyes.iter().any(|e| e.is_some()) {
        let by_score = |a: &usize, b: &usize| score[*a].partial_cmp(&score[*b]).unwrap_or(std::cmp::Ordering::Equal).then(b.cmp(a));
        let mut explained: std::collections::HashSet<usize> = std::collections::HashSet::new();
        let groups: std::collections::BTreeSet<u32> = planned.iter().filter_map(|p| p.group).collect();
        for g in groups {
            let members: Vec<usize> = (0..planned.len()).filter(|&i| planned[i].group == Some(g)).collect();
            let keepers: Vec<usize> = members.iter().copied().filter(|&i| planned[i].proposed == CullStatus::Keep).collect();
            let mut doomed: Vec<usize> = keepers.iter().copied().filter(|&i| closed(i)).collect();
            if doomed.is_empty() {
                continue;
            }
            let old_best = members.iter().copied().find(|&i| planned[i].reason == CullReason::BestInGroup);
            let old_best_path = old_best.map(|i| planned[i].path.clone());
            let mut survivors: Vec<usize> = keepers.iter().copied().filter(|i| !doomed.contains(i)).collect();
            let mut promoted = None;
            if survivors.is_empty() {
                let open = members.iter().copied().filter(|&i| planned[i].proposed == CullStatus::Reject && planned[i].reason == CullReason::DuplicateOf && matches!(finding(i), Some(EyeFinding::Open(_)))).max_by(by_score);
                if let Some(o) = open {
                    promoted = Some(o);
                    survivors.push(o);
                } else if let Some(keep) = doomed.iter().copied().max_by(by_score) {
                    // closed eyes, but kept: the set's best, and no frame with open eyes was found to take its place
                    doomed.retain(|&i| i != keep);
                    survivors.push(keep);
                    if let Some(EyeFinding::Closed(w)) = finding(keep) {
                        // how many of the set's other frames were looked at for open eyes (none had them)
                        let looked = members.iter().filter(|&&i| i != keep && finding(i).is_some()).count();
                        let (id, detail) = if looked == 0 { ("closedKept.alone", "Eyes look closed, but it stays: it is the best of its set and no other frame of the set was checked") } else { ("closedKept.checked", "Eyes look closed, but it stays: it is the best of its set and none of the other frames checked had open eyes") };
                        planned[keep].factors.insert(0, eye_factor(id, "Eyes", detail, "context", &[("numScore", format!("{w:.2}")), ("numChecked", looked.to_string())]));
                        explained.insert(keep);
                    }
                }
            }
            if doomed.is_empty() && promoted.is_none() {
                continue;
            }
            // the set's best now: an old best that stays, else the best of the others
            let new_best = survivors.iter().copied().find(|&i| planned[i].reason == CullReason::BestInGroup).or_else(|| survivors.iter().copied().max_by(by_score));
            let Some(new_best) = new_best else { continue };
            let new_best_path = planned[new_best].path.clone();
            if planned[new_best].reason != CullReason::BestInGroup || promoted == Some(new_best) {
                let p = &mut planned[new_best];
                if promoted == Some(new_best) {
                    p.proposed = CullStatus::Keep;
                    p.factors.retain(|f| f.id != "duplicate");
                    p.factors.insert(0, eye_factor("eyesOpen", "Eyes open", "The set's best frame has closed eyes, so this frame, with open eyes, takes its place", "supporting", &[]));
                    explained.insert(new_best);
                } else {
                    p.factors.retain(|f| f.id != "distinct");
                }
                p.reason = CullReason::BestInGroup;
                p.best_path = None;
            }
            for &i in &doomed {
                let w = if let Some(EyeFinding::Closed(w)) = finding(i) { w } else { 0.0 };
                let p = &mut planned[i];
                p.proposed = CullStatus::Reject;
                p.reason = CullReason::ClosedEyes;
                p.best_path = Some(new_best_path.clone());
                p.factors.insert(0, eye_factor("eyes", "Closed eyes", "The main face's eyes are closed; frames with closed eyes are rejected at this setting", "reject", &[("numScore", format!("{w:.2}"))]));
                explained.insert(i);
            }
            // the frames that lost to the old best, or to any frame now rejected for its eyes, now lost to the new best
            let mut gone: Vec<String> = doomed.iter().map(|&i| planned[i].path.clone()).collect();
            gone.extend(old_best_path);
            for &j in &members {
                if j != new_best && !doomed.contains(&j) && planned[j].best_path.as_deref().is_some_and(|b| gone.iter().any(|g| g == b)) {
                    planned[j].best_path = Some(new_best_path.clone());
                }
            }
        }
        // a frame that is not in a set and has closed eyes is rejected on its own
        for (i, p) in planned.iter_mut().enumerate() {
            if p.group.is_none() && p.proposed == CullStatus::Keep {
                if let Some(EyeFinding::Closed(w)) = finding(i) {
                    p.proposed = CullStatus::Reject;
                    p.reason = CullReason::ClosedEyes;
                    p.factors.insert(0, eye_factor("eyes", "Closed eyes", "The main face's eyes are closed; frames with closed eyes are rejected at this setting", "reject", &[("numScore", format!("{w:.2}"))]));
                    explained.insert(i);
                }
            }
        }
        // what the check found, for the photos that stay
        for (i, p) in planned.iter_mut().enumerate() {
            if p.proposed != CullStatus::Keep || explained.contains(&i) {
                continue;
            }
            let Some(f) = finding(i) else { continue };
            let (variant, detail, args): (&str, &str, Vec<(&str, String)>) = match f {
                EyeFinding::Open(w) => ("open", "The eyes of its main face were checked and are open", vec![("numScore", format!("{w:.2}"))]),
                EyeFinding::NoFace => ("noFace", "Eyes not judged: no face was found", vec![]),
                EyeFinding::Small(px) => ("small", "Eyes not judged: its main face is too small to read the eyes", vec![("numPx", format!("{px:.0}")), ("numMin", format!("{:.0}", crate::cull_eyes::MIN_FACE_PX))]),
                EyeFinding::Turned(fr) => ("turned", "Eyes not judged: its main face is turned too far from the camera", vec![("numFrontal", format!("{fr:.2}"))]),
                EyeFinding::Tilted => ("tilted", "Eyes not judged: its main face is tilted too far to read the eyes", vec![]),
                EyeFinding::Unreadable => ("unreadable", "Eyes not judged: the eye model could not read them reliably", vec![]),
                EyeFinding::Unchecked => ("unchecked", "Eyes not checked: the Faces model or the eye model is not downloaded", vec![]),
                EyeFinding::Closed(_) => continue,
            };
            p.factors.insert(0, eye_factor(&format!("eyesCheck.{variant}"), "Eyes", detail, "context", &args));
        }
    }

    // highlights: the best-scoring share of the keepers
    let mut keepers: Vec<usize> = (0..planned.len()).filter(|&i| planned[i].proposed == CullStatus::Keep).collect();
    keepers.sort_by(|&a, &b| planned[b].merit.partial_cmp(&planned[a].merit).unwrap_or(std::cmp::Ordering::Equal).then(a.cmp(&b)));
    let percent = f64::from(settings.highlight_percent.min(100));
    let count = if percent == 0.0 { 0 } else { ((keepers.len() as f64 * percent / 100.0).ceil() as usize).min(keepers.len()) };
    for &i in keepers.iter().take(count) {
        planned[i].highlight = true;
    }
    planned
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cull_features::tests::{sharp_scene, textured_scene};
    use crate::cull_features::{features_of, Features, LAYOUT_LEN};
    use image::{imageops, Rgb, RgbImage};

    fn input(path: &str, frame: Features) -> Input {
        Input { starred: false, path: path.into(), reading: frame.reading, layout: frame.layout, histogram: frame.histogram, captured: None, embedding: None }
    }

    #[test]
    fn stars_keep_blurry_and_closed_eye_photos() {
        let mut blur = input("/s/blur.jpg", features_of(&RgbImage::new(320, 240)));
        let mut sharp = input("/s/sharp.jpg", features_of(&sharp_scene(320, 240, 0)));
        blur.starred = true;
        sharp.starred = true;
        let settings = CullSettings {
            group_look_alikes: false,
            reject_blurry: true,
            reject_closed_eyes: true,
            ..Default::default()
        };
        let planned = plan_with_eyes(&[blur, sharp], &settings, &[None, Some(EyeFinding::Closed(0.9))]);
        assert!(planned.iter().all(|p| p.proposed == CullStatus::Keep && p.reason == CullReason::Starred));
        assert!(planned.iter().all(|p| p.soft_spot.is_none()));
    }

    fn other_scene() -> RgbImage {
        RgbImage::from_fn(320, 240, |x, y| Rgb([(y * 255 / 240) as u8, (255 - x * 255 / 320) as u8, 60]))
    }

    // the burst's frames have no capture time, so every tier groups them by the hash
    fn burst() -> Vec<Input> {
        let sharp = textured_scene(320, 240, 0);
        vec![
            input("/s/a_soft.jpg", features_of(&imageops::blur(&sharp, 1.2))),
            input("/s/a_sharp.jpg", features_of(&sharp)),
            input("/s/a_softer.jpg", features_of(&imageops::blur(&sharp, 2.0))),
            input("/s/unique.jpg", features_of(&other_scene())),
        ]
    }

    fn by_path<'a>(plan: &'a [Planned], path: &str) -> &'a Planned {
        plan.iter().find(|p| p.path == path).unwrap()
    }

    #[test]
    fn duplicate_ratio_caps() {
        assert_eq!(DuplicateRatio::More.keepers(10), 1);
        assert_eq!(DuplicateRatio::Moderate.keepers(10), 2);
        assert_eq!(DuplicateRatio::Moderate.keepers(29), 6);
        assert_eq!(DuplicateRatio::Less.keepers(10), 4);
        assert_eq!(DuplicateRatio::Less.keepers(2), 1);
        assert_eq!(DuplicateRatio::Moderate.keepers(5), 1);
        assert_eq!(DuplicateRatio::Less.keepers(1), 1);
    }

    #[test]
    fn a_burst_keeps_its_best_frame_and_rejects_the_rest() {
        let inputs = burst();
        let settings = CullSettings { duplicate_ratio: DuplicateRatio::More, reject_blurry: false, ..Default::default() };
        let plan = plan(&inputs, &settings);
        let best = by_path(&plan, "/s/a_sharp.jpg");
        assert_eq!((best.proposed, best.reason), (CullStatus::Keep, CullReason::BestInGroup));
        for soft in ["/s/a_soft.jpg", "/s/a_softer.jpg"] {
            let p = by_path(&plan, soft);
            assert_eq!((p.proposed, p.reason), (CullStatus::Reject, CullReason::DuplicateOf), "{soft}");
            assert_eq!(p.best_path.as_deref(), Some("/s/a_sharp.jpg"));
            assert_eq!(p.group, best.group);
            assert!(p.factors.iter().any(|f| f.id == "duplicate" && f.impact == "reject"));
        }
        let unique = by_path(&plan, "/s/unique.jpg");
        assert_eq!((unique.proposed, unique.reason, unique.group), (CullStatus::Keep, CullReason::Unique, None));
    }

    /// a frame with a flat color layout of `gray` (so two frames' layout distance is the gray
    /// difference over 255) and a unit embedding at `angle` radians in the first two dimensions
    fn synthetic(path: &str, quality: f64, grey: u8, angle: Option<f32>) -> Input {
        let frame = features_of(&sharp_scene(64, 64, 0));
        let mut reading = frame.reading;
        reading.merit = quality;
        let embedding = angle.map(|a| {
            let mut e = vec![0.0f32; 8];
            e[0] = a.cos();
            e[1] = a.sin();
            e
        });
        Input { starred: false, path: path.into(), reading, layout: vec![grey; LAYOUT_LEN], histogram: frame.histogram, captured: Some(100), embedding }
    }

    // the hash tier at its loosest step, which joins every frame of these identical pictures, so the tests choose their own sets
    fn settings(ratio: DuplicateRatio) -> CullSettings {
        CullSettings { duplicate_ratio: ratio, reject_blurry: false, highlight_percent: 0, similarity_mode: SimilarityMode::Hash, look_alike_step: 7, ..Default::default() }
    }

    fn kept(plan: &[Planned]) -> Vec<&str> {
        plan.iter().filter(|p| p.proposed == CullStatus::Keep).map(|p| p.path.as_str()).collect()
    }

    // consecutive frames of a burst: embeddings a hair apart (cosine 0.9995), layouts alike
    fn near_identical_burst() -> Vec<Input> {
        (0..10).map(|i| synthetic(&format!("/s/f{i}.jpg"), 0.7 - i as f64 * 0.001, 100 + (i % 2) as u8, Some(i as f32 * 0.01))).collect()
    }

    #[test]
    fn ranks_decide_a_sets_best_and_no_ranks_leave_the_merit_in_charge() {
        let inputs = near_identical_burst();
        let st = settings(DuplicateRatio::More);
        let plain = plan(&inputs, &st);
        assert_eq!(kept(&plain), vec!["/s/f0.jpg"]);
        // no ranks, or an empty list, is the plain plan
        assert_eq!(kept(&plan_ranked(&inputs, &st, &[], &[])), kept(&plain));
        // ranks that prefer the last frame make it the set's best, and the rest lose to it
        let ranks: Vec<f64> = (0..inputs.len()).map(|i| i as f64 / 10.0).collect();
        let ranked = plan_ranked(&inputs, &st, &[], &ranks);
        assert_eq!(kept(&ranked), vec!["/s/f9.jpg"]);
        let loser = by_path(&ranked, "/s/f0.jpg");
        assert_eq!((loser.proposed, loser.reason), (CullStatus::Reject, CullReason::DuplicateOf));
        assert_eq!(loser.best_path.as_deref(), Some("/s/f9.jpg"));
        // the technical merit shown on a frame is still the measured one
        assert_eq!(by_path(&ranked, "/s/f9.jpg").reading.merit, inputs[9].reading.merit);
    }

    #[test]
    fn learned_ranks_leave_merit_blur_and_global_highlight_order_to_the_builtin_scores() {
        let mut inputs = near_identical_burst();
        let start = 1_700_000_000;
        for (i, input) in inputs.iter_mut().enumerate() {
            input.captured = Some(start + i as i64);
        }
        let mut unique = synthetic("/s/unique.jpg", 0.6, 100, None);
        unique.captured = Some(start + 100_000);
        inputs.push(unique);
        let mut blurry = synthetic("/s/blurry.jpg", 1.0, 100, None);
        blurry.captured = Some(start + 200_000);
        blurry.reading = FrameReading { merit: 1.0, ..FrameReading::default() };
        inputs.push(blurry);
        let st = CullSettings { reject_blurry: true, highlight_percent: 50, ..settings(DuplicateRatio::More) };
        let mut ranks = vec![0.0; inputs.len()];
        ranks[9] = 0.2;
        ranks[10] = 0.9;
        ranks[11] = 1.0;
        let plain = plan(&inputs, &st);
        let ranked = plan_ranked(&inputs, &st, &[], &ranks);
        for (before, after) in plain.iter().zip(&ranked) {
            assert_eq!(before.group, after.group);
            assert_eq!(before.merit, after.merit);
            let merit = |p: &Planned| p.factors.iter().find(|f| f.id == "merit").unwrap().args["numMerit"].clone();
            assert_eq!(merit(before), merit(after));
        }
        assert!(ranked[9].highlight);
        assert_eq!(ranked[10].reason, CullReason::Unique);
        assert!(!ranked[10].highlight);
        assert_eq!(ranked[11].reason, CullReason::Blurry);
        assert!(ranked[..10].iter().all(|p| p.learned_ranked));
        assert!(ranked[10..].iter().all(|p| !p.learned_ranked && p.learning.is_none()));
    }

    #[test]
    fn learning_records_the_builtin_pick_and_natural_ties_only_for_replayable_sets() {
        let inputs = vec![synthetic("/s/f10.jpg", 0.7, 100, None), synthetic("/s/f2.jpg", 0.7, 100, None)];
        let st = CullSettings { reject_closed_eyes: true, ..settings(DuplicateRatio::More) };
        let ranked = plan_ranked(&inputs, &st, &[], &[0.8, 0.2]);
        assert_eq!(kept(&ranked), vec!["/s/f10.jpg"]);
        let learning = |i: usize| ranked[i].learning.unwrap();
        assert!(!learning(0).baseline_best && learning(1).baseline_best);
        assert!(learning(0).eligible && learning(1).eligible);
        assert_eq!((learning(0).tie_order, learning(1).tie_order), (1, 0));
        let tied = plan_ranked(&inputs, &st, &[], &[0.6, 0.6]);
        assert_eq!(kept(&tied), vec!["/s/f2.jpg"]);
        let with_eyes = plan_ranked(&inputs, &st, &[Some(EyeFinding::Closed(0.1)), Some(EyeFinding::Open(0.9))], &[0.8, 0.2]);
        assert_eq!(kept(&with_eyes), vec!["/s/f2.jpg"]);
        assert!(with_eyes.iter().all(|p| !p.learning.unwrap().eligible));
    }

    #[test]
    fn a_burst_of_near_identical_frames_keeps_one() {
        for ratio in [DuplicateRatio::More, DuplicateRatio::Moderate, DuplicateRatio::Less] {
            let plan = plan(&near_identical_burst(), &settings(ratio));
            assert_eq!(kept(&plan), vec!["/s/f0.jpg"], "{ratio:?}");
            let dup = by_path(&plan, "/s/f4.jpg");
            assert_eq!((dup.proposed, dup.reason), (CullStatus::Reject, CullReason::DuplicateOf));
            let why = dup.factors.iter().find(|f| f.id == "duplicate").unwrap();
            assert!(why.detail.starts_with("Very similar to f"), "{}", why.detail);
            assert!(why.detail.contains("similarity 1.00"), "{}", why.detail);
        }
    }

    #[test]
    fn distinct_poses_are_each_kept() {
        // two poses: embeddings 0.4 rad apart (cosine 0.92) and a visibly different layout
        let mut inputs = vec![synthetic("/s/a.jpg", 0.9, 100, Some(0.0)), synthetic("/s/a2.jpg", 0.8, 101, Some(0.01))];
        inputs.push(synthetic("/s/b.jpg", 0.7, 140, Some(0.4)));
        inputs.push(synthetic("/s/b2.jpg", 0.6, 141, Some(0.41)));
        let plan = plan(&inputs, &settings(DuplicateRatio::Less));
        assert_eq!(kept(&plan), vec!["/s/a.jpg", "/s/b.jpg"]);
        assert_eq!(by_path(&plan, "/s/b.jpg").reason, CullReason::KeptInGroup);
        assert_eq!(by_path(&plan, "/s/b.jpg").best_path.as_deref(), Some("/s/a.jpg"));
        assert!(by_path(&plan, "/s/b.jpg").factors.iter().any(|f| f.id == "distinct"));
        // the near copy of the second pose names the pose it copies, not the set's best
        let copy = by_path(&plan, "/s/b2.jpg");
        assert_eq!(copy.reason, CullReason::DuplicateOf);
        assert_eq!(copy.best_path.as_deref(), Some("/s/b.jpg"));
        // More keeps only the best of the set
        assert_eq!(kept(&super::plan(&inputs, &settings(DuplicateRatio::More))), vec!["/s/a.jpg"]);
    }

    #[test]
    fn both_tests_must_agree_that_a_frame_differs() {
        // far in CLIP but the same colors (a different pose against the same sky), and the
        // reverse: close in CLIP with a changed exposure. Neither is clearly different.
        let inputs = vec![synthetic("/s/a.jpg", 0.9, 100, Some(0.0)), synthetic("/s/pose.jpg", 0.8, 100, Some(0.4)), synthetic("/s/exposure.jpg", 0.7, 140, Some(0.01))];
        assert_eq!(kept(&plan(&inputs, &settings(DuplicateRatio::Less))), vec!["/s/a.jpg"]);
    }

    #[test]
    fn the_cap_limits_a_set_of_distinct_frames() {
        // ten frames all clearly different from each other: Moderate keeps ceil(10 * 0.2) = 2
        let inputs: Vec<Input> = (0..10).map(|i| synthetic(&format!("/s/f{i}.jpg"), 0.9 - i as f64 * 0.01, 20 + i as u8 * 20, Some(i as f32 * 0.5))).collect();
        let plan = plan(&inputs, &settings(DuplicateRatio::Moderate));
        assert_eq!(kept(&plan), vec!["/s/f0.jpg", "/s/f1.jpg"]);
        let capped = by_path(&plan, "/s/f2.jpg");
        assert_eq!(capped.reason, CullReason::DuplicateOf);
        let why = capped.factors.iter().find(|f| f.id == "duplicate").unwrap();
        assert!(why.detail.starts_with("Different enough, but the set keeps at most 2 frames"), "{}", why.detail);
        // Less allows ceil(10 * 0.35) = 4
        assert_eq!(kept(&super::plan(&inputs, &settings(DuplicateRatio::Less))).len(), 4);
    }

    #[test]
    fn without_embeddings_the_color_layout_decides() {
        // Moderate wants a layout distance above 0.04 (about 10 of 255) with no embeddings
        let inputs = vec![
            synthetic("/s/a.jpg", 0.9, 100, None),
            synthetic("/s/near.jpg", 0.8, 106, None),
            synthetic("/s/far.jpg", 0.7, 130, None),
            synthetic("/s/n2.jpg", 0.6, 101, None),
            synthetic("/s/n3.jpg", 0.5, 99, None),
            synthetic("/s/n4.jpg", 0.4, 102, None),
        ];
        let plan = plan(&inputs, &settings(DuplicateRatio::Moderate));
        assert_eq!(kept(&plan), vec!["/s/a.jpg", "/s/far.jpg"]);
        let why = by_path(&plan, "/s/near.jpg").factors.iter().find(|f| f.id == "duplicate").unwrap().detail.clone();
        assert!(why.contains("colors differ by 2%"), "{why}");
    }

    #[test]
    fn factors_carry_their_id_variant_and_numbers_for_the_page_to_word() {
        let inputs = vec![
            synthetic("/s/a.jpg", 0.9, 100, None),
            synthetic("/s/near.jpg", 0.8, 106, None),
            synthetic("/s/far.jpg", 0.7, 130, None),
        ];
        let plan = plan(&inputs, &settings(DuplicateRatio::Moderate));
        let dup = by_path(&plan, "/s/near.jpg").factors.iter().find(|f| f.id == "duplicate").unwrap().clone();
        assert_eq!((dup.variant.as_str(), dup.args["name"].as_str(), dup.args["alikeKind"].as_str(), dup.args["numAlike"].as_str()), ("", "a.jpg", "colors", "2"));
        assert!(dup.args["numOwn"].parse::<f64>().is_ok() && dup.args["numNear"].parse::<f64>().is_ok());
        let merit = by_path(&plan, "/s/far.jpg").factors.iter().find(|f| f.id == "merit").unwrap().clone();
        for key in ["numMerit", "numCrisp", "numCenter", "numTone"] {
            assert!(merit.args[key].parse::<f64>().is_ok(), "{key}");
        }
    }

    #[test]
    fn equal_scores_break_ties_by_input_order() {
        let mut inputs = near_identical_burst();
        for i in &mut inputs {
            i.reading.merit = 0.5;
        }
        let first = plan(&inputs, &settings(DuplicateRatio::Moderate));
        assert_eq!(kept(&first), vec!["/s/f0.jpg"]);
        let again = plan(&inputs, &settings(DuplicateRatio::Moderate));
        assert_eq!(kept(&first), kept(&again));
    }

    #[test]
    fn a_single_blurry_frame_is_rejected_with_its_region() {
        let heavy = imageops::blur(&sharp_scene(320, 240, 0), 6.0);
        let inputs = vec![input("/s/blur.jpg", features_of(&heavy)), input("/s/ok.jpg", features_of(&other_scene()))];
        let settings = CullSettings::default();
        let plan = plan(&inputs, &settings);
        let p = by_path(&plan, "/s/blur.jpg");
        assert_eq!((p.proposed, p.reason), (CullStatus::Reject, CullReason::Blurry));
        // a blurred flat frame has no textured area to point at, so it names none; one that has is passed on
        assert!(p.soft_spot.is_none());
        let mut spotted = vec![input("/s/blur.jpg", features_of(&heavy)), input("/s/ok.jpg", features_of(&other_scene()))];
        spotted[0].reading.soft_patch = Some(Patch { left: 0.1, top: 0.2, width: 0.25, height: 0.25 });
        let spotted = super::plan(&spotted, &settings);
        assert_eq!(by_path(&spotted, "/s/blur.jpg").soft_spot, Some(Patch { left: 0.1, top: 0.2, width: 0.25, height: 0.25 }));
        assert!(by_path(&spotted, "/s/ok.jpg").soft_spot.is_none(), "only a frame rejected as soft carries a spot");
        assert!(p.factors.iter().any(|f| f.id == "crispness" && f.impact == "reject"));
        // a crisp frame is not rejected, and the stricter the step the more are
        assert_eq!(by_path(&super::plan(&[input("/s/crisp.jpg", features_of(&sharp_scene(320, 240, 0)))], &settings), "/s/crisp.jpg").proposed, CullStatus::Keep);
        assert!(CullSettings { blur_step: 7, ..settings.clone() }.blur_limit() > CullSettings { blur_step: 1, ..settings.clone() }.blur_limit());
        let off = super::plan(&inputs, &CullSettings { reject_blurry: false, ..settings });
        assert_eq!(by_path(&off, "/s/blur.jpg").proposed, CullStatus::Keep);
    }

    #[test]
    fn grouping_can_be_turned_off() {
        let settings = CullSettings { group_look_alikes: false, reject_blurry: false, ..Default::default() };
        assert!(plan(&burst(), &settings).iter().all(|p| p.proposed == CullStatus::Keep && p.group.is_none()));
    }

    #[test]
    fn highlights_are_the_best_share_of_the_keepers() {
        let sharp = sharp_scene(160, 120, 0);
        let inputs: Vec<Input> = (0..10)
            .map(|i| {
                // ten different scenes, so none groups
                let scene = RgbImage::from_fn(160, 120, |x, y| {
                    let cell = (4 + i * 3) as u32;
                    let v = if ((x / cell) + (y / cell)).is_multiple_of(2) { 30 } else { 220 };
                    Rgb([v, v, v])
                });
                let _ = &sharp;
                input(&format!("/s/h{i}.jpg"), features_of(&scene))
            })
            .collect();
        let settings = CullSettings { group_look_alikes: false, reject_blurry: false, highlight_percent: 30, ..Default::default() };
        let plan = plan(&inputs, &settings);
        let highlights: Vec<&Planned> = plan.iter().filter(|p| p.highlight).collect();
        assert_eq!(highlights.len(), 3);
        let lowest = highlights.iter().map(|p| p.merit).fold(f64::INFINITY, f64::min);
        assert!(plan.iter().filter(|p| !p.highlight).all(|p| p.merit <= lowest));
        let none = super::plan(&inputs, &CullSettings { highlight_percent: 0, ..settings });
        assert!(none.iter().all(|p| !p.highlight));
    }

    #[test]
    fn rejects_are_never_highlights() {
        let settings = CullSettings { highlight_percent: 100, duplicate_ratio: DuplicateRatio::More, ..Default::default() };
        let plan = plan(&burst(), &settings);
        assert!(plan.iter().all(|p| p.highlight == (p.proposed == CullStatus::Keep)));
    }

    #[test]
    fn the_mode_decides_whether_time_is_used() {
        let sharp = textured_scene(320, 240, 0);
        let mut timed = vec![
            input("/s/a.jpg", features_of(&sharp)),
            input("/s/b.jpg", features_of(&imageops::blur(&sharp, 1.2))),
            input("/s/u.jpg", features_of(&other_scene())),
        ];
        for (i, t) in [1_700_000_000, 1_700_000_001, 1_700_000_002].into_iter().enumerate() {
            timed[i].captured = Some(t);
        }
        let settings = |mode| CullSettings { similarity_mode: mode, duplicate_ratio: DuplicateRatio::More, reject_blurry: false, ..Default::default() };
        let sets = |inputs: &[Input], mode| plan(inputs, &settings(mode)).iter().filter_map(|p| p.group).collect::<Vec<_>>();
        assert_eq!(sets(&timed, SimilarityMode::Layout), vec![1, 1], "a and b are one set; the other scene is out");
        // far apart in time, the same two frames are not a set in any tier (the hash tier also keeps
        // to the ceiling); with no time on one of them they are again
        timed.pop();
        timed[1].captured = Some(1_700_009_000);
        assert!(sets(&timed, SimilarityMode::Layout).is_empty());
        assert!(sets(&timed, SimilarityMode::Hash).is_empty());
        timed[1].captured = None;
        assert_eq!(sets(&timed, SimilarityMode::Hash), vec![1, 1]);
    }

    #[test]
    fn settings_fill_their_defaults_and_keep_steps_in_range() {
        let s: CullSettings = serde_json::from_str(r#"{"lookAlikeStep":6}"#).unwrap();
        assert_eq!((s.look_alike_step, s.blur_step), (6, 4));
        assert_eq!(s.similarity_mode, SimilarityMode::Layout);
        assert_eq!(s.duplicate_ratio, DuplicateRatio::Moderate);
        assert_eq!(s.highlight_percent, 15);
        assert_eq!(s.shoot_type, "general");
        // a step out of range is clamped, never an index out of bounds
        let wild = CullSettings { look_alike_step: 0, blur_step: 200, ..CullSettings::default() };
        assert_eq!((wild.look_alike_index(), wild.blur_limit()), (0, BLUR_STEPS[6]));
        // the default blur step is the fourth, as the slider's default
        assert_eq!(CullSettings::default().blur_limit(), BLUR_STEPS[3]);
    }

    fn reading(whole: f64, peak: f64, subject: Option<f64>) -> FrameReading {
        FrameReading { crispness: whole, peak_crispness: peak, subject_crispness: subject, subject_share: subject.map(|_| 0.2), ..FrameReading::default() }
    }

    #[test]
    fn a_looked_at_subject_decides_alone() {
        let limit = BLUR_STEPS[3];
        // a sharp bird on a smooth background: the whole frame is soft, the subject is not
        assert_eq!(soft_verdict(&reading(limit * 0.3, limit * 0.3, Some(limit * 4.0)), limit, SubjectFocus::All), None);
        // a soft bird on a busy background: the whole frame is sharp, the subject is not
        assert_eq!(soft_verdict(&reading(limit * 8.0, limit * 12.0, Some(limit * 0.2)), limit, SubjectFocus::All), Some(SoftWhy::Subject(limit * 0.2)));
    }

    #[test]
    fn a_stored_subject_reading_is_used_only_as_far_as_this_run_looks_at_the_subject() {
        let limit = BLUR_STEPS[3];
        // a reading an All run left: the whole frame is sharp (8x), its subject soft
        let all_run = reading(limit * 8.0, limit * 12.0, Some(limit * 0.2));
        assert_eq!(soft_verdict(&all_run, limit, SubjectFocus::All), Some(SoftWhy::Subject(limit * 0.2)));
        // Rescue would not have looked at a frame the whole frame calls sharp, and Off never does
        assert_eq!(soft_verdict(&all_run, limit, SubjectFocus::Rescue), None);
        assert_eq!(soft_verdict(&all_run, limit, SubjectFocus::Off), None);
        // a soft whole frame is looked at by Rescue, and Off keeps the whole-frame verdict
        let rescued = reading(limit * 0.3, limit * 0.3, Some(limit * 4.0));
        assert_eq!(soft_verdict(&rescued, limit, SubjectFocus::Rescue), None);
        assert_eq!(soft_verdict(&rescued, limit, SubjectFocus::Off), Some(SoftWhy::Whole(limit * 0.3)));
    }

    #[test]
    fn the_subjects_merit_ranks_frames_only_in_a_run_that_looked_at_every_photo() {
        let mut r = reading(100.0, 100.0, Some(300.0));
        r.merit = 0.3;
        r.subject_merit = Some(0.8);
        assert_eq!(r.ranked(SubjectFocus::All), 0.8);
        assert_eq!(r.ranked(SubjectFocus::Rescue), 0.3);
        assert_eq!(r.ranked(SubjectFocus::Off), 0.3);
        // the stored whole-frame merit is never replaced
        assert_eq!(r.merit, 0.3);
    }

    #[test]
    fn without_a_subject_the_whole_frame_and_its_sharpest_blocks_decide() {
        let limit = BLUR_STEPS[3];
        assert_eq!(soft_verdict(&reading(limit * 0.3, limit * 0.4, None), limit, SubjectFocus::All), Some(SoftWhy::Whole(limit * 0.3)));
        // soft overall, but a crisp area somewhere: a smooth backdrop behind a sharp subject
        assert_eq!(soft_verdict(&reading(limit * 0.3, limit * 5.0, None), limit, SubjectFocus::All), None);
        assert_eq!(soft_verdict(&reading(limit * 2.0, 0.0, None), limit, SubjectFocus::All), None);
        // a reading stored before the peak existed has none, and is judged as it was
        assert_eq!(soft_verdict(&reading(limit * 0.3, 0.0, None), limit, SubjectFocus::All), Some(SoftWhy::Whole(limit * 0.3)));
    }

    #[test]
    fn a_soft_subject_is_rejected_with_its_own_reason_and_box() {
        let limit = CullSettings::default().blur_limit();
        let mut r = synthetic("/s/a.jpg", 0.5, 100, None);
        r.reading = reading(limit * 8.0, limit * 12.0, Some(limit * 0.2));
        r.reading.subject_box = Some(Patch { left: 0.2, top: 0.3, width: 0.4, height: 0.4 });
        let planned = plan(&[r], &CullSettings { group_look_alikes: false, subject_focus: SubjectFocus::All, ..Default::default() });
        let d = &planned[0];
        assert_eq!((d.proposed, d.reason), (CullStatus::Reject, CullReason::Blurry));
        let why = d.factors.iter().find(|f| f.id == "crispness").unwrap();
        assert_eq!(why.variant, "subject");
        assert!(why.args["numCrisp"].parse::<f64>().is_ok() && why.args["numLimit"].parse::<f64>().is_ok());
        assert_eq!(d.soft_spot, Some(Patch { left: 0.2, top: 0.3, width: 0.4, height: 0.4 }));
    }

    #[test]
    fn a_sharp_subject_keeps_a_frame_the_whole_frame_would_reject() {
        let limit = CullSettings::default().blur_limit();
        let mut r = synthetic("/s/a.jpg", 0.5, 100, None);
        r.reading = reading(limit * 0.3, limit * 0.3, Some(limit * 4.0));
        let planned = plan(&[r], &CullSettings { group_look_alikes: false, ..Default::default() });
        assert_eq!((planned[0].proposed, planned[0].reason), (CullStatus::Keep, CullReason::Unique));
    }

    #[test]
    fn the_merit_names_the_subject_only_when_the_subject_ranked_the_frame() {
        let limit = CullSettings::default().blur_limit();
        let merit = |focus| {
            let mut r = synthetic("/s/a.jpg", 0.5, 100, None);
            r.reading = reading(limit * 4.0, limit * 4.0, Some(limit * 3.0));
            r.reading.crispness_centre = limit * 5.0;
            r.reading.subject_merit = Some(0.8);
            let planned = plan(&[r], &CullSettings { group_look_alikes: false, subject_focus: focus, ..Default::default() });
            planned[0].factors.iter().find(|f| f.id == "merit").unwrap().clone()
        };
        let all = merit(SubjectFocus::All);
        assert_eq!((all.variant.as_str(), all.args["numMerit"].as_str()), ("subject", "0.80"));
        assert_eq!(all.args["numCenter"], format!("{:.0}", limit * 3.0));
        let rescue = merit(SubjectFocus::Rescue);
        assert_eq!(rescue.variant, "");
        assert_eq!(rescue.args["numCenter"], format!("{:.0}", limit * 5.0));
    }

    #[test]
    fn the_subject_setting_is_read_from_an_older_session_as_the_default() {
        let old: CullSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(old.subject_focus, SubjectFocus::Rescue);
        let all: CullSettings = serde_json::from_str(r#"{"subjectFocus":"all"}"#).unwrap();
        assert_eq!(all.subject_focus, SubjectFocus::All);
    }

    #[test]
    fn closed_eyes_reject_a_keeper_with_their_own_reason_and_never_a_blurry_one() {
        let settings = CullSettings { group_look_alikes: false, highlight_percent: 0, reject_closed_eyes: true, ..Default::default() };
        let heavy = imageops::blur(&sharp_scene(320, 240, 0), 6.0);
        let inputs = vec![
            input("/p/sharp-open.jpg", features_of(&sharp_scene(320, 240, 0))),
            input("/p/sharp-closed.jpg", features_of(&sharp_scene(320, 240, 0))),
            input("/p/blurry-closed.jpg", features_of(&heavy)),
        ];
        let none = plan_with_eyes(&inputs, &settings, &[]);
        let blurry_reason = none[2].reason;
        let got = plan_with_eyes(&inputs, &settings, &[Some(EyeFinding::Open(0.9)), Some(EyeFinding::Closed(0.0)), Some(EyeFinding::Closed(0.0))]);
        assert_eq!((got[0].proposed, got[0].reason), (CullStatus::Keep, CullReason::Unique));
        assert_eq!((got[1].proposed, got[1].reason), (CullStatus::Reject, CullReason::ClosedEyes));
        assert_eq!(got[1].factors[0].id, "eyes");
        assert_eq!(got[2].reason, blurry_reason, "a photo another criterion rejected keeps that reason");
        // the check off: nothing is rejected for eyes
        let off = plan_with_eyes(&inputs, &CullSettings { reject_closed_eyes: false, ..settings.clone() }, &[Some(EyeFinding::Open(0.9)), Some(EyeFinding::Closed(0.0)), Some(EyeFinding::Closed(0.0))]);
        assert_eq!(off[1].reason, CullReason::Unique);
    }

    #[test]
    fn a_kept_photo_says_why_its_eyes_did_not_reject_it() {
        let settings = CullSettings { group_look_alikes: false, highlight_percent: 0, reject_closed_eyes: true, reject_blurry: false, ..Default::default() };
        let inputs: Vec<Input> = (0..7).map(|n| input(&format!("/p/{n}.jpg"), features_of(&sharp_scene(320, 240, n)))).collect();
        let eyes = [Some(EyeFinding::Open(0.91)), Some(EyeFinding::NoFace), Some(EyeFinding::Small(88.0)), Some(EyeFinding::Turned(0.41)), Some(EyeFinding::Tilted), Some(EyeFinding::Unreadable), Some(EyeFinding::Unchecked)];
        let got = plan_with_eyes(&inputs, &settings, &eyes);
        let why: Vec<(String, String)> = got.iter().map(|p| {
            assert_eq!(p.proposed, CullStatus::Keep);
            let f = p.factors.iter().find(|f| f.id == "eyesCheck").expect("an eyes line");
            assert_eq!(f.impact, "context");
            (f.variant.clone(), f.args.values().cloned().collect::<Vec<_>>().join(","))
        }).collect();
        let variants: Vec<&str> = why.iter().map(|w| w.0.as_str()).collect();
        assert_eq!(variants, ["open", "noFace", "small", "turned", "tilted", "unreadable", "unchecked"]);
        assert_eq!(why[0].1, "0.91");
        assert!(why[2].1.contains("88") && why[2].1.contains("150"), "the size it saw and the least it reads: {}", why[2].1);
        // a photo the check was not asked about says nothing about eyes, and the check off says nothing at all
        let none = plan_with_eyes(&inputs, &settings, &[None, None, None, None, None, None, None]);
        assert!(none.iter().all(|p| p.factors.iter().all(|f| !f.id.starts_with("eyes"))));
        let off = plan_with_eyes(&inputs, &CullSettings { reject_closed_eyes: false, ..settings }, &eyes);
        assert!(off.iter().all(|p| p.factors.iter().all(|f| !f.id.starts_with("eyes"))));
    }

    #[test]
    fn closed_eyes_that_stay_because_the_set_needs_a_frame_say_so() {
        let settings = CullSettings { reject_closed_eyes: true, highlight_percent: 0, duplicate_ratio: DuplicateRatio::More, reject_blurry: false, similarity_mode: SimilarityMode::Hash, look_alike_step: 7, ..Default::default() };
        let inputs = vec![synthetic("/p/a.jpg", 0.9, 128, None), synthetic("/p/b.jpg", 0.5, 128, None)];
        let got = plan_with_eyes(&inputs, &settings, &[Some(EyeFinding::Closed(0.02)), None]);
        assert_eq!(got[0].proposed, CullStatus::Keep);
        let f = got[0].factors.iter().find(|f| f.id == "closedKept").expect("the closed-eyes-but-kept line");
        assert_eq!((f.variant.as_str(), f.args.get("numScore").map(String::as_str)), ("alone", Some("0.02")), "no other frame was checked");
        // the other frame was looked at and its eyes are closed too: the line says one frame was checked
        let looked = plan_with_eyes(&inputs, &settings, &[Some(EyeFinding::Closed(0.02)), Some(EyeFinding::Closed(0.01))]);
        let f = looked[0].factors.iter().find(|f| f.id == "closedKept").unwrap();
        assert_eq!((f.variant.as_str(), f.args.get("numChecked").map(String::as_str)), ("checked", Some("1")));
    }

    #[test]
    fn an_open_eyed_duplicate_takes_over_a_set_whose_best_has_closed_eyes() {
        let settings = CullSettings { reject_closed_eyes: true, highlight_percent: 0, duplicate_ratio: DuplicateRatio::More, reject_blurry: false, similarity_mode: SimilarityMode::Hash, look_alike_step: 7, ..Default::default() };
        let inputs = vec![synthetic("/p/a.jpg", 0.9, 128, None), synthetic("/p/b.jpg", 0.7, 128, None), synthetic("/p/c.jpg", 0.5, 128, None)];
        let base = plan_with_eyes(&inputs, &settings, &[]);
        assert_eq!((base[0].reason, base[1].reason, base[2].reason), (CullReason::BestInGroup, CullReason::DuplicateOf, CullReason::DuplicateOf));
        // the best has closed eyes, b was not checked (unknown) and c has open eyes: c takes over, a is rejected for its eyes
        let got = plan_with_eyes(&inputs, &settings, &[Some(EyeFinding::Closed(0.0)), None, Some(EyeFinding::Open(0.9))]);
        assert_eq!((got[0].proposed, got[0].reason), (CullStatus::Reject, CullReason::ClosedEyes));
        assert_eq!((got[2].proposed, got[2].reason, got[2].best_path.clone()), (CullStatus::Keep, CullReason::BestInGroup, None));
        assert_eq!(got[2].factors[0].id, "eyesOpen");
        assert_eq!((got[1].proposed, got[1].reason), (CullStatus::Reject, CullReason::DuplicateOf));
        assert_eq!(got[1].best_path.as_deref(), Some("/p/c.jpg"), "the duplicates now lost to the new best");
        assert_eq!(got[0].best_path.as_deref(), Some("/p/c.jpg"));
        // nothing open to take over: the best closed frame stays
        let none = plan_with_eyes(&inputs, &settings, &[Some(EyeFinding::Closed(0.0)), None, None]);
        assert_eq!((none[0].proposed, none[0].reason), (CullStatus::Keep, CullReason::BestInGroup));
        assert_eq!(none.iter().filter(|p| p.proposed == CullStatus::Keep).count(), 1);
    }

    #[test]
    fn no_duplicate_is_left_pointing_at_a_frame_rejected_for_its_eyes() {
        // two poses, each with a near copy: b is kept as its own pose and b2 lost to it
        let inputs = vec![synthetic("/s/a.jpg", 0.9, 100, Some(0.0)), synthetic("/s/a2.jpg", 0.8, 101, Some(0.01)), synthetic("/s/b.jpg", 0.7, 140, Some(0.4)), synthetic("/s/b2.jpg", 0.6, 141, Some(0.41))];
        let settings = CullSettings { reject_closed_eyes: true, ..settings(DuplicateRatio::Less) };
        let base = plan_with_eyes(&inputs, &settings, &[]);
        assert_eq!(by_path(&base, "/s/b2.jpg").best_path.as_deref(), Some("/s/b.jpg"));
        // b, the second pose, has closed eyes and goes; its copy then lost to the set's best
        let got = plan_with_eyes(&inputs, &settings, &[Some(EyeFinding::Open(0.9)), None, Some(EyeFinding::Closed(0.0)), None]);
        assert_eq!((by_path(&got, "/s/b.jpg").proposed, by_path(&got, "/s/b.jpg").reason), (CullStatus::Reject, CullReason::ClosedEyes));
        let copy = by_path(&got, "/s/b2.jpg");
        assert_eq!((copy.proposed, copy.reason), (CullStatus::Reject, CullReason::DuplicateOf));
        assert_eq!(copy.best_path.as_deref(), Some("/s/a.jpg"), "it must not name a frame that is itself rejected");
    }

    #[test]
    fn a_closed_eyed_best_gives_the_set_to_the_keeper_that_stays() {
        let settings = CullSettings { reject_closed_eyes: true, highlight_percent: 0, duplicate_ratio: DuplicateRatio::Less, reject_blurry: false, similarity_mode: SimilarityMode::Hash, look_alike_step: 7, ..Default::default() };
        let inputs: Vec<Input> = (0..4).map(|n| synthetic(&format!("/p/{n}.jpg"), 0.9 - 0.1 * n as f64, 128, Some(n as f32 * 0.9))).collect();
        let base = plan_with_eyes(&inputs, &settings, &[]);
        let keepers: Vec<usize> = (0..4).filter(|&i| base[i].proposed == CullStatus::Keep).collect();
        if keepers.len() >= 2 && base[0].reason == CullReason::BestInGroup {
            let mut eyes = vec![None; 4];
            eyes[0] = Some(EyeFinding::Closed(0.0));
            let got = plan_with_eyes(&inputs, &settings, &eyes);
            assert_eq!(got[0].reason, CullReason::ClosedEyes);
            assert_eq!(got.iter().filter(|p| p.reason == CullReason::BestInGroup).count(), 1, "the set still has one Best");
        }
    }

    #[test]
    fn a_set_keeps_a_frame_when_every_keeper_has_closed_eyes() {
        let settings = CullSettings { reject_closed_eyes: true, highlight_percent: 0, duplicate_ratio: DuplicateRatio::More, reject_blurry: false, similarity_mode: SimilarityMode::Hash, look_alike_step: 7, ..Default::default() };
        let inputs = vec![synthetic("/p/a.jpg", 0.9, 128, None), synthetic("/p/b.jpg", 0.5, 128, None)];
        let base = plan_with_eyes(&inputs, &settings, &[]);
        assert!(base.iter().any(|p| p.group.is_some()), "the two identical frames form a set");
        let got = plan_with_eyes(&inputs, &settings, &[Some(EyeFinding::Closed(0.0)), Some(EyeFinding::Closed(0.0))]);
        assert_eq!(got.iter().filter(|p| p.proposed == CullStatus::Keep).count(), 1, "the set keeps its best frame");
        assert!(got.iter().all(|p| p.reason != CullReason::ClosedEyes), "the only keeper is not rejected, the other is a duplicate");
    }

    #[test]
    fn starred_frame_takes_over_set_when_best_has_closed_eyes() {
        let settings = CullSettings { reject_closed_eyes: true, highlight_percent: 0, duplicate_ratio: DuplicateRatio::More, reject_blurry: false, similarity_mode: SimilarityMode::Hash, look_alike_step: 7, ..Default::default() };
        let mut starred = synthetic("/p/b_starred.jpg", 0.6, 128, None);
        starred.starred = true;
        let inputs = vec![synthetic("/p/a_best.jpg", 0.9, 128, None), starred, synthetic("/p/c_dup.jpg", 0.4, 128, None)];
        let base = plan_with_eyes(&inputs, &settings, &[]);
        assert_eq!((base[0].reason, base[1].reason, base[2].reason), (CullReason::BestInGroup, CullReason::Starred, CullReason::DuplicateOf));
        // Even if the eye check reports Closed for the starred frame, starred ignores eyes and takes over as BestInGroup
        let got = plan_with_eyes(&inputs, &settings, &[Some(EyeFinding::Closed(0.0)), Some(EyeFinding::Closed(0.0)), None]);
        assert_eq!((got[0].proposed, got[0].reason, got[0].best_path.as_deref()), (CullStatus::Reject, CullReason::ClosedEyes, Some("/p/b_starred.jpg")));
        assert_eq!((got[1].proposed, got[1].reason, got[1].best_path.as_deref()), (CullStatus::Keep, CullReason::BestInGroup, None));
        assert_eq!((got[2].proposed, got[2].reason, got[2].best_path.as_deref()), (CullStatus::Reject, CullReason::DuplicateOf, Some("/p/b_starred.jpg")));
    }
}
