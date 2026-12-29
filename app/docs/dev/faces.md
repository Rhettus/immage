# Faces and the models Auto Cull needs (backend)

Auto Cull's **Subject focus** and **Closed eyes** checks run on a face detector, an eye model and a subject
mask model. All run on this computer; nothing downloads on its own. The Faces and eye models are installed in
Preferences > General > AI models (`AiModelsPrefs.tsx`), the Select Subject model is the editor's own
(`ai_model_ensure`) and is also offered there.

## Pieces
- `engine/faces.c`: command `faces_infer`, one float tensor file in, all outputs in a file out, on its own serial
  CPU worker through darktable's AI layer (a model folder needs `config.json` with an `id`). Knows nothing of faces.
- `engine/subject.c`: command `subject_mask`, the BiRefNet mask of a decoded preview, on its own serial worker.
- `packs.rs`: the generic model pack pipeline (pinned files with a size and SHA-256, download with Range resume,
  verify, repair, remove, cancel, `pack-state` / `pack-progress` events); `pack_cmds.rs` its commands and the
  eye model's. Downloads start only from `pack_download` (consent) or Resume / Repair after consent.
- `analysis_settings.rs`: the `ai.faces.*` settings (the Faces analysis switch and the consents).
- `faces_models.rs`: the Faces pack (YuNet 2023mar + SFace 2021dec) and `run`, the call into the engine. The OCEC
  eye model is not in a pack: its repository is MIT licensed (copyright Katsuya Hyodo), but its weights file carries no
  separate licence statement, so Immage neither bundles nor redistributes it. It is used only if `ocec_s.onnx` (SHA-256
  pinned) is in `<data>/models/faces-eyes/models/`, put there by the user or fetched by the eye model card
  (`eyes_model_download`, hash checked, discarded on a mismatch).
- `faces_detect.rs`: pure maths: 640 letterbox, YuNet decode, NMS, validity filters, pose, template alignment,
  SFace and OCEC inputs.
- `faces_service.rs`, `faces_store.rs`, `faces_cluster.rs`, `faces_cmds.rs`, `faces_eyes.rs`, `faces_culling.rs`:
  the face scan, the store (`faces.sqlite`, biometric, kept only in the app's data folder), grouping, the
  `faces_*` commands and the stored eye verdicts. Auto Cull uses `faces_service::detect_faces`, `faces_eyes`'s
  eye crops and verdict rule and `faces_cmds::load_picture`. Nothing here runs at start-up: `faces.sqlite` and
  the scan service open on first use (`people.rs`), when People asks through a `faces_*` command, and nothing is
  scanned or stored until the user turns People on and consents in the People view. `faces_eye_state` and
  `faces_eyes_for` (closed eyes in Find) are not registered yet.
- `faces_doubt.rs`: unlikely faces (on animals, statues, wheels), judged only for grouping. A grouping sets a face
  aside (`faces.doubt`) when the detector score is under 0.80, the photo's `person_share` (synced from Immage
  Accelerator in schema v7 `photos.person_share`) or stored Smart search vector reads as other than people, and no
  named person, joined pair or restore speaks for it. It is listed in Hidden and left out of the counts; the open
  photo still shows it. A short SFace embedding (`faces.strength`) may join a group but not start one.
- `morf_faces.rs`: delta sync of NAS faces from Immage Accelerator (`/api/v1/faces/changes`) into `faces.sqlite`
  via `put_scan_with_share_at` and `delete_photo_at`. Runs as a single-flight `"faces:accelerator"` job on
  `AnalysisQueue`, verifies recognizer-family compatibility (`sface` vs `arcface`), skips local scanning under
  the Accelerator root while active, and lets `faces_cmds::crop_file` fetch NAS face crops from
  `/api/v1/faces/crop` and Auto Cull (`cull_cmds::cached_face_reading`) reuse stored or Accelerator faces.
  Its place in the changes is `meta.accel_faces_seq`. It starts from 0 when the server, its catalog, the recognizer, the
  local model version or the folder mapping changes, and when the key is missing: `mark_all_stale` (Reprocess) deletes
  it. `advance_accel_seq_at` moves it only from where the pass read it, so a reprocess during a pass is not lost. After
  a mapping change, records at the old local paths move to the new ones with their names (`old_place`; the earlier
  mappings wait in `accel_faces_moved_from` until every change is read). Stale photos under the Accelerator's folder
  count as pending only until the sync has caught up (`State::settled_root`).
- `faces_feed.rs`: what the scan does next. A pass (`Service::scan`, every 4 s, or sooner when the list runs low) lists up
  to 1024 photos; each photo that finishes starts the next one, never more than two at a time. While the user opened,
  rendered or browsed photos in the last 2 s, only the regular pass starts photos. Its locks are leaves, and a slot is
  freed when its job ends in any way, also when `AnalysisQueue::cancel` drops it. The list is emptied when People is
  stopped or turned off, on `wake`, when a folder is asked for (it goes first) and while the command line scans.
  Grouping runs when the scan is idle, after a review decision, and during a scan at most every 60 s.
- Who may scan: `faces_service::may_scan` (pack, switch, this computer's consent, not stopped) allows a pass;
  `Models::scanning` is the same from memory, asked before each file. `may_ask` leaves the stop out: a folder asked
  for while People is stopped is queued and waits for Resume. `analysis_set` ends a stop when it turns People on.
- Find's `people` filter is answered by each source for itself. Immich gets its own people as `personIds` with
  `personAny` (`facesFilter.ts` `immichPeople`), and its results are not checked against the local path sets
  (`filter.ts` `passes`). Local searches never get Immich's ids (`immich.ts` `localSearchArgs`).
- Find's value lists follow the People filter: `find_facets` applies the same path sets as the search
  (`local_search_cmds::people_sets`), and the page counts again when the sets change (`faceSetsVersion`). Paths asked for
  before a change to the faces are shown when they arrive and asked for again (`facesFilter.ts` `wantFaceSets`).
- A RAW and its JPEG (same folder and name, same shape within 1 %) are one picture: the second file scanned copies the
  first's faces and mirrors it (`photos.companion_of`), and an answer about a face goes to the same face (IoU >= 0.5)
  in the other file. Two photos are scanned at a time, so both files of a pair can miss each other and find their own
  faces. `put_scan_at` therefore looks for the companion again inside its transaction, where writes take turns, and
  `link_companion` fills in the answers both ways, never over one the user gave. `link_stored_pairs` does the same
  once, when the store opens, for pairs stored apart before (`meta` key `pairs_linked`).
- A name the user gave outlives its row. `put_scan_with_share_at` (a face not found again), `put_failure_at` and
  `delete_photo_at` (the Accelerator's deletions) copy the names to `kept_answers`, and `give_back` puts them on an
  unanswered face that overlaps (IoU >= 0.5): of the same path, or of the same file (name and fingerprint) elsewhere
  once the old photo is no longer stored, so a photo moved on the NAS keeps its names whichever of the two changes
  arrives first. At the same path a file that changed (`same_file`) must also show the same face, by its embedding:
  another photo can take a file name. A kept name goes once its face has any answer, when the naming is undone, and
  with `delete_all`. "Not a face" answers are not kept.
- Moves and renames in Immage call `FaceStore::move_photos` (`move_cmds.rs` `faces_moved`, per photo) or
  `move_folder` (a folder renamed whole, after the reply) once the files moved, on a worker thread, through
  `people::Lazy::moved`, which does nothing without face data. Rows change path in steps of 200 photos, each one
  transaction under the store's lock only. A record of another file at the new path is dropped with its answers kept
  by fingerprint; the same picture there gets the answers of both. A RAW+JPG pair moves one file at a time:
  `pair_again` parts it and links it again.
- `faces.scope` (settings, written by the page) is "catalog" (the Library's folders, `library_selection`) or
  "folder" (only folders given to `faces_scan_folder` / `faces_scan_folder_with`, kept across a restart in
  faces.sqlite). Network shares are left out unless the user allowed them (`faces.network_sources`). Crops reach
  the page as bytes (`faces_crop_bytes`). Backup's `faces` component copies the live database with SQLite's
  online backup (`faces_store::snapshot_to`) and restores into it (`check_backup`, `restore_into`).
- The page: `peopleStore.ts` is the one door to the `faces_*` commands (`PeopleApi`, so the harness
  `app/harness/people.html` runs on fixtures); see People in [code-map.md](code-map.md). Changes and Undo run one at a
  time, in order (`inTurn`): a job must not wait for another `inTurn`, and its backend calls are bounded. The tiles a
  change takes away leave at once (`leaving`), are put back when it is refused (`putBack`), and a read that a change overtook is thrown away
  (`verify/people-store.test.mjs`).
- Group ids: `set_analysis_at` keeps a group's id only when it has exactly the faces it had, and gives any other a
  number never used before (`cluster_next` in `meta`). So an id the page still shows finds those faces or none, and
  none is said to the user. The name field asks for a group's faces when it opens (`facesOf`), not when it saves.
- `analysis_image.rs`: a small decoded picture of a photo without the pixel pipeline (the JPEG, or a RAW's
  embedded preview turned to the displayed orientation). It reads RAW headers with `catalog_meta*.rs`, the
  bounded, read-only EXIF/TIFF/ISO-BMFF extractor, which has no other user here.
- `tags_health.rs`: the failure ledger and back-off the face service uses (systemic failures wait and then block,
  one photo's failure skips that photo).

## Auto Cull
- `cull_subject.rs` (pure): measures a photo's subject from a mask, `apply` puts the reading in the frame's
  `FrameReading` (`subject_crispness`, `subject_share`, `subject_box`).
- `cull_faces.rs`: YuNet through the engine, and the face mask used for a face's crispness. A photo's faces are
  asked first; one without usable faces goes on to the subject mask (`mask_from_engine` in `cull_cmds.rs`).
- `cull_eyes.rs`: the closed-eyes verdict of a photo's main face (`main_face_outcome`): the main face is the most
  frontal and largest, at least 150 px wide; the eye crops and the verdict rule are `faces_eyes`' (closed when
  the worse eye is under 0.15, `Sensitivity::LookingDown` also takes one crop reading shut).
- `cull_plan.rs`: `Planned`, `EyeFinding`, `plan_with_eyes`: the eye check applies only to photos the plan keeps; a
  set whose every keeper is closed gives its place to its best open-eyed duplicate. `cull_cmds.rs` `closed_eyes`
  asks, one photo at a time, with the `eyes` progress phase.
- Without the Faces or eye model the kept photos carry `Unchecked` and the run goes on; the page (`background.ts`)
  also turns the check off for the run and says so.

## Checks
`cargo test faces_`, `cargo test cull_`, `cargo test packs`. `python3 verify/faces-engine.py` (engine outputs against
onnxruntime, with `IMMAGE_FACES_ROOT` and `IMMAGE_TEST_PHOTOS`). The engine-backed cull tests
(`real_engine_subject_mask_matches_the_photo_and_is_measured`, `real_engine_faces_are_found_and_measured`) are
`#[ignore]`d and need the engine, the models and a photo folder (see their doc comments).
