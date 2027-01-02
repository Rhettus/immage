# Library

Browse folders in the grid or filmstrip, rate, label, keyword, edit, and organize photos. Immage does not copy files when added. Ratings, labels, and keywords save in XMP sidecars. The optional [Library Index](library-index.md) keeps folder data browsable offline.

- **Start with:** [Folders](#folders) to add locations, [Find](#find) to search, or [Moving and copying photos](#moving-and-copying-photos) to organize.
- **Saved filters:** Remember searches and filters.
- **Remote:** Connect [Immich](immich.md) for online collections.

<a id="videos"></a>
## Work with videos

- **Supported formats:** MOV, MP4, M4V, MTS, M2TS, AVI, WebM, and MKV. Playback depends on system decoders or bundled Linux AppImage GStreamer plugins.
- **Linux NVIDIA/X11:** Install system GStreamer base, good, and libav plugins (`gst-plugins-base`, `gst-plugins-good`, `gst-libav`) for playback and preview rendering. Without good plugins, videos list and filter but do not play. Restart after installing.
- **Interactions:** Hover for a muted loop, single-click to select, double-click for Culling Preview. Ratings, rejection, labels, Pick, and keywords work like photos, saved in `<filename>.<ext>.xmp` (or local catalog for remote/read-only folders).

<a id="folders"></a>
## Add and browse folders

- **Add:** Click **+ Add folder…** in the **Folders** card or drag folders into Immage. **Include subfolders** is off by default. Use refresh for external changes. If you fold the **Folders** card, it opens again at the folder you are viewing.
- **Folder menu:** Right-click for **New Folder…**, **Show in Finder** (Explorer on Windows, file manager on Linux), **Add to Library Index…** ([Library Index](library-index.md)), or **Remove from List**.
- **Network shares:** Mapped to Immich or Immage Accelerator. Without Accelerator, disconnected shares are unbrowsable. With Accelerator, synced offline thumbnails appear.
- **Performance:** Slow shares prioritize your active photo or edits; background reads yield to editing.
- **State:** Remembers open folder, position, and last photo between launches.

![The Folders card with one folder added and Include subfolders off](images/library-folders.png)
<!-- screenshot: Library panel, Folders card open, Include subfolders off, one folder added -->

### Experimental tethering

See [Tethering](tethering.md) for camera pairing, live view, capture review, shooting sessions, film scanning, and folder watch.

<a id="cached-folder-metadata"></a>
### Folder details kept between visits

- Keeps a rebuildable local index of metadata, ratings, labels, keywords, camera details, and Smart search embeddings.
- **Preferences › General › Library Index:** Manage automatic indexing, excluded folders, background analysis, clearing embeddings, and rebuilding the index. Background Smart search uses **Preferences › General › AI models › Smart search (CLIP)**.
- **Find:** Searches local metadata without servers. Smart search uses Accelerator, Immich, then local CLIP. **Show more like this** excludes the source photo and virtual copies.

<a id="thumbnail-previews"></a>
### View photo previews

Uses embedded JPEG/TIFF previews in grid/filmstrip. Unsupported RAWs fall back to smaller embedded previews (softer, uneditable). Edited photos require rendered thumbnails. Immage saves each one and shows it at once the next time. If the photo has changed, the old thumbnail stays until the new one is ready. A solid file type tag with a sliders icon shows that a photo has edits.

<a id="metadata-reads-and-library-workers"></a>
### Metadata and worker settings

If Immage can’t read part of a photo’s metadata, the photo stays in the grid.
You can open and edit it. After the folder loads, the notice names the affected
photo. For several photos, choose **Show filenames**. Files Immage skips are
listed separately. Choose **Dismiss** to close the notice.
A readable format without metadata support does not produce this warning.
Immage leaves unreadable information out of the display. It makes no automatic
repairs to the photo or its sidecar. Preferences does not fill an unreadable
Creator or Copyright field or change an unreadable keyword list, but can still
fill other readable fields.

If an unreadable field prevents saving, the error names each affected field.
In the **Metadata** panel, type a new value for each named field and save again.
A failed save leaves the original photo and the previous sidecar unchanged.
The same named fields must be replaced before **Start over** or
**Reset Adjustments**. Immage checks every selected photo before removing any
history; see [Start over](history-and-sync.md#start-over).

**Preferences > Performance > Memory > Library workers** sets concurrent metadata reads, thumbnails, and transfers (default 2). Unanswered photos timeout at 30 seconds.

## Moving and copying photos

- **Move/Copy:** Drag thumbnails onto a **Folders** entry (hold Alt to copy). Or use **Photo > Move to Folder…** / **Photo > Copy to Folder…** (or right-click menu).
- **Confirmation dialog:** Summarizes counts, destination, free space, and conflicts. Sort into subfolders using date, camera, lens, rating, or text. Stacked RAW+JPEG/HEIF/ORI companions travel together with XMP/mask sidecars.
- **Leftover edits:** If the destination folder still holds the edit file of another photo with the same name, Immage counts it as a conflict. **Keep both** gives your photo a number, so it does not pick up that edit.
- **Transfers:** Same-drive moves rename files; cross-drive copies verify before removing originals. Use progress bar and **Stop** to manage.
- **Links:** If the destination folder holds a link to a photo or to one of its edit files, a move leaves that photo where it is. The dialog counts the photo as already in the folder.

### Troubleshooting macOS SMB transfers

Reproduce SMB transfer errors via Terminal:

```sh
/Applications/Immage.app/Contents/MacOS/immage 2>&1 | tee "$TMPDIR/immage-transfer.log"
```

Include the `immage transfer:` line when reporting.

## Dragging photos into other applications

Drag thumbnails out to chat, email, etc., to share original files (not edits). Export edited results first. Server photos and videos cannot be dragged out.

## Moving and copying folders

Drag folders in **Folders** (hold Alt to copy). Merges matching folder names; choose **Skip** or **Overwrite** for conflicts. Copies verify before removing originals.

- **A photo stays with its edits:** Immage copies a photo and its edit files (XMP sidecars and mask files) together. If you choose **Skip** for one of them, none of them is written to the destination. When you move a folder, they stay where they are.
- **Overwriting a different photo:** The list also shows the edit files that only the destination has. Choose **Overwrite** for each of them to remove it together with the old photo. If you choose **Skip** for one, the old photo stays.

<a id="the-filmstrip-and-the-grid"></a>
## Browse photos in the grid and filmstrip

- **Layouts:** Switch between **Grid** (fixed size) and **Justified** (adaptive rows preserving proportions) using the right-hand Library panel header. Remembers choice across restarts (Grid default).
- **Navigation:** Returns to exact scroll position or open photo on relaunch. Thumbnail-size slider (or trackpad pinch / ⌘-scroll / ⌘=/⌘-) adjusts preview size.
- **Timeline:** Jump to any date in a folder. See [Jump to a date in the grid](#timeline).
- **Thumbnails & Caches:** Justified loads sharper thumbnails on scroll (panoramas, high-DPI). View cache breakdown in **Preferences → Performance → Cache**.
- **Filmstrip:** Orders photos by capture time, oldest first, or newest first with the [timeline](#timeline) on (or file modification time if dateless). Shows file name, type, edit badge, rating, labels, and reject button.

![Grid view with ratings and labels showing](images/library-grid.png)
<!-- screenshot: Grid view of a folder, some photos rated, one rejected, one with a label -->

<a id="timeline"></a>
## Jump to a date in the grid

Use the timeline to go straight to the photos of a year, a month, a day or a time.

1. Open a folder in the grid. To see fewer photos, set filters in **Find**.
2. Select the **Timeline** button at the top of the **Library** panel, beside **Statistics**. The dates of your photos appear at the right edge of the grid, and the newest photos move to the top.
3. Point at the timeline. The date and its number of photos appear in bold.
4. Click to go to that date, or drag to move through the photos.

The timeline takes the place of the grid's scrollbar. A short line marks where you are, and the date also appears while you scroll. A date with many photos takes more space than a date with few photos. The timeline first names the years. Where one year fills a long part of the timeline, it also names months, days and times.

- **Order:** With the timeline on, the grid, the filmstrip and the ← → keys go from the newest photo to the oldest. With the timeline off, they go from the oldest to the newest. **Rename** and **Export** always number photos from the oldest.
- **Years, months or days:** The labels follow your photos. A folder with many years shows years. A folder with a few days shows days. The bold date names the day when there is enough room, and the month when there is not.
- **Keyboard:** Click the timeline, then press **↓** for an older date or **↑** for a newer one. Press **Home** for the newest photo or **End** for the oldest.
- **Photos without a date:** Immage uses the date of the file.
- **Where it is not available:** The timeline needs photos in date order. It is hidden while you type a search in **Find** or search outside the open folder, during an Auto Cull, and for photos you open from **Statistics**. It comes back when you return to the folder.

Select the button again to hide the timeline. Immage remembers your choice.

<a id="selecting-photos"></a>
## Select photos

- **Click:** Open photo.
- **⌘-click:** Add/remove from selection without opening.
- **⇧-click:** Select range.
- **⌘A:** Select all filtered photos.
- **← / →:** Step through photos. Actions apply to the full selection.

## Apply an editing preset to selected photos

1. [Select photos in the grid](#select-photos).
2. Expand **Editing Presets** in the left panel and choose a preset.
3. Select **Apply to … photos**. If the preset has metadata or a lens name, select
   **Review and apply…** instead, choose what to include, and select **Apply preset**.

One **Undo** takes the preset off all the photos.

<a id="picks"></a>
## Mark picks

Press **P** or right-click to **Pick** / **Clear pick**. Filters via **Find → Rating & flags → Picked**. Uses exact XMP keyword `Pick`.

<a id="rating-rejecting-and-labels"></a>
## Rate, reject, and label photos

- **Keys:** 1–5 (rate), 0 (clear), X (reject/un-reject), 6–9 (color labels).
- **Mark control:** Click bottom bar or thumbnail overlay to assign stars, labels, Pick, and Reject. Rating clears rejection; Pick and rating stay independent. While you edit, the bottom bar marks the open photo, even when a filter hides it. If the open photo is one of several selected photos, the bottom bar marks all of them.
- **Focus:** Press **F6** in grid to focus tile marking controls; **Shift+F6** focuses **Mark**.

<a id="find"></a>
## Find photos

- **Scope:** Search words via **Smart** or filenames via **Filename**. Set **Search in** to **This folder**, **All folders**, **Immich**, or **Both**.
- **Filters:** Grouped under **Photo**, **Camera**, **When & where**, and **Immich**. Live updates.
- **Saved filters:** Name searches via **Save filter…**. Access via sidebar **Collections** or Alt+1 to Alt+9.

### Search and filters

Filters reflect search scope and active filters. Local metadata changes update results instantly.

While [People](people.md) is on, **Photo** also has a **People** filter: tick
names to show the photos those people are in.

### Filter by a range

Show photos between two values, such as 20 to 30 megapixels or ISO 100 to 400.

1. Open **Image dimensions** in Find for **Megapixels**. Open **Exposure** and select **ISO**, **Aperture** or **Shutter speed** for those settings.
2. Drag the left handle of the slider to the smallest value and the right handle to the largest. The row reads, for example, **20 – 30 MP**.
3. To set an exact value, type it in the box under either end and press Enter. Type a shutter speed as your camera shows it, such as 1/250.

To pick single values instead, open **Exact values** under the slider and tick them. A range clears that setting's ticks, and a tick clears its range.

- A handle at the end of the slider leaves that side open. Double-click a handle to open its side.
- With a handle selected, the arrow keys move to the next value your photos have. Home and End move to the ends.
- While a range is set, photos without a recorded value are hidden.

### Filter by focal length

Show photos taken within a range of focal lengths.

1. Open **Focal length** in Find, under **Camera**.
2. Drag the handles of the slider, or type the lengths in the boxes under it.

**35 mm equivalent** is on by default: a 23 mm lens on a camera with a smaller sensor counts as about 35 mm, so you can compare cameras. A photo whose camera recorded no equivalent counts with its real length. Turn the box off to filter by the length on the lens. You can then tick single lengths under **Exact values**.

### Where Find appears

Located in right-hand **Library** panel in Grid view.

![The Find card in the grid, with two filters on and the ISO range open under Exposure](images/library-find.png)

### Saved filters

Named searches accessible via sidebar or shortcuts. Right-click for rename, update, reorder, or delete.

<a id="rawjpeg-pairs"></a>
## Browse RAW, JPEG and DNG versions as one photo

A stack keeps a RAW photo, its camera JPEG or HEIF, and the DNG made by **AI Denoise** or generative removal together. For Bayer and X-Trans RAWs, both tools update the same enhanced DNG.

- Select the stack button in the bottom toolbar of the Library grid to stack or unstack all photos. Immage remembers this choice on startup and uses it in both the grid and the editor, including the filmstrip and arrow keys.
- The top photo of a stack is the finished DNG when there is one. The grid shows it, opens it and exports it. If your filters hide every DNG, the RAW is on top.
- To get back to the RAW or the JPEG, click the format badge (`DNG+ARW ▸`) and expand the stack. Click the badge again to collapse the stack.
- A rating, color label, reject or delete on a collapsed stack changes every file in the stack. In an expanded stack, it changes only the files you select.
- Batch **AI Denoise**, DxO PureRAW and HDR merge use the camera's RAW from a collapsed stack, even when a DNG is on top. **AI Denoise** in the editor uses the photo that is open.
- **Auto Cull** compares the camera's RAW photos.
- When you unstack photos in a filter or in search results, the grid shows every file of each matching photo, even when only one file matches. Filters for file type and rejected photos still hide files.

<a id="virtual-copies"></a>
## Create virtual copies

Press ⌘' or right-click **Create Virtual Copy**. Has its own sidecar. Remove via right-click **Remove Virtual Copy** (sidecar moves to Trash).

The sidecar of a virtual copy has a number in its name. The first copy of **IMG.jpg** uses **IMG_01.jpg.xmp**. If the folder has a photo named **IMG_01.jpg**, that sidecar belongs to that photo, and the copy gets the next free number.

<a id="generated-photos"></a>
## Work with generated photos

Generated photos open automatically (HDR, panoramas). Turn off **Open generated photos** in **Preferences › General › Workspace** to keep current view and use notification **Open**.

## HDR Merge

- Select bracketed RAWs, press ⌃H or right-click **HDR Merge…**. Enable **Auto Align** for handheld shots.
- Merges to a compressed 16-bit float DNG (`<name>-hdr.dng`) in the background. Opens with new-photo defaults.

## Panorama Merge

- Select overlapping photos, press ⌃M or right-click **Panorama Merge…**.
- **Projections:** **Auto**, **Spherical**, **Cylindrical**, **Perspective**. Toggle **Auto Crop**.
- Stitches via OpenCV in background to linear DNG (`<name>-pano.dng`). Matches exposure, color, and vignetting.

<a id="deleting-rejected-photos"></a>
## Delete rejected photos

Select rejected photos (or filter rejects and press ⌘A), right-click **Delete Rejected Photo…**. Moves to Trash with sidecars (permanent on network drives without Trash).

Deleting a rejected original also deletes its virtual copies, so all of them
must be rejected. While one of them is not, Immage keeps the file, the original
and every sidecar, and tells you which virtual copy kept the file. A rejected
virtual copy is deleted on its own.

<a id="the-right-click-menu"></a>
## Find photo actions in the right-click menu

Right-click a photo or selection for:
- Rating, Color Label, Reject/Unreject, Keywords…
- Edit In, Move/Copy to Folder, Create/Remove Virtual Copy
- HDR/Panorama Merge, Adjust Capture Time, Transform (rotate/flip)
- Adjustments: Copy Adjustments…, Paste Adjustments and Reset Adjustments ([Copying settings](history-and-sync.md#copying-settings-to-other-photos))
- Show in Library, Show in Finder, Import Parent Folder, Show in Immich, Delete Rejected Photo

<a id="metadata"></a>
## Read and change metadata

The **Metadata** card shows File Name, Folder, Title, Caption, Copyright, Creator, ratings, labels, and camera EXIF.

### Edit metadata for several photos

1. Select local photos in grid, open **Metadata** card (**Editing N photos**).
2. Edit text, lens, rating, color label, or location. Confirm in dialog or set **Don't ask again**.

### Name a lens for JPEG export

1. Select photos, enter name in **Lens** field on **Metadata** card.
2. Export JPEG with **Camera and lens** enabled.

<a id="adjust-capture-time"></a>
### Adjust a photo’s capture time

Select photos, choose **Adjust Capture Time…**, enter correct time for reference photo. Shifts all proportionally via XMP sidecars.

<a id="location"></a>
### Set a photo’s location

Add or correct the coordinates saved with a local photo.

1. Select the photo and open the **Metadata** card.
2. Under **Location**, enter the latitude and longitude in decimal degrees.
   Or select **Show map**, then click the map or drag the pin. Place-name search
   needs a Geoapify API key in **Preferences › General › Map search**.
3. Select **Apply**. Immage saves the location in the photo’s XMP sidecar. Select
   **Remove location** to clear it.

With several photos selected, **Metadata** can apply one shared location after
confirmation. To stage different places and review each photo’s result, use
**Geotag** instead.

#### Set several photos’ locations

Stage the exact selected versions as one or more draft places, then apply them
after review.

1. Select photos in the grid. Open **Map** under **People** and choose
   **Geotag**. Map browsing and trip playback remain in **Places**.
2. Enter coordinates and select **Set location**, click a saved pin or an empty
   point on the map, or drag photos onto the map. A drag from a selected photo
   uses the whole selection; a drag from an unselected photo uses that photo
   alone. Select **Large map** to drag from the target strip along the bottom.
   Selected versions hidden by filters or collapsed stacks remain targets,
   although the strip shows only the current view.
3. Check the draft targets. Repeat assignments to reuse a place at the same
   coordinates or create independent places at different coordinates. Only the
   exact selected versions are included; RAW+JPEG partners and other versions
   are not added silently. The drafts do not change photo locations until you
   select **Apply**.
4. Leave **Replace existing locations** off to skip photos that already have a
   location. It is off by default. Turn it on to replace them, then select
   **Apply**. **Apply** and **Retry** each show their own replacement count.
   Immage writes one photo at a time, in order, with an outcome for
   each target. **Stop** lets the current photo finish and prevents the next
   write.
5. Select **Review** for each failed or conflicted photo, then **Retry** the
   eligible photos. Select **Re-read metadata** when an outcome is unknown or
   conflicted, or when an engine restart leaves a stale row after automatic
   recovery could not finish. Immage and the photo’s drive must be available.
   A changed value still requires **Review** before another write, even after
   repeated restarts. Automatic recovery skips photos that cannot be written and
   continues after an individual read failure. A stale row does not block later
   current rows, and a stale Undo that had not started keeps **Re-read metadata**
   when reading it can help. Permanent remote entries and videos do not offer
   that action; temporary offline and index-only rows keep it.
   **Done** keeps unresolved outcomes and brings the first unresolved row into
   view. **Undo location changes** restores the previous locations from the
   latest Apply and any Retry that follows it. Photo edits are not undone.
   An unresolved Undo keeps its own actions on the photo’s row; the main Undo
   button does not retry it implicitly.

Moving a photo to a new position clears elevation saved at the old position.
**Undo location changes** restores the complete previous value, including
elevation when it was captured. Saved-place choices appear 24 at a time, with
previous and next buttons for the rest. Names use each choice’s own coordinates;
duplicate names and coordinate fallbacks use six decimal places. Draft, Review
and Undo lists load rows as you scroll, with counts and actions for every target.
Reopening a list keeps your scroll position.

While the **Geotag** grid is open, other grid actions use only photos shown in
the current view, apart from stack partners an action intentionally includes.
Filter-hidden selections remain Geotag targets, not hidden open-photo fallbacks
for those actions.

Press **Escape** or release a photo drag outside the map to cancel without
changing the drafts. A drop on a zoomed-out **Globe** is marked
**Approximate location**; zoom in and stage the point again for more
precision.

The **Geotag** tab does not use Immich reference photos or GPX tracks, and it
cannot write to Immich entries. Videos, Immich entries, and photos known only
from the Library Index are skipped with a reason. See [Add locations to selected
photos](map.md#add-locations-to-selected-photos) for the complete Map workflow.

<a id="keywords"></a>
## Add keywords

The **Keywording** card displays keywords. Add comma-separated keywords or hierarchies (`Places > Paris`). Remove via **×**. Recent keywords provide autocomplete suggestions.

<a id="keyword-suggestions"></a>
### Use keyword suggestions

Add a fitting keyword with one click.

1. Select a photo, or several photos and choose **Keywords…**.
2. Under **Suggested** in **Keywording**, click a word to add it. A count such
   as **14/20** means the word fits 14 of 20 selected photos. Immage adds it to
   those 14 only.
3. Click **×** on a suggestion that is wrong. Immage does not suggest it for
   that photo again.

Immage never adds a suggestion by itself. For several photos, a line under
**Suggested** shows how many Immage has checked. When it has nothing to offer,
the line says why. For one photo, **Suggested** is hidden when there is nothing
to offer, unless the photo is not analyzed yet.

- Suggestions come from your own keywords, from other photos in the folder
  taken within two hours, and from the picture itself.
- Words from the picture need an analysis of the photo, from
  [Smart search](preferences.md#set-up-smart-search) or from an
  [Auto Cull](#auto-cull) with **Very accurate** grouping. A photo that is still
  waiting gets them later.
- Words from the picture are in the language of Immage. To use another language,
  choose it in **Preferences › New Photos › Language of suggested keywords**. A
  word that matches one of your keywords, in that language or in English, is
  suggested as you wrote it. Words from the picture can be wrong.
- Photos that Immich searches may get only keywords from nearby photos, unless
  an Auto Cull with **Very accurate** grouping analyzed them.
- With Immage Accelerator, a long selection takes longer to check.
- Selections of more than 2,000 photos get only your keywords from nearby
  photos.

<a id="opening-a-photo-or-folder-from-another-program"></a>
## Open a photo or folder from another app

Hand paths via CLI:

```sh
open -a Immage /path/to/photo.arw     # macOS
/path/to/Immage.AppImage /path/to/photo.arw     # Linux
```

Or drag and drop files/folders onto Immage.

When Immage is already open, the photo or folder opens in that window, which
comes to the front. This includes photos opened from your file manager on Linux
(Immage set as the app for them, or **Open With**) and from Finder on macOS. On
Windows, a second Immage still says that Immage is already open.

### Auto Cull

Review blur and look-alikes in current folder. Proposes keepers and rejects for review.

![Auto Cull's result on a burst of a bird, with the review bar over the grid, one photo marked Best and the others marked Keep or Reject](images/auto-cull.png)
<!-- screenshot: Auto Cull run on a burst, the review bar over the grid with Start review, and the grid in Folder order with keep and reject badges -->

#### Resume an unfinished cull

Go back to a cull you have not applied yet, from any folder.

1. Open the **Culling** card. **Unfinished culls** is at the top, newest first. The cull of the open folder is highlighted and comes first. To see more than four, select **Show all**. Select the **Unfinished culls** heading to fold the list. The cull of the open folder stays visible. The list also stays visible while you review a cull.
2. Select the play button on a cull. Immage opens its folder and takes you to the first set you have not reviewed. If every set is reviewed, select **Apply** in the review bar to finish.

A folder with an unfinished cull also shows a ring in the folder tree. The ring fills as you review sets.

To remove a cull you no longer want, select its trash button, then **Discard cull**. Your photos and their flags do not change. If the review of that cull is open, the review closes. To see a cull's folder without the review, select the cull's name.

A cull on a drive that is not connected waits until you connect the drive. A cull of photos selected from several folders cannot be resumed from this list, but you can discard it.

#### Review the sets

Check each set of look-alikes and confirm which photos to keep. Your photos do not change until you select **Apply**.

![Two sets under To review, with Reviewed and No look-alikes below, and the cull listed under Unfinished culls in the Culling card](images/auto-cull-sets.png)
<!-- screenshot: Auto Cull arranged By set, two sets to review, Culling card open with Unfinished culls -->

1. In the review bar, open **More** and select **By set**. The grid starts at the first set in **To review**.
2. Select a set card to open its photos. Change a photo to keep or reject if you need to.
3. Select **Confirm, next set**. The set moves to **Reviewed**, and the next set opens.
4. At the end of **To review**, check the photos in **Blurry, not in a set** and **Closed eyes, not in a set**. Select **Mark reviewed** for each group.

The grid has three sections. Select a heading to fold or open its section. The other sections do not change, so you can keep two or three open. To open one section and fold the others, hold **Alt** (**⌥** on a Mac) and select the heading. The headings stay in view while you scroll.

- **To review:** sets you have not confirmed, and rejected photos that are not in a set.
- **Reviewed:** sets and groups you have confirmed. To send a set back, select the green dot on its card.
- **No look-alikes:** sharp photos with nothing similar to compare. Auto Cull keeps them all.

**Reviewed** and **No look-alikes** start folded. When you choose **Keep**, **Reject** or another filter in the review bar, all sections open. After you apply the cull, the sets are in one list.

#### Keep look-alike sets visible after Apply

Mark each set of look-alikes, so you can still find the sets after the cull.

1. Select **Apply** in the review bar.
2. Under **Look-alike sets**, select one or both choices:
   - **Tag each set** adds a keyword to every photo in a set, such as
     `Look-alikes > Set 1`. Kept and rejected photos both get the keyword.
   - **Color-label each set** gives every photo in a set the same color label.
     The colors repeat after the last one. A color you chose for **Highlights**
     is not used for sets.
3. Select **Apply**. Immage remembers your choices for the next cull.

To find a set later, open its folder and filter by its keyword in **Find**. Each
cull numbers its sets from 1, so other folders can have the same set keywords.
If you cull a set again with **Tag each set**, its new keyword replaces the old
set keyword.

**Undo** takes back the keywords and color labels that **Apply** added, and
returns any set keyword it replaced. Your other keywords do not change.

#### Move a photo to a set in another section

Add a photo that Auto Cull missed to the set it belongs to.

1. In the review, arrange the photos **By set**. Open the section that holds the photo, such as **No look-alikes**.
2. Drag the photo onto the heading of the folded section, such as **To review**. Hold the photo there until the section opens.
3. Drag the photo onto a set card. The set that takes the drop is outlined.
4. Release the photo. The photo joins the set. The section folds again, and the grid goes back to where you started.

To scroll while you drag, hold the photo near the top or bottom of the grid. To cancel, press Esc. To take back the move, select **Undo** in the message.

You can also select the photo and press **V**, then choose a set from the list.

#### Merge look-alike sets

Combine sets that show the same scene. Merging does not change your photo files.

1. In the review, arrange the photos **By set**.
2. Drag a set card onto another set card. The set that takes the drop is outlined.
3. In the **Merge** window, check which photo is the best. The sharper of the two bests is already selected.
4. Select **Merge**. The new set keeps the place of the earlier set and goes back to not reviewed. Other photos keep their keep or reject decision.

To merge without the window next time, select **Don’t show this confirmation again** first. The sharper best then becomes the best. To see the window again, turn on **Confirm merging dragged sets** in **Preferences › General › Auto Cull**.

To take back the merge, select **Undo** in the message or press ⌘Z (Ctrl+Z). Undo works backward, so it takes back later changes first.

#### Change a whole set

Right-click a set card, or select **…** on the open set. You can:

- Compare the set, mark it reviewed, or send it back to review.
- Keep or reject every frame, keep only the best, or set how many frames to keep.
- Select every frame.
- Merge the set with the previous set, the next set, or another set.
- Dissolve the set. Its photos are then in no set, and keep their keep or reject decision. You can also drag the set onto **No look-alikes**.
- Undo your changes to the set's photos. This does not separate merged sets.

To change several sets together, ⌘-click (Ctrl-click) each set card, then right-click one of them or drag one of them. A merge of three or more sets always asks first. Press Esc to clear the selection.

<a id="keyword-keepers"></a>
#### Keyword keepers

Add keywords to the photos you keep, one set at a time.

1. Open **More** in the review bar and select **Keyword keepers**. When you have
   reviewed every set, you can also select the tag button in the bar.
2. To give every kept photo the same keyword, type it under **Keywords for every
   keeper**.
3. Check each row. A word with a check mark is added. Select a word to turn it on
   or off.
4. To add your own words to one row, type them in the field of that row.
5. Select **Apply**. To take back the keywords that **Apply** added, select
   **Undo** in the message that appears. After the message closes, open **More**
   and select **Undo keywords**. It stays there until you close the review or
   apply keywords again.

Each set has its own row, with the photos you keep and the highlights. Rejected
photos are never included. Kept photos with no look-alikes are in rows by capture
time. A new row starts after a pause of more than an hour.

- A word is checked at first when it fits at least half of the analyzed photos in
  the row. In a row with one photo, the picture has to suggest it clearly.
- In a set, a checked word goes to all the photos of the row. In a row by capture
  time, it goes only to the photos it fits. A count such as **3/6** shows how many.
  Your typed words go to every photo of the row.
- Keywords a photo already has are not added again.
- Words appear while Immage checks the photos. **Apply** adds only the words you
  can see checked.
- **Cancel** while keywords are written stops before the next photos. The message
  says how many were written.
- Suggestions work as in [Keywording](#keyword-suggestions).
