# Mask reading

How well Copy Settings reads a drawn mask as what it covers
(`app/src/maskReading.ts`), and what matching costs. Three scripts:

- `scenes.mjs` copies photos to a scratch folder and saves each one's AI
  areas (Subject and the landscape model) and scene luminance on the 256-pixel
  grid the copy uses. This is the slow part, about 25 s a photo on the CPU.
- `evaluate.mjs` reads simulated masks against the saved scenes, with no
  engine. The masks have a known meaning, so the result can be checked:
  - each area brushed loosely past its edge and carefully short of it;
  - the darkest 15% and 25% and the brightest 10% and 20% of the photo;
  - strokes, spots and pairs of dabs that follow nothing;
  - an area with a dab well away from it;
  - a brush over the whole photo.

  Each brushed area is also pasted on up to 12 other photos that have the
  area, to compare matching with copying in place.
- `timing.mjs` times one copy and a paste onto 20 photos, with a brushed-sky
  mask copied in place and matched.

```sh
B=build   # an engine build with the AI models
export IMMAGE_TEST_ENGINE=$B/bin/darktable-engine IMMAGE_TEST_MODELS=$B/ai-models
export DT_ORT_LIBRARY=$B/_deps/onnxruntime/lib/libonnxruntime.so
node benchmarking/mask-reading/scenes.mjs --photos <folder of JPEGs> --out /tmp/scenes --limit 60
node benchmarking/mask-reading/evaluate.mjs --scenes /tmp/scenes --json results.json
node benchmarking/mask-reading/timing.mjs --photos <folder of JPEGs> --count 20 --runs 3 --json timing.json
```

## Results

These were measured on 31 December 2026, on 60 photos picked at random
(`--seed 1`) from a personal folder of camera JPEGs. The photos cover
landscapes, people, birds, buildings and water, and are not in the
repository. The machine was an Intel i7-7700K running Linux, with the models
on the CPU. The full numbers are in `results.json` and `timing.json`.

The simulated masks were 168 brushed areas, 240 tone bands, 240 shapes that
follow nothing, 77 areas with a dab beside them, and 60 whole-photo brushes.

### Threshold

The figures are shares of each kind of simulated mask. "Area wrong" means an
area mask was read as some other area or as a tone. A mask that is not read
is copied in place, as before.

| Threshold | Area read right | Area wrong | Tone read right | Nothing read as something |
|---|---|---|---|---|
| 0.50 | 80.4% | 6.0% | 81.3% | 0% |
| 0.55 | 79.8% | 4.8% | 69.2% | 0% |
| 0.60 | 76.8% | 3.0% | 54.6% | 0% |
| **0.65** | **75.6%** | **2.4%** | **49.2%** | **0%** |
| 0.70 | 69.6% | 2.4% | 40.8% | 0% |
| 0.75 | 60.1% | 1.2% | 35.8% | 0% |
| 0.80 | 48.8% | 1.2% | 29.2% | 0% |

`THRESHOLD` is 0.65. Below it, wrong area readings rise faster than right
ones. Above it, right readings fall away while wrong ones barely drop. A
missed reading costs only a copy in place, but a wrong one moves the edit.

Tones are read less often than areas. A tone band brushed by hand follows the
photo's texture in fine detail, and its spatial softening no longer matches
any luminance range closely. These masks are copied in place.

None of the 240 shapes that follow nothing was read as an area or a tone at
any threshold.

### The review's cases, at 0.65

- **An area with a dab away from it** (77 masks): in 87% of them the area was
  matched and the dab kept in its place. The other 13% were copied whole in
  place. No dab was lost.
- **A brush over the whole photo** (60 masks): all of them were copied in
  place, and none was read as the shadows.
- **Tone candidates:** none of the tone candidates offered covers more than
  80% of the photo.

### Subject model

`SURE` (0.8) decides when the Subject model runs. It is about six times
slower than the landscape model. In 35.5% of the area and tone masks, the
reading without Subject was sure enough that Subject did not need to run.
Across all the masks, running Subject only for unsure readings changed no
reading, compared with always running it.

### Matching against copying in place

There were 1,796 pairs: a brushed area on one photo pasted onto another photo
with the same area. The score is the overlap with that photo's own area
(IoU).

| | Mean IoU |
|---|---|
| Copied in place | 0.224 |
| Matched (the reading at 0.65, else in place) | 0.794 |

Matching was better by more than 0.05 on 77.5% of the pairs, and worse by more
than 0.05 on 1.4%.

### Time

These are medians per photo, on the 256-pixel grid:

| Step | Time |
|---|---|
| Landscape model, all its areas (one run) | 2.5 s |
| Luminance (13 range maps) | 2.8 s |
| Subject model | 14.6 s |

Reading the masks themselves, in the worker, took a median of 57 ms (95th
percentile 316 ms). The first mask on a photo takes about 360 ms, while the
candidates are built.

Copying one brushed-sky mask and pasting it onto 20 photos (`timing.mjs`):

| | Copy | Paste onto 20 photos |
|---|---|---|
| In place (the default, as before) | under 1 ms | 16.0–16.4 s |
| Matched | 26.1–27.2 s | 140.3–140.8 s |

That brushed-sky mask scored under `SURE`, so its copy ran the Subject model
too. A mask read surely skips Subject, which saves about 14 s going by the
medians above. That case was not timed on its own.

The matched paste finds the sky with the landscape model on every target, as
pasting any AI sky mask does. Four of the 20 photos had no sky, so the mask
was left out of them and the paste went on.
