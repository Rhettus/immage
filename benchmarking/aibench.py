#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Is AI faster on this computer's GPU? Times Immage's AI features on the CPU,
as the app runs them, and on each GPU provider ONNX Runtime offers here, and
checks the GPU's results against the CPU's.

Each provider gets a fresh darktable-engine (IMMAGE_AI_PROVIDER, engine/ai.c),
started twice on the same cache folder: the first start pays any one-time
model compile (CoreML, OpenVINO), the second shows what a later app start
pays. Timed, as the app asks for them (untagged requests, wall time):

- Select Subject (BiRefNet), Sky (SegFormer) and Depth (Depth Anything):
  the app unloads these after every run, so each run is load + run. Two
  copies of the photo, alternated, keep the engine's result cache from
  answering instead of the model
- Select Object (SAM 2.1): the first click on a photo encodes it, later
  clicks only decode
- Denoise preview (the loupe) and, with --full-denoise, a whole Denoise
- CLIP image and text embeddings (Smart search), with --clip

Results are compared with the CPU's: masks by the overlap of their
outlines (IoU), depth by correlation, the denoise preview by PSNR, CLIP by
cosine. Which provider darktable really attached is read from the engine's
`-d ai` log, so a GPU that silently fell back to the CPU shows as such.

    python3 -I benchmarking/aibench.py --photo some.raw [--full-denoise]
        [--engine PATH] [--models DIR] [--clip DIR] [--providers CPU,auto]
        [--ort-library DIR]
        [--runs 5] [--out FILE] [--keep]
    python3 -I benchmarking/aibench.py --report a.json b.json ...

The photo should be a raw (Denoise needs one). Models not installed are
skipped: install them from the app first (they live in the app's data
folder, models/ and clip-models/). Nothing outside a temporary folder is
written; the photo is copied. Close the app first on a computer with less
than 16 GB: each run loads the models again.
"""
import argparse
import array
import json
import math
import os
import platform
import re
import queue
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
APP_ID = "app.immage"
CLIP_REVISION = "6b7c523703ae26e39be4b03774966f8571c7f523"  # clip_models.rs REVISION
EXE = "darktable-engine" + (".exe" if os.name == "nt" else "")

# model folder: (label, request); in the order the app's menus list them
MASKS = [
    ("mask-subject-birefnet-lite", "Select Subject", {"cmd": "ai_mask", "kind": "subject"}),
    ("mask-scene-segformer-b2", "Select Sky", {"cmd": "ai_mask", "kind": "sky"}),
    ("mask-depth-da2-small", "Depth map", {"cmd": "ai_depth", "size": 256}),
]
OBJECT_MODEL = "mask-object-sam21-small"
DENOISE_MODEL = "rawdenoise-nind"


def data_dir():
    if sys.platform == "darwin":
        return Path.home() / "Library/Application Support" / APP_ID
    if os.name == "nt":
        return Path(os.environ.get("APPDATA", Path.home())) / APP_ID
    return Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local/share")) / APP_ID


def find_engine():
    cands = [os.environ.get("DT_ENGINE_BIN"), ROOT / "build/bin" / EXE]
    if sys.platform == "darwin":
        cands.append(Path("/Applications/Immage.app/Contents/Resources/darktable/bin") / EXE)
    elif os.name == "nt":
        for base in (os.environ.get("LOCALAPPDATA"), os.environ.get("ProgramFiles")):
            if base:
                cands.append(Path(base) / "Immage/darktable/bin" / EXE)
    else:
        cands += [Path("/usr/lib/Immage/darktable/bin") / EXE, Path("/usr/lib/immage/darktable/bin") / EXE]
    for c in cands:
        if c and Path(c).is_file():
            return Path(c)
    return None


def find_models():
    dirs = [d for d in (data_dir() / "models", ROOT / "build/ai-models") if d.is_dir()]
    count = lambda d: sum(1 for c in d.iterdir() if (c / "config.json").is_file())
    return max(dirs, key=count) if dirs else None


def find_clip():
    d = data_dir() / "clip-models" / CLIP_REVISION
    return d if (d / "engine/config.json").is_file() else None


# ---------------------------------------------------------------- the engine

# a GPU build of ONNX Runtime given with --ort-library (Linux: the bundled
# one is the CPU build): the engine checks a provider's entry point in the
# libonnxruntime.so the loader finds by name (device_ort_exports), darktable
# loads the one its setting names
ORT_LIBRARY = None


class Engine:
    def __init__(self, binary, models, work, provider, timeout):
        self.timeout = timeout
        work.mkdir(parents=True, exist_ok=True)
        self.log_path = work / f"engine-{int(time.time() * 1000)}.log"
        self.log = self.log_path.open("w")
        args = [str(binary), "--models", str(models), "--core",
                "--configdir", str(work / "config"), "--cachedir", str(work / "cache"),
                "--conf", "opencl=false", "-d", "ai"]
        env = os.environ | {"IMMAGE_AI_PROVIDER": provider}
        if ORT_LIBRARY:
            args += ["--conf", f"plugins/ai/ort_library_path={ORT_LIBRARY}"]
            env["LD_LIBRARY_PATH"] = os.pathsep.join(
                p for p in (str(ORT_LIBRARY.parent), os.environ.get("LD_LIBRARY_PATH")) if p)
        if sys.platform.startswith("linux"):
            env["XDG_DATA_HOME"] = str(work / "data")
            env.setdefault("OMP_WAIT_POLICY", "passive")
        flags = 0x0800_0000 if os.name == "nt" else 0  # CREATE_NO_WINDOW
        self.child = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                      stderr=self.log, creationflags=flags, env=env)
        # a thread reads the replies: Windows cannot wait on a pipe with a timeout
        self.lines = queue.Queue()
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        for line in self.child.stdout:
            self.lines.put(line)
        self.lines.put(None)

    def ask(self, req):
        """(seconds, reply) for one request; a tagged one is answered once
        its work is done, as clip_embed only runs tagged"""
        t0 = time.perf_counter()
        self.child.stdin.write((json.dumps(req) + "\n").encode())
        self.child.stdin.flush()
        deadline = time.monotonic() + self.timeout
        while True:
            try:
                line = self.lines.get(timeout=max(0.0, deadline - time.monotonic()))
            except queue.Empty:
                raise TimeoutError from None
            if line is None:
                raise RuntimeError("the engine stopped; its log: " + str(self.log_path))
            if not line.strip():
                continue
            reply = json.loads(line)
            # events and other requests' replies are not this one's
            if "ok" in reply and "event" not in reply and reply.get("tag") == req.get("tag"):
                return time.perf_counter() - t0, reply

    def _peak_windows(self):
        import ctypes
        from ctypes import wintypes

        class PMC(ctypes.Structure):
            _fields_ = [("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD)] + [
                (n, ctypes.c_size_t) for n in ("PeakWorkingSetSize", "WorkingSetSize",
                                               "QuotaPeakPagedPoolUsage", "QuotaPagedPoolUsage",
                                               "QuotaPeakNonPagedPoolUsage", "QuotaNonPagedPoolUsage",
                                               "PagefileUsage", "PeakPagefileUsage")]
        c = PMC()
        c.cb = ctypes.sizeof(c)
        ok = ctypes.windll.psapi.GetProcessMemoryInfo(wintypes.HANDLE(int(self.child._handle)), ctypes.byref(c), c.cb)
        return round(c.PeakWorkingSetSize / 2**20) if ok else None

    def stop(self):
        """The engine's peak memory (resident set, working set on Windows) in MB."""
        peak = self._peak_windows() if os.name == "nt" else None
        try:
            self.child.stdin.write(b'{"cmd":"quit"}\n')
            self.child.stdin.flush()
        except OSError:
            pass
        if hasattr(os, "wait4"):
            # its own rusage: the children's total would carry an earlier engine's peak
            deadline = time.monotonic() + 60
            while True:
                pid, status, ru = os.wait4(self.child.pid, os.WNOHANG)
                if pid:
                    self.child.returncode = os.waitstatus_to_exitcode(status)
                    peak = round(ru.ru_maxrss / (2**20 if sys.platform == "darwin" else 1024))
                    break
                if time.monotonic() > deadline:
                    self.child.kill()
                    deadline = float("inf")
                time.sleep(0.05)
        else:
            try:
                self.child.wait(timeout=60)
            except subprocess.TimeoutExpired:
                self.child.kill()
                self.child.wait()
        self.log.close()
        return peak

    def providers_used(self):
        keep = re.compile(r"enabled|enable failed|falling back|CPU only|provider auto ->|"
                          r"skipping|not available|ONNX Runtime \S+: using", re.I)
        seen = []
        for line in self.log_path.read_text(errors="replace").splitlines():
            if "[darktable_ai]" in line and keep.search(line):
                text = line[line.index("[darktable_ai]"):].strip()
                if text not in seen:
                    seen.append(text)
        return seen


# ---------------------------------------------------------- result checks

def raster(paths, n=96):
    """The outline as an n x n grid of 0/1, even-odd over every path."""
    polys = [[(p[0], p[1]) for p in path.get("points", [])] for path in paths or []]
    grid = bytearray(n * n)
    for y in range(n):
        fy = (y + 0.5) / n
        xs = []
        for poly in polys:
            for i in range(len(poly)):
                (x0, y0), (x1, y1) = poly[i], poly[i - 1]
                if (y0 <= fy) != (y1 <= fy):
                    xs.append(x0 + (fy - y0) * (x1 - x0) / (y1 - y0))
        xs.sort()
        for a, b in zip(xs[0::2], xs[1::2]):
            for x in range(max(0, int(a * n + 0.5)), min(n, int(b * n + 0.5))):
                grid[y * n + x] ^= 1
    return grid


def iou(a, b):
    if a is None or b is None:
        return None
    inter = sum(1 for p, q in zip(a, b) if p and q)
    union = sum(1 for p, q in zip(a, b) if p or q)
    return 1.0 if not union else inter / union


def correlation(a, b):
    if not a or not b or len(a) != len(b):
        return None
    n = len(a)
    ma, mb = sum(a) / n, sum(b) / n
    va = sum((x - ma) ** 2 for x in a)
    vb = sum((y - mb) ** 2 for y in b)
    if not va or not vb:
        return None
    return sum((x - ma) * (y - mb) for x, y in zip(a, b)) / math.sqrt(va * vb)


def cosine(a, b):
    if not a or not b or len(a) != len(b):
        return None
    return sum(x * y for x, y in zip(a, b)) / math.sqrt(sum(x * x for x in a) * sum(y * y for y in b))


def denoised(path, w, h):
    """The preview's denoised half (after), as floats, or None."""
    n = w * h * 3
    try:
        data = Path(path).read_bytes()
    except OSError:
        return None
    if len(data) != 8 * n:
        return None
    after = array.array("f")
    after.frombytes(data[4 * n:])
    if sys.byteorder != "little":
        after.byteswap()
    return after


def psnr(a, b):
    if a is None or b is None or len(a) != len(b):
        return None
    mse = sum((x - y) ** 2 for x, y in zip(a, b)) / len(a)
    peak = max(1.0, max(a))
    return float("inf") if mse == 0 else 10 * math.log10(peak * peak / mse)


def clip_tensors(work):
    """A fixed image tensor and a text one ("a photo of a dog"), as the
    engine reads them: little-endian float32 3x224x224, int64 2x77."""
    img = work / "clip-image.bin"
    vals = array.array("f", (math.sin(i * 0.001) * 1.5 for i in range(3 * 224 * 224)))
    if sys.byteorder != "little":
        vals.byteswap()
    img.write_bytes(vals.tobytes())
    tokens = [49406, 320, 1125, 539, 320, 1929, 49407]  # CLIP BPE ids
    ids = tokens + [49407] * (77 - len(tokens))
    mask = [1] * len(tokens) + [0] * (77 - len(tokens))
    txt = work / "clip-text.bin"
    txt.write_bytes(struct.pack("<154q", *ids, *mask))
    return img, txt


def warm_files(*dirs):
    """Read every model file once, so the first provider tested does not
    also pay for reading them from disk."""
    for d in dirs:
        if not d:
            continue
        for f in sorted(Path(d).rglob("*.onnx*")):
            with f.open("rb") as fh:
                while fh.read(1 << 24):
                    pass


# ------------------------------------------------------------- one provider

def run_provider(args, provider, work, models, clip_root, photos):
    """Two engine starts on one cache folder: the first start's timings and
    results, and the second start's first-use timings."""
    out = {"provider": provider, "starts": []}
    installed = {d.name for d in models.iterdir() if (d / "config.json").is_file()}
    for start in ("first", "again"):
        eng = Engine(args.engine, models, work, provider, args.timeout)
        rec = {"start": start, "ops": {}, "errors": []}
        try:
            # opening the photo decodes it: not AI time
            t, r = eng.ask({"cmd": "open", "path": str(photos[0])})
            if not r.get("ok"):
                raise RuntimeError("cannot open the photo: " + r.get("error", "?"))
            ops = rec["ops"]

            def time_op(name, req, keep=None, reopen=None):
                if reopen is not None:
                    eng.ask({"cmd": "open", "path": str(reopen)})
                try:
                    t, r = eng.ask(req)
                except TimeoutError:
                    ops.setdefault(name, {"runs": []})["timeout"] = args.timeout
                    raise
                o = ops.setdefault(name, {"runs": []})
                if not r.get("ok"):
                    o["error"] = r.get("error")
                    return None
                o["runs"].append(round(t, 3))
                if keep and "result" not in o:
                    o["result"] = keep(r)
                return r

            runs = args.runs if start == "first" else 1
            for model, label, req in MASKS:
                if model not in installed:
                    continue
                keep = (lambda r: r.get("data")) if req["cmd"] == "ai_depth" else (lambda r: list(raster(r.get("paths"))))
                for k in range(runs):
                    # the other copy each time: the result cache holds one photo per model
                    time_op(label, req, keep, reopen=photos[k % 2] if k else None)
                eng.ask({"cmd": "open", "path": str(photos[0])})
            if OBJECT_MODEL in installed:
                click = {"cmd": "ai_object", "points": [[0.5, 0.5, 1]]}
                keep = lambda r: list(raster(r.get("paths")))
                time_op("Select Object: first click", click, keep)
                for k in range(runs - 1 if start == "first" else 0):
                    time_op("Select Object: next click",
                            {"cmd": "ai_object", "points": [[0.3 + 0.1 * k, 0.5, 1]]})
            if DENOISE_MODEL in installed:
                prev = work / "dn.bin"
                for k in range(runs):
                    r = time_op("Denoise preview" + (": first" if k == 0 else ": next"),
                                {"cmd": "ai_denoise_preview", "u": 0.5 + 0.05 * k, "v": 0.5,
                                 "size": 512, "out": str(prev)})
                    if r and k == 0:
                        ops["Denoise preview: first"]["result"] = "psnr-only"
                        rec["_denoise"] = denoised(prev, r.get("width", 0), r.get("height", 0))
                if args.full_denoise and start == "first":
                    r = time_op("Denoise whole photo", {"cmd": "ai_denoise", "strength": 1.0})
                    if r and r.get("path"):
                        Path(r["path"]).unlink(missing_ok=True)
            if clip_root:
                img, txt = clip_tensors(work)
                for tower, path in (("vision", img), ("text", txt)):
                    for k in range(runs):
                        time_op(f"CLIP {tower}" + (": first" if k == 0 else ": next"),
                                {"cmd": "clip_embed", "tag": 900 + k, "tower": tower, "model_root": str(clip_root),
                                 "input": str(path)}, keep=lambda r: r.get("embedding"))
        except TimeoutError:
            rec["errors"].append(f"timed out after {args.timeout} s")
        except Exception as e:  # noqa: BLE001 - reported, the next provider still runs
            rec["errors"].append(str(e))
        finally:
            rec["peak_mb"] = eng.stop()
            rec["providers_log"] = eng.providers_used()
        out["starts"].append(rec)
        if rec["errors"] and start == "first":
            break
    return out


def compare_with_cpu(result, cpu):
    """Each op's agreement with the CPU's first-start result."""
    ref = {k: v for k, v in cpu["starts"][0]["ops"].items()}
    first = result["starts"][0]
    for name, o in first["ops"].items():
        r = ref.get(name)
        if not r or "result" not in o or "result" not in r:
            continue
        if name.startswith("Depth"):
            o["match"] = {"correlation": correlation(o["result"], r["result"])}
        elif name.startswith("CLIP"):
            o["match"] = {"cosine": cosine(o["result"], r["result"])}
        elif name.startswith("Denoise"):
            o["match"] = {"psnr_db": psnr(first.get("_denoise"), cpu["starts"][0].get("_denoise"))}
        else:
            o["match"] = {"iou": iou(o["result"], r["result"])}


def accel(args, models, work):
    """The GPU providers ai_accel lists here."""
    eng = Engine(args.engine, models, work, "CPU", args.timeout)
    try:
        _, v = eng.ask({"cmd": "version"})
        _, r = eng.ask({"cmd": "ai_accel"})
        return v.get("version", "?"), [p["id"] for p in r.get("providers", [])] if r.get("ok") else []
    finally:
        eng.stop()


# ------------------------------------------------------------------ report

def median(xs):
    xs = sorted(xs)
    return xs[len(xs) // 2] if len(xs) % 2 else (xs[len(xs) // 2 - 1] + xs[len(xs) // 2]) / 2


def fmt_s(x):
    return "–" if x is None else (f"{x * 1000:.0f} ms" if x < 1 else f"{x:.2f} s")


def fmt_match(m):
    if not m:
        return ""
    k, v = next(iter(m.items()))
    if v is None:
        return "?"
    return {"iou": f"IoU {v:.3f}", "correlation": f"r {v:.4f}", "cosine": f"cos {v:.4f}",
            "psnr_db": "identical" if v == float("inf") else f"{v:.1f} dB"}[k]


def report(reports):
    lines = []
    for rep in reports:
        m = rep["machine"]
        lines.append(f"## {m['system']} {m['release']}, {m['machine']}: {m.get('cpu') or '?'}")
        lines.append("")
        lines.append(f"{rep['at']}, engine {rep.get('engine_version', '?')}, photo {rep['photo']}, "
                     f"providers offered: {', '.join(rep['offered']) or 'none'}")
        lines.append("")
        provs = [p["provider"] for p in rep["results"]]
        names = []
        for p in rep["results"]:
            for s in p["starts"]:
                for n in s["ops"]:
                    if n not in names:
                        names.append(n)
        head = ["Operation"] + [f"{p} (first start)" for p in provs] + [f"{p} (next start)" for p in provs[1:] or provs]
        lines.append("| " + " | ".join(head) + " |")
        lines.append("|" + "---|" * len(head))
        cpu_first = rep["results"][0]["starts"][0]["ops"] if rep["results"] else {}
        for n in names:
            row = [n]
            for p in rep["results"]:
                o = p["starts"][0]["ops"].get(n) if p["starts"] else None
                if not o or not o.get("runs"):
                    row.append(o.get("error", "–")[:40] if o else "–")
                    continue
                t = median(o["runs"])
                cell = fmt_s(t)
                c = cpu_first.get(n)
                if p is not rep["results"][0] and c and c.get("runs"):
                    cell += f" ({median(c['runs']) / t:.1f}×)"
                if o.get("match"):
                    cell += f", {fmt_match(o['match'])}"
                row.append(cell)
            for p in rep["results"][1:] or rep["results"]:
                o = p["starts"][1]["ops"].get(n) if len(p["starts"]) > 1 else None
                row.append(fmt_s(o["runs"][0]) if o and o.get("runs") else "–")
            lines.append("| " + " | ".join(row) + " |")
        lines.append("")
        for p in rep["results"]:
            s0 = p["starts"][0]
            used = "; ".join(s0["providers_log"][:6]) or "no provider lines in the log"
            lines.append(f"- **{p['provider']}**: peak memory {s0.get('peak_mb') or '?'} MB. {used}"
                         + (f" **Errors:** {'; '.join(s0['errors'])}" if s0["errors"] else ""))
        lines.append("")
    lines.append("Times are medians; × is the CPU's time over this one's (above 1 is faster). "
                 "Select Subject, Sky and Depth include loading the model, as the app does on every use. "
                 "Matches compare with the CPU's result.")
    return "\n".join(lines)


# -------------------------------------------------------------------- main

def cpu_name():
    try:
        if sys.platform.startswith("linux"):
            for line in Path("/proc/cpuinfo").read_text().splitlines():
                if line.startswith("model name"):
                    return line.split(":", 1)[1].strip()
        if sys.platform == "darwin":
            return subprocess.run(["sysctl", "-n", "machdep.cpu.brand_string"], capture_output=True,
                                  text=True).stdout.strip()
        if sys.platform.startswith("linux"):
            out = subprocess.run(["lscpu"], capture_output=True, text=True).stdout
            for line in out.splitlines():
                name = line.split(":", 1)[1].strip() if line.startswith("Model name:") else ""
                if name and name != "-":
                    return name
    except Exception:  # noqa: BLE001
        pass
    return platform.processor()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--photo", type=Path, help="a raw photo (copied, never changed)")
    ap.add_argument("--engine", type=Path, help="darktable-engine; default: this checkout's or the installed app's")
    ap.add_argument("--models", type=Path, help="the AI models folder; default: the app's or build/ai-models")
    ap.add_argument("--clip", type=Path, help="the CLIP model folder (clip-models/<revision>); default: the app's")
    ap.add_argument("--providers", help="comma separated, CPU first; default: CPU, auto and each GPU provider offered")
    ap.add_argument("--runs", type=int, default=5)
    ap.add_argument("--full-denoise", action="store_true", help="also denoise the whole photo (minutes on a CPU)")
    ap.add_argument("--timeout", type=int, default=600, help="seconds one request may take")
    ap.add_argument("--out", type=Path, help="the JSON report; default: benchmarking/results/ai/<host>-<time>.json")
    ap.add_argument("--ort-library", type=Path,
                    help="Linux: a GPU build of ONNX Runtime 1.24 (its libonnxruntime.so, or its lib folder)")
    ap.add_argument("--keep", action="store_true", help="keep the work folder and the engines' logs")
    ap.add_argument("--report", nargs="+", type=Path, help="print reports as Markdown and stop")
    args = ap.parse_args()

    if args.report:
        print(report([json.loads(p.read_text()) for p in args.report]))
        return 0
    if not args.photo or not args.photo.is_file():
        ap.error("--photo: give a raw photo")
    args.engine = args.engine or find_engine()
    if not args.engine or not args.engine.is_file():
        ap.error("no darktable-engine found; give --engine")
    models = args.models or find_models()
    if not models or not models.is_dir():
        ap.error("no AI models folder found; install a model from the app or give --models")
    global ORT_LIBRARY
    if args.ort_library:
        lib = args.ort_library / "libonnxruntime.so" if args.ort_library.is_dir() else args.ort_library
        if not lib.is_file():
            ap.error(f"--ort-library: no {lib}")
        ORT_LIBRARY = lib.resolve().parent / lib.name
    clip_root = args.clip or find_clip()
    if clip_root and not (clip_root / "engine/config.json").is_file():
        ap.error("--clip: not a CLIP model folder (no engine/config.json)")

    base = Path(tempfile.mkdtemp(prefix="immage-aibench-"))
    try:
        photos = []
        for name in ("a", "b"):
            d = base / "photos" / name
            d.mkdir(parents=True)
            photos.append(Path(shutil.copy2(args.photo, d / args.photo.name)))
        warm_files(models, clip_root)
        version, offered = accel(args, models, base / "probe")
        provs = args.providers.split(",") if args.providers else ["CPU", "auto"] + offered
        if provs[0] != "CPU":
            provs.insert(0, "CPU")
        installed = {d.name for d in models.iterdir() if (d / "config.json").is_file()}
        wanted = [m for m, _, _ in MASKS] + [OBJECT_MODEL, DENOISE_MODEL]
        missing = [m for m in wanted if m not in installed]
        print(f"engine {args.engine}\nmodels {models}\nCLIP {clip_root or 'not installed'}\n"
              f"not installed, skipped: {', '.join(missing) or 'none'}\n"
              f"providers offered here: {', '.join(offered) or 'none'}; testing {', '.join(provs)}", flush=True)
        results = []
        for p in provs:
            print(f"-- {p} ...", flush=True)
            results.append(run_provider(args, p, base / p, models, clip_root, photos))
            for s in results[-1]["starts"]:
                for e in s["errors"]:
                    print(f"   {s['start']} start: {e}", flush=True)
        for r in results[1:]:
            compare_with_cpu(r, results[0])
        for r in results:
            for s in r["starts"]:
                s.pop("_denoise", None)
                for o in s["ops"].values():
                    o.pop("result", None)
        rep = {"immage": "ai-bench", "at": time.strftime("%Y-%m-%d %H:%M:%S"),
               "machine": {"system": platform.system(), "release": platform.release(),
                           "machine": platform.machine(), "cpu": cpu_name()},
               "engine": str(args.engine), "engine_version": version,
               "ort_library": str(ORT_LIBRARY) if ORT_LIBRARY else None, "photo": args.photo.name, "offered": offered, "skipped": missing,
               "results": results}
        out = args.out or HERE / "results/ai" / f"{platform.node() or 'host'}-{time.strftime('%Y%m%d-%H%M%S')}.json"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(rep, indent=1))
        print()
        print(report([rep]))
        print(f"\nsaved {out}")
    finally:
        if args.keep:
            print(f"work folder and logs kept in {base}")
        else:
            shutil.rmtree(base, ignore_errors=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
