#!/usr/bin/env python3
"""Independent native-resolution preview regression; disposable photos, no GUI."""
import importlib.util
from pathlib import Path
import shutil
import tempfile

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("engine_checks", ROOT / "verify/engine-0460.py")
checks = importlib.util.module_from_spec(spec)
exec(compile((ROOT / "verify/engine-0460.py").read_text().replace("sys.exit(main())", ""), str(ROOT / "verify/engine-0460.py"), "exec"), checks.__dict__)
with tempfile.TemporaryDirectory(prefix="immage-culling-") as tmp:
    work = Path(tmp)
    first = work / "first.jpg"
    second = work / "second.jpg"
    shutil.copy(ROOT / "app/sample/stairs-to-mountain.jpg", first)
    shutil.copy(first, second)
    e = checks.Engine(ROOT / "build/bin/darktable-engine", work, [])
    try:
        a = e.ask(cmd="open", path=str(first))["imgid"]
        e.ask(cmd="baseline_end")
        e.ask(cmd="set", op="exposure", enabled=True, params={"exposure": 1.0})
        e.ask(cmd="save")
        e.ask(cmd="close")
        b = e.ask(cmd="open", path=str(second))["imgid"]
        output = work / "detail.jpg"
        reply = e.ask(cmd="thumb", imgid=a, size=0, out=str(output))
        assert reply.get("ok"), reply
        assert reply.get("encoding") == "jpeg" and reply.get("source") == "rendered", reply
        assert output.read_bytes().startswith(b"\xff\xd8")
        fit = e.ask(cmd="thumb", imgid=b, size=800, prefer_source=True, out=str(output))
        assert fit.get("ok") and fit.get("source") == "jpeg", fit
        assert (fit["width"], fit["height"]) == (800, 450), fit
        assert len(output.read_bytes()) == 800 * 450 * 4
        rotated = work / "rotated.jpg"
        # Add an EXIF Orientation=6 tag to the landscape fixture.
        exif = bytes.fromhex("45786966000049492a0008000000010012010300010000000600000000000000")
        jpeg = second.read_bytes()
        rotated.write_bytes(jpeg[:2] + b"\xff\xe1" + (len(exif) + 2).to_bytes(2, "big") + exif + jpeg[2:])
        imported = e.ask(cmd="import", files=[str(rotated)])["images"][0]["imgid"]
        fit = e.ask(cmd="thumb", imgid=imported, size=800, prefer_source=True, out=str(output))
        assert fit.get("ok") and fit.get("source") == "jpeg", fit
        assert (fit["width"], fit["height"]) == (450, 800), fit
        fit = e.ask(cmd="thumb", imgid=a, size=800, prefer_source=True, out=str(output))
        assert fit.get("ok") and fit.get("source") != "jpeg", fit
        # Unedited RAWs use the embedded image, without touching originals.
        raw = work / "raw.ARW"
        shutil.copy(ROOT / "benchmarking/corpus/DSC07636.ARW", raw)
        e.ask(cmd="close")
        rawid = e.ask(cmd="open", path=str(raw))["imgid"]
        e.ask(cmd="close")
        fit = e.ask(cmd="thumb", imgid=rawid, size=800, prefer_source=True, out=str(output))
        assert fit.get("ok") and fit.get("source") == "embedded", fit
        assert max(fit["width"], fit["height"]) == 800, fit
        assert len(output.read_bytes()) == fit["width"] * fit["height"] * 4
        fit = e.ask(cmd="thumb", imgid=rawid, size=16000, prefer_source=True, out=str(output))
        assert fit.get("ok") and fit.get("source") == "embedded", fit
        assert fit["width"] > 1000 and fit["height"] > 1000, fit
        # 100% inspection (size 0) is the photo's own pixels: this camera
        # preview is smaller than the processed photo, so it is rendered
        assert max(fit["width"], fit["height"]) < 6000, fit
        reply = e.ask(cmd="thumb", imgid=rawid, size=0, out=str(output))
        assert reply.get("ok") and reply.get("source") == "rendered", reply
        e.ask(cmd="open", path=str(raw))
        e.ask(cmd="baseline_end")
        e.ask(cmd="set", op="exposure", enabled=True, params={"exposure": 1.0})
        assert e.ask(cmd="save").get("ok")
        editor_out = work / "editor.rgba"
        rendered = e.ask(cmd="render", width=800, height=800, rgba=str(editor_out))
        assert rendered.get("ok"), rendered
        e.ask(cmd="close")
        fit = e.ask(cmd="thumb", imgid=rawid, size=800, prefer_source=True, out=str(output))
        assert fit.get("ok") and fit.get("source") != "embedded", fit
        # Rendered thumbnails/Fit previews must be sRGB (DT_COLORSPACE_SRGB=1 or
        # headless DT_COLORSPACE_DISPLAY=8), not Adobe RGB (2), and match the editor.
        assert fit.get("color_space") in (1, 8), fit
        def channel_means(path):
            data = path.read_bytes()
            n = len(data) // 4
            return tuple(sum(data[c::4]) / n for c in range(3))
        ed_rgb = channel_means(editor_out)
        fit_rgb = channel_means(output)
        assert all(abs(x - y) < 3.0 for x, y in zip(ed_rgb, fit_rgb)), (ed_rgb, fit_rgb)
        fit = e.ask(cmd="thumb", imgid=rawid, size=800, camera_preview=True, out=str(output))
        assert fit.get("ok") and fit.get("source") == "embedded", fit
        assert max(fit["width"], fit["height"]) == 800, fit
        detail = e.ask(cmd="thumb", imgid=rawid, size=0, camera_preview=True, out=str(output))
        assert detail.get("ok") and detail.get("source") == "rendered", detail
        e.ask(cmd="open", path=str(second))
        # Request through the worker, as the app does, without replacing b.
        import json
        e.child.stdin.write(json.dumps(dict(cmd="thumb", imgid=a, size=0, out=str(output), tag=999)) + "\n")
        e.child.stdin.flush()
        assert e.sel.select(120), "worker preview timed out"
        reply = json.loads(e.child.stdout.readline())
        assert reply.get("ok"), reply
        assert e.ask(cmd="save").get("ok")
        assert e.ask(cmd="meta", imgid=b)["image"]["path"] == str(second)
        reply = e.ask(cmd="thumb", imgid=9999999, size=0, out=str(output))
        assert not reply.get("ok"), reply
        print("PASS native and Fit previews, edited JPEG and RAW fallback, worker path, editor preserved, invalid image")
    finally:
        e.quit()
