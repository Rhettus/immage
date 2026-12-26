// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Two-step grouping of look-alike photos for Auto Cull.
//!
//! The first step judges every pair of photos on the picture alone: a logistic score built from
//! the CLIP cosine (when both photos have an embedding), the color-layout distance, the distance
//! of a gradient hash and the distance of a coarse color histogram. The score is time-free, so a
//! photo with no capture time is judged by the same rule as one with a time.
//!
//! The second step adds what the clock says. A same-second pair gets a large bonus, a pair
//! minutes apart a penalty, and a pair further apart than the step's ceiling can never join. A
//! pair with an unknown time on either side gets no bonus at all. The sum is the pair's final
//! score.
//!
//! Sets are then formed in three moves. Candidate pairs are collected cheaply (a window along the
//! timeline for timed photos, nearest neighbors or hash buckets for untimed ones) and joined into
//! blocks; inside a block every pair is scored and sets grow by merging the two closest sets, a
//! merge being refused unless the result keeps its weakest pair, its mean pair and every member's
//! score against the set's medoid above their limits. That is what stops chaining: a photo cannot
//! ride into a set on a single good pair. A last pass joins sets that touch in time and whose
//! boundary frames agree.
//!
//! The module depends on no analysis type of the app: it takes the plain bytes of a layout and a
//! hash, and gives back lists of indices.
//!
//! The layout-based features are derived from the 192-byte color layout (8x8 cells of mean R, G and
//! B) that is stored with each analysis, and the color histogram is stored beside it
//! (`histogram_of_rgb`, taken on the same 64x64 picture). The weights below were fitted on features
//! computed exactly this way.
use std::cmp::Ordering;
use std::sync::atomic::{AtomicUsize, Ordering as AtomicOrdering};
use std::sync::OnceLock;

/// How look-alikes are found: `Hash` scores a pair by the fingerprint only, `Layout` by
/// the layout-derived features, `Clip` also by the CLIP cosine when both photos have an embedding.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tier {
    Hash,
    Layout,
    Clip,
}

/// One photo as the grouping sees it.
pub struct Item<'a> {
    pub quality: f64,
    /// the bytes of the fingerprint (any fixed length; photos of another length are not
    /// compared by hash)
    pub hash: &'a [u8],
    /// the 192-byte color layout; a layout of another length makes the photo unlike everything
    pub layout: &'a [u8],
    /// the capture time in whole seconds, or None when the file has none
    pub captured: Option<i64>,
    pub embedding: Option<&'a [f32]>,
    /// the 64-byte color histogram of the analyzed picture (`histogram_of_rgb`); without it the
    /// histogram of the layout's 64 cells stands in, which is coarser and loses some accuracy
    pub histogram: Option<&'a [u8]>,
    /// breaks every tie, so the result never depends on the order of the input
    pub path: &'a str,
}

/// One set of look-alikes: indices into the input, best quality first.
#[derive(Debug, Clone, PartialEq)]
pub struct Group {
    pub members: Vec<usize>,
}

/// What one position of the slider asks: the score the sets must hold (`tau`) and the longest gap
/// in seconds across which two photos may ever join (`ceil`).
#[derive(Clone, Copy, Debug)]
pub struct Step {
    pub tau: f32,
    pub ceil: i64,
}

/// the seven positions of "How alike photos must be"; the first is the strictest
pub const STEPS: [Step; 7] = [
    Step { tau: 0.5, ceil: 120 },
    Step { tau: 0.0, ceil: 300 },
    Step { tau: -0.4, ceil: 600 },
    Step { tau: -0.75, ceil: 600 },
    Step { tau: -1.0, ceil: 900 },
    Step { tau: -1.25, ceil: 1200 },
    Step { tau: -1.4, ceil: 1800 },
];
pub const DEFAULT_STEP: usize = 3;

/// The fingerprint distances (of `cull_measure::FINGERPRINT_BITS`) that sit on the seven steps in
/// the `Hash` tier. Placed on the 400 birds_test photos with hand-made sets: a fingerprint is within
/// 14 bits of its set-mates in half the cases and within 27 bits of a photo of another set in one
/// case in twenty, so the loosest steps trade precision for recall quickly (that is what makes the
/// tier the fast, less accurate one). Pair-level precision/recall of the sets: step 1 .95/.42,
/// step 4 .89/.67, step 5 .85/.81, step 7 .59/.89.
const HASH_BITS: [u32; 7] = [4, 7, 11, 15, 19, 24, 32];

// the weights of the first step, fitted by logistic regression on 400 photos with a hand-made
// ground truth: [cosine, layout L1, hash hamming / 112, histogram total variation] and a bias
const W_CLIP: [f32; 4] = [6.0935, -6.6257, -5.3650, -3.7085];
const B_CLIP: f32 = -4.7238;
const W_PLAIN: [f32; 4] = [0.0, -7.6417, -6.5349, -4.0787];
const B_PLAIN: f32 = 1.3226;

/// how far below `tau` a single pair of a set may fall (the weakest-pair limit), and how far above
/// `tau` the boundary frames of two time-adjacent sets must score to be bridged
const DL: f32 = 2.0;
const TB: f32 = 2.0;
/// the biggest block scored pairwise, and the biggest union a bridge may make
const BLOCK_CAP: usize = 400;
/// how many photos ahead of one in time order it is compared with at most
const WINDOW: usize = 400;
/// the nearest neighbors of an untimed photo
const UNTIMED_NEIGHBOURS: usize = 20;
/// the level a too-big block's edges are raised by
const LEVEL_STEP: f32 = 0.25;
/// how many times the photos left out of a split block are grouped again
const MAX_ROUNDS: usize = 6;
/// the length of the runs a block is cut into when its edges cannot be thinned apart
const CHUNK_RUN: usize = 200;
/// a hash is cut into bands of this many bytes for bucketing untimed photos
const BAND_BYTES: usize = 1;
/// untimed photos without an embedding are compared with every photo when that is at most this
/// many pairs, else by hash buckets
const EXHAUSTIVE_LIMIT: usize = 100_000_000;
const BUCKET_SPAN: usize = 16;

const CELLS: usize = 64;
pub const LAYOUT_LEN: usize = CELLS * 3;
/// times before 1990 or after 2100 (a camera clock never set) are not trusted
const PLAUSIBLE: std::ops::RangeInclusive<i64> = 631_152_000..=4_102_444_800;
/// a set of timed photos that all carry one and the same second is a broken clock, but only
/// believed so from this many photos
const SAME_SECOND_DISTRUST: usize = 20;

/// The 4x4x4 color histogram of an RGB picture (interleaved bytes), each bin as 0-255 of the
/// pixels' share. Compute it from the same small picture the layout is taken from and store it
/// beside the layout.
pub fn histogram_of_rgb(rgb: &[u8]) -> [u8; CELLS] {
    let mut counts = [0u32; CELLS];
    for p in rgb.as_chunks::<3>().0 {
        counts[usize::from(p[0] >> 6) * 16 + usize::from(p[1] >> 6) * 4 + usize::from(p[2] >> 6)] += 1;
    }
    let total = counts.iter().sum::<u32>().max(1) as f32;
    counts.map(|c| (c as f32 * 255.0 / total).round() as u8)
}

/// Numeric-aware, case-insensitive comparison of two paths (`img2` before `img10`).
pub fn natural_cmp(a: &str, b: &str) -> Ordering {
    fn chunks(s: &str) -> Vec<(bool, String)> {
        let mut out: Vec<(bool, String)> = Vec::new();
        for c in s.chars() {
            let digit = c.is_ascii_digit();
            match out.last_mut() {
                Some((d, text)) if *d == digit => text.extend(c.to_lowercase()),
                _ => out.push((digit, c.to_lowercase().collect())),
            }
        }
        out
    }
    let (x, y) = (chunks(a), chunks(b));
    for ((xd, xt), (yd, yt)) in x.iter().zip(&y) {
        let order = if *xd && *yd {
            let (xt, yt) = (xt.trim_start_matches('0'), yt.trim_start_matches('0'));
            xt.len().cmp(&yt.len()).then_with(|| xt.cmp(yt))
        } else {
            xt.cmp(yt)
        };
        if order != Ordering::Equal {
            return order;
        }
    }
    x.len().cmp(&y.len()).then_with(|| a.cmp(b))
}

/// The time bonus (log-odds) for photos `gap` seconds apart; minus infinity past the ceiling.
fn bonus(gap: i64, ceil: i64) -> f32 {
    if gap > ceil {
        f32::NEG_INFINITY
    } else if gap <= 1 {
        4.0
    } else if gap <= 5 {
        3.5
    } else if gap <= 30 {
        0.0
    } else if gap <= 120 {
        -2.0
    } else if gap <= 600 {
        -3.0
    } else {
        -4.0
    }
}

/// The score of a pair that only has the fingerprint: the score of the step whose distance it is
/// at (`HASH_BITS`), interpolated along the log of the distance between steps (at step 4 a pair 15
/// bits apart sits exactly on the limit). Beyond the last step the score falls steeply.
fn hash_score(bits: u32) -> f32 {
    static TABLE: OnceLock<Vec<f32>> = OnceLock::new();
    let table = TABLE.get_or_init(|| {
        let xs: Vec<f32> = HASH_BITS.iter().map(|&b| ((b + 1) as f32).ln()).collect();
        (0..=1024u32)
            .map(|bits| {
                let x = ((bits + 1) as f32).ln();
                if x <= xs[0] {
                    return STEPS[0].tau + 0.65 * (xs[0] - x);
                }
                if x >= xs[6] {
                    return STEPS[6].tau - 8.0 * (x - xs[6]);
                }
                let k = (0..6).find(|&k| x <= xs[k + 1]).unwrap_or(5);
                let t = (x - xs[k]) / (xs[k + 1] - xs[k]);
                STEPS[k].tau + t * (STEPS[k + 1].tau - STEPS[k].tau)
            })
            .collect()
    });
    table.get(bits as usize).copied().unwrap_or(-20.0)
}

fn dot(a: &[f32], b: &[f32]) -> f32 {
    let mut lanes = [0.0f32; 8];
    let ((ca, ra), (cb, rb)) = (a.as_chunks::<8>(), b.as_chunks::<8>());
    for (x, y) in ca.iter().zip(cb) {
        for k in 0..8 {
            lanes[k] += x[k] * y[k];
        }
    }
    let tail: f32 = ra.iter().zip(rb).map(|(x, y)| x * y).sum();
    lanes.iter().sum::<f32>() + tail
}

/// Everything the scoring needs per photo, indexed by the photo's rank in natural path order.
struct Prep<'a> {
    tier: Tier,
    ceil: i64,
    layout: Vec<u8>,
    layout_ok: Vec<bool>,
    gradient: Vec<[u64; 2]>,
    hist: Vec<[u8; CELLS]>,
    hash: Vec<&'a [u8]>,
    embedding: Vec<Option<&'a [f32]>>,
    time: Vec<Option<i64>>,
}

impl<'a> Prep<'a> {
    fn new(items: &'a [Item<'a>], order: &[usize], tier: Tier, ceil: i64) -> Self {
        let n = order.len();
        let mut layout = vec![0u8; n * LAYOUT_LEN];
        let mut layout_ok = vec![false; n];
        let mut gradient = vec![[0u64; 2]; n];
        let mut hist = vec![[0u8; CELLS]; n];
        for (c, &o) in order.iter().enumerate() {
            let lay = items[o].layout;
            if lay.len() != LAYOUT_LEN {
                continue;
            }
            layout[c * LAYOUT_LEN..(c + 1) * LAYOUT_LEN].copy_from_slice(lay);
            layout_ok[c] = true;
            let gray: Vec<u16> = lay.as_chunks::<3>().0.iter().map(|p| u16::from(p[0]) + u16::from(p[1]) + u16::from(p[2])).collect();
            let mut bit = 0;
            for y in 0..8 {
                for x in 0..7 {
                    if gray[y * 8 + x + 1] > gray[y * 8 + x] {
                        gradient[c][bit / 64] |= 1 << (bit % 64);
                    }
                    bit += 1;
                }
            }
            for y in 0..7 {
                for x in 0..8 {
                    if gray[(y + 1) * 8 + x] > gray[y * 8 + x] {
                        gradient[c][bit / 64] |= 1 << (bit % 64);
                    }
                    bit += 1;
                }
            }
            hist[c] = match items[o].histogram {
                Some(h) if h.len() == CELLS => h.try_into().unwrap_or([0; CELLS]),
                _ => histogram_of_rgb(lay),
            };
        }
        // the embeddings of the first photo (in path order) that has one set the length that counts
        let dim = order.iter().filter_map(|&o| items[o].embedding).map(<[f32]>::len).find(|&l| l > 0);
        let embedding = order.iter().map(|&o| items[o].embedding.filter(|e| Some(e.len()) == dim)).collect();
        let hash_len = order.iter().map(|&o| items[o].hash.len()).find(|&l| l > 0).unwrap_or(0);
        let hash = order.iter().map(|&o| if items[o].hash.len() == hash_len { items[o].hash } else { &[][..] }).collect();
        let mut time: Vec<Option<i64>> = order.iter().map(|&o| items[o].captured.filter(|t| PLAUSIBLE.contains(t))).collect();
        let known: Vec<i64> = time.iter().flatten().copied().collect();
        if known.len() >= SAME_SECOND_DISTRUST && known.iter().all(|&t| t == known[0]) {
            time.iter_mut().for_each(|t| *t = None);
        }
        Prep { tier, ceil, layout, layout_ok, gradient, hist, hash, embedding, time }
    }

    fn hash_bits(&self, i: usize, j: usize) -> u32 {
        let (a, b) = (self.hash[i], self.hash[j]);
        if a.is_empty() || b.is_empty() {
            return 1024;
        }
        a.iter().zip(b).map(|(x, y)| (x ^ y).count_ones()).sum()
    }

    /// the pair's score from the picture alone
    fn picture_score(&self, i: usize, j: usize) -> f32 {
        if self.tier == Tier::Hash {
            return hash_score(self.hash_bits(i, j));
        }
        let (l, g, h) = if self.layout_ok[i] && self.layout_ok[j] {
            let (a, b) = (&self.layout[i * LAYOUT_LEN..(i + 1) * LAYOUT_LEN], &self.layout[j * LAYOUT_LEN..(j + 1) * LAYOUT_LEN]);
            let l: u32 = a.iter().zip(b).map(|(&x, &y)| u32::from(x.abs_diff(y))).sum();
            let g = (self.gradient[i][0] ^ self.gradient[j][0]).count_ones() + (self.gradient[i][1] ^ self.gradient[j][1]).count_ones();
            let h: u32 = self.hist[i].iter().zip(&self.hist[j]).map(|(&x, &y)| u32::from(x.abs_diff(y))).sum();
            (l as f32 / (LAYOUT_LEN as f32 * 255.0), g as f32 / 112.0, h as f32 / (2.0 * 255.0))
        } else {
            (1.0, 0.5, 1.0)
        };
        match (self.tier, self.embedding[i], self.embedding[j]) {
            (Tier::Clip, Some(a), Some(b)) => B_CLIP + W_CLIP[0] * dot(a, b) + W_CLIP[1] * l + W_CLIP[2] * g + W_CLIP[3] * h,
            _ => B_PLAIN + W_PLAIN[1] * l + W_PLAIN[2] * g + W_PLAIN[3] * h,
        }
    }

    /// the pair's final score: the picture plus the clock
    fn score(&self, i: usize, j: usize) -> f32 {
        let clock = match (self.time[i], self.time[j]) {
            (Some(a), Some(b)) => bonus((a - b).abs(), self.ceil),
            _ => 0.0,
        };
        self.picture_score(i, j) + clock
    }
}

fn worker_count() -> usize {
    std::thread::available_parallelism().map_or(2, |n| n.get()).saturating_sub(1).clamp(1, 8)
}

/// Runs `work(0..count)` on a few threads and returns the results in index order.
fn par_map<T: Send>(count: usize, work: impl Fn(usize) -> T + Sync) -> Vec<T> {
    let threads = worker_count().min(count);
    if threads <= 1 {
        return (0..count).map(work).collect();
    }
    let next = AtomicUsize::new(0);
    let mut done: Vec<(usize, T)> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..threads)
            .map(|_| {
                scope.spawn(|| {
                    let mut mine = Vec::new();
                    loop {
                        let k = next.fetch_add(1, AtomicOrdering::Relaxed);
                        if k >= count {
                            break mine;
                        }
                        mine.push((k, work(k)));
                    }
                })
            })
            .collect();
        handles.into_iter().flat_map(|h| h.join().expect("grouping worker")).collect()
    });
    done.sort_by_key(|(k, _)| *k);
    done.into_iter().map(|(_, v)| v).collect()
}

#[derive(Clone, Copy)]
struct Edge {
    a: u32,
    b: u32,
    score: f32,
}

/// pairs along the timeline: every timed photo with the ones after it within the ceiling, at most
/// `WINDOW` of them, keeping those that score at least `floor`
fn timed_edges(prep: &Prep, floor: f32) -> Vec<Edge> {
    let mut line: Vec<usize> = (0..prep.time.len()).filter(|&c| prep.time[c].is_some()).collect();
    line.sort_by_key(|&c| (prep.time[c], c));
    const CHUNK: usize = 256;
    let parts = par_map(line.len().div_ceil(CHUNK), |k| {
        let mut out = Vec::new();
        for p in k * CHUNK..((k + 1) * CHUNK).min(line.len()) {
            let a = line[p];
            let ta = prep.time[a].unwrap_or(0);
            for &b in line[p + 1..(p + 1 + WINDOW).min(line.len())].iter() {
                if prep.time[b].unwrap_or(0) - ta > prep.ceil {
                    break;
                }
                let score = prep.score(a, b);
                if score >= floor {
                    out.push(Edge { a: a.min(b) as u32, b: a.max(b) as u32, score });
                }
            }
        }
        out
    });
    parts.into_iter().flatten().collect()
}

/// pairs of an untimed photo with its likely look-alikes among every photo: the exact nearest
/// CLIP neighbors when it has an embedding, else photos sharing a band of the hash
fn untimed_edges(prep: &Prep, floor: f32) -> Vec<Edge> {
    let n = prep.time.len();
    let untimed: Vec<usize> = (0..n).filter(|&c| prep.time[c].is_none()).collect();
    if untimed.is_empty() {
        return Vec::new();
    }
    let mut pairs: Vec<(u32, u32)> = Vec::new();
    let with_clip = prep.tier == Tier::Clip;
    let embedded: Vec<usize> = (0..n).filter(|&c| prep.embedding[c].is_some()).collect();
    let (by_clip, by_hash): (Vec<usize>, Vec<usize>) = untimed.iter().partition(|&&c| with_clip && prep.embedding[c].is_some());
    const CHUNK: usize = 16;
    let parts = par_map(by_clip.len().div_ceil(CHUNK), |k| {
        let mut out = Vec::new();
        for &u in &by_clip[k * CHUNK..((k + 1) * CHUNK).min(by_clip.len())] {
            let eu = prep.embedding[u].unwrap_or(&[]);
            let mut best: Vec<(f32, usize)> = Vec::with_capacity(UNTIMED_NEIGHBOURS);
            for &v in &embedded {
                if v == u {
                    continue;
                }
                let cos = dot(eu, prep.embedding[v].unwrap_or(&[]));
                if best.len() < UNTIMED_NEIGHBOURS {
                    best.push((cos, v));
                } else {
                    // replace the weakest (lowest cosine, then highest index)
                    let w = (0..best.len()).min_by(|&x, &y| best[x].0.total_cmp(&best[y].0).then(best[y].1.cmp(&best[x].1))).unwrap_or(0);
                    if cos > best[w].0 {
                        best[w] = (cos, v);
                    }
                }
            }
            out.extend(best.into_iter().map(|(_, v)| (u.min(v) as u32, u.max(v) as u32)));
        }
        out
    });
    pairs.extend(parts.into_iter().flatten());
    let mut edges: Vec<Edge> = Vec::new();
    if !by_hash.is_empty() && by_hash.len() * n <= EXHAUSTIVE_LIMIT {
        // few enough to compare with every photo outright (the cheap features only)
        const EX_CHUNK: usize = 8;
        let parts = par_map(by_hash.len().div_ceil(EX_CHUNK), |k| {
            let mut out = Vec::new();
            for &u in &by_hash[k * EX_CHUNK..((k + 1) * EX_CHUNK).min(by_hash.len())] {
                for v in 0..n {
                    // a pair of two untimed photos is looked at once, from the earlier one
                    if v == u || (prep.time[v].is_none() && v < u) {
                        continue;
                    }
                    let score = prep.score(u, v);
                    if score >= floor {
                        out.push(Edge { a: u.min(v) as u32, b: u.max(v) as u32, score });
                    }
                }
            }
            out
        });
        edges.extend(parts.into_iter().flatten());
    } else if !by_hash.is_empty() {
        pairs.extend(hash_bucket_pairs(prep, &by_hash));
    }
    pairs.sort_unstable();
    pairs.dedup();
    const SCORE_CHUNK: usize = 4096;
    let scored = par_map(pairs.len().div_ceil(SCORE_CHUNK), |k| {
        pairs[k * SCORE_CHUNK..((k + 1) * SCORE_CHUNK).min(pairs.len())]
            .iter()
            .filter_map(|&(a, b)| {
                let score = prep.score(a as usize, b as usize);
                (score >= floor).then_some(Edge { a, b, score })
            })
            .collect::<Vec<_>>()
    });
    edges.extend(scored.into_iter().flatten());
    edges
}

/// Pairs each of `targets` with up to a few photos that share an exact band of its hash: two
/// hashes that differ in fewer bits than they have bands always share one.
fn hash_bucket_pairs(prep: &Prep, targets: &[usize]) -> Vec<(u32, u32)> {
    let n = prep.hash.len();
    let len = prep.hash.iter().map(|h| h.len()).max().unwrap_or(0);
    let mut is_target = vec![false; n];
    targets.iter().for_each(|&t| is_target[t] = true);
    let mut out = Vec::new();
    for band in 0..len / BAND_BYTES {
        let mut keyed: Vec<(u16, u32)> = (0..n)
            .filter(|&c| prep.hash[c].len() == len)
            .map(|c| {
                let h = &prep.hash[c][band * BAND_BYTES..(band + 1) * BAND_BYTES];
                (u16::from(h[0]), c as u32)
            })
            .collect();
        keyed.sort_unstable();
        let mut start = 0;
        while start < keyed.len() {
            let mut end = start + 1;
            while end < keyed.len() && keyed[end].0 == keyed[start].0 {
                end += 1;
            }
            for p in start..end {
                let u = keyed[p].1 as usize;
                if !is_target[u] {
                    continue;
                }
                let (lo, hi) = if end - start <= 2 * BUCKET_SPAN + 1 { (start, end) } else { (p.saturating_sub(BUCKET_SPAN).max(start), (p + BUCKET_SPAN + 1).min(end)) };
                for &(_, v) in &keyed[lo..hi] {
                    if v as usize != u {
                        out.push((u.min(v as usize) as u32, u.max(v as usize) as u32));
                    }
                }
            }
            start = end;
        }
    }
    out
}

/// Connected components of edge lists, with scratch arrays reused between calls.
struct Components {
    parent: Vec<u32>,
    slot: Vec<u32>,
}

impl Components {
    fn new(n: usize) -> Self {
        Components { parent: (0..n as u32).collect(), slot: vec![u32::MAX; n] }
    }
    fn find(&mut self, mut x: u32) -> u32 {
        while self.parent[x as usize] != x {
            let up = self.parent[self.parent[x as usize] as usize];
            self.parent[x as usize] = up;
            x = up;
        }
        x
    }
    /// the edge ids of `ids`, grouped by connected component, in order of first appearance
    fn split(&mut self, edges: &[Edge], ids: &[u32]) -> Vec<Vec<u32>> {
        for &e in ids {
            let ed = edges[e as usize];
            self.parent[ed.a as usize] = ed.a;
            self.parent[ed.b as usize] = ed.b;
        }
        for &e in ids {
            let ed = edges[e as usize];
            let (ra, rb) = (self.find(ed.a), self.find(ed.b));
            if ra != rb {
                self.parent[ra.max(rb) as usize] = ra.min(rb);
            }
        }
        let mut out: Vec<Vec<u32>> = Vec::new();
        for &e in ids {
            let r = self.find(edges[e as usize].a) as usize;
            if self.slot[r] == u32::MAX {
                self.slot[r] = out.len() as u32;
                out.push(Vec::new());
            }
            out[self.slot[r] as usize].push(e);
        }
        for &e in ids {
            let r = self.find(edges[e as usize].a) as usize;
            self.slot[r] = u32::MAX;
        }
        out
    }
}

fn nodes_of(edges: &[Edge], ids: &[u32]) -> Vec<u32> {
    let mut nodes: Vec<u32> = ids.iter().flat_map(|&e| [edges[e as usize].a, edges[e as usize].b]).collect();
    nodes.sort_unstable();
    nodes.dedup();
    nodes
}

/// The blocks (sorted node lists, each at most `BLOCK_CAP` photos) of the edge graph. A component
/// that is too big is looked at again with only its stronger edges, the level rising by a
/// quarter each time, until it falls apart into blocks that fit.
fn blocks(n: usize, edges: &[Edge], floor: f32, order: impl Fn(u32) -> (i64, u32)) -> (Vec<Vec<u32>>, bool) {
    let mut comps = Components::new(n);
    let all: Vec<u32> = (0..edges.len() as u32).collect();
    let mut stack: Vec<(Vec<u32>, f32)> = comps.split(edges, &all).into_iter().map(|c| (c, floor)).collect();
    drop(all);
    let mut out = Vec::new();
    let mut split = false;
    while let Some((ids, level)) = stack.pop() {
        let nodes = nodes_of(edges, &ids);
        if nodes.len() <= BLOCK_CAP {
            out.push(nodes);
            continue;
        }
        split = true;
        let level = level + LEVEL_STEP;
        let kept: Vec<u32> = ids.into_iter().filter(|&e| edges[e as usize].score >= level).collect();
        if kept.is_empty() {
            // nothing short of every edge cuts it: take it in runs along the timeline instead
            let mut run = nodes;
            run.sort_by_key(|&c| order(c));
            out.extend(run.chunks(CHUNK_RUN).map(|r| {
                let mut r = r.to_vec();
                r.sort_unstable();
                r
            }));
            continue;
        }
        drop(nodes);
        for c in comps.split(edges, &kept) {
            stack.push((c, level));
        }
    }
    (out, split)
}

/// Scores every pair of one block and grows sets by merging the closest two, refusing a merge
/// unless the union keeps its weakest pair at least `tau - DL`, its mean pair at least `tau` and
/// every member at least `tau` against the union's medoid (the member closest to the rest).
fn agglomerate(prep: &Prep, members: &[u32], tau: f32) -> Vec<Vec<u32>> {
    let m = members.len();
    let floor = tau - DL;
    let mut a = vec![f32::NEG_INFINITY; m * m];
    for p in 0..m {
        for q in p + 1..m {
            let s = prep.score(members[p] as usize, members[q] as usize);
            a[p * m + q] = s;
            a[q * m + p] = s;
        }
    }
    let mut sum: Vec<f64> = a.iter().map(|&s| f64::from(s)).collect();
    let mut min = a.clone();
    let mut count = vec![1u32; m * m];
    let mut intra = vec![0.0f64; m];
    let mut active: Vec<usize> = (0..m).collect();
    let mut sets: Vec<Vec<usize>> = (0..m).map(|p| vec![p]).collect();
    let mut banned = vec![false; m * m];
    loop {
        let mut best: Option<(f64, usize, usize)> = None;
        for (ix, &x) in active.iter().enumerate() {
            for &y in &active[ix + 1..] {
                if banned[x * m + y] || min[x * m + y] < floor {
                    continue;
                }
                let avg = sum[x * m + y] / f64::from(count[x * m + y]);
                if best.is_none_or(|(b, _, _)| avg > b) {
                    best = Some((avg, x, y));
                }
            }
        }
        let Some((_, x, y)) = best else { break };
        let union: Vec<usize> = sets[x].iter().chain(&sets[y]).copied().collect();
        let k = union.len() as f64;
        let mean_ok = intra[x] + intra[y] + sum[x * m + y] >= f64::from(tau) * k * (k - 1.0) / 2.0;
        let medoid_ok = mean_ok && {
            let totals: Vec<f64> = union.iter().map(|&p| union.iter().filter(|&&q| q != p).map(|&q| f64::from(a[p * m + q])).sum()).collect();
            let mut medoid = 0;
            for (i, t) in totals.iter().enumerate() {
                if *t > totals[medoid] {
                    medoid = i;
                }
            }
            union.iter().enumerate().all(|(i, &q)| i == medoid || a[union[medoid] * m + q] >= tau)
        };
        if !medoid_ok {
            banned[x * m + y] = true;
            banned[y * m + x] = true;
            continue;
        }
        intra[x] += intra[y] + sum[x * m + y];
        for &z in &active {
            if z == x || z == y {
                continue;
            }
            let (sx, sy) = (sum[x * m + z], sum[y * m + z]);
            sum[x * m + z] = sx + sy;
            sum[z * m + x] = sx + sy;
            let c = count[x * m + z] + count[y * m + z];
            count[x * m + z] = c;
            count[z * m + x] = c;
            let lo = min[x * m + z].min(min[y * m + z]);
            min[x * m + z] = lo;
            min[z * m + x] = lo;
            banned[x * m + z] = false;
            banned[z * m + x] = false;
        }
        sets[x] = union;
        sets[y] = Vec::new();
        active.retain(|&z| z != y);
    }
    active.into_iter().filter(|&x| sets[x].len() > 1).map(|x| sets[x].iter().map(|&p| members[p]).collect()).collect()
}

/// Joins sets of timed photos that touch in time: the latest photo of the set so far and the
/// earliest of the next must score at least `tau + TB`, and every pair across the join at least
/// `tau - DL`. Sets with an untimed photo are left alone.
fn bridge(prep: &Prep, sets: Vec<Vec<u32>>, tau: f32) -> Vec<Vec<u32>> {
    let time_of = |c: u32| prep.time[c as usize];
    let (mut timed, rest): (Vec<Vec<u32>>, Vec<Vec<u32>>) = sets.into_iter().partition(|s| s.iter().all(|&c| time_of(c).is_some()));
    let key = |s: &Vec<u32>| s.iter().map(|&c| (time_of(c), c)).min();
    timed.sort_by_key(key);
    let mut out = rest;
    let mut current: Option<Vec<u32>> = None;
    for next in timed {
        let Some(cur) = current.as_mut() else {
            current = Some(next);
            continue;
        };
        let last = cur.iter().map(|&c| (time_of(c), c)).max().map(|(_, c)| c).unwrap_or(0);
        let first = next.iter().map(|&c| (time_of(c), c)).min().map(|(_, c)| c).unwrap_or(0);
        let joins = cur.len() + next.len() <= BLOCK_CAP
            && prep.score(last as usize, first as usize) >= tau + TB
            && cur.iter().all(|&p| next.iter().all(|&q| prep.score(p as usize, q as usize) >= tau - DL));
        if joins {
            cur.extend(next);
        } else {
            out.extend(current.replace(next));
        }
    }
    out.extend(current);
    out
}

/// Groups look-alikes. `step` is the slider's position, 0 (strictest) to 6. Returns the sets of
/// two or more photos, each best quality first, in the order of their earliest member in `items`.
pub fn group(items: &[Item], tier: Tier, step: usize) -> Vec<Group> {
    if items.len() < 2 {
        return Vec::new();
    }
    let Step { tau, ceil } = STEPS[step.min(STEPS.len() - 1)];
    // everything runs on ranks in natural path order, so the input's order cannot matter
    let mut order: Vec<usize> = (0..items.len()).collect();
    order.sort_by(|&a, &b| natural_cmp(items[a].path, items[b].path).then(a.cmp(&b)));
    let prep = Prep::new(items, &order, tier, ceil);
    let floor = tau - DL;
    let mut edges = timed_edges(&prep, floor);
    edges.extend(untimed_edges(&prep, floor));
    let mut found: Vec<Vec<u32>> = Vec::new();
    // A block that had to be split by raising its level leaves out the photos whose edges fell
    // below that level; they get another round among themselves, at the original level.
    for _round in 0..MAX_ROUNDS {
        let (list, split) = blocks(items.len(), &edges, floor, |c| (prep.time[c as usize].unwrap_or(i64::MAX), c));
        const CHUNK: usize = 16;
        let made: Vec<Vec<u32>> = par_map(list.len().div_ceil(CHUNK), |k| {
            list[k * CHUNK..((k + 1) * CHUNK).min(list.len())].iter().flat_map(|block| agglomerate(&prep, block, tau)).collect::<Vec<_>>()
        })
        .into_iter()
        .flatten()
        .collect();
        if !split || made.is_empty() {
            found.extend(made);
            break;
        }
        let mut placed = vec![false; items.len()];
        made.iter().flatten().for_each(|&c| placed[c as usize] = true);
        found.extend(made);
        edges.retain(|e| !placed[e.a as usize] && !placed[e.b as usize]);
        if edges.is_empty() {
            break;
        }
    }
    drop(edges);
    let sets = bridge(&prep, found, tau);
    let mut groups: Vec<Group> = sets
        .into_iter()
        .filter(|s| s.len() > 1)
        .map(|s| {
            let mut ranks = s;
            ranks.sort_unstable();
            let mut members: Vec<usize> = ranks.into_iter().map(|c| order[c as usize]).collect();
            // `members` is in path order, so a stable sort by quality breaks ties by path
            members.sort_by(|&a, &b| items[b].quality.partial_cmp(&items[a].quality).unwrap_or(Ordering::Equal));
            Group { members }
        })
        .collect();
    groups.sort_by_key(|g| g.members.iter().copied().min());
    groups
}

#[cfg(test)]
mod tests {
    use super::*;

    /// a frame: a pseudo-random layout per scene with a small jitter per shot, a hash that
    /// belongs to the scene, and a unit embedding at `angle` in the plane of axes 0 and 1
    struct Shot {
        path: String,
        layout: Vec<u8>,
        hash: Vec<u8>,
        embedding: Vec<f32>,
        captured: Option<i64>,
        quality: f64,
    }

    fn lcg(seed: u64) -> impl FnMut() -> u32 {
        let mut s = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        move || {
            s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (s >> 33) as u32
        }
    }

    fn shot(path: &str, captured: Option<i64>, scene: u64, jitter: u64, quality: f64) -> Shot {
        let mut base = lcg(scene);
        let mut noise = lcg(scene * 1000 + jitter + 7);
        let layout = (0..LAYOUT_LEN).map(|_| (base() % 200 + 20) as u8).zip((0..LAYOUT_LEN).map(|_| noise() % 5)).map(|(b, n)| b + n as u8).collect();
        let mut hash_rng = lcg(scene + 99);
        let hash = (0..64).map(|_| (hash_rng() & 0xFF) as u8).collect();
        let mut embedding = vec![0.0f32; 512];
        let mut e = lcg(scene + 5);
        let mut norm = 0.0;
        for v in embedding.iter_mut() {
            *v = (e() % 2000) as f32 / 1000.0 - 1.0;
            norm += *v * *v;
        }
        let mut n2 = lcg(scene * 31 + jitter + 3);
        for v in embedding.iter_mut() {
            *v = *v / f32::sqrt(norm) + ((n2() % 200) as f32 / 1000.0 - 0.1) * 0.0004;
        }
        let norm: f32 = embedding.iter().map(|v| v * v).sum::<f32>().sqrt();
        embedding.iter_mut().for_each(|v| *v /= norm);
        Shot { path: path.into(), layout, hash, embedding, captured, quality }
    }

    fn items(shots: &[Shot]) -> Vec<Item<'_>> {
        shots
            .iter()
            .map(|s| Item { quality: s.quality, hash: &s.hash, layout: &s.layout, captured: s.captured, embedding: Some(&s.embedding), histogram: None, path: &s.path })
            .collect()
    }

    fn sets(shots: &[Shot], tier: Tier, step: usize) -> Vec<Vec<String>> {
        let mut out: Vec<Vec<String>> = group(&items(shots), tier, step)
            .into_iter()
            .map(|g| {
                let mut p: Vec<String> = g.members.iter().map(|&i| shots[i].path.clone()).collect();
                p.sort();
                p
            })
            .collect();
        out.sort();
        out
    }

    const T0: i64 = 1_700_000_000;

    #[test]
    fn same_second_burst_joins() {
        let shots: Vec<Shot> = (0..5).map(|i| shot(&format!("/b/{i}.jpg"), Some(T0), 1, i, 0.5 + i as f64 / 10.0)).collect();
        for tier in [Tier::Layout, Tier::Clip] {
            let found = group(&items(&shots), tier, DEFAULT_STEP);
            assert_eq!(found.len(), 1, "{tier:?}");
            assert_eq!(found[0].members, vec![4, 3, 2, 1, 0], "best quality first");
        }
    }

    #[test]
    fn a_ten_second_pause_with_matching_frames_joins() {
        let shots = vec![shot("/b/a.jpg", Some(T0), 2, 0, 0.5), shot("/b/b.jpg", Some(T0 + 10), 2, 1, 0.5)];
        assert_eq!(sets(&shots, Tier::Layout, DEFAULT_STEP).len(), 1);
        assert_eq!(sets(&shots, Tier::Clip, DEFAULT_STEP).len(), 1);
    }

    #[test]
    fn a_different_scene_three_seconds_apart_does_not_join() {
        let shots = vec![shot("/b/a.jpg", Some(T0), 3, 0, 0.5), shot("/b/b.jpg", Some(T0 + 3), 4, 0, 0.5)];
        assert!(sets(&shots, Tier::Layout, DEFAULT_STEP).is_empty());
        assert!(sets(&shots, Tier::Clip, DEFAULT_STEP).is_empty());
        assert!(sets(&shots, Tier::Hash, DEFAULT_STEP).is_empty());
    }

    #[test]
    fn untimed_copies_group_together_and_join_their_timed_original() {
        let shots = vec![
            shot("/b/orig.jpg", Some(T0), 5, 0, 0.9),
            shot("/b/orig-2.jpg", None, 5, 1, 0.5),
            shot("/b/orig-3.jpg", None, 5, 2, 0.4),
            shot("/b/other-1.jpg", None, 6, 0, 0.5),
            shot("/b/other-2.jpg", None, 6, 1, 0.5),
        ];
        for tier in [Tier::Layout, Tier::Clip, Tier::Hash] {
            let found = sets(&shots, tier, DEFAULT_STEP);
            assert!(found.iter().any(|s| s.len() == 3 && s.contains(&"/b/orig.jpg".to_string())), "{tier:?}: {found:?}");
            assert!(found.iter().any(|s| s.len() == 2 && s.contains(&"/b/other-1.jpg".to_string())), "{tier:?}: {found:?}");
        }
    }

    /// frames whose embeddings turn by `angle` radians from the first, all else equal
    fn turned(path: &str, captured: Option<i64>, angle: f32) -> Shot {
        let mut s = shot(path, captured, 8, 0, 0.5);
        s.embedding = vec![0.0; 512];
        s.embedding[0] = angle.cos();
        s.embedding[1] = angle.sin();
        s
    }

    #[test]
    fn a_chain_of_pairwise_alike_frames_with_different_ends_is_split() {
        // a-b and b-c are alike (cosine 0.80) while a-c is not (cosine 0.28)
        let step = 0.6435f32;
        let shots = vec![turned("/c/a.jpg", Some(T0), 0.0), turned("/c/b.jpg", Some(T0 + 10), step), turned("/c/c.jpg", Some(T0 + 20), 2.0 * step)];
        let found = sets(&shots, Tier::Clip, DEFAULT_STEP);
        assert_eq!(found.len(), 1, "{found:?}");
        assert_eq!(found[0].len(), 2, "a and c must not share a set: {found:?}");
        assert!(found[0].contains(&"/c/b.jpg".to_string()));
    }

    #[test]
    fn hash_bucket_pairs_finds_shared_bands_and_caps_large_buckets() {
        let mut a = shot("/h/a.jpg", None, 10, 0, 0.5);
        let mut b = shot("/h/b.jpg", None, 11, 0, 0.5);
        let mut c = shot("/h/c.jpg", None, 12, 0, 0.5);
        a.hash = vec![0x10; 4];
        b.hash = vec![0x20; 4];
        b.hash[0] = 0x10; // shares band 0 with a
        c.hash = vec![0x30; 4]; // disjoint from a and b
        let shots = vec![a, b, c];
        let it = items(&shots);
        let order = vec![0, 1, 2];
        let prep = Prep::new(&it, &order, Tier::Hash, STEPS[DEFAULT_STEP].ceil);
        let mut pairs = hash_bucket_pairs(&prep, &[0]);
        pairs.sort_unstable();
        pairs.dedup();
        assert_eq!(pairs, vec![(0, 1)], "only the photo sharing a band with the target is paired");
        assert!(hash_bucket_pairs(&prep, &[2]).is_empty(), "disjoint hash produces no pairs");

        // A bucket larger than 2 * BUCKET_SPAN + 1 caps neighbors per target to BUCKET_SPAN on each side
        let mut big: Vec<Shot> = (0..50)
            .map(|i| {
                let mut s = shot(&format!("/big/{i:02}.jpg"), None, 100 + i as u64, 0, 0.5);
                s.hash = vec![0x42]; // single band, all 50 photos collide
                s
            })
            .collect();
        let big_it = items(&big);
        let big_order: Vec<usize> = (0..big.len()).collect();
        let big_prep = Prep::new(&big_it, &big_order, Tier::Hash, STEPS[DEFAULT_STEP].ceil);
        let mid_pairs = hash_bucket_pairs(&big_prep, &[25]);
        assert_eq!(mid_pairs.len(), 2 * BUCKET_SPAN, "middle element is capped to BUCKET_SPAN neighbors on each side");
        big.clear();
    }

    #[test]
    fn blocks_splits_uniform_oversized_component_into_timeline_chunks() {
        let n = BLOCK_CAP + 50;
        let floor = -2.0f32;
        // Chain of n nodes whose edges all sit at `floor`: raising by LEVEL_STEP empties `kept`
        let edges: Vec<Edge> = (0..n - 1).map(|i| Edge { a: i as u32, b: (i + 1) as u32, score: floor }).collect();
        // Reverse timeline order so chunking by timeline groups high indices together
        let (list, split) = blocks(n, &edges, floor, |c| ((n as i64) - c as i64, c));
        assert!(split);
        let mut sizes: Vec<usize> = list.iter().map(Vec::len).collect();
        sizes.sort_unstable();
        assert_eq!(sizes, vec![50, CHUNK_RUN, CHUNK_RUN]);
        // Every node appears exactly once and each chunk is sorted
        let mut all: Vec<u32> = Vec::new();
        for chunk in &list {
            assert!(chunk.windows(2).all(|w| w[0] < w[1]));
            all.extend_from_slice(chunk);
        }
        all.sort_unstable();
        assert_eq!(all, (0..n as u32).collect::<Vec<_>>());
        // The first timeline chunk holds the highest indices (n - CHUNK_RUN .. n)
        assert!(list.iter().any(|c| c.len() == CHUNK_RUN && *c.first().unwrap() == (n - CHUNK_RUN) as u32));
    }

    #[test]
    fn a_gap_past_the_ceiling_forbids_the_join() {
        let shots = vec![shot("/g/a.jpg", Some(T0), 9, 0, 0.5), shot("/g/b.jpg", Some(T0 + 2000), 9, 1, 0.5)];
        for step in 0..7 {
            assert!(sets(&shots, Tier::Clip, step).is_empty(), "step {step}");
        }
        // a pause of 100 s joins a frame of the same picture at the loosest step, but not at the
        // strictest (a 120 s ceiling, and a score that must clear 0.5), and 500 s never joins a pair
        let pause = vec![shot("/g/a.jpg", Some(T0), 9, 0, 0.5), shot("/g/b.jpg", Some(T0 + 100), 9, 1, 0.5)];
        assert_eq!(sets(&pause, Tier::Clip, 6).len(), 1);
        assert!(sets(&pause, Tier::Clip, 0).is_empty());
        let far = vec![shot("/g/a.jpg", Some(T0), 9, 0, 0.5), shot("/g/b.jpg", Some(T0 + 500), 9, 1, 0.5)];
        assert!(sets(&far, Tier::Clip, 6).is_empty());
    }

    fn mixed() -> Vec<Shot> {
        let mut shots = Vec::new();
        for scene in 0..6u64 {
            for k in 0..4u64 {
                shots.push(shot(&format!("/m/s{scene}-{k}.jpg"), Some(T0 + scene as i64 * 40 + k as i64 * (1 + scene as i64)), scene + 20, k, 0.5));
            }
        }
        // two partial looks at scene 20's scene by an angle of the embedding
        shots.push(turned("/m/t1.jpg", Some(T0 + 3), 0.3));
        shots.push(turned("/m/t2.jpg", Some(T0 + 4), 0.9));
        shots
    }

    fn partition(found: &[Vec<String>]) -> std::collections::BTreeMap<String, usize> {
        let mut at = std::collections::BTreeMap::new();
        for (k, s) in found.iter().enumerate() {
            for p in s {
                at.insert(p.clone(), k);
            }
        }
        at
    }

    #[test]
    fn loosening_never_splits_and_tightening_never_merges() {
        let shots = mixed();
        let mut previous = sets(&shots, Tier::Clip, 0);
        for step in 1..7 {
            let now = sets(&shots, Tier::Clip, step);
            // every set of the stricter step is whole inside one set of the looser step
            let at = partition(&now);
            for s in &previous {
                let homes: std::collections::BTreeSet<_> = s.iter().map(|p| at.get(p)).collect();
                assert!(homes.len() == 1 && !homes.contains(&None), "step {step} split {s:?}: {now:?}");
            }
            previous = now;
        }
    }

    #[test]
    fn the_input_order_does_not_matter() {
        let shots = mixed();
        let base = sets(&shots, Tier::Clip, DEFAULT_STEP);
        assert!(!base.is_empty());
        let mut order: Vec<usize> = (0..shots.len()).collect();
        let mut r = lcg(42);
        for round in 0..5 {
            for i in (1..order.len()).rev() {
                order.swap(i, r() as usize % (i + 1));
            }
            let moved: Vec<Shot> = order
                .iter()
                .map(|&i| Shot {
                    path: shots[i].path.clone(),
                    layout: shots[i].layout.clone(),
                    hash: shots[i].hash.clone(),
                    embedding: shots[i].embedding.clone(),
                    captured: shots[i].captured,
                    quality: shots[i].quality,
                })
                .collect();
            {
                let tier = Tier::Clip;
                assert_eq!(sets(&moved, tier, DEFAULT_STEP), base, "round {round}");
            }
        }
    }

    #[test]
    fn a_block_over_the_cap_is_split_and_the_sets_stay_within_it() {
        // 900 frames of one scene shot in the same second: far more than one block holds
        let shots: Vec<Shot> = (0..900).map(|i| shot(&format!("/big/{i:04}.jpg"), Some(T0 + i / 100), 11, i as u64, 0.5)).collect();
        let list = items(&shots);
        let found = group(&list, Tier::Layout, DEFAULT_STEP);
        assert!(!found.is_empty());
        assert!(found.iter().all(|g| g.members.len() <= BLOCK_CAP), "{:?}", found.iter().map(|g| g.members.len()).collect::<Vec<_>>());
        assert!(found.iter().map(|g| g.members.len()).sum::<usize>() > 800, "most frames still land in a set");
    }

    #[test]
    fn the_hash_tier_does_not_chain() {
        // six frames, each 10 bits from the next (the default step allows 15): joining by chains of
        // near matches would make one set
        let limit = HASH_BITS[DEFAULT_STEP] as usize;
        let hashes: Vec<Vec<u8>> = (0..6)
            .map(|k| {
                let mut h = vec![0u8; crate::cull_measure::FINGERPRINT_BYTES];
                for bit in 0..10 * k {
                    h[bit / 8] |= 1 << (bit % 8);
                }
                h
            })
            .collect();
        let layout = vec![100u8; LAYOUT_LEN];
        let paths: Vec<String> = (0..6).map(|k| format!("/h/{k}.jpg")).collect();
        let list: Vec<Item> = (0..6).map(|k| Item { quality: 0.5, hash: &hashes[k], layout: &layout, captured: None, embedding: None, histogram: None, path: &paths[k] }).collect();
        let found = group(&list, Tier::Hash, DEFAULT_STEP);
        let biggest = found.iter().map(|g| g.members.len()).max().unwrap_or(0);
        assert!((2..6).contains(&biggest), "{found:?}");
        // a pair exactly on the step's limit still joins
        let mut edge = vec![0u8; crate::cull_measure::FINGERPRINT_BYTES];
        for bit in 0..limit {
            edge[bit / 8] |= 1 << (bit % 8);
        }
        let zero = vec![0u8; crate::cull_measure::FINGERPRINT_BYTES];
        let pair: Vec<Item> = [&zero, &edge].iter().enumerate().map(|(k, h)| Item { quality: 0.5, hash: h, layout: &layout, captured: None, embedding: None, histogram: None, path: &paths[k] }).collect();
        assert_eq!(group(&pair, Tier::Hash, DEFAULT_STEP).len(), 1);
    }

    #[test]
    fn broken_clocks_are_not_trusted() {
        // every frame carries the same second: a clock that was never set
        let shots: Vec<Shot> = (0..30).map(|i| shot(&format!("/k/{i:02}.jpg"), Some(T0), 100 + i as u64, 0, 0.5)).collect();
        assert!(sets(&shots, Tier::Layout, DEFAULT_STEP).is_empty(), "unlike scenes must not join on a shared second");
        let old: Vec<Shot> = (0..2).map(|i| shot(&format!("/k/{i}.jpg"), Some(5), 200 + i as u64, 0, 0.5)).collect();
        assert!(sets(&old, Tier::Layout, DEFAULT_STEP).is_empty());
    }

    #[test]
    fn natural_order_and_step_tables() {
        assert_eq!(natural_cmp("img2.jpg", "img10.jpg"), Ordering::Less);
        assert!(!(natural_cmp("A.jpg", "a.jpg") == Ordering::Equal));
        assert!(HASH_BITS.windows(2).all(|w| w[0] < w[1]) && HASH_BITS[6] < crate::cull_measure::FINGERPRINT_BITS);
        assert!(STEPS.windows(2).all(|w| w[0].tau > w[1].tau && w[0].ceil <= w[1].ceil));
        // the hash score falls with distance and sits on each step's tau at that step's distance
        for (k, &bits) in HASH_BITS.iter().enumerate() {
            assert!((hash_score(bits) - STEPS[k].tau).abs() < 1e-4);
        }
        assert!((0..300).all(|b| hash_score(b) >= hash_score(b + 1)));
        assert_eq!(bonus(0, 600), 4.0);
        assert_eq!(bonus(601, 600), f32::NEG_INFINITY);
    }

    fn parse_time(text: &str) -> Option<i64> {
        chrono::NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M:%S").ok().map(|t| t.and_utc().timestamp())
    }

    /// The fingerprints of the photos, `FINGERPRINT_BYTES` each in the meta order: read from
    /// `fingerprint.bin` in the data folder, else measured from the photos in `IMMAGE_SIMPROTO_PHOTOS`
    /// (each shrunk to a 1024 pixel long side, as the app's analysis preview is) and written there.
    fn fingerprints(dir: &str, names: &[String]) -> Vec<u8> {
        let file = format!("{dir}/fingerprint.bin");
        let want = names.len() * crate::cull_measure::FINGERPRINT_BYTES;
        if let Some(bytes) = std::fs::read(&file).ok().filter(|b| b.len() == want) {
            return bytes;
        }
        let photos = std::env::var("IMMAGE_SIMPROTO_PHOTOS").expect("set IMMAGE_SIMPROTO_PHOTOS to the folder of the photos");
        let next = AtomicUsize::new(0);
        let out = std::sync::Mutex::new(vec![[0u8; crate::cull_measure::FINGERPRINT_BYTES]; names.len()]);
        std::thread::scope(|scope| {
            for _ in 0..6 {
                scope.spawn(|| loop {
                    let i = next.fetch_add(1, AtomicOrdering::SeqCst);
                    if i >= names.len() {
                        break;
                    }
                    let img = image::open(std::path::Path::new(&photos).join(&names[i])).unwrap().to_rgb8();
                    let scale = 1024.0 / img.width().max(img.height()) as f64;
                    let small = image::imageops::resize(&img, (img.width() as f64 * scale).round() as u32, (img.height() as f64 * scale).round() as u32, image::imageops::FilterType::Lanczos3);
                    drop(img);
                    let print = crate::cull_measure::measure(&small).fingerprint().unwrap();
                    out.lock().unwrap()[i] = print.0;
                });
            }
        });
        let bytes: Vec<u8> = out.into_inner().unwrap().concat();
        std::fs::write(&file, &bytes).unwrap();
        bytes
    }

    /// The real-photo check against the prototype's numbers. `IMMAGE_SIMPROTO_DATA` is the folder
    /// with meta.tsv, thumbs64.bin, clip.npy and fingerprint.bin (made from `IMMAGE_SIMPROTO_PHOTOS` when missing); `IMMAGE_SIMPROTO_CLASSES` the ground truth
    /// (name, class per line). Run: `IMMAGE_SIMPROTO_DATA=... cargo test golden -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn golden_prototype_photos() {
        let Ok(dir) = std::env::var("IMMAGE_SIMPROTO_DATA") else { return };
        let meta = std::fs::read_to_string(format!("{dir}/meta.tsv")).unwrap();
        let rows: Vec<Vec<&str>> = meta.lines().map(|l| l.split('\t').collect()).collect();
        let n = rows.len();
        let thumbs = std::fs::read(format!("{dir}/thumbs64.bin")).unwrap();
        let names: Vec<String> = rows.iter().map(|r| r[0].to_string()).collect();
        let hashes = fingerprints(&dir, &names);
        let hb = hashes.len() / n;
        let npy = std::fs::read(format!("{dir}/clip.npy")).unwrap();
        let mut floats: Vec<f32> = npy[npy.len() - n * 512 * 4..].as_chunks::<4>().0.iter().map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
        for row in floats.as_chunks_mut::<512>().0 {
            let norm = row.iter().map(|v| v * v).sum::<f32>().sqrt();
            row.iter_mut().for_each(|v| *v /= norm);
        }
        let layouts: Vec<Vec<u8>> =
            (0..n).map(|i| crate::cull_features::color_layout(&image::RgbImage::from_raw(64, 64, thumbs[i * 64 * 64 * 3..(i + 1) * 64 * 64 * 3].to_vec()).unwrap())).collect();
        let times: Vec<Option<i64>> = rows.iter().map(|r| parse_time(r[1])).collect();
        let classes: Option<Vec<i64>> = std::env::var("IMMAGE_SIMPROTO_CLASSES").ok().map(|p| {
            let text = std::fs::read_to_string(p).unwrap();
            let map: std::collections::HashMap<&str, i64> = text.lines().filter_map(|l| l.split_once('\t')).map(|(a, b)| (a, b.parse().unwrap())).collect();
            names.iter().map(|n| map[n.as_str()]).collect()
        });
        let hists: Vec<[u8; CELLS]> = (0..n).map(|i| histogram_of_rgb(&thumbs[i * 64 * 64 * 3..(i + 1) * 64 * 64 * 3])).collect();
        let make = |clip: bool, hist: bool| -> Vec<Item> {
            (0..n)
                .map(|i| Item {
                    quality: 0.5,
                    hash: &hashes[i * hb..(i + 1) * hb],
                    layout: &layouts[i],
                    captured: times[i],
                    embedding: clip.then(|| &floats[i * 512..(i + 1) * 512]),
                    histogram: hist.then(|| &hists[i][..]),
                    path: &names[i],
                })
                .collect()
        };
        let stats = |found: &[Group], only_timed: bool| -> (usize, usize, usize, f64, f64) {
            let Some(cls) = &classes else { return (found.len(), found.iter().map(|g| g.members.len()).sum(), found.iter().map(|g| g.members.len()).max().unwrap_or(0), 0.0, 0.0) };
            let mut label = vec![usize::MAX; n];
            for (k, g) in found.iter().enumerate() {
                g.members.iter().for_each(|&m| label[m] = k);
            }
            let (mut tp, mut fp, mut fnn) = (0u64, 0u64, 0u64);
            for i in 0..n {
                for j in i + 1..n {
                    if only_timed && (times[i].is_none() || times[j].is_none()) {
                        continue;
                    }
                    let same = label[i] != usize::MAX && label[i] == label[j];
                    let truth = cls[i] == cls[j];
                    match (same, truth) {
                        (true, true) => tp += 1,
                        (true, false) => fp += 1,
                        (false, true) => fnn += 1,
                        _ => {}
                    }
                }
            }
            (found.len(), found.iter().map(|g| g.members.len()).sum(), found.iter().map(|g| g.members.len()).max().unwrap_or(0), tp as f64 / (tp + fp).max(1) as f64, tp as f64 / (tp + fnn).max(1) as f64)
        };
        let together = |found: &[Group], wanted: &[&str]| {
            let ids: Vec<usize> = wanted.iter().map(|w| names.iter().position(|n| n == w).unwrap()).collect();
            found.iter().any(|g| ids.iter().all(|i| g.members.contains(i)))
        };
        if let Some(cls) = &classes {
            // the fingerprint's distances: the same set against different sets, to place the steps
            let (mut same, mut other) = (Vec::new(), Vec::new());
            for i in 0..n {
                for j in i + 1..n {
                    let d: u32 = hashes[i * hb..(i + 1) * hb].iter().zip(&hashes[j * hb..(j + 1) * hb]).map(|(a, b)| (a ^ b).count_ones()).sum();
                    if cls[i] == cls[j] { same.push(d) } else { other.push(d) }
                }
            }
            same.sort_unstable();
            other.sort_unstable();
            let q = |v: &[u32], f: f64| v[((v.len() - 1) as f64 * f) as usize];
            println!("fingerprint distance, same set ({} pairs): p10 {} p25 {} p50 {} p75 {} p90 {}", same.len(), q(&same, 0.1), q(&same, 0.25), q(&same, 0.5), q(&same, 0.75), q(&same, 0.9));
            println!("fingerprint distance, different sets ({} pairs): p1 {} p5 {} p10 {} p25 {} p50 {}", other.len(), q(&other, 0.01), q(&other, 0.05), q(&other, 0.1), q(&other, 0.25), q(&other, 0.5));
        }
        for (label, clip, tier) in [("clip", true, Tier::Clip), ("layout", false, Tier::Layout), ("hash", false, Tier::Hash)] {
            let list = make(clip, true);
            for step in 0..7 {
                let start = std::time::Instant::now();
                let found = group(&list, tier, step);
                let (sets, photos, max, p, r) = stats(&found, false);
                let (_, _, _, tp, tr) = stats(&found, true);
                println!("{label} step {} sets {sets} photos {photos} max {max} P {p:.3} R {r:.3} | timed P {tp:.3} R {tr:.3} ({:?})", step + 1, start.elapsed());
                if classes.is_some() && label == "clip" && step == DEFAULT_STEP {
                    // the prototype's numbers at the default step: precision .945, recall .88
                    assert!(p > 0.93 && r > 0.86 && max <= 40, "clip step 4 drifted: P {p:.3} R {r:.3} max {max}");
                }
            }
        }
        let found = group(&make(true, true), Tier::Clip, DEFAULT_STEP);
        let bare = group(&make(true, false), Tier::Clip, DEFAULT_STEP);
        let (s, ph, mx, p, r) = stats(&bare, false);
        println!("clip step 4 without stored histograms: sets {s} photos {ph} max {mx} P {p:.3} R {r:.3}");
        let cases: [(&str, Vec<String>); 5] = [
            ("2443/2449/2454-2459", ["2443", "2449", "2454", "2455", "2456", "2457", "2458", "2459"].iter().map(|k| format!("_DSC{k}.JPG")).collect()),
            ("2802-2/2803-2/2804-2", ["2802-2", "2803-2", "2804-2"].iter().map(|k| format!("_DSC{k}.jpg")).collect()),
            ("2641-2645", (2641..=2645).map(|k| format!("_DSC{k}.JPG")).collect()),
            ("2518/2519", ["2518", "2519"].iter().map(|k| format!("_DSC{k}.JPG")).collect()),
            ("2691/2693", ["2691", "2693"].iter().map(|k| format!("_DSC{k}.JPG")).collect()),
        ];
        for (label, wanted) in &cases {
            let refs: Vec<&str> = wanted.iter().map(String::as_str).collect();
            let ok = together(&found, &refs);
            println!("user case {label}: {}", if ok { "one set" } else { "NOT one set" });
            assert!(ok, "user case {label} is split");
        }
    }

    fn rss_mb() -> f64 {
        let text = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
        let kb = |key: &str| text.lines().find(|l| l.starts_with(key)).and_then(|l| l.split_whitespace().nth(1)).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
        kb("VmHWM:") / 1024.0
    }

    /// 40,000 synthetic photos in bursts, and an airshow-like run of 17,000 at 10-15 frames per
    /// second. Prints the time and the process's peak memory; run with
    /// `cargo test --release scale -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn scale_40k_and_airshow() {
        struct Synth {
            path: String,
            layout: Vec<u8>,
            hash: Vec<u8>,
            embedding: Vec<f32>,
            captured: Option<i64>,
        }
        let make = |total: usize, burst: (usize, usize), spacing: i64, shared: bool, untimed_every: usize| -> Vec<Synth> {
            let mut r = lcg(7);
            let mut out = Vec::with_capacity(total);
            let mut t = T0;
            let mut scene = 0u64;
            let base_layout: Vec<u8> = { let mut b = lcg(1); (0..LAYOUT_LEN).map(|_| (b() % 200 + 20) as u8).collect() };
            while out.len() < total {
                scene += 1;
                let len = burst.0 + r() as usize % (burst.1 - burst.0 + 1);
                let mut sr = lcg(scene);
                let layout0: Vec<u8> = if shared { base_layout.iter().map(|&v| (v as i32 + (sr() % 25) as i32 - 12).clamp(0, 255) as u8).collect() } else { (0..LAYOUT_LEN).map(|_| (sr() % 200 + 20) as u8).collect() };
                let hash0: Vec<u8> = (0..64).map(|_| (sr() & 0xFF) as u8).collect();
                let mut e0: Vec<f32> = (0..512).map(|_| (sr() % 2000) as f32 / 1000.0 - 1.0).collect();
                if shared {
                    let mut c = lcg(3);
                    let common: Vec<f32> = (0..512).map(|_| (c() % 2000) as f32 / 1000.0 - 1.0).collect();
                    e0.iter_mut().zip(&common).for_each(|(v, c)| *v = *v * 0.35 + *c);
                }
                for k in 0..len.min(total - out.len()) {
                    let mut nr = lcg(scene * 977 + k as u64);
                    let layout = layout0.iter().map(|&v| (v as i32 + (nr() % 5) as i32 - 2).clamp(0, 255) as u8).collect();
                    let mut embedding: Vec<f32> = e0.iter().map(|&v| v + ((nr() % 100) as f32 / 1000.0 - 0.05) * 0.4).collect();
                    let norm = embedding.iter().map(|v| v * v).sum::<f32>().sqrt();
                    embedding.iter_mut().for_each(|v| *v /= norm);
                    let id = out.len();
                    let untimed = untimed_every > 0 && id % untimed_every == 0;
                    out.push(Synth { path: format!("/s/{id:06}.jpg"), layout, hash: hash0.clone(), embedding, captured: (!untimed).then_some(t + k as i64 / 12) });
                }
                t += spacing + len as i64 / 12;
            }
            out
        };
        for (label, total, burst, spacing, shared, untimed_every) in [("40k bursts", 40_000, (3, 12), 20, false, 25), ("airshow 17k", 17_000, (10, 15), 4, true, 0)] {
            let data = make(total, burst, spacing, shared, untimed_every);
            let list: Vec<Item> = data.iter().map(|s| Item { quality: 0.5, hash: &s.hash, layout: &s.layout, captured: s.captured, embedding: Some(&s.embedding), histogram: None, path: &s.path }).collect();
            let before = rss_mb();
            for (tier, step) in [(Tier::Clip, DEFAULT_STEP), (Tier::Layout, DEFAULT_STEP), (Tier::Clip, 6)] {
                let start = std::time::Instant::now();
                let found = group(&list, tier, step);
                println!(
                    "{label} {tier:?} step {}: {} sets, {} photos, max {} in {:?}; peak RSS {:.0} MB (before {before:.0} MB, inputs included)",
                    step + 1,
                    found.len(),
                    found.iter().map(|g| g.members.len()).sum::<usize>(),
                    found.iter().map(|g| g.members.len()).max().unwrap_or(0),
                    start.elapsed(),
                    rss_mb()
                );
            }
        }
    }
}
