#!/usr/bin/env python3
"""WP3 spike driver: crop/context/feather/composite quality evaluation.

For each mask case: padded bounding box with context -> resize to the
model's fixed 512x512 -> LaMa via spikes/wp2/lama_bench (raw f32 tensors)
-> resize back -> feathered composite of only the masked region -> metrics
(seam gradient, surround color shift, blur) + before/after 100% crops.

Isolated spike prototype — not production code. Run with a python that has
PIL + numpy (e.g. /tmp/wp3-venv/bin/python).

usage: inpaint.py IMAGE OUTDIR [--cases all|name,...]
"""
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parents[2]
BENCH = ROOT / 'spikes/wp2/lama_bench'
MODEL = ROOT / 'build/ai-models/lama_fp32.onnx'
ORT_LIB = '/home/siftu/Documents/Git/immage/build/_deps/onnxruntime/lib'
MODEL_SIZE = 512


def run_lama(img_chw, mask_hw, work: Path):
    """One LaMa inference through the C harness; returns HWC float32."""
    h, w = mask_hw.shape
    (work / 'in_img.f32').write_bytes(img_chw.astype(np.float32).tobytes())
    (work / 'in_mask.f32').write_bytes(mask_hw.astype(np.float32).tobytes())
    cmd = [str(BENCH), '--model', str(MODEL),
           '--image', str(work / 'in_img.f32'), '--mask', str(work / 'in_mask.f32'),
           '--out', str(work / 'out.f32'), '--runs', '1', '--json']
    env = {'LD_LIBRARY_PATH': ORT_LIB, 'PATH': '/usr/bin:/bin'}
    r = subprocess.run(cmd, capture_output=True, text=True, env=env, timeout=600)
    if r.returncode != 0:
        raise RuntimeError(f'lama_bench failed: {r.stderr[-500:]}')
    out = np.frombuffer((work / 'out.f32').read_bytes(), dtype=np.float32)
    out = out.reshape(3, MODEL_SIZE, MODEL_SIZE).transpose(1, 2, 0)
    # this export emits [0,255]-scale floats; normalise to [0,1]
    if out.max() > 2.0:
        out = out / 255.0
    return out


def to_model_input(crop: np.ndarray, mask: np.ndarray):
    """crop HWC float [0,1] + mask HW bool -> 512x512 CHW image + HW mask."""
    img = Image.fromarray((crop * 255).astype(np.uint8)).resize(
        (MODEL_SIZE, MODEL_SIZE), Image.LANCZOS)
    m = Image.fromarray((mask * 255).astype(np.uint8)).resize(
        (MODEL_SIZE, MODEL_SIZE), Image.NEAREST)
    img_chw = np.asarray(img, dtype=np.float32).transpose(2, 0, 1) / 255.0
    mask_hw = (np.asarray(m, dtype=np.float32) > 127).astype(np.float32)
    return img_chw, mask_hw


def run_lama_tiled(crop: np.ndarray, cmask: np.ndarray, work: Path):
    """LaMa over a crop of any size: single 512 run, or overlapping tiles.

    Tiles are 512 with stride 384 (128 px overlap), blended with a hanning
    window; tiles whose mask (dilated 32 px for context) is empty are
    skipped. Returns HWC float [0,1] at crop size, plus the tile grid.
    """
    ch, cw = cmask.shape
    if ch <= MODEL_SIZE and cw <= MODEL_SIZE:
        img_chw, mask_hw = to_model_input(crop, cmask)
        out = run_lama(img_chw, mask_hw, work)
        img = Image.fromarray((np.clip(out, 0, 1) * 255).astype(np.uint8)).resize(
            (cw, ch), Image.LANCZOS)
        return np.asarray(img, dtype=np.float32) / 255.0, [(0, 0)]

    stride = MODEL_SIZE - 128
    starts = lambda n: sorted(set(list(range(0, max(1, n - MODEL_SIZE + 1), stride))
                                  + [max(0, n - MODEL_SIZE)]))
    ys, xs = starts(ch), starts(cw)
    win = np.hanning(MODEL_SIZE).astype(np.float32)
    win2 = np.outer(win, win)
    acc = np.zeros((ch, cw, 3), np.float32)
    wacc = np.zeros((ch, cw), np.float32)
    ran = []
    # dilate mask 32 px so tiles carry context around the mask
    mimg = Image.fromarray((cmask * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(65))
    big_mask = np.asarray(mimg) > 0
    for y in ys:
        for x in xs:
            if not big_mask[y:y + MODEL_SIZE, x:x + MODEL_SIZE].any():
                continue
            t_img = crop[y:y + MODEL_SIZE, x:x + MODEL_SIZE]
            t_mask = cmask[y:y + MODEL_SIZE, x:x + MODEL_SIZE]
            img_chw, mask_hw = to_model_input(t_img, t_mask)
            out = run_lama(img_chw, mask_hw, work)
            acc[y:y + MODEL_SIZE, x:x + MODEL_SIZE] += out * win2[..., None]
            wacc[y:y + MODEL_SIZE, x:x + MODEL_SIZE] += win2
            ran.append((y, x))
    out = acc / np.maximum(wacc, 1e-6)[..., None]
    return np.clip(out, 0, 1), ran


def feather_alpha(mask: np.ndarray, sigma=2.0, hard_px=2):
    """Binary mask -> composite alpha that stays INSIDE mask+hard_px.

    LaMa regenerates the whole input, so pixels outside the mask must not
    be taken from its output: blur the mask for a soft inner edge, then
    hard-cut just outside the mask boundary.
    """
    m = Image.fromarray((mask * 255).astype(np.uint8))
    soft = np.asarray(m.filter(ImageFilter.GaussianBlur(sigma)), dtype=np.float32) / 255.0
    hard = np.asarray(m.filter(ImageFilter.MaxFilter(2 * hard_px + 1))) > 0
    return soft * hard


def lap_var(gray: np.ndarray, region: np.ndarray | None = None):
    """Variance of the 4-neighbour laplacian (sharpness proxy), no scipy.

    With `region`, only pixels whose 3x3 neighbourhood lies fully inside
    the region contribute (avoids artificial edges from masking).
    """
    g = gray.astype(np.float32)
    lap = (-4 * g[1:-1, 1:-1] + g[:-2, 1:-1] + g[2:, 1:-1]
           + g[1:-1, :-2] + g[1:-1, 2:])
    if region is not None:
        r = region[1:-1, 1:-1] & region[:-2, 1:-1] & region[2:, 1:-1] \
            & region[1:-1, :-2] & region[1:-1, 2:]
        if not r.any():
            return 0.0
        return float(lap[r].var())
    return float(lap.var())


def evaluate_case(name, full, mask, outdir: Path, work: Path, context=0.6, min_context=96):
    """full: HWC float [0,1]; mask: HW bool. Returns metrics dict."""
    ys, xs = np.nonzero(mask)
    y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
    mh, mw = y1 - y0, x1 - x0
    pad = int(max(min_context, context * max(mh, mw)))
    H, W = mask.shape
    cy0, cy1 = max(0, y0 - pad), min(H, y1 + pad)
    cx0, cx1 = max(0, x0 - pad), min(W, x1 + pad)

    crop = full[cy0:cy1, cx0:cx1]
    cmask = mask[cy0:cy1, cx0:cx1]
    out_crop, tiles = run_lama_tiled(crop, cmask, work)

    alpha = feather_alpha(cmask)
    alpha3 = alpha[..., None]
    comp = crop * (1 - alpha3) + out_crop * alpha3

    after = full.copy()
    after[cy0:cy1, cx0:cx1] = comp

    # metrics
    gray_before = crop.mean(axis=2)
    gray_after = comp.mean(axis=2)
    # surround ring: dilate(8) minus dilate(2) — must stay untouched
    ring = (np.asarray(Image.fromarray((cmask * 255).astype(np.uint8)).filter(
        ImageFilter.MaxFilter(17))) > 0)
    ring &= ~(np.asarray(Image.fromarray((cmask * 255).astype(np.uint8)).filter(
        ImageFilter.MaxFilter(5))) > 0)
    surround_shift = float(np.abs(comp - crop)[ring].mean()) if ring.any() else 0.0
    # seam: mean |gradient| in the boundary band (mask xor dilate(mask,3))
    band = cmask ^ (np.asarray(Image.fromarray((cmask * 255).astype(np.uint8)).filter(
        ImageFilter.MaxFilter(7))) > 0)
    def band_grad(g):
        gx = np.abs(np.diff(g, axis=1))[:-1, :]
        gy = np.abs(np.diff(g, axis=0))[:, :-1]
        b = band[1:, 1:]
        return float((gx[b].mean() + gy[b].mean()) / 2) if b.any() else 0.0
    seam_before = band_grad(gray_before)
    seam_after = band_grad(gray_after)
    # blur: sharpness inside the filled mask vs the natural surround ring
    blur_fill = lap_var(gray_after, cmask) if cmask.any() else 0.0
    blur_surround = lap_var(gray_before, ring) if ring.any() else 0.0
    # tile seams: gradient across internal tile boundaries inside the mask
    tile_seam_before = tile_seam_after = None
    if len(tiles) > 1:
        cw = cx1 - cx0
        bxs = sorted({t[1] for t in tiles} | {t[1] + MODEL_SIZE for t in tiles})
        bxs = [b for b in bxs if 0 < b < cw - 1]
        if bxs:
            cols = [b - 1 for b in bxs]
            m = cmask[:, cols] | cmask[:, bxs]
            d_b = np.abs(np.diff(gray_before, axis=1))[:, cols]
            d_a = np.abs(np.diff(gray_after, axis=1))[:, cols]
            if m.any():
                tile_seam_before = round(float(d_b[m].mean()), 5)
                tile_seam_after = round(float(d_a[m].mean()), 5)

    # save evidence: full after + 100% before/after crops around the mask
    tag = outdir / name
    tag.mkdir(parents=True, exist_ok=True)
    Image.fromarray((np.clip(after, 0, 1) * 255).astype(np.uint8)).save(
        tag / 'after_full.jpg', quality=90)
    bx0, bx1 = max(0, x0 - 128), min(W, x1 + 128)
    by0, by1 = max(0, y0 - 128), min(H, y1 + 128)
    Image.fromarray((full[by0:by1, bx0:bx1] * 255).astype(np.uint8)).save(tag / 'before_100.png')
    Image.fromarray((after[by0:by1, bx0:bx1] * 255).astype(np.uint8)).save(tag / 'after_100.png')
    np.save(tag / 'mask.npy', mask[by0:by1, bx0:bx1])

    return {
        'case': name, 'mask_px': int(mask.sum()), 'mask_bbox': [int(x0), int(y0), int(mw), int(mh)],
        'crop': [int(cx0), int(cy0), int(cx1 - cx0), int(cy1 - cy0)],
        'surround_shift': round(surround_shift, 5),
        'seam_grad_before': round(seam_before, 5), 'seam_grad_after': round(seam_after, 5),
        'lap_var_fill': round(blur_fill, 6), 'lap_var_surround': round(blur_surround, 6),
        'n_tiles': len(tiles),
        'tile_seam_before': tile_seam_before, 'tile_seam_after': tile_seam_after,
    }


def make_cases(W, H):
    """Mask cases on the stairs-to-mountain frame (5184x2916)."""
    def rect(x, y, w, h):
        m = np.zeros((H, W), bool); m[y:y + h, x:x + w] = True; return m

    cases = {}
    # 1. small distraction in smooth sky
    cases['small-sky'] = rect(2400, 300, 70, 45)
    # 2. thin diagonal line across sky (power-line stand-in)
    m = np.zeros((H, W), bool)
    for i in range(900):
        x = 1500 + i * 3
        y = 500 + int(i * 0.35)
        m[max(0, y - 3):y + 3, x:x + 4] = True
    cases['thin-line-sky'] = m
    # 3. large blob over textured terrain
    m = np.zeros((H, W), bool)
    yy, xx = np.mgrid[0:H, 0:W]
    m[((yy - 2350) / 320.0) ** 2 + ((xx - 2600) / 420.0) ** 2 <= 1] = True
    cases['large-textured'] = m
    # 4. edge-of-frame rectangle touching the right edge
    cases['edge-frame'] = rect(W - 160, 900, 160, 220)
    # 5. three disconnected small masks
    m = rect(1200, 400, 60, 60) | rect(3000, 700, 80, 50) | rect(2200, 2200, 100, 70)
    cases['multi-disconnected'] = m
    # 6. text over sky (rectangle band)
    cases['text-band-sky'] = rect(1800, 550, 420, 60)
    return cases


def main():
    image_path, outdir = Path(sys.argv[1]), Path(sys.argv[2])
    only = None
    if '--cases' in sys.argv:
        only = set(sys.argv[sys.argv.index('--cases') + 1].split(','))
    outdir.mkdir(parents=True, exist_ok=True)
    work = outdir / '_work'
    work.mkdir(exist_ok=True)

    full = np.asarray(Image.open(image_path).convert('RGB'), dtype=np.float32) / 255.0
    H, W = full.shape[:2]
    cases = make_cases(W, H)
    results = []
    for name, mask in cases.items():
        if only and name not in only:
            continue
        print(f'=== {name} (mask {int(mask.sum())} px) ===', flush=True)
        r = evaluate_case(name, full, mask, outdir, work)
        results.append(r)
        print(json.dumps(r), flush=True)
    (outdir / 'metrics.json').write_text(json.dumps(results, indent=1))
    print(f'wrote {outdir}/metrics.json')


main()
