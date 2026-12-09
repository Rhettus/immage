# Library

Immage has no catalog. You add folders, browse them in the filmstrip or the
grid, and rate, label and keyword photos there. Everything you set is
written to the photo's XMP sidecar, so it travels with the photo and
darktable sees it too.

**If you've used another editor:** think of it as a folders panel without
the import step. Adding a folder never copies or moves anything. Collections
don't exist; [Immich](immich.md) can do that job, and
[saved filters](#saved-filters) in Find remember a search and its filters, so
a folder's "smart collection" is one click away.

## Videos

The Library grid lists supported photos and videos. Supported video extensions
are MOV, MP4, M4V, MTS, M2TS, AVI, WebM and MKV. Playback depends on the codecs
available to your operating system's media decoder.

On Linux, the AppImage brings its own GStreamer plugins for the videos
cameras and phones record: MP4 and MOV with H.264, HEVC or ProRes, AVCHD
(MTS, M2TS), AVI, MKV and WebM. Nothing needs installing.

With NVIDIA graphics under X11, Immage uses your system's WebKitGTK, and with
it your system's GStreamer. Install your distribution's GStreamer base, good
and libav plugins; on Arch Linux these are `gst-plugins-base`,
`gst-plugins-good` and `gst-libav`. Without the good plugins, Immage lists,
marks and filters videos but does not play them or draw their first frame:
tiles keep the video icon, and Culling Preview names the package to install.
Restart Immage after installing it.

Hover a video tile for a muted loop. Single-click to select the clip, or
double-click to open it in Culling Preview. Playback starts muted. Use the
player controls to pause, seek, or turn on audio.
Ratings, rejection, color labels, Pick and keywords work as they do for photos.
On mounted, writable folders, Immage saves these marks in
`<filename>.<ext>.xmp` beside the video. For Immich-only results or folders that
cannot be written, marks are kept in Immage's local catalog instead.

## Folders

Open the **Folders** card in the **Library** panel.

- **+ Add folder…** adds a folder to the list and opens it in Grid view.
  Dragging a folder from Finder or Explorer onto Immage's window does the
  same.
- Click a folder in the tree to open it. The arrow beside it shows its
  subfolders.
- Right-click a folder for **New Folder…**, **Show in Finder** (Explorer
  on Windows, the file manager on Linux) and **Remove from List**.
  **New Folder…** opens the folder and adds a row at the top of its
  subfolders with the name selected: type a name and press Enter, or press
  Esc to cancel. The folder is made on disk, and an existing name is
  refused. You can then drag photos onto it.
- Hover a folder and click **×** to take it off the list, whether it is
  one you added or a subfolder inside one. A subfolder taken off the list
  is left out of **Include subfolders** too. Its files stay where they
  are; adding or dragging the folder in again brings it back.
- **Include subfolders** shows the photos in a folder's subfolders too.
  It is off unless you
  turn it on. Even a folder with hundreds of thousands of photos stays
  responsive while it is read: the first photos show at once, and the rest
  join the grid every second or two until the read finishes.
- The refresh button reads the folders, and the open folder's photos,
  again: use it after adding files from outside Immage.
- The **×** beside a top-level folder takes it off the list. Nothing is
  deleted.
- When the open photo is in a folder you aren't browsing, that folder is
  marked with a dot.
- When your folders are on more than one drive, each drive is a heading
  over its folders, so two folders with the same name (a 2026 on your
  computer and a 2026 on a NAS) are told apart. A network share shows a
  network icon and its server's name, or its address when the share was
  connected by address; double-click the name or address to give it a
  name of your own, and clear it to go back. Click a heading to fold it. A
  folder on a share that isn't connected stays under its share, dimmed.
  Hover over a drive heading and click **×**, then choose **Remove from list**
  in the confirmation to remove all its listed folders at once. This also works when the heading is folded or the
  drive is offline. Photos and sidecars stay on the drive. Add a folder again
  to bring it back to the list.
  A folder inside the local folder set up for Immich or Immage Accelerator is always
  treated as a network share. If that share isn't mounted, its drive heading
  gets a red dot and its folders can't be opened or browsed, and nothing in
  them is changed. The dot turns green and the folders are read again once the
  share is mounted. With Immage Accelerator and Immage Accelerator on, the folders
  instead list their photos from Immage's local copy of the Immage Accelerator catalog.
  Photos on the disconnected share show a small red dot. Enable **Sync
  thumbnails for offline browsing** in Immage Accelerator preferences to see
  previously synced previews in these folders. Mount the share to open the
  originals. See [Offline thumbnail browsing](immage-accelerator.md#offline-thumbnail-browsing).
- A folder on a slow share fills in gradually. Opening another folder, or a
  photo from your own drive, doesn't wait for it: the share's reading stops
  after the file it is on. Photos you opened before appear straight away from
  Immage's saved copy; the share's files are checked for changes side by side
  for at most a few seconds, and a file that hasn't answered by then keeps its
  saved copy until you next open the folder. A folder whose listing doesn't come
  back within 10 seconds is reported as not answering. While a photo on a slow
  share is being read, the rest of Immage stays responsive: you can open
  other folders, and photos from your own drive, and keep editing. The photos
  you open or scroll to are read first. When a photo Immage has to read in
  first, such as one from a Immage Accelerator catalog or a search result, takes 5
  seconds or more on a network share, work you aren't waiting on (Smart
  search, and thumbnails off screen) leaves that share for a minute, or until
  a read is quick again; those thumbnails load when you scroll to them.
- A drive or share that stops answering mid-folder doesn't freeze Immage. A
  file that doesn't answer within 5 seconds is skipped, and so is the rest of
  that drive until the stuck file answers or the drive is unplugged, so photos
  and thumbnails on your other drives still load. Its photos keep their
  placeholders and are asked for again when you scroll to them or reopen the
  folder. On your computer's own disk only that file's
  folder is skipped, for 30 seconds. Open the folder again once the drive is
  back to read the skipped files.
- Editing comes first. While you zoom or adjust an open photo, the folder's
  reading and thumbnails slow down and catch up when you pause.

Folders you import into join the list by themselves. The list, the open
folder and the last photo are remembered when you quit.
On startup, the grid appears while the folder is read. If you left a photo
open, Immage switches to it when its first preview is ready. If the photo is
missing or cannot load, the grid stays available so you can choose another.
If the last folder is unavailable, Immage tries your other recent folders.

![The Folders card with one folder added and Include subfolders off](images/library-folders.png)
<!-- screenshot: Library panel, Folders card open, Include subfolders off, one folder added -->

### Experimental tethering

Tethering is off by default. Under **Preferences → Tethering**, turn on
**Experimental tethering** to show the camera icon on the right rail. Click
the camera icon to open the **Tethering** panel. Turning the preference off
hides the tool, turns off capture watch, and ends live view.

The **Tethering** panel has these parts, from top to bottom:

- **Session** shows the active session, its destination, and the next filename.
  It also holds the **Capture watch** status row, the **Film scanning** switch,
  and the **End session** button. **Session options** holds **Edit session** and
  **Use as preset**.
- **Film scan** appears under **Session** when **Film scanning** is on. It has
  the same steps as the [Negative panel](negative.md), plus the roll calibration
  controls.
- **Camera** shows the exposure mode as a large letter badge (M, A, S, or P).
  Shutter speed, aperture, ISO, white balance, and High Res are a grid of tiles
  with icons. Click a tile to choose a value. The live view controls are grouped
  under **Live view**.
- At the bottom, **Start live view** (or **Stop live view**), with a large
  shutter button below it.

The cards follow the workspace’s panel focus setting. Hold Alt (Option on Mac)
when opening a card to reverse the usual focus behavior.

Direct Wi-Fi capture and live view currently support the OM-1 Mark II.

### Watching for OM Capture RAWs

Open the destination folder in the Library, then select **Turn on** in the
**Capture watch** row of the **Session** card. When the row reads **Capture
watch on**, take a photo in OM Capture. New OM-1 Mark II ORFs appear in the grid
and filmstrip as their RAW data finishes arriving. The watch uses the
original files in the folder and keeps your current photo and selection.

The watch checks the open folder only. Files already present when the watch
starts, JPEGs, and subfolders are outside the watch. Select **Turn off**,
switch folders, or open search results to stop watching. An import
already in progress can finish in the catalog. This feature is available for
folders opened from the filesystem.

### Taking one OM-1 Mark II photo over Wi-Fi

The **Camera** card shows the direct controls once capture watch is on and
pairing is set up. Start with a writable folder on a local drive.

1. On macOS, you can pair directly over USB in **Preferences → Tethering**
   without OM Capture, or use an existing PC pairing on any platform. When
   ready to connect over Wi-Fi, put the camera in **Wi-Fi Connection → PC
   Connection** on the same local network and close OM Capture.
2. Set the camera to single-shot drive, RAW or RAW+JPEG, and a shutter speed
   of one second or faster.
3. Open **Preferences → Tethering** to manage pairing in the **OM SYSTEM**
   card. On macOS, connect the camera over USB in **PC Remote (RAW/Control)**
   mode and use **Pair over USB** to check the four Wi-Fi pairing slots, pick a
   computer name (up to 15 bytes), and pair into an empty slot (or replace or
   clear an existing slot with confirmation). Pairing writes a generated
   identity to the camera and fills in the paired computer name and PTP/IP GUID
   automatically; unplug USB, switch the camera to Wi-Fi PC Connection, select
   that slot, and enter the camera’s local IPv4 address. On Linux and Windows
   (or when using an existing PC pairing), enter the camera’s local IPv4
   address, the exact paired computer name, and the full 16-byte PTP/IP GUID
   as 32 hexadecimal digits manually. **Save pairing** stores all three in the
   system keychain for future app launches. **Use for this session** applies the
   entered values until Immage quits and leaves any saved pairing intact.
   **Forget pairing** clears the saved and active values. Immage asks for no
   separate password.
4. With capture watch on and the pairing available, Immage
   automatically reads the camera’s exposure mode, shutter speed, aperture,
   ISO, white balance, and High Res Shot into the **Camera** card. Use the
   **White balance** tile to select a mode offered by the camera. The aperture
   tile shows the f-number reported by the OM-1 Mark II.
   The camera determines which values can be changed in its current mode.
   Immage reads the settings again after a change. Use **Read camera
   exposure** after changing settings on the camera. During live view, reading or
   changing a camera setting keeps the live-view session open and holds the last
   frame visible until the camera replies.
5. Click the large shutter button at the bottom of the **Tethering** panel and
   keep Immage open until the result appears. If live view is running, Immage
   shoots within the active live-view session, keeps the last frame visible
   during transfer, and resumes the feed right after capture.

The activity bar at the lower left of the viewer shows when Immage is
waiting for the camera, transferring a file, or saving the photo. Immage
starts a direct download as soon as the camera announces the file. Capture
errors stay visible in the Tethering panel. During transfer, it shows how much of the current file has arrived. A High Res Shot
can transfer a camera preview and reference frame before the merged RAW.

For a multi-shot RAW, choose **Tripod** or **Handheld** under **High Res Shot**,
then press the shutter button and wait for the camera to finish merging and
transferring the result. Immage saves the merged ORF from the camera’s
direct transfer. Select **Off** under **High Res Shot** to return to
single-shot capture.

Immage saves the completed ORF under a unique filename in the original
destination. Direct transfer targets the computer, so check the destination
for your original RAW. Keep watching that folder
to see the RAW enter the Library. The main photo area briefly shows a review of the
new capture and then returns to live view or the active photo. Use **Capture
review duration** to choose 3, 5, or 10 seconds in the session settings or, when
shooting without a saved session, in the **Session** card. During review, **Hold review**
keeps the capture visible, **Resume timer** restarts the countdown,
**Dismiss review** returns to the previous view, and **Open in editor**
stops live view and opens the captured RAW for editing. For a film scan,
choose **Open in Negative** to stop live view and open the RAW in the
film scan card. Turn on **Film scanning** in the **Session**
card to make **Open in Negative** the primary action and keep review open
until you choose an action. The scan stays in the Tethering panel, so you do
not switch to the Negative panel and back. If you switch folders during the shot,
you can still return to the destination and open the saved RAW. If Immage
reports an uncertain capture or an unconfirmed release, check the camera
and destination folder before shooting again. Immage sends each shutter request once.

The capture path was tested with firmware 1.00 from Linux.

### Saving and resuming shooting sessions

In the **Session** card, select **New session**, name the shoot, and
choose a writable local **Destination**. Set the **Filename pattern**,
**Next sequence**, and **Capture review duration**, then select **Save and
resume**. Immage opens the destination and starts watching for captures.
Pair the camera in **Preferences → Tethering** to take Wi-Fi photos.

Use one `{seq}` token in the pattern. Apart from the token, the pattern
accepts letters A–Z, digits, spaces, hyphens, and underscores. Immage adds
`.ORF`. A pattern of `Studio-{seq}` starting at 1 produces
`Studio-0001.ORF`. Immage skips occupied filenames and advances the
sequence after saving the RAW. Starting again with an earlier sequence
also skips existing files.

After restarting Immage, open **Tethering**, select the saved session,
and choose **Resume session**. The **Session** card shows the active session
and its next filename. Under **Session options**, **Edit session** changes the
session's settings, and **Use as preset** copies the destination, pattern, and
review duration into a new named session with its own sequence starting at 1.
**End session** turns capture watch off and keeps the session available to
resume. The pattern and sequence apply to Wi-Fi captures taken in Immage. Files
delivered by OM Capture keep their original names.

For film scanning, a named session can also save a
[roll calibration](negative.md#reuse-a-reference-conversion-across-a-roll) with
all Negative conversion settings from a reference RAW and apply them to later
captures automatically or on demand.

### Using OM-1 Mark II live view over Wi-Fi

With the same pairing details and capture watch on, select **Start live
view** at the bottom of the **Tethering** panel. The main photo area displays
the camera feed and returns to the active photo when live view ends.
The RGB histogram above the cards shows the camera’s JPEG preview. The left
triangle shows shadow clipping and the right triangle shows highlight clipping.
Press **J** to toggle both clipping overlays on the feed, or click a triangle
to toggle its overlay individually. Shadows appear blue and highlights red.
The overlay uses the editor’s current RGB or luminance clipping mode. In RGB
mode, each triangle takes the color of the clipping channels. Hover over a
triangle to see the percentage of sampled preview pixels clipped at that end.
The captured RAW can have different headroom. The histogram holds its last
reading when the feed pauses.

The **Live view** group of the **Camera** card has icon buttons for magnifying
and for the crop guide; hold the pointer over one to see its name. Select the
crop icon (**Adjust crop guide**) to add a framing rectangle to live view.
Drag inside the rectangle to move it, or drag an edge or corner to resize it.
Select the check icon (**Done adjusting crop**) to leave the guide visible
without the drag handles, or the crossed-out crop icon (**Clear crop guide**)
to remove it. Immage uses the rectangle as an editable crop on new captures
and saves the full RAW. A named session remembers its crop guide when you
resume it. Changing the guide affects subsequent shots.

Click a subject in the full live view to select the nearest available
autofocus point and focus without taking a photo. The rectangle shows the
selected point after the camera confirms focus. Select the zoom icon
(**Magnify live view**) to inspect the last point you clicked, or the frame
center if you have not selected a point. While magnified, use **Focus at
center** to focus on that area or **Fit live view** to return to the full
frame. **Review last capture** in the same group reopens the most recent
capture after review was dismissed.

Select **Stop live view** to end the feed and restore the camera settings.
Changing the watched folder or closing the Tethering panel also ends live view.
Immage automatically attempts to restore saved settings from an interrupted
live-view session. If restoration fails, reconnect the paired camera and
select **Start live view** to retry recovery and open the feed. If you
no longer want Immage to restore the recorded values, select **Discard saved
settings** and confirm. Immage clears the record only after checking that
the original camera targets its card, with live view off and in its usual
PC connection state.

### Cached folder metadata

Immage keeps a disposable local metadata cache, separate from darktable’s
in-memory editing library. Reopening an unchanged folder reuses its ratings,
labels, keywords and camera metadata. Each original and virtual copy keeps
its own editing state. Changed files, sidecars, raster-mask data or copy lists
are read again. An unavailable drive is not treated as an empty folder.

Cached photos enter the editing library when an action needs them: opening,
rendering a missing thumbnail, changing metadata, exporting or managing files.
Existing disk thumbnails can appear without that import. The editing engine
still starts normally; edits and sidecars are read before the action runs.
Verified moves keep cached identities and reusable analysis when source and
sidecar fingerprints still match. Copies receive separate identities, including
when Keep Both changes the filename. Metadata and saved-edit changes invalidate
stale cached results; deleting an original removes its copies from the cache.
At startup, a bounded background scan discovers files and checks existing
records without importing photos into the editor. Metadata for newly discovered
files is filled when they are read. Offline drives, disconnected nested mounts,
excluded folders and incomplete scans keep their cached records. When a drive’s
identity is unknown, browse the folder before missing records can be removed.

A cache failure falls back to reading the folder normally. The cache contains
no originals or authoritative edits and can be rebuilt from your photos.
Metadata caching does not download search models or upload photos; any optional
local analysis model requires an explicit download choice. Downloaded analysis
packages are checked before use, and local analysis runs on the CPU.
**Preferences > Performance > Local photo cache** shows cache and drive status,
pauses background checks, and clears or rebuilds cached records.
**Preferences > General > Smart search (CLIP)** offers the optional model
download and CPU model check, and warns that background analysis uses the CPU
and slows Immage. Clearing preserves model files;
rebuilds wait while background work is paused.

For mapped network shares, [Immage Accelerator (Experimental)](immage-accelerator.md) can
provide folder listings, metadata for Library filters and Find, and embedded
previews for visible unedited originals when Immage has no cached thumbnail.

[Find](#find) searches this cache without an Immich connection. Choose
**This folder** (respecting Include subfolders) or **All folders** under
**Search in**. Smart search matches each photo as edited, using its saved edits.
**Filename** and empty-text searches can use cached metadata without a model.
Smart text needs a downloaded model and current indexed embeddings. After you
opt in to the model download, background CPU analysis fills one edited embedding per photo
for photos whose metadata has been cached by browsing. Analysis starts
about half a minute after your last browsing or editing and respects Pause; existing results remain searchable.
Browsing or reading metadata again refreshes invalidated records for analysis.
After model opt-in, reconciled paths also receive bounded background metadata
imports before analysis, including unvisited folders. Missing or offline files
wait for a later pass. A photo Immage cannot decode, such as a DNG in an
unsupported format, is left out of Smart search until the file changes, Immage
is updated or a month passes. Photos on a network drive are analyzed only after two
minutes without opening, editing or browsing photos (reading a folder, or
loading thumbnails in the grid or lightbox), so reading a large file from the
drive seldom holds up the photo you open. A read that is already under way
when you open a photo can still delay it, by up to a minute on a slow drive. Background imports and analysis skip
removed and excluded folders, including work that was queued before the folder
selection changed.
Metadata caching without the optional model still fills
as you browse.

Each source displays results as soon as it finishes. A failure in one source
leaves the other source's results available, with the error in the status line.
More results load independently for each source, preserving metadata changes
and already-opened photos in the displayed results. **Stop** keeps displayed results
and ignores late replies; blocking Immich work may finish in the background,
with at most four active requests. Opening a folder leaves search results.
Combined results use equal reciprocal-rank weighting of each source's order.
A mapped Immich result merges with a primary local result only when its
verified local path exactly matches the indexed path. Virtual copies stay
separate. This identifies the local file path; it does not compare server and
local file contents. Unmapped or differently spelled paths stay separate.
Search retains active filters. Ratings, labels, keyword and capture-time changes
refresh cached search metadata without a folder reload or optional model.
Local queries wait for pending rating saves, while Immich queries can start
independently. Saved editing changes and switching photos queue bounded metadata
refreshes even without an optional model; opening the next photo does not wait
for the previous photo’s metadata read. These queued refreshes wait while
background work is paused. Active grid filters update immediately
when metadata changes. Unknown local edit, reject, label, keyword and
camera-body fields exclude remote results when those filters are selected.

A photo with only numbered darktable XMP sidecars is indexed under those saved
versions. Keeping the numbered sidecar preserves its edits and metadata.

Local search includes cached originals and saved virtual copies, using only
current metadata and model-versioned analysis. Temporary previews are not saved
copy versions. If the photo index changes while a search runs (during
the first indexing, for instance), Immage restarts that search once on its own;
if it changes again, the status line asks you to try the search again.
Selected filters exclude unknown values; capture-date filters do not substitute
file modification dates. Capture metadata retains the source’s fractional digits
and UTC offset when recorded. Dates adjusted in Immage take precedence; an
unknown timezone stays unknown.

In the grid, right-click a photo and choose **Show more like this**
(offered once Smart search is available: the optional model, Immage Accelerator
CLIP or an Immich connection).
The clicked photo supplies the image query, independently of the open editor.
The query covers all library folders, retains selected filters and uses the
photo as edited. Each source ranks by the photo in its own way, and the results
merge like a Smart search by text: the local index uses the photo's analysis;
an Immage Accelerator share uses the photo's stored analysis on the server (an
updated server is needed, and its analysis must be of the same model as
Immage's); Immich uses the photo itself, whether the photo is an Immich result
or a file in an Immich external library. A source that cannot rank by the photo
(an older server, or a photo it does not have) is left out of the results; if
none can, a status message says the photo has not been analyzed yet, rather
than substituting another photo. Background embeddings require the optional
model and cached metadata.
Similarity queries exclude the source photo and its virtual copies. A changed
cache requires restarting paginated local results. Metadata-only pages stop
once enough matching photos are found instead of ranking the whole library.

### Thumbnail previews

The grid and filmstrip support embedded JPEG and TIFF previews, including
TIFF previews inside DNG photos. If an unedited photo cannot be decoded,
Immage tries a smaller embedded preview before leaving its thumbnail blank.
This fallback can look softer and does not enable editing an unsupported RAW
encoding. Edited photos require a thumbnail that includes their edits.

### Metadata reads and library workers

Some raw formats load their metadata quickly while **Reading photos** runs,
because Immage reads only the start of each file when that is enough. The
number of metadata tasks prepared at once follows
**Preferences > Performance > Memory > Library workers**, the same setting that
sets how many thumbnails are built and photos are moved or copied at once
(default 2). Metadata is still applied in file order. A photo that does not
answer within 30 seconds is reported as unanswered.

## Moving and copying photos

Drag a thumbnail from the grid or the filmstrip onto a folder in the
**Folders** card to move the photo there, for example from your computer to
a NAS. When the photo is part of a selection, the whole selection goes,
and a RAW+JPEG pair goes together. The folder under the pointer is
outlined. Rest on a closed folder for a moment and it opens, so you can
drop into one of its subfolders; this works on the photos' own folder too.
Press Esc to stop dragging. The photos' own folder, and a folder on a share
that isn't connected, don't take a drop.

Hold ⌥ (Alt) as you drop to copy instead, keeping the originals where they
are. You can also choose this in the confirmation.

To send photos to a folder that isn't in the **Folders** card, or one that
doesn't exist yet, choose **Photo > Move to Folder…** or **Photo > Copy to
Folder…**, or right-click a photo or a selection and choose the same items.
They act on the selection, or on the open photo when nothing is selected.
Pick the folder in the system's folder chooser, where **New Folder** makes
one. The chooser starts in the last folder you picked. The same confirmation
follows as for a drop.

Nothing happens until you confirm. The confirmation shows the following:

- **The photos.** How many photos go, how much they add up to, and the
  folder they go to.
- **Virtual copies.** A photo with virtual copies takes every version with
  it, since they share its file.
- **Photos already there.** A photo already in the folder with identical
  content (checked by checksum) isn't copied again. A move just removes
  the original, but only when the photo in the folder is a separate copy.
  When the folder is the photo's own folder under another name (a link,
  or the same share mounted twice), the photo counts as already in this
  folder and nothing is removed.
- **Drives that don't answer.** When a photo's drive or share doesn't
  answer, the move or copy stops with a message naming its folder, and
  nothing is moved.
- **Same name, other content.** These photos are listed, each with
  **Skip** or **Keep both**. Keep both gives the incoming photo and its
  sidecars a number (IMG_1000.CR3 arrives as IMG_1000_1.CR3). **Skip all**
  and **Keep both for all** set the whole list.
- **Free space.** A warning appears, and the button is off, when the drive
  doesn't have room.
- **Sort into subfolders.** Tick it to put each photo in a subfolder of the
  destination named from its metadata, for example a year/month/day
  library. The pattern starts as `{year}/{month}/{day}`; each `/` starts a
  folder inside the one before. Use `{year}`, `{month}`, `{day}`,
  `{datecaptured:YYYY-MM-DD}` (any mix of YYYY, MM and DD), `{camera}`,
  `{lens}` or `{rating}`, and any text of your own, as in
  `Keepers/{year}/{datecaptured:YYYY-MM-DD}`. A part left empty, such as
  the date of a photo without a capture time, is dropped, so that photo
  goes one level up. A photo's virtual copies share its file, so they go
  together into the folder its first version names. The confirmation says
  how many subfolders the photos go into and names one. Missing folders are made during the transfer, and
  photos already in their folder, or there with other content, are found in
  the subfolder. The choice and the pattern are kept for the next move or
  copy.
- **Stacked files.** When the photos include collapsed RAW+JPEG stacks,
  **Include the stacked JPEG, HEIF or ORI files** chooses whether the
  companions go with their raws. It starts ticked, unless the file-type
  filter shows only raws, so filtering to RAW and dragging moves or copies
  just the raws.

Each photo goes with its XMP sidecars, every version's, and its mask
sidecars, so its edits, ratings, labels and keywords arrive with it.

Several photos can transfer at once, up to **Preferences > Performance >
Memory > Library workers** (2 by default). Each photo's files stay together;
its sidecars are not separate transfer jobs. The limit is chosen when the job
starts, and also applies when copying originals from Immich. More workers
can help with a NAS or fast disk, but fewer may be quicker on a busy drive.

- **To another drive.** Each file is copied and flushed to the drive. It
  is then read back and checked against the original's checksum before it
  takes its name. A move removes the original only once every file of
  that photo has been verified. A photo whose copy fails or doesn't match
  stays where it was, with nothing left behind in the destination.
  On macOS, Immage uses the standard file flush if an SMB share rejects
  the macOS full flush. This also applies to folder transfers.
  When a share rejects the no-overwrite rename during a folder transfer,
  Immage creates each new destination file exclusively, then flushes and
  verifies it before removing any originals. The final filename can be
  visible while it is being written. If this step fails, Immage attempts
  to remove the incomplete file.
- **On the same drive.** A move renames the files, which is instant.

The work runs in the background, under the photo, with a progress bar and
**Stop**. Stopping asks active transfers to stop and leaves queued photos
untouched. Photos already completed stay in the destination. A file operation
already accepted by a drive may finish before it stops. Photos that
are moved disappear from the folder at once.
If any stay behind, the folder is read again to show them. When it's done,
**Show** opens the destination folder.

A transfer that stops answering for 30 seconds ends the job and stops new
transfers. Activity on another photo does not hide a stalled transfer.
Blocked transfers continue to count against the worker cap until they return.

### Troubleshooting macOS SMB transfers

If a photo or folder transfer fails, quit Immage and launch it from Terminal
to capture the filesystem operation, path, and OS error. If you installed
Immage outside Applications, adjust the path in this command.

```sh
/Applications/Immage.app/Contents/MacOS/immage 2>&1 | tee "$TMPDIR/immage-transfer.log"
```

Reproduce the failure with a disposable photo or folder on the same share.
Look for an `immage transfer:` line and include it when reporting the failure,
along with whether you moved or copied photos or a whole folder. You can redact
personal parts of paths.

## Dragging photos into other applications

Drag a thumbnail from the grid or the filmstrip out of Immage's window and
drop it into another application, such as a chat or an email, to share the
photo. The whole selection goes when the photo is part of one. What is
shared is the original file, not your edits: to share the edited result,
export it first. Photos on a server (Immich, for example) and videos are not
dragged out, and dropping the photos back onto Immage does nothing.

## Moving and copying folders

Press and hold the name of a folder in **Folders**, then drag it onto the
folder that should contain it. Rest on a closed destination to open it, or
press Esc to cancel the drag. The source, its current parent, its descendants
and offline folders cannot take the drop. Hold Alt when you drop, or select
**Keep the originals** in the confirmation, to copy the folder.

The confirmation shows the full destination path, item counts and any conflicts.
If a folder with the same name already exists there, Immage merges the folders.
Identical files are reused. For different files with the same name, **Skip**
keeps both files where they are. Skipping a photo or one of its sidecars also
keeps that photo’s file set together at the source. Select **Overwrite** to
replace the destination file after the incoming copy verifies.

The transfer includes photos and their sidecars, other regular files including
hidden files, and empty subfolders. Symbolic links stay at the source. A move
keeps the source folder if it still contains links or skipped files.

A move on the same drive can rename the whole folder, including Finder’s
`.DS_Store` and Windows Explorer’s `Thumbs.db` files. For a copy, a move across
drives (including from a local disk to a Windows mapped network drive), or a
merge, Immage skips those files at every level, including uppercase
and mixed-case spellings of `Thumbs.db`. It copies the other files in parallel using
**Preferences > Performance > Memory > Library workers** and reads back each
copy to verify its checksum. A move starts removing originals only after the
copy phase succeeds. If copying fails or stops, the originals stay, verified
copies can be reused when you retry, and Immage removes the empty destination
folders it created when the drive is reachable. If you stop during removal,
some originals may still be present. Use **Retry** or drag the folder again
to continue. After a completed move, the Folders panel follows the new path.
Cached Library thumbnails follow verified photos, including their virtual
copies. Each virtual copy keeps its own sidecar and can be opened for editing
at the destination.


## The filmstrip and the grid

Click the layout icon in the right-hand Library panel header above Culling
to switch between **Grid** and **Justified**. The icon shows the current
layout, and its tooltip describes the layout you can switch to. The left
panel starts with the Navigator, with its pin at the top right when panel
auto-hide is enabled.
Grid uses fixed-size tiles. Justified arranges photos in rows that use the
available width while preserving each photo's displayed proportions. The last
row can end before the viewport edge. Panoramas can share a row with nearby
photos. A photo that starts a row and spans the available width at the target
height gets its own row. Immage remembers your choice across
restarts. Grid is the default. Videos remain available in both layouts.

In Justified, the thumbnail-size slider sets the target image height for
each row. Left and Right follow the current sort order. Up and Down move
to the closest photo horizontally in the adjacent row. Hold Shift to
extend the selection, or use Home, End, Page Up and Page Down to jump
through the collection. Switching layouts keeps the selection and keeps
the view near the selected or first visible photo.

As you scroll in Justified, Immage loads sharper thumbnails for visible
photos that need them, including wide panoramas and tiles on high-DPI
displays. The existing thumbnail stays visible while a larger one loads.
Larger thumbnails are cached automatically, so existing libraries need
no cache reset or rescan. Photos served by Immage Accelerator use larger previews
when the server supports them. Older servers and offline browsing can
continue to show the standard thumbnail. With offline thumbnail sync enabled,
Immage refreshes older RAW previews in the background to pick up corrected
orientation from Immage Accelerator.

In **Preferences → Performance → Cache**, hover over the Library thumbnails
bar to see the space used by standard thumbnails, edited photo previews
(teal), and synced Immage Accelerator thumbnails (purple).

The filmstrip under the photo shows the open folder, in the order the
photos were taken. Photos taken at the same moment, such as a raw and its
virtual copies, follow by file name. A photo whose camera recorded no
capture time, as one with a flat clock battery, is placed by the date its
file was last changed; photos with neither come last. Each thumbnail shows
the file name and type (**ARW**, **JPG**, ...), and a small sliders mark
beside the type once the photo is edited. Hover over it to see its rating,
labels and reject button. Once a photo is rated or rejected, those show all
the time.

Thumbnails load in the background and prioritize the photos currently visible
in the grid or filmstrip. Scrolling changes that priority; renders already
running finish before the newly visible photos use their slots.

A photo counts as edited once you change something yourself. What Immage
gives a photo the first time it opens (the **New Photos** settings in
[Preferences](preferences.md)) doesn't count, and undoing every change
makes it unedited again. Opening and viewing an unedited photo applies those
defaults in memory without writing an XMP sidecar or re-queuing Smart search
analysis until you make an edit. darktable uses the same rule, and the sidecar
carries it, so its lighttable shows the same photos as altered. Photos
opened in Immage before version 0.23.2 count their New Photos settings as
an edit until you reset them.

Press G, or click **Library** on the rail at the right edge, below
**Import**, for **Grid** view: the whole folder at once. Clicking a photo or
stepping with the Left/Right arrow keys in the grid selects it and updates
Metadata and Keywording without decoding or rendering the full photo in the
editor. Coming back to the grid scrolls it to the photo open in the editor,
even after stepping through others with the arrow keys, and while a large
folder is still being read. Double-click a photo, or press Enter, to open it in the editor. G, Esc
or the **Library** button also leaves the grid, opening the selected photo if
it differs from the one already open. The **Library** button is highlighted
while the grid shows.

In the grid the right-hand panel is **Find** (see below), locked in place: it
has the same width, resize handle, show and hide button, pin and auto-hide
behavior as the editing panel, and the grid narrows to make room for it
rather than sitting under it. The editing tools work on the open photo, which
the grid covers, so choosing one in the rail, such as Adjustments or Masks,
leaves the grid for the open photo and brings the editing panel back. Print
stays beside the grid, as its panel, so you can pick the photos for a sheet.

In the grid, the zoom slider at the bottom sets the thumbnails' size, from
smallest at the left to largest at the right; its label is the size against
the default, and a double-click goes back to the default. Pinch on a trackpad,
or scroll with ⌘ held, over the grid to resize them smoothly; the photo under
the pointer stays where it is. ⌘= and ⌘- make them larger or smaller in an
eased step while the grid shows (in the editor they zoom the photo). The size
is remembered.

Drag the top edge of the filmstrip to make it taller or shorter.

![Grid view with ratings and labels showing](images/library-grid.png)
<!-- screenshot: Grid view of a folder, some photos rated, one rejected, one with a label -->

## Selecting photos

- Click a photo to open it.
- ⌘-click adds a photo to the selection, or takes it out, without opening
  it.
- ⇧-click selects the run from the photo you clicked last (else the open one) to the one you click.
- ⌘A selects every photo the filters leave showing.
- ← and → step through the photos.

Ratings, labels, rejecting, exporting, virtual copies and Edit In all act
on the whole selection. In the grid the keys follow the selection even when
the open photo is not part of it.

## Picks

Press **P** or right-click a photo and choose **Pick** to shortlist it for
editing. The context menu shows **Clear pick** above **Reject** when the
photo is picked. Choose **Clear pick** or press **P** again to remove the
mark. In the grid and filmstrip, the action follows the photo selection and includes
collapsed file-stack companions. If any selected photo is unpicked, the
action picks them all. In the culling preview, **P** acts on the photo shown.

Open **Find → Rating & flags → Picked** to show your shortlist. Pick is independent
of star ratings, color labels and rejection. Immage uses the exact XMP
keyword `Pick` as the flag, so photos already carrying that keyword count
as picks.

## Rating, rejecting and labels

| Key | Action |
| --- | --- |
| 1-5 | rate; 0 clears the rating |
| X | reject, or un-reject |
| 6, 7, 8, 9 | red, yellow, green or blue label (purple has no key) |

**Mark** in the bottom bar assigns stars, five color labels, Pick
and Reject to the selected local photos in the grid or editor. A dashed
outline means the selected photos have different values. Click a mark to
apply it to all selected photos, or click it again when they all have it to
clear it. Each color toggles independently. Rating clears rejection, and
Pick stays independent of rating and rejection. The controls are disabled
when the selection has no local photos. You can also set the inspected
photo’s rating and labels in the **Metadata** card.

Hover over a grid thumbnail or focus its marking controls to reveal its
stars, Pick flag, Reject and color palette. Assigned marks stay visible as
you move away. Small thumbnails put the marking actions in a single
**Mark photo** menu. A thumbnail action applies to its own tile without
changing the selection. Both sets of controls include the companions of a
collapsed file stack. Expand the stack to mark each member separately.
Immich-only results show their marks read-only.

Press **F6** in the grid to focus the selected tile’s marking controls.
With no selection, F6 goes to the first available tile. **Shift+F6** focuses
**Mark**. Use **Tab** to step through the controls, **Enter** or
**Space** to activate one, and **Esc** to close a marking menu.

You can mark photos as soon as their controls appear while the folder
continues loading. Active filters update as you mark, so a photo can leave
the grid when it no longer matches.

## Find

Open **Library** to use **Find** in the right-hand panel. Its footer shows how
many photos are displayed out of the current folder’s total. When the full
total is unavailable, it shows the current result count. The reset icon in
Find clears the search words and filters.

- **Search words**: type what to look for. **Smart** searches by what is in
  the photo using per-folder precedence (**Immage Accelerator**, then **Immich**, then
  the optional local CLIP model on this computer); **Filename** searches file
  names. If a server does not answer or has CLIP/Smart Search turned off,
  Immage falls through immediately to the next provider in that order. Immich
  is used only while **Use Immich** is on in Preferences > Immich. Until a
  local CLIP model is downloaded and neither Immage Accelerator CLIP nor Immich is
  serving, Smart cannot run: Find then shows Filename as the active choice and
  Smart dimmed (hover it to see why; clicking does nothing), its box says it
  searches file names, and it matches file names only. Your choice is kept, so
  Smart returns by itself once a provider is ready, even for a saved filter
  that asks for it. While the local model is not downloaded and at least one
  folder relies on local CLIP, a small tip under the search row says so, with
  **Set up in Preferences**, which opens Preferences > General at the Smart
  search (CLIP) card, and a close button that dismisses the tip for good. The
  tip also goes away by itself once the model is installed or all folders are
  served by Immage Accelerator or Immich. When **All folders** combines remote and
  local Smart Search, Immage skips reloading the Immage Accelerator catalog for folders
  already covered by remote search.
- **Analysis icon**: the icon at the end of the search box shows Smart
  search's background analysis of your photos, with the number of photos still
  waiting beside it (the exact number is in its tooltip; from 10,000 it is
  shortened, for example 12K). A spinning arc means photos are being analyzed.
  A still arc means photos are waiting but nothing is running just now, for
  example while you browse or edit photos (analysis resumes about half a minute
  after you stop, and on a network drive after about two minutes) or between batches.
  Find checks photo availability in batches, including while analysis is paused.
  The count excludes folders already served by Immage Accelerator or Immich CLIP, photos
  found missing or offline, and photos in a folder on an unmounted share (see
  [Folders](#folders)) until it is mounted again. While Immage Accelerator is set up, it
  also excludes every photo on a network drive, which Immage never analyzes
  itself. It includes the others again if the Immich server stops answering or
  files return. A pause symbol means
  analysis is paused, and a green check means no photo is waiting. While the
  count is being worked out the tooltip says so. Click it to pause or resume,
  the same pause as **Pause / Resume** in Preferences > General > Background
  work. Before the model is downloaded the icon is dimmed and does nothing; its
  tooltip says the model is not installed.
  Browsing photos keeps their existing analysis. Saving edits queues fresh
  analysis for the edited photo or virtual copy in folders using local CLIP.
- **Search in**: **This folder** or **All folders**. With Immich set up in
  Preferences, **Immich** and **Both** are also offered. **This folder** means
  whichever folder is open.
- **Immich library**: a picker that appears when Immich is in the search.
  See [Immich](immich.md).

Under the search words, a **Filters** header shows how many filters are on
(rating with Hide rejected counts as one). The reset icon at the end of Find's
title bar, in the same place as the Adjustments panel's, clears your search words
and turns every filter off, keeping where it searches and Smart or Filename. It
is dimmed when there is nothing to clear.

Below it is one list, in groups, with every filter folded when Find opens. Each
filter is a row showing what it is set to (**Any** when off). Click a row and its options open directly beneath it; click it
again, or press Esc, to fold it. Only one filter is open at a time, and setting
values does not depend on which is open. A filter that is on is brighter, with an
**✕** at its end that turns just that filter off. In a **Both** search, a row
warns when it can match only one source: Immich-only fields such as **People**
hide the photos on this computer, and fields that exist only on this computer,
such as keywords, flags or **Camera body**, hide Immich results. Rows that exist
only in Immich carry an **Immich** tag in that search. Long lists (keywords,
cameras, dates and so on) are limited in height and scroll inside the editor.

The filters are grouped:

- **Photo**: **Rating & flags**, **Edit status**, **File type**, **Image dimensions**,
  **Keywords**, **Metadata text**.
- **Camera**: **Camera**, **Camera body**, **Lens**, **Exposure**.
- **When & where**: **Captured**, **GPS coordinates**, **Place**.
- **Immich**: **People**, **Albums**, **Favorites**.

**Camera body** and **Exposure** apply only to photos on this computer.
**Place**, **People**, **Albums** and **Favorites** appear only when Immich is
in the search. In an Immich-only search, **Camera**, **Lens** and **Keywords**
list the server's values.

- **Rating & flags**: Click a star to set the minimum rating. Click the same
  star again to clear it. **Unrated** shows zero-star photos that haven’t been
  rejected. Choosing a star clears **Unrated**. Choose any combination of color swatches or the
  dashed **No label** swatch. Below the centered stars and colors, **Picked**
  shows your shortlist. Click the circle-slash button to choose **All photos**,
  **Hide rejected**, or **Only rejected**. Each option shows a photo count,
  and the button shows the active filter. Color labels, Picked, and Rejected
  apply to local photos and to videos that Immage can mark.
- **Edit status**: **Any**, **Edited** or **Unedited**, for photos on this
  computer. A photo counts as edited once it has been changed in the editor,
  beyond the automatic starting edits.
- **File type** lists each extension in the search with a count. Choose
  **All RAW** for all raw files, **Videos** for all videos, or an individual
  extension such as **ORF**, **MOV**, or **MP4**. Tick several to show any of
  them. These choices can be saved with the rest of a Find filter. Older saved
  filters with **RAW** or **JPEG** still match the same photos.
- **Image dimensions**: choose an orientation or aspect ratio, enter an exact
  pixel width or height, or enter a megapixel range. These filters use the
  source pixel dimensions before applying rotation or crop. Aspect ratios apply in both orientations and
  allow a small tolerance. Photos need known dimensions to match. For photos
  indexed by Immage Accelerator, dimensions become available as the server updates its
  catalog with the new fields.
- **Camera** and **Lens**: tick any to show photos of those. Each lists what
  the search holds, with how many photos of each.
- **Camera body**: distinguish physical bodies of the same model by their
  full serial numbers, even when you swap lenses. Entries show the camera
  model, serial and photo count; tick several to include any of them. Long
  lists can be searched by model or serial. **Serial not recorded** selects
  photos without a usable body serial, which cannot be assigned reliably to a
  particular body. Serials come from the original file's supported metadata,
  including recognized camera maker notes; lens serials are never used.
- **Keywords**: tick one or more to show photos with all of them. A keyword
  includes those under it, so **Places** shows photos tagged **Places › Norway**
  too. **No keywords** shows photos without keywords. A Picked flag is
  independent of this choice.
- **Metadata text**: search for text anywhere in title, description, creator,
  publisher, rights, notes or version name. Choose a field to search it alone.
  The search ignores letter case and checks the metadata of each virtual
  copy separately. After upgrading Immage, text becomes searchable as existing
  photos are indexed in the background. An older Immage Accelerator catalog may supply
  fewer fields. **No metadata text** matches when title, caption, creator,
  publisher, copyright, and notes are all blank. Camera data and version
  names are separate. The three missing-information choices apply to local
  results, including compatible Immage Accelerator catalog entries. If the local
  catalog copy predates this filter, use **Resync** in Immage Accelerator
  preferences to refresh which entries have confirmed blank text.
- **Captured**: photos taken between two dates. Type them, or pick a recent
  span (**Last 30 days**, **This month**, **Last year** and others), a year,
  or a month of the year. Add a time to either date to narrow the range to
  the minute for photos on this computer, including those indexed through
  Immage Accelerator. Times use the clock recorded with the photo, and the end time
  includes the full minute. A time bound requires a recorded capture time.
  Date-only filters can use a video's file date when its capture date is
  missing. Folder browsing uses the same fallback for photos.
- **GPS coordinates**: select **With GPS** or **Without GPS**. This applies
  to photos on this computer, including those indexed through Immage Accelerator.
- **Exposure**: tabs for ISO, aperture, focal length and shutter speed; a dot
  marks a tab with values chosen. Tick any values, for example ISO 100 and 200.

Each list counts only the photos your other choices leave: tick a camera, and
**Lens** lists just the lenses used on it.

With **Search in** set to **All folders**, the lists hold every value in your
whole library, with how many photos have it, not just the photos on the current
page of results: file types, keywords (a photo counts once under each level of
a keyword), cameras, camera bodies, lenses, capture months and the four
exposure settings. They include photos in the local catalog of an Immage
Accelerator folder and Immage's own photo index. The lists refresh a moment
after you change a filter and keep showing the previous values until the new
ones arrive. **This folder** lists the photos of the folder, as before.

**Camera**, **Camera body**, **Lens** and each **Exposure** tab have a find box
once they list more than eight values. A list of more than 200 values shows the
200 most used, plus any you have ticked; type in the find box to search the
whole list.

A camera or lens has one spelling in the lists, whether Immage read it from the
file or from your Immage Accelerator server: **Nikon Z 6**, not **NIKON CORPORATION
NIKON Z 6**. Saved filters that name the other spelling still match.

Everything applies live. A tick works at once; typed words apply when you
press Enter or after a short pause. The footer is always visible below the list:
it shows how many photos match, **Load** (saved filters) and **Save filter…**,
with **Copy…**, **Paste** and **Previous** pinned below it at the bottom of the
right panel just like in Adjustments. Esc
folds an open filter and returns to its row.
Opening another folder browses **This folder** and clears the search words.
Find remembers the last scope you picked from **Search in**, even after you
quit Immage. When you reopen Find, it restores that choice. Editing a photo
and returning to the grid is not reopening Find: the grid stays on the folder
you opened. Your filters apply
to each folder you open. A folder can look empty if none of its photos match. Use Find’s reset button to clear all filters
or the **✕** on a filter row to clear that filter. Immich-specific filters resume
when you switch back to a search that uses them.

### Where Find appears

![The Find column in the grid, with a rating and a file type filter on](images/library-find.png)

In the grid, **Culling** and **Find** sit under the **Library** heading in
the right sidebar. When auto-hide is enabled, the pin in the Library heading
keeps the whole sidebar open. Press Esc in Find’s search box to leave the
box, then press Esc again to leave the grid.

The **Library** button opens the grid. In the grid, it returns the right-hand
column from Print to Library. Use the right-panel icon beside the filmstrip
button to show or hide the sidebar, and drag its inner edge to resize it.
Library and Adjustments share a sidebar width and remember their own
visibility, even after you relaunch Immage. Filters stay active when you
hide the sidebar or leave the grid.

### Saved filters

**Save filter…** names the whole Find state: the words, the mode, where it
searches and every filter. A saved filter that says **This folder** follows
whatever folder is open, so one filter can serve any folder.

The **Collections** card sits above **History** in the left sidebar. It shows
saved Find filters directly when Immich is unconfigured. When the integration
is enabled and configured, use the chevrons to expand **Local** or **Immich**.
**Local** holds your saved Find filters, including searches across local
folders and Immage Accelerator catalogs.
Click an album to open its photos and videos in the Library grid across all
Immich libraries. Opening an album replaces the current Find search and
filters.

Click a saved filter to apply it, double-click its name to rename it,
or drag it up or down to reorder the list. Press Enter or click away to save the new name,
or press Escape to cancel the rename. Click **×** beside a filter and confirm to delete
it. With the filter name focused, Enter applies it, F2 renames it, and Delete
opens the confirmation.

You can also apply a saved filter from **Load** ⌄ in Find's footer or with
Alt+1 to Alt+9 (Option+1 to 9 on a Mac) for the first nine in the current list
order. The card and menu show a checkmark while Find matches the loaded
filter. Clearing or editing its settings removes the checkmark when the
settings differ. Find
shows the loaded filter's name, with **changed** beside it after you edit,
and offers **Update** (overwrite it) and **Save as new…**. The **Manage saved
filters…** dialog in the Load menu also lets you rename, delete, and move
filters up or down with arrow buttons. Saved filters are included in the
**Preferences & library** backup component ([Preferences](preferences.md)).

If a saved filter searches Immich and Immich is not available, Find searches
this computer only and says that Immich was skipped.

## RAW+JPEG pairs

Turn on **Stack RAW+JPEG pairs as one photo** in **Preferences › General**
to show a raw and the JPEG, HEIF or OM System `.ORI` of the same name as a
single stacked thumbnail with a layered shadow behind it and a clickable
format badge (for example, **ARW+JPG ▸**) in both Grid view and the
filmstrip.

Click the badge to expand the stack in place and show the raw alongside its
companion JPEG, HEIF or `.ORI` so you can select, rate, reject or open either
file for editing. Click the badge on any expanded photo (for example,
**ARW ▾** or **JPG ▾**) to collapse the stack back into a single thumbnail.
While collapsed, rating, rejecting, labeling, moving, renaming or deleting
takes the whole pair; while expanded, each visible file acts independently.
Moving or copying a collapsed stack can leave its companions behind; see
[Moving and copying photos](#moving-and-copying-photos).

## Virtual copies

A virtual copy is a second edit of the same photo. Press
⌘', or right-click and choose **Create Virtual Copy**. The copy starts from
the photo's edit as it is, is listed after the original with a folded
corner, and opens. Each copy has its own sidecar.

To remove one, right-click it and choose **Remove Virtual Copy**. Its
sidecar goes to the Trash; the photo file stays.

## Generated photos

Generated photos open for editing automatically, including HDR and panorama
merges. Turn off **Open generated photos** in Preferences › General › Workspace
to stay on your current photo and use the completion notification's **Open**.
Successful notifications close after 30 seconds, or when Open or OK is selected.

## HDR Merge

HDR Merge combines bracketed raws, the same scene at different
exposures, into one photo with the range of them all, using darktable's
HDR merge. Select the brackets in the filmstrip or grid, then press ⌃H
or right-click and choose **HDR Merge…**. Turn on **Auto Align** for
brackets shot handheld, so that they line up before they merge; brackets
from a tripod don't need it. Click **Merge**.

Immage writes a new DNG beside the first bracket, named
`<name>-hdr.dng` (then `<name>-hdr_01.dng` and so on). It is merged in
the background while you go on editing, and **Open** at the bottom left
of the photo opens it. The DNG holds the raw data, not a finished
picture: it opens with the new-photo defaults and is edited like any
raw, with Exposure, Highlights and Shadows bringing the range in. The
brackets themselves aren't changed.

HDR DNGs preserve their format identification, color calibration and sensor
pattern when copying the brackets' EXIF, and retain the camera's orientation
so portrait and rotated brackets open upright in darktable and other photo
applications. Like a camera's raw, the DNG carries a preview of the merge as
it first opens, so its thumbnail appears at once, here and in other apps
that show previews, even on a slow drive. Editing the merge doesn't change
that preview: Immage draws an edited photo's thumbnail from the edit.
Regenerate an older merge if it shows a **?** thumbnail and cannot open.

The brackets must be raws from the same camera, of the same size and
orientation. Anything that moves between them, such as people or
leaves, shows as a ghost: Auto Align lines up the camera's movement,
not the subject's.

## Panorama Merge

Panorama Merge and its projection preview are supported on Windows, macOS and
Linux. Official Windows builds include the OpenCV stitching support needed for
both preview and merge. If the dialog says this build cannot stitch panoramas, its engine lacks
stitching support; install a build that includes it.

Panorama Merge stitches overlapping RAW or non-RAW photos, including mixed
selections, into one wide photo. Select the
photos in the filmstrip or grid, then press ⌃M or right-click and choose
**Panorama Merge…**. A preview of your selected photos appears above the
projection choices. Choose a projection to compare its effect:

- **Auto** picks one from how wide the panorama is
- **Spherical** suits very wide panoramas, and those of several rows
- **Cylindrical** suits wide panoramas, and keeps vertical lines straight
- **Perspective** keeps straight lines straight, for architecture, up to
  about 100° across

With **Auto**, the label below the preview shows the projection chosen.
**Auto Crop** cuts away the empty edges the photos leave; toggle it to compare
the crop immediately. With it off, empty edges appear as a checkerboard.

The preview takes a moment to build and updates when you change projection.
Previously viewed projections are kept while the panel is open. The preview
blends the overlapping photos at reduced resolution so you can check their
alignment and color. Both can differ in the full-resolution merge.
If some photos do not overlap, the panel shows how many the preview uses.
If the preview fails, try **Retry** or another projection. You can still click
**Merge** to attempt the full-resolution stitch. Closing the panel cancels
preview work. Previewing does not create a file or change your source photos.

Click **Merge** when you are happy with the projection and crop.

Immage writes a new DNG beside the first photo, named `<name>-pano.dng`
(then `<name>-pano_01.dng` and so on), and lists it after that photo. It
is stitched in the background while you go on editing, and **Open** at
the bottom left of the photo opens it. The DNG holds
linear image data with lens corrections already made. An all-RAW selection
opens with the new-photo defaults, white balance as shot and Lens Corrections
off. A selection containing non-RAW photos uses a common linear color space
and a neutral starting edit. The DNG is edited as one photo. The other edits
of the photos you merged aren't used, and the photos themselves aren't
changed.

Panorama DNGs can also be opened in darktable. RAW merges preserve the DNG's
format identification, camera color matrix and white balance when copying
the source photo's EXIF. Like an HDR merge, the DNG carries a preview of the
panorama as it first opens, so its thumbnail appears at once. If an older RAW
merge shows a **?** thumbnail and cannot open, merge the original photos
again with the updated version.

Before blending, Panorama Merge matches the photos' exposure and color, and
evens out the lens's vignetting (corners darker than the middle), from
the areas where the photos overlap. Photos shot at slightly different
exposures or white balances blend into an even sky, without bands at the
overlaps. It also keeps seams off single-frame borders (such as a dark film
holder or bright light table in camera-scanned film negatives) and prevents
discarded border pixels from bleeding across the seam. The preview uses the
same matching and blending.

The photos should overlap by a third or so. A photo that overlaps none of
the others is left out, and the activity line says so. Stitching runs on OpenCV rather than darktable,
which has no panorama tool. It takes from half a minute to a few
minutes, and a lot of memory for many photos.

## Deleting rejected photos

Immage only deletes photos you have rejected. Reject them with X, select
them (or show only rejected photos and press ⌘A), then right-click and
choose **Delete Rejected Photo…** (with several, **Delete 3 Rejected
Photos…**). They move to the Trash with their sidecars, after you
confirm. A network drive has no Trash, so photos stored on one are deleted
permanently instead; the confirmation says so and offers **Delete**.
Thumbnails disappear immediately while the files move in the background. If deletion fails, an error appears and the folder refreshes to
show any files still present.

## The right-click menu

Right-click a photo, or a selection, for:

- **Rating ›**: five stars down to one, or **No Rating**, with the key (5 to
  0) at the right. A check mark shows the rating every selected photo has.
- **Color Label ›**: Red, Yellow, Green, Blue (keys 6 to 9) or Purple. Choosing
  a label toggles it, as the keys do, and a check mark shows the labels every
  selected photo has.
- **Reject** (X), which reads **Unreject** when every selected photo is already
  rejected.
- **Keywords…** (K), in the grid.

  The first four items rate the photos the menu acts on: the one you
  right-clicked, or the whole selection when it includes that photo. They are
  hidden for Immich results, which keep Immich's ratings until opened.

- **Edit In ›**: send it to another application. See [Edit In](edit-in.md).
- **Move to Folder…** / **Copy to Folder…**: send the photos to a folder you
  choose. See [Moving and copying photos](#moving-and-copying-photos).
- **Create Virtual Copy** / **Remove Virtual Copy**
- **HDR Merge…**, for two raws or more
- **Panorama Merge…**, for two photos or more
- **Adjust Capture Time…** / **Undo Capture Time Adjustment…**
- **Reset Photo** / **Reset N Photos…**, in the grid when at least one selected
  photo is edited. Confirm to discard the selected photos’ edits. Check
  **Don’t show this confirmation again** before choosing **Reset** to skip
  future prompts here and in Adjustments. Unedited photos are ignored and
  the item does not appear when none are edited.
- **Show in Library**: jumps to the photo's thumbnail in its folder view,
  expanding and scrolling to its folder in the left panel; useful after
  Smart/CLIP or **All folders** searches.
- **Show in Finder**
- **Import Parent Folder**, for an Immich result when Immich is configured and
  enabled in Preferences: add its locally mapped parent to Folders and browse
  its photos. Disabled when no local file is available. See [Immich](immich.md).
- **Show in Immich**, for a photo from an Immich search (hidden when Immich is
  not configured or disabled)
- **Show Results in Immich**, for searches that include Immich (hidden when
  Immich is not configured or disabled, and on local-only searches)
- **Delete Rejected Photo…**

## Metadata

Long labels wrap within their column, leaving at least half of the available
column space for the values.

The **Metadata** card shows the open photo's:

- **File Name** and **Folder**
- **Title**, **Caption**, **Copyright** and **Creator**, which you can edit:
  type, then press Enter or click away. Esc puts back what was there.
- the rating and color label
- what the camera recorded: capture date, dimensions, focal length,
  aperture, shutter speed, ISO, exposure bias, flash, lens, camera and more

### Adjust capture time

Select photos, then choose **Adjust Capture Time…** in the context menu or
Metadata panel. Enter the correct time for the reference photo. The dialog
previews the offset and number of photos; confirm to shift them all by the
same amount, preserving relative timing. Photos without a valid recorded
time are skipped. Changes go to XMP sidecars; original files stay unchanged.
The context menu can undo the last batch after confirmation.

### Location

The Metadata panel's Location section accepts latitude and longitude in decimal
degrees (latitude first). **Show map** opens a compact map beside the location
controls. Choose **Expand** to cover the photo area; use the mouse wheel to
zoom, drag the map to pan, or place and drag the pin. Choose **Collapse** to
return to the compact map. Choose **Apply** in either view to save the pin's
coordinates to the photo's XMP sidecar. Moving a location clears the old altitude.
**Remove location** clears GPS coordinates
and altitude in Immage without changing the original photo. An Immage XMP marker
keeps removed camera GPS from returning on reopen; other photo software may
still show GPS embedded in the original.

Preferences and other dialogs open above the expanded map. Close a dialog
before using Escape to collapse the map.

Place-name search is optional and requires a Geoapify API key saved in
[Preferences › General › Map search](preferences.md#general). Search results
move the map to the matching place; they do not set the photo coordinates. Set
the pin and choose **Apply** to save a location. Map tiles and manual pin
placement need an internet connection but no search key. Coordinate editing
works offline.

## Keywords

The **Keywording** card lists the open photo's keywords; click **×** on one
to remove it. When the card shows a photo in a multi-photo selection, **×**
removes the keyword from all selected photos. You can filter by a keyword in
**Find**, select all matching photos, and remove the keyword in one step.
Photos drop out of the filtered results as the removal takes effect.
To add some, type them separated by commas and press Enter.
Type a hierarchy as `Places > Paris`. Suggestions come from the keywords you
have used before. Click a keyword under **Recent keywords** to add it to the
photo or remove it from the photo. Click the **×** beside a recent keyword to
remove it from the saved recent list and hide it from autocomplete, including
in export and Preferences. It stays on any photos that already use it.
Type the full keyword in the **Keywording** card or **Keywords…** dialog and
press Enter to restore it to suggestions and the recent list.

## Opening a photo or folder from another program

Another application, or a terminal, can hand Immage a photo or a folder:

```sh
open -a Immage /path/to/photo.arw     # macOS
/path/to/Immage.AppImage /path/to/photo.arw     # Linux
/path/to/Immage.AppImage /path/to/folder
```

For a photo, Immage adds its folder to the library, shows the folder and
opens the photo. For a folder, Immage adds it to the library and shows it
as a grid; the photos stay where they are, nothing is copied. Dragging a
photo or folder from Finder or Explorer onto Immage's window does the same,
and so should dropping it on Immage's Dock icon. Only the first path is
used. A program that sends photos with **Open With**, such as digiKam,
works the same way: choose **Other Application** and give it the path to
Immage.
<!-- check: dropping a file on the Dock icon, and whether Immage appears in Finder's Open With menu -->


### Auto Cull

Auto Cull measures the photos in the grid and proposes which to keep and
which to reject. It changes nothing until you apply the result, and you can
undo it.

**Start it.** Open **Culling** above Find. Its **Blur detection** and
**Duplicate detection** sections each fold open to their options right in the
card; there is no dialog. They follow Focus mode as the Export dialog's
sections do: with Focus mode on, opening one closes the other and Alt-click
opens one without closing the other; with it off they open and close
independently and Alt-click leaves only the one you clicked open. The card
remembers which are open. **Photo > Auto Cull…** opens the card with both
sections open and both **Include** boxes ticked. You can also right-click a
folder in **Folders** and choose **Auto Cull…**: it opens that folder, if it
is not already on show, and culls all of its photos whatever is selected; the
sections name the folder. **Run** and the menu items are unavailable
until the grid lists photos on this computer (Immich results are skipped), and
while a cull is running. Each section counts what it will cull: the selected
photos when two or more are selected, otherwise every listed photo.
A RAW and its JPEG, HEIF or ORI file (same folder, same name apart from
upper or lower case) count as one photo, whether or not **Stack RAW+JPEG
pairs as one photo** is on and whether or not the stack is expanded: the RAW
is measured, the decision, Apply and Undo cover both files, and the options, the
progress, the Show list and the lightbox count the pair once. When pairs are
in the scope the section's top line (for example "9 photos in Fixtures") has a **?** that says how many. A selected JPEG stands for its RAW, and
a RAW's JPEG follows its decision even when it is not selected. Two RAW files
with the same name (such as .ARW and .RAF), virtual copies and Immich photos
are not paired.

**Set it up.** **Blur detection** has a **Strictness** slider, **Highlights**
and an **Include duplicate detection** box. **Duplicate detection** has **How
to find look-alikes**, **Duplicates to reject**, **How alike photos must be**,
optional **Keep at least / at most** limits for every set, **Highlights** (one
setting, shown in both sections) and an **Include blur detection** box. **Run**
at the foot of a section starts a cull that looks for that section's thing and,
when its Include box is ticked, for the other too. While it runs, the section
you ran shows the progress in the place of its options. The options are
remembered between runs. The options carry no explanatory text of their own: each
has a **?** after its name, and hovering it or moving the keyboard focus to it
shows a short explanation (Escape closes it). **Fast**, **Accurate** and **Very
accurate** each have one too.

- **Duplicates to reject**: how many frames of a set of look-alikes
  stay. The best frame of a set always stays. **More** keeps only that frame.
  **Moderate** also keeps a frame that looks clearly different from every frame
  already kept (another pose or position, not the next shot of the same
  moment), and **Less** one that looks only a little different; neither keeps
  more than about a fifth (Moderate) or a third (Less) of a set. Frames are
  tried best score first, so a burst of near-identical frames keeps one. Each
  rejected frame names the kept frame it looks most like, with how alike they
  are, in its **Why** list.
- **How to find look-alikes**: how photos are compared. Every way works in two
  steps. First each pair of photos is judged on the pictures alone, never on
  the clock: how alike their overall colors, their rough shapes and their color
  mix are, and, with **Very accurate**, whether an AI model (the CLIP model of
  Smart search) says they show the same thing. Then the capture times adjust
  that judgment: photos shot in the same second or within five seconds count
  as much more alike, photos shot minutes apart as less, and photos shot
  further apart than the slider allows (two minutes at the strictest step, half
  an hour at the loosest) are never joined. A photo with no capture time gets
  no adjustment, so a resized copy still joins its original when the pictures
  match. A set is only formed when every photo in it fits the rest: the weakest
  pair, the average pair and each photo against the set's most central photo
  must all be alike enough, so a slow drift from one pose or scene to another
  cannot chain two different pictures into one set. Two neighboring sets whose
  touching frames match are then joined. **Fast** compares
  only a compact fingerprint of each picture's light and dark pattern, so a bird that changes pose can
  fall out of its burst. **Accurate** (the default) uses the overall
  colors and shapes; it needs nothing downloaded. **Very accurate** adds the
  AI model. It reuses what Smart search has already computed for unedited
  photos, so when Smart search has been through your photos it adds nothing to
  the wait; it only analyses the photos Smart search has not (the **?** beside the option says
  which case applies, and gives a time estimate for the others; later runs
  reuse the result). It is shown grayed out until the model is installed: hover it or focus it
  and a tip says it needs the Smart search (CLIP) model, and a **Set up**
  button beside it opens Preferences > General > Smart search (CLIP), A run that cannot use the model still runs as **Accurate** and the review card says so. Photos with no capture time (no EXIF
  date, such as a resized copy or an export, or a camera clock that was never
  set or gives every photo the same second) are matched by how they look, with
  each other and with photos that have a time. The file's modified time is not
  used, even though it is the only date such a file has. The choice is grayed out
  when look-alikes are not being grouped.
- **Highlights**: the share of the kept photos to mark as highlights, from
  none (0%) to all (100%).
- **Strictness** (Blur detection): how soft a single photo may be before it is rejected as
  blurry. Each photo gets a crispness number from how much fine detail it has
  over the whole frame, discounting what is only noise, and a photo is rejected
  when it falls under the limit of the chosen step. A rejected photo's **Why**
  list gives its crispness and the limit, and the **Outline the softest area** switch
  outlines where it is softest. The same measurement, together with how much
  of the frame is clipped to pure black or white, gives each photo the
  technical merit rating that ranks the frames of a set and picks the
  highlights. Seven named steps, from **Only the worst** through **Balanced** (the
  default) to **Very strict**; a sentence under the slider says what the
  chosen step does.
- **How alike photos must be**: how much photos must resemble each
  other to form one set. Seven named steps, from **Loosely alike** at the
  left through **Similar** (the default) to **Nearly identical only** at the
  right, again with a sentence for the chosen step. Like the blur slider, moving
  right is stricter. In the two timed options the step also sets how many
  seconds apart two photos of one set may be (from 1 s up to 30 s; 5 s at
  **Similar**); in Very accurate the same step also sets how strict the AI match
  must be to bridge a longer pause (from 30 s to 10 min of pause, 2 min at
  **Similar**). The wider steps (Somewhat similar and beyond) have not been
  tuned on as many photos as the others, so check the sets they form.

Blur and similarity are stepped sliders with a tick for each step and no
numbers; the Right and Up arrow keys move one step toward stricter (the Left and Down keys toward looser), Home and End go to the ends, and a
double-click restores the default step. Highlights is a slider in percent.
A setting remembered from before that falls between two steps is shown at the
nearest one.

Duplicate detection also has optional **Rules for every set** (Keep at least, Keep at most):
they are applied once the sets are found, as one change in the history you can
undo, and can still be overridden for one set from More.

Press **Run** or Enter. Immage remembers your choices for the next cull.

**Reset.** The reset icon in the Culling card's header clears the cull on show
for the folder, the note about how the last run ended, and puts both sections'
options back to their defaults. A cull you have not applied is deleted, so it is
not brought back when the folder reopens. If you have changes of your own in it,
Immage asks first. Photos already applied keep their flags (use **Undo** in the
review first to take them off), and an applied cull is only cleared from the
panel: it is not shown again until you restart Immage. The icon is dimmed while a
cull runs and when there is nothing to clear.

**While it runs.** In the grid the timeline appears once the run has taken
more than about 0.4 seconds (a run over photos Immage already measured ends
first, without the timeline flashing by): the run's photos
in capture time order, cut into provisional scenes wherever two neighbors are
more than 10 minutes apart (photos with no capture time make a last scene), each
labeled **Still measuring** with a dotted dot. A photo not measured yet shows its
own thumbnail, a little dimmed with a small pulsing dot, and each one becomes
normal as it is measured (by its full path, so two photos with the same file
name in different folders are told apart); nothing moves while that happens. There are no decisions
yet and the review keys are off; when the run ends the scenes become the real
sets in place, with the photo at the top of the view kept where it was.

Run shows progress at once, in one line at the bottom left of the grid with the
other background work: "Auto Cull: Measuring photos... 120 of 250", a bar,
about how long is left once a few photos are measured, **Pause** (the analysis
queue's own switch, shared with Smart search and General > Background work: the
button shows the real state, so a pause made there shows here within a second),
**Live** (the grid follows the photos as they are measured) and **Stop**. Click
the line to show the Culling card. In the editor the activity line under the
photo names the photo being measured. Stopping keeps nothing, but measured photos are remembered, so
running again is faster.

**When it ends.** The result stays until you dismiss it (**×**), open the
review, start another cull or close the review: "Auto Cull finished: 125 to
keep, 125 to reject" with **Review** (opens the Auto Cull card), in the grid's
progress line and in the Culling card's note. A stopped or failed run says so there too
(a failure in red), with only the dismiss. If Immage is not the focused window
when the run ends, the taskbar entry flashes (the dock icon bounces once on
macOS) and the system shows a notification with the Immage icon: "Auto Cull finished", "Auto Cull
stopped" or "Auto Cull failed", with "125 to keep, 125 to reject in birds_test"
(the folder or selection name; a stop or failure names only that). The folder
name is part of the system notification, so it can appear on a lock screen or
in the system's notification history. Nothing is
shown while you are looking at Immage, and there is no setting for it. On macOS
the system asks once, when you start a cull, whether Immage may send
notifications; if you decline, only the dock bounce remains. Clicking the
notification does what your system does with it; Immage does not bring its
window forward itself.

While a cull runs, **Photo > Auto Cull...** and the Folders
right-click item are dimmed with the tip "A cull is already running"; choosing
Auto Cull from a row then opens the Culling card instead. The grid and editor stay
usable.

**Review.** When it finishes, an **Auto Cull** card opens between Culling
and Find (Culling and Find fold; reopen either from its title), and the
Culling card's Auto Cull heading shows how many photos are to review. The
card says how many photos were measured and how look-alikes were found
(and, if they were, how many photos had no capture time, or that **Very
accurate** could not use the AI model and **Accurate** ran instead),
and under **Show** one list filters
the grid: **All photos**, **Keep** (with **Highlights** under it), **Reject**
(with **Blurry** and **Duplicate of a better frame** under it) and **In sets
of look-alikes**. Each row has its count; a row with no photos cannot be
chosen, and the rows for something you did not look for are not shown. Click a
row, or use the arrow keys, Home and End, and the grid shows those photos with
each set kept together and its best frame first; Find's filters keep working
with them. Each reviewed photo carries a badge: green **Keep**, red **Reject**
or amber **Best**, with its set number.

**Arrange: By set or Folder order.** Under the card's summary, **Arrange**
chooses how the grid lays the photos out. **By set** is the default after a
cull and your choice is remembered; **Folder order** is the grid as it always
was (a set together, its best frame first, in the order of the folder), and
follows your Library layout. By set always uses equal columns, whatever the
layout is, so that headings fit between the lines of photos. With no sets in a
cull (nothing found, or look-alikes were not looked for) only Folder order is
available, and a line under the buttons says why.

By set draws one section per set, in the order of its first frame in the
folder, under a **Sets** heading ("38 sets · 210 photos") with a **Collapse
all sets** button (**Expand all sets** when all are folded). A set's header
says "Set 7", then "14 Mar 2026, 09:41:12 – 09:41:19", then the counts in
quieter text ("5 photos, 1 best, 1 kept, 3 rejected"): the capture time of the set's first frame, or the range when the
set spans a few seconds or more (a photo with no capture time is left out of
it, and a set with none shows no time); counts that are 0 are left out,
highlights are added, and in a narrow grid the time goes first, then the
counts, with the full text in the tooltip; click
its chevron, or press Space or Enter on it, to fold the set to its header, and
click its text to open the set (see Review by set below; Ctrl or Cmd adds its photos to the selection). Under the header
come the Best frame, marked with a gold outline and its badge (it is not
larger), then the other keepers, and the set's rejects are closed by default: a
dashed tile at the end of the row, in a normal photo slot, says "3 rejected,
hidden - Show" (the header's right also has a quiet "3 rejected · 2 duplicates,
1 blurry" button), so a set with its rejects folded costs its header and one row of
photos. Click the tile, or Tab to it and press Space, to open the rejects, dimmed, under **Duplicates of a better frame** and **Blurry**; a set
with no keeper has its rejects open and says **No keeper**. Photos in no set
follow, in **Not in a set** (highlights first, when there are any) and a folded
**Blurry, not in a set** line with the same tile, and photos added since the cull come last. The
**Show** list works inside By set: it narrows each section, sections with
nothing left disappear, and the Reject rows open the rejects. Folding changes
what is on screen only; Apply and Undo always act on the whole cull, and the
counts on the card do not change.

Keyboard: the arrow keys move between photos and, going up and down, stop on a
set's header and a rejects line, which Space or Enter opens or folds (Left
folds and Right opens); Home and End go to the first and last photo. **]** and
**[** go to the next and previous set (its Best frame), and **Shift+]** and
**Shift+[** to the next and previous section. Shift-click ranges follow what
you see, and skip folded rejects. The letter keys (P, X, B, E, N, U, V, C) work
on keyboards whose letters are not Latin, such as Russian or Greek, by the
physical key. An edit made while another is still being saved waits its turn.

**Compare set.** The button in a set's header (or **C** with one of its
photos selected) opens all the frames of the set side by side: two to four in a
row, five to eight in two rows, and for a larger set the first eight (Best
first) with **Show all**. The wheel zooms every frame together, dragging pans
them together and **0** fits them. Click a frame or press **1** to **8** to pick
it, the arrow keys to move, then **P** keeps it, **X** rejects it (or keeps it again) and **B**
makes it the best of its set (also the buttons under each frame); the grid under
the dialog follows. Each decision is one change of yours that Undo takes back,
and a frame you changed carries the blue **You** tag. **Esc** closes it and returns to the set's button.

**Review by set.** The sets are a light timeline: each is a dot on a thin line,
its time and one quiet line of counts ("3 photos, 1 best, 2 rejected"), then its
frames, with the rejects folded behind the dashed tile. A **hollow dot** is a
set you have not reviewed; click it (or press **Ctrl+Enter**, Cmd+Enter on a
Mac) and it fills green. The Auto Cull card shows **Review**: "3 of 55 sets
reviewed" with a progress bar and the chips **All sets**, **To review** and
**Reviewed**, which narrow the grid to those sets (beside the Show list). Any
change that alters what is in a set, or which frame is its best, takes the mark
off again; deciding a frame inside the set does not.

Click a set's name to open it in the culling lightbox's **Compare** (below):
its best on the left, its first suggested reject on the right. A double-click
on a photo opens the lightbox on that photo, and **F** on the photo at the
cursor. In the grid, a click on a photo puts the cursor there and selects it;
the frames of the set at the cursor carry a ring for their decision (green
keep, red reject, gold best). **Ctrl+Enter** marks that set reviewed and moves
to the next one still to review (it wraps round, and says when every set is
reviewed).

**More** (**/** or **Ctrl+K**, Cmd+K on a Mac, a right-click on a frame, or
the lightbox's **More** button)
lists every other operation with its key and a search box: type "merge" or
"discard" to find one by its name. It holds Flip, Remove from set, Move to a
set, New set from selection, Split before this frame, Merge with the next or
previous set or another one, Keep every frame, Keep only the best, Keep at least
and at most for this set, **Rules for every set** (the same limits for all sets
in one undoable change; the card has the button too), Compare set, Undo my
change, Pick up, Confirm, Back to review, Undo, Redo and the list of keys.

You can change:

- **Keep, reject or make best.** **P** (keep), **X** (reject, or keep again if it is
  rejected) and **B** on the frame, or on the selection (the right-click menu and
  the buttons do the same). These change Auto Cull's suggestion, not the photo's
  Pick or Reject flag.
  Making a frame best turns the old best into a keeper. Rejecting the best
  promotes the sharpest remaining keeper and says so; if no keeper is left, the
  set has no best ("No keeper") and Apply warns about it.
- **Select frames.** Ctrl or Cmd-click, Shift-click, **Shift+Arrows**, and **Space** for
  the frame at the cursor; a selection is one place only, the frames of one set or the
  singles. A bar over the grid shows the count with Keep, Reject, Move, New
  set, Remove from set, Pick up and Clear.
- **Move frames.** Drag a frame, or the selection, onto a set's header or its
  frames, onto the section of single photos (it leaves its set and keeps its
  keep or reject), or onto a set's folded rejects (it is rejected). Or press
  **V** (or choose **Move to a set...**) and pick the set, "New set from
  selection" or "No set". Or pick the frames up with **Ctrl+X** (Cmd+X on a Mac),
  go to any set, and press **Ctrl+V**, or press **Drop 2 here** on a header; a bar shows the
  photos in hand, and **Esc** puts them back. **E** removes a frame from its set.
  A set left with one frame dissolves: the frame becomes a single keeper.
- **Merge and split.** The band between two sets merges them (so does **U** for the
  next set, **Shift+U** for the previous one, or More); a dialog asks
  which frame is the best, the sharper one preselected. **N** with the cursor on a
  frame splits the set before that frame, which
  starts a new set; **N** with two or more frames selected makes a new set of them.
- **How many frames a set keeps.** **Keep at least** and **Keep at most**, from More for one set or **Rules for every set** for all of them: the best
  frame always counts, the sharpest others fill up to the limit and the
  least sharp are rejected above it. The limits apply when you set them.

Frames you changed carry a blue **You** tag, a set shows "2 edited" and tags
for a merge or split you made, **Large set** from ten photos, and its limits.
Every change shows a message with **Undo**. The **Your changes** block of the
card counts them ("3 changes by you . 5 photos differ from Auto Cull"), has **Undo** and **Redo**
(**Ctrl+Z** and **Ctrl+Shift+Z** while the grid has the keyboard; elsewhere they are
the editor's) and a **History** list: click an entry to go back or forward
to that point. The history keeps the last 500 changes and survives closing the
folder. **?** lists the keys.

Auto Cull's own numbers for a set (its "Set 7") follow its first frame in time, so a merge or split
renumbers the sets after it; messages quote the numbers as they were when you
made the change.

**Changing a verdict from the grid.** Right-click a photo, or a selection, for
**Keep**, **Reject**, **Make best of its set** and **Undo my change** (which puts
the frame's decision, set and best mark back to Auto Cull's proposal), and, in
By set, **Remove from set**, **Move to a set...** and **Pick up**. The photo
moves to where its new verdict puts it, and the selection goes to the next photo
in its row. In the culling preview of a set, the arrows stay inside the set (its
rejects included, folded or not), the count reads "Set 7 · 3/5", **]** and
**[** go to the next and previous set, **P** keeps, **X** rejects or keeps
again and **B** makes best (K is keywords there, as in the grid). A rating from
1 to 5 also keeps a photo the cull had rejected.

Open a photo in the culling preview (**F**) to see a panel beside it: the
verdict, why, and an **Outline the softest area** switch that draws the
softest part over the photo. **Keep**, **Reject** and **Make best** overrule
the plan for that photo; Make best needs a photo in a set. While a review is shown,
P and X do the same as Keep and Reject (X toggles) instead of setting the photo's
Pick and Reject flags.

**Compare in the lightbox.** While a review is shown, the lightbox's toolbar has a
**Single | Compare** switch. Compare is shown first; choose Single for the plain
lightbox and that choice is remembered. On a photo of a set, Compare shows two
panes with one zoom and one scroll position, zoomed as in the plain lightbox:
**Z** or a click switches between Fit and 100% (a click keeps the point under the
pointer), the wheel and the zoom bar zoom both panes, and holding **Space** while
dragging pans them together. The zoom stays as you move between photos, so the
same detail is compared. On the
left the set's best, tagged "Best of set", on the right the photo you are on,
tagged "Suggested reject - 2 of 4" or "Keep". On the best itself, the right pane
shows the first suggested reject. Under each pane are the file name and its
crispness, and under the panes a strip of the set's frames with Best, Keep and
Reject badges; click a frame to put it on the right. **Left** and **Right** step
through the set's suggested rejects, not every photo, and **[** and **]** move
between sets. The buttons below act on the right-hand photo: **Reject** (X, a
toggle), **Pick** (P keeps it), **Make best** (B), **Previous set** (**[**) and
**Reviewed, next set** (**Ctrl+Enter**, **Cmd+Enter** on a Mac), which marks the
set reviewed and opens the next one still to review, and **More** (**/** or
**Ctrl+K**) with every other change for that photo. A right-click on a frame of
the strip opens More for that frame. The set keys work here too, on the
right-hand photo: **N** splits the set before it, **V** moves it, **E** removes
it from its set, and **U** and **Shift+U** merge with the next and previous set. On a photo rejected as blurry
and in no set, Compare puts the reject on the left, with the softest area
outlined (switch it in the Why panel, which you can still open), and the kept
frame nearest to it by capture time on the right, tagged "Nearest kept frame";
the strip holds the blur rejects, and the arrows step through them. Compare
needs a photo with a decision; a photo kept on its own shows the plain lightbox.

**Apply and Undo.** The footer of the card stays in view while the list
scrolls. Its status line says what Apply will do, then what it did. When you
changed something, or sets are still to review, **Apply** first opens a summary: "This
flags 150 to keep and 185 to reject. Includes 12 changes by you", with your
changes listed, how many sets are not reviewed yet (Auto Cull's proposal is
used for them) and any set with no best frame; neither warning stops you. Apply
writes the decisions as they stand after your changes; sets, merges and splits
are only a way to review and are never written to your photos. Afterwards the
status line says "Applied: 23 rejected. Includes 12 changes by you. You can undo
this." You can still change decisions of an applied cull: each one is written
to the photo's library entry at once, and Undo of the cull does not touch your
list of changes. Open
**Mark highlights** (its row shows the current choice) to give the highlights
a rating and a color label. **Apply** flags the rejects as rejected in the
library (nothing is moved or deleted; a rejected photo keeps its stars and
color labels, so un-rejecting it later brings them back) and gives highlights
at least that rating and the label; the button then reads Applied. **Undo** puts every photo
back as it was; a photo you changed since is left alone and listed. While
either runs, the status line counts the photos ("Getting photos ready... 120
of 242", then "Applying... 120 of 242", or "Undoing... ..."), adds the time
left once it can tell, and a bar under it fills; the buttons stay in place and
are off until it is done. The counts are the photos that can change (the
rejects and highlights), not every photo of the cull. It cannot be stopped:
half an Apply could only be undone. Immage reads the photos it can change into
the library in the background while you review (and when you reopen a cull to
undo it), pausing whenever you browse, so Apply and Undo normally only write
and take seconds; "Getting photos ready" shows only if you press the button
before that has finished, and then covers the photos still to do. The **×**
in the card's title ends the review and removes the badges. The latest cull of
a folder comes back the next time you show that folder in the grid with the
Culling card open, so an applied cull can still be undone later, with your
changes, history and reviewed sets as you left them. **Running Auto Cull again** on a folder you
changed: the section you run shows **Keep my changes** (on by default). Your decisions,
merges and splits carry over where the same photos still belong together (a
photo whose file changed since loses its own changes), the card says "Kept 8 of
your 9 changes from the earlier cull", and one **Undo** removes them all. This works
for a cull made since Immage started; an older one cannot be carried over.
The verdicts, your overrules and the measurements live in Immage's own app data, one
latest review per folder; the ratings, flags and labels Apply writes go to the
photo's library entry and XMP sidecar like any other change.

### Grid culling shortcuts

Open **Library** from the right rail or press **G** to enter the grid.
The **Culling** card sits above **Find** in the Library sidebar. If the
sidebar is hidden, open it with the right-panel button in the bottom toolbar.
Click a card title or its chevron to expand or collapse it. Choose
**Culling Preview** or press **F** to open the single-photo lightbox.
Expanding the Culling card keeps the grid and current photo selection active.
With **Focus mode** on, expanding one card collapses the others, including
the Auto Cull review card between Culling and Find. Alt-click a card title to
keep the others expanded. With Focus mode off, cards open and close on their
own, and Alt-click leaves only the clicked one open. [Auto Cull](#auto-cull) is below.

Press **K** in the grid to keyword selected photos, or the photo under the
pointer when nothing is selected. Shared keywords can be removed from every
target; new keywords are added to every target. Close the dialog before moving
to another selection.

You can also choose **View > Culling Preview**.
The menu command and panel action are available when the grid shows a local photo.
**View > Full Screen Preview** is available for an open photo in the editor.
The panel action and menu use the photo under the pointer, else the selected
photo, else the first photo in the grid; the thumbnail icon opens that thumbnail's photo.

When you leave an edited RAW photo, for another photo or for the grid, Immage
prepares its culling preview in the background, so culling it next opens at
once instead of rendering the edits again. Pasting settings onto RAW photos
does the same for each of them. It waits until the grid's thumbnails have
finished loading, including the fresh thumbnails of the photos you edited or
pasted onto, and until the photo you open next has appeared. It does not run
while culling is open: a photo you paste onto while culling has its preview
rendered again when culling shows it. This starts after you have opened
culling at least once (so the size is known), and is skipped while **Camera
previews** is on.
Opening culling or another folder cancels what is still waiting.

Press **F** over a photo to show a floating preview over the dimmed library,
in a fixed frame covering 80% of the window width and height, without opening it in the
editor. The frame and toolbar stay in place as you browse, zoom, and wait for
more preview detail. Click the dimmed area to close it. Otherwise the first
selected visible photo is used. Subtle triangle buttons outside the preview and the left and right
arrow keys browse the filtered grid; F or Escape returns. Number keys 0–5 set a
rating, X toggles rejection, and 6–9 toggle color labels. The top bar keeps
the filename and position together beside the preview controls. Press **K** or
click **Keywords** to open keywording over the lightbox for the displayed photo.
Click **×** to close the dialog and return to the preview.
The grid selection is preserved. The lightbox bottom bar has the same star icons
and color swatches as the main grid bar. Click a star to rate (click the same
star again to clear), or click a swatch to toggle that color label. Rating
clears rejection, as it does elsewhere in the app. Purple is available by click.

Fit uses the largest compatible embedded camera preview for unedited RAWs.
It scales it down to fit the lightbox and can use it even if it is smaller
than the viewport. For unedited JPEGs, Fit decodes the main image at a size
suitable for the lightbox and applies its orientation. If the camera preview
is unavailable or a JPEG needs color management, Fit uses the render path.
Edited photos show previews made with their edits by default. An uncached
render can take time. Scroll over the photo to zoom smoothly toward **4:1**,
anchored under the pointer; Ctrl-scroll or a trackpad pinch zooms faster. Wheel zoom stops at
**100%** when crossing it and returns to Fit when zoomed out. Single-click the
photo or press **Z** to toggle Fit and **100%** detail. The centered bottom zoom slider
works like the editor’s. Fit is in the middle, with smaller sizes to the left
and up to **400%** to the right. Double-click the zoom control to toggle Fit
and **100%**.
Hold **Space** and drag to pan while zoomed; releasing a Space-drag does not
toggle zoom. Embedded detail is limited to the camera preview's native
resolution. Double-click opens the displayed photo in the editor.

The tag icon opens **Keywords** (also available with **K**), and the sliders
icon opens the photo in the editor.

Turn on **Camera previews** with the camera icon in the lightbox toolbar. The
icon is highlighted when the option is on. This uses embedded camera
previews for edited RAWs in Fit, including during read-ahead. The toggle
starts off when you open the Library grid. If a camera preview is unavailable,
Fit shows the edited render. **100%** still shows the edited image. Your saved
edits and ratings are unaffected.

The existing grid thumbnail appears immediately at Fit size while a larger preview loads,
so sharper pixels do not make the photo grow. Nearby screen previews stay in memory
while the lightbox is open and appear immediately when revisited.
Screen-sized previews are prepared one at a time in the background using
Preferences’ **Read ahead** count, in the last arrow-navigation direction.
If the next photo in that direction is edited, read-ahead starts as soon as
the current Fit preview is ready. Otherwise it waits briefly for navigation
to settle.
Moving to a photo while its matching Fit preview is loading uses the same
request. A photo with an active editor session can load separately so culling
can prepare its current edits.
Enable **Read ahead both ways** to prepare the same count in the opposite direction.
Setting Read ahead to zero disables both directions;
native detail loads only when requested. Cached previews are reused until the
photo or its sidecars change. This prepares previews, not decoded RAWs for the editor.
More read-ahead can increase disk and rendering work; an already running native
preview must finish before another uncached preview can load. Fit scales the image
to the available viewport; 100% uses image pixels at screen scale and can be panned
inside the same frame. Keywording is also available from the grid photo's
context menu. With a multi-selection, right-clicking a selected photo keeps the
selection as the keyword target; right-clicking an unselected photo targets only
that photo and leaves the selection intact.

## Rename photos

In the Library grid or local Find results, right-click a photo and choose
**Rename…**. Right-click inside a selection to rename the selected photos
together. Immage keeps stacked RAW and JPEG partners on the same base name and
renames a file only once when its virtual copies are selected as well.

Type a new name or build one using the same photo info as the
[Export filename pattern](export.md#file-name). For example, `{caption}-{seq}`
combines the caption with a number in grid order, starting at `001`.
`{originalname}` and `{filename}` both give the existing name before the
extension. For a selection, the dialog shows how many photos are targeted.
The example shows the new filename for the first photo, and Immage checks
every proposed name before you confirm.

Files stay in their folders and keep their extensions. Immage renames their XMP
and edit-data sidecars too. If another file or sidecar already uses a proposed
name, change the pattern before confirming. Immage verifies the new photo and
sidecar paths before reporting success. If a rename fails partway through a
batch, the dialog shows which files were renamed and where it stopped. Find
results and thumbnails update to use the new paths.
