#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Precise capture metadata through actual engine JSON, no GUI/models."""
import importlib.util, subprocess, tempfile, json
from pathlib import Path
ROOT=Path(__file__).resolve().parent.parent
spec=importlib.util.spec_from_file_location("engine_checks",ROOT/"verify/engine-0460.py")
checks=importlib.util.module_from_spec(spec)
exec(compile((ROOT/"verify/engine-0460.py").read_text().replace("sys.exit(main())", ""),str(ROOT/"verify/engine-0460.py"),"exec"),checks.__dict__)
with tempfile.TemporaryDirectory(prefix="immage-capture-json-") as tmp:
 work=Path(tmp)
 subprocess.run([str(ROOT/"build/bin/immage-thumbnail-check"),str(work),"--capture-only"],check=True)
 e=checks.Engine(ROOT/"build/bin/darktable-engine",work,[])
 try:
  opened=e.ask(cmd="open",path=str(work/"capture.jpg"));assert opened.get("ok"),opened
  reply=e.ask(cmd="meta",imgid=opened["imgid"]);assert reply.get("ok"),reply
  exif=reply["image"]["exif"]
  assert exif["capture_time_raw"]=="2026:11:15 12:34:56.123456789",exif
  assert exif["capture_offset"]=="-07:30",exif
  assert exif["body_serial"]=="BODY-123",exif
  e.child.stdin.write(json.dumps({"cmd":"meta","imgid":opened["imgid"],"tag":999})+"\n");e.child.stdin.flush()
  assert e.sel.select(120),"tagged metadata worker timed out"
  worker=json.loads(e.child.stdout.readline());assert worker.get("ok") and worker.get("tag")==999,worker
  assert worker["image"]["exif"]==exif,"worker metadata changed capture fields"
  print("PASS foreground/worker engine JSON preserves capture fraction, UTC offset and body serial")
  valid = work / "capture.jpg"
  cases = [
   ("bad-offset", None, None, "capture_offset"),
   ("range", b"-07:30", b"+25:99", "capture_offset"),
   ("date", b"2026:11:15", b"2026:02:31", "capture_time_raw"),
   ("short", b"2026:11:15", b"2026\0\0\0\0\0\0", "capture_time_raw"),
   ("serial", b"BODY-123", b"BODY-\xff23", "body_serial"),
   ("control", b"BODY-123", b"BODY-\x0123", "body_serial"),
  ]
  for name, old, new, field in cases:
   photo = work / (name + ".jpg")
   if old:
    data = valid.read_bytes()
    assert old in data and len(old) == len(new)
    photo.write_bytes(data.replace(old, new))
   batch = e.ask(cmd="import", files=[str(photo), str(valid)])
   bad, good = batch["images"]
   assert bad["path"] == str(photo) and bad["metadata_incomplete"], bad
   assert bad["exif"][field] == "", bad
   field_id = {"capture_offset": "exif.capture_offset", "capture_time_raw": "exif.capture_time_raw",
               "body_serial": "exif.body_serial"}[field]
   assert bad["metadata_incomplete_fields"] == [field_id], bad
   assert good["exif"] == exif and not good.get("metadata_incomplete"), good
   assert not good.get("metadata_incomplete_fields"), good
   again = e.ask(cmd="meta", imgid=bad["imgid"])["image"]
   assert again["exif"] == bad["exif"] and again["metadata_incomplete"], again
   assert again["metadata_incomplete_fields"] == bad["metadata_incomplete_fields"], again
   print("PASS", name, "and following photo")
  combined = work / "combined.jpg"
  data = valid.read_bytes().replace(b"2026:11:15 12:34:56", b"2026:02:31 12:34:56")
  data = data.replace(b"-07:30", b"+25:99").replace(b"BODY-123", b"BODY-\xff23")
  combined.write_bytes(data)
  bad = e.ask(cmd="import", files=[str(combined)])["images"][0]
  expected = ["exif.body_serial", "exif.capture_offset", "exif.capture_time_raw"]
  assert bad["metadata_incomplete_fields"] == expected, bad
  again = e.ask(cmd="meta", imgid=bad["imgid"])["image"]
  assert again["metadata_incomplete_fields"] == expected, again
  print("PASS every unreadable source field is named in sorted order, including a cached reread")
  missing, good = e.ask(cmd="import", files=[str(work/"no-tags.jpg"), str(valid)])["images"]
  assert not missing.get("metadata_incomplete") and good["exif"] == exif
  print("PASS absent optional tags need no warning")
  unknown = work / "unknown-offset.jpg"
  unknown.write_bytes(valid.read_bytes().replace(b"-07:30", b"   :  "))
  empty, good = e.ask(cmd="import", files=[str(unknown), str(valid)])["images"]
  assert empty["exif"]["capture_offset"] == "   :  " and not empty.get("metadata_incomplete")
  assert good["exif"] == exif
  print("PASS unknown camera offset stays unchanged without a warning")
  broken = work / "empty.jpg"
  broken.touch()
  batch = e.ask(cmd="import", files=[str(broken), str(work/"bad-offset.jpg"), str(valid)])
  assert batch["skipped"] == ["empty.jpg"] and not batch["unanswered"], batch
  assert [i["filename"] for i in batch["images"]] == ["bad-offset.jpg", "capture.jpg"]
  print("PASS only empty file skipped")
  original = (work / "bad-offset.jpg").read_bytes()
  assert b"-07:00\xde" in original
  opened = e.ask(cmd="open", path=str(work / "bad-offset.jpg"))
  assert opened["ok"], opened
  assert e.ask(cmd="baseline_end")["ok"]
  assert e.ask(cmd="set", op="exposure", enabled=True, params={"exposure": 1.0})["ok"]
  assert e.ask(cmd="save")["ok"]
  assert e.ask(cmd="meta", imgid=opened["imgid"])["image"]["edited"]
  assert (work / "bad-offset.jpg").read_bytes() == original
  sidecar = (work / "bad-offset.jpg.xmp").read_bytes()
  assert b"OffsetTimeOriginal" not in sidecar and b"capture_offset" not in sidecar
  print("PASS photo with unreadable metadata is editable without rewriting its offset")
 finally:e.quit()
 log = (work / "engine.log").read_text(errors="replace")
 for name, _, _, field in cases:
  assert log.count(f"unreadable metadata ({field}): {work / name}.jpg") == 1, log
