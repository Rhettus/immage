#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Precise capture metadata through actual engine JSON, no GUI/models."""
import argparse, importlib.util, subprocess, tempfile, json
from pathlib import Path
ROOT=Path(__file__).resolve().parent.parent
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument("--engine",type=Path,default=ROOT/"build/bin/darktable-engine")
args=parser.parse_args()
ENGINE=args.engine.resolve()
HELPER=ENGINE.parent/"immage-thumbnail-check"
if not HELPER.is_file():
 parser.error(f"helper not found beside the engine: {HELPER}; build immage-thumbnail-check")
spec=importlib.util.spec_from_file_location("engine_checks",ROOT/"verify/engine-0460.py")
checks=importlib.util.module_from_spec(spec)
exec(compile((ROOT/"verify/engine-0460.py").read_text().replace("sys.exit(main())", ""),str(ROOT/"verify/engine-0460.py"),"exec"),checks.__dict__)
with tempfile.TemporaryDirectory(prefix="immage-capture-json-") as tmp:
 work=Path(tmp)
 subprocess.run([str(HELPER),str(work),"--capture-only"],check=True)
 e=checks.Engine(ENGINE,work,[])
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
  ppm = work / "plain.ppm"
  # Enough bytes for Exiv2's format probe to report an unknown type, rather
  # than a short read; darktable can still import this valid PPM.
  ppm.write_bytes(b"P6\n16 16\n255\n" + bytes([127]) * (16 * 16 * 3))
  plain, good = e.ask(cmd="import", files=[str(ppm), str(valid)])["images"]
  assert plain["filename"] == "plain.ppm" and not plain.get("metadata_incomplete"), plain
  assert not plain.get("metadata_incomplete_fields") and good["exif"] == exif, plain
  again = e.ask(cmd="meta", imgid=plain["imgid"])["image"]
  assert not again.get("metadata_incomplete") and not again.get("metadata_incomplete_fields"), again
  print("PASS a valid format Exiv2 does not know is not marked as damage")
  unknown = work / "unknown-offset.jpg"
  unknown.write_bytes(valid.read_bytes().replace(b"-07:30", b"   :  "))
  empty, good = e.ask(cmd="import", files=[str(unknown), str(valid)])["images"]
  assert empty["exif"]["capture_offset"] == "   :  " and not empty.get("metadata_incomplete")
  assert good["exif"] == exif
  print("PASS unknown camera offset stays unchanged without a warning")
  for name, sentinel in [("zero-date", b"0000:00:00 00:00:00"),
                         ("blank-date", b"    :  :     :  :  ")]:
   assert len(sentinel) == 19
   photo = work / (name + ".jpg")
   data = valid.read_bytes();old = b"2026:11:15 12:34:56"
   assert old in data
   photo.write_bytes(data.replace(old, sentinel))
   image, good = e.ask(cmd="import", files=[str(photo), str(valid)])["images"]
   assert not image.get("metadata_incomplete") and not image.get("metadata_incomplete_fields"), image
   assert image["exif"]["capture_time_raw"] == "" and image["exif"]["datetime"] == "", image
   assert image["exif"].get("file_datetime"), image
   assert good["exif"] == exif and not good.get("metadata_incomplete"), good
   print("PASS", name, "is an unset clock with file-mtime fallback, not damage")
  broken = work / "empty.jpg"
  broken.touch()
  missing = work / "missing.jpg"
  directory = work / "directory.jpg"
  directory.mkdir()
  batch = e.ask(cmd="import", files=[str(broken), str(missing), str(directory),
                                    str(work/"bad-offset.jpg"), str(valid)])
  assert batch["skipped"] == ["empty.jpg", "missing.jpg", "directory.jpg"], batch
  assert not batch["unanswered"] and batch["done"] == 5, batch
  assert [i["filename"] for i in batch["images"]] == ["bad-offset.jpg", "capture.jpg"]
  print("PASS empty, missing and non-regular files are skipped and named")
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

# Actual IPTC bytes, not SQL-injected stand-ins: a failed write names every
# invalid UTF-8 field, leaves both files alone, and cannot reset away history.
with tempfile.TemporaryDirectory(prefix="immage-metadata-save-") as tmp:
 work=Path(tmp)
 helper=HELPER
 subprocess.run([str(helper),str(work),"--capture-only"],check=True)
 subprocess.run([str(helper),str(work),"--iptc-only"],check=True)
 e=checks.Engine(ENGINE,work,[])
 try:
  donor=e.ask(cmd="open",path=str(work/"capture.jpg"));assert donor.get("ok"),donor
  assert e.ask(cmd="baseline_end")["ok"]
  assert e.ask(cmd="set",op="exposure",enabled=True,params={"exposure":0.5})["ok"]
  assert e.ask(cmd="save")["ok"]
  old=(work/"capture.jpg.xmp").read_bytes();assert b"</x:xmpmeta>" in old

  photo=work/"latin1.jpg";original=photo.read_bytes();assert b"A\xe9B" in original
  imported=e.ask(cmd="import",files=[str(photo)]);assert imported.get("ok"),imported
  image=imported["images"][0];imgid=image["imgid"]
  assert image["metadata_incomplete_fields"]==["metadata.creator","metadata.rights"],image
  opened=e.ask(cmd="open",path=str(photo));assert opened.get("ok"),opened
  assert e.ask(cmd="baseline_end")["ok"]
  assert e.ask(cmd="set",op="exposure",enabled=True,params={"exposure":1.0})["ok"]
  xmp=Path(str(photo)+".xmp");xmp.write_bytes(old)
  failed=e.ask(cmd="save");assert not failed.get("ok"),failed
  error=failed.get("error","")
  assert "unreadable metadata fields: metadata.creator, metadata.rights" in error,error
  assert photo.read_bytes()==original and xmp.read_bytes()==old
  print("PASS Latin-1 save names both fields and preserves the original and old sidecar")

  e.ask(cmd="close")
  # The reset wrapper can fail before its inner write clears the error slot.
  # A directory makes reading the old sidecar fail even when tests run as root.
  healthy=e.ask(cmd="import",files=[str(work/"plain.ppm")])["images"][0]
  blocked=Path(str(work/"plain.ppm")+".xmp");blocked.mkdir()
  stale_reset=e.ask(cmd="history_discard",imgid=healthy["imgid"],drop_metadata=True)
  assert not stale_reset.get("ok"),stale_reset
  assert stale_reset.get("error")=="could not write the XMP sidecar",stale_reset
  assert "unreadable metadata fields" not in stale_reset.get("error",""),stale_reset
  blocked.rmdir()
  print("PASS reset early failure does not reuse the previous photo's error")
  # A reset batch refuses every bad row before making a token. There is no
  # abort write to misreport as recovery after history was already lost.
  preflight=e.ask(cmd="paste_batch",action="begin-reset",imgids=[donor["imgid"],imgid])
  assert not preflight.get("ok") and "token" not in preflight,preflight
  assert "unreadable metadata fields: metadata.creator, metadata.rights" in preflight.get("error",""),preflight
  assert xmp.read_bytes()==old and (work/"capture.jpg.xmp").read_bytes()==old
  print("PASS reset batch preflight names bad fields before any rollback")
  # An early failure on another photo must not reuse this thread's named error.
  (work/"capture.jpg").unlink()
  stale=e.ask(cmd="meta_set",imgid=donor["imgid"],title="Missing original")
  assert not stale.get("ok"),stale
  assert "unreadable metadata fields" not in stale.get("error",""),stale
  print("PASS an early sidecar failure does not reuse the previous photo's error")
  reset=e.ask(cmd="history_discard",imgid=imgid);assert not reset.get("ok"),reset
  assert "unreadable metadata fields: metadata.creator, metadata.rights" in reset.get("error",""),reset
  assert xmp.read_bytes()==old
  creator=e.ask(cmd="meta_set",imgid=imgid,creator="Recovered Creator")
  assert not creator.get("ok"),creator
  assert creator.get("error","").endswith("unreadable metadata fields: metadata.rights"),creator
  assert photo.read_bytes()==original and xmp.read_bytes()==old
  recovered=e.ask(cmd="meta_set",imgid=imgid,rights="Recovered Rights")
  assert recovered.get("ok"),recovered
  assert xmp.read_bytes()!=old
  reopened=e.ask(cmd="open",path=str(photo));assert reopened.get("ok"),reopened
  saved=e.ask(cmd="save");assert saved.get("ok"),saved
  sidecar=xmp.read_bytes()
  assert b"Recovered Creator" in sidecar and b"Recovered Rights" in sidecar
  assert b'darktable:operation="exposure"' in sidecar,"reset deleted history before failing"
  assert photo.read_bytes()==original
  print("PASS reset preflight preserves history; replacing each field allows a complete save")

  e.quit()
  e=checks.Engine(ENGINE,work,[])
  reopened=e.ask(cmd="open",path=str(photo));assert reopened.get("ok"),reopened
  meta=e.ask(cmd="meta",imgid=reopened["imgid"])["image"]
  assert meta["metadata"]["creator"]=="Recovered Creator",meta
  assert meta["metadata"]["rights"]=="Recovered Rights",meta
  assert not {"metadata.creator","metadata.rights"}.intersection(meta.get("metadata_incomplete_fields",[])),meta
  assert meta["edited"] and photo.read_bytes()==original,meta
  print("PASS replaced IPTC values and history persist after an engine restart")

  # Ordinary history undo and snapshot restore also propagate the writer's
  # named error rather than hiding it behind a generic sidecar failure.
  e.ask(cmd="close")
  failure=work/"failure.jpg";failure.write_bytes(original)
  imported=e.ask(cmd="import",files=[str(failure)]);assert imported.get("ok"),imported
  fid=imported["images"][0]["imgid"]
  begun=e.ask(cmd="paste_batch",action="begin",imgids=[fid]);assert begun.get("ok"),begun
  token=begun["token"]
  assert e.ask(cmd="paste_batch",action="commit",token=token).get("ok")
  undone=e.ask(cmd="paste_batch",action="undo",token=token);assert undone.get("ok"),undone
  update=undone["updates"][0]
  assert "unreadable metadata fields: metadata.creator, metadata.rights" in update["error"],update
  assert e.ask(cmd="paste_batch",action="release",token=token).get("ok")
  opened=e.ask(cmd="open",path=str(failure));assert opened.get("ok"),opened
  taken=e.ask(cmd="snapshot",action="take",imgid=fid);assert taken.get("ok"),taken
  restored=e.ask(cmd="snapshot",action="restore",imgid=fid,id=taken["id"])
  assert not restored.get("ok"),restored
  assert "unreadable metadata fields: metadata.creator, metadata.rights" in restored.get("error",""),restored
  assert failure.read_bytes()==original and not Path(str(failure)+".xmp").exists()
  print("PASS undo and snapshot restore name unreadable fields")

  # Begin with the bad bytes, repair inside the batch, then undo that repair.
  # The reply must be valid JSON even though the raw restore object is not.
  undo=work/"undo.jpg";undo.write_bytes(original)
  imported=e.ask(cmd="import",files=[str(undo)]);assert imported.get("ok"),imported
  uid=imported["images"][0]["imgid"]
  assert imported["images"][0]["metadata_incomplete_fields"]==["metadata.creator","metadata.rights"]
  begun=e.ask(cmd="paste_batch",action="begin-metadata-only",imgids=[uid]);assert begun.get("ok"),begun
  token=begun["token"]
  repaired=e.ask(cmd="meta_set",imgid=uid,creator="Undo Creator",rights="Undo Rights")
  assert repaired.get("ok"),repaired
  committed=e.ask(cmd="paste_batch",action="commit",token=token);assert committed.get("ok"),committed
  undo_xmp=Path(str(undo)+".xmp");before_undo=undo_xmp.read_bytes()
  undone=e.ask(cmd="paste_batch",action="undo",token=token);assert undone.get("ok"),undone
  update=undone["updates"][0]
  assert "unreadable metadata fields: metadata.creator, metadata.rights" in update["error"],update
  assert update["metadata_changed"] is True and update["metadata"]=={},update
  assert undo_xmp.read_bytes()==before_undo and undo.read_bytes()==original
  redone=e.ask(cmd="paste_batch",action="redo",token=token);assert redone.get("ok"),redone
  update=redone["updates"][0];assert update["error"] is None,update
  meta=e.ask(cmd="meta",imgid=uid)["image"]
  assert meta["metadata"]["creator"]=="Undo Creator" and meta["metadata"]["rights"]=="Undo Rights",meta
  assert b"Undo Creator" in undo_xmp.read_bytes() and b"Undo Rights" in undo_xmp.read_bytes()
  assert undo.read_bytes()==original
  print("PASS undo filters only its reply, names the restore failure, and redo recovers")

  control=work/"control.jpg";control_original=control.read_bytes();assert b"A\x01B" in control_original
  imported=e.ask(cmd="import",files=[str(control)]);assert imported.get("ok"),imported
  assert imported["images"][0]["metadata_incomplete_fields"]==["metadata.creator","metadata.rights"]
  opened=e.ask(cmd="open",path=str(control));assert opened.get("ok"),opened
  assert e.ask(cmd="baseline_end")["ok"]
  assert e.ask(cmd="set",op="exposure",enabled=True,params={"exposure":0.25})["ok"]
  saved=e.ask(cmd="save");assert saved.get("ok"),saved
  assert "unreadable metadata fields" not in saved.get("error",""),saved
  assert control.read_bytes()==control_original
  print("PASS valid UTF-8 control characters do not trigger the named UTF-8 save error")
 finally:e.quit()
