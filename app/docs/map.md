# Map

See where the photos in the open folder were taken, add locations to selected
photos, play the trip they make, and export it as a video.

Your photos need a location. Many phones save one, and so do some cameras. To
add one yourself, see [Set a photo’s location](library.md#location).

## Add locations to selected photos

Stage one or more draft places for the exact photo versions you select, then
apply them when you are ready. No photo’s location changes until you select
**Apply**.

1. Select photos in the grid. Open **Map** (the globe button) in the tool
   rail, and choose the **Geotag** tab. The **Places** tab keeps the map browsing and
   trip tools described below.
2. Stage a place in one of these ways:
   - Enter the latitude and longitude in decimal degrees, then select
     **Set location**. This uses the whole current selection, including selected
     photos hidden by the current filter.
   - Click a saved pin or an empty point on the map. This also uses the whole
     current selection. If a pin cluster contains different coordinates,
     Immage zooms in so you can choose one place.
   - Drag a photo onto the map. Dragging a selected photo uses the whole
     selection; dragging an unselected photo uses that photo alone. Select
     **Large map** to drag from the target strip along the bottom of the map.
     Selected versions hidden by filters or collapsed stacks remain targets,
     although the strip shows only the current view. The strip shows ratings and
     color labels, but you cannot change them there.
3. Check the draft place and its targets. Repeat the assignment with other
   photos or coordinates to build independent draft places. The same
   coordinates reuse a place; different coordinates create a separate one.
   Assigning a photo again moves it to the new place. Later selection or filter
   changes do not retarget the drafts. Collapsing or expanding a stack changes
   the grid view without replacing an exact Geotag selection with the stack's
   cover, so a selected JPEG stays a JPEG target.
4. Leave **Replace existing locations** off to skip photos that already have a
   location. It is off by default. Turn it on only when you want to replace
   those locations; **Apply** and **Retry** each show their own replacement
   count. Photos already at the proposed coordinates are unchanged. When Apply
   and Retry are both available, each button keeps its own replacement count;
   Immage omits a shared hint if the two actions behave differently.
5. Select **Apply**. Immage writes the drafts one photo at a time, in order,
   and gives each photo its own outcome. Select **Stop** to prevent the next
   write; the photo already being written finishes. Photos already written keep
   their new locations if you stop or another photo fails. After an engine
   restart, Immage does not offer a stale row for writing, but that row does not
   prevent later current rows from being processed. The locations are saved in
   XMP sidecars, not in the original photo files.
6. Review the results. For a failed or conflicted photo, select **Review**,
   check the current and proposed locations, and then use **Retry** for the
   eligible photos. A reviewed conflict still follows
   **Replace existing locations**. If Immage cannot tell whether a photo was
   written or the row is conflicted, select **Re-read metadata** when Immage and
   the photo’s drive are available. After an engine restart, use it on each stale
   row if automatic recovery could not finish. Immage re-reads the current
   location for that exact photo version before offering another write. A changed
   value still requires **Review** before another write, even after repeated
   restarts. Automatic recovery skips photos that cannot be written and continues
   after an individual read failure. Remote entries and videos do not offer
   **Re-read metadata** because Immage cannot write their locations. Offline,
   missing, and index-only rows keep it so recovery can resume when available.
7. Select **Done** to dismiss the progress summary without discarding unresolved
   outcomes. Immage opens the relevant list and brings the first unresolved
   **Review**, **Re-read metadata**, or retained **Undo** action into view.
   Immage skips permanently unwritable rows and unavailable controls when
   choosing that focus target.
   Failed and conflicted rows need a fresh review after **Done**. Select
   **Undo location changes** to restore the previous location
   metadata from the latest Apply and any Retry that follows it. This metadata
   Undo stays available after **Done** until another Apply starts. It does not
   undo photo edits, clear other draft outcomes, or delete a sidecar that Apply
   created. If an Undo fails or has an unknown result, its photo’s row offers
   **Review**, **Re-read metadata**, or **Retry undo** as appropriate. The main
   **Undo location changes** button does not retry those retained outcomes
   implicitly. A stale row whose Undo had not started keeps **Re-read metadata**
   so you can make it current explicitly.

Saved-place choices appear 24 at a time. Use the previous and next buttons beside
the page number to reach the rest. Every choice uses its own stored coordinates,
including choices for photos without a capture date. Names are looked up for
those coordinates; duplicate names and coordinate fallbacks use six decimal
places so different places stay distinguishable. Draft, Review and Undo lists
load rows as you scroll, while their counts and actions cover the full selection.
Closing and reopening a list keeps your scroll position, including when a list
first appears after the panel was already open. Reopening the same Review group
keeps its place; choosing a different group starts that group at the top. The
Review header and tall wrapped rows are included when Immage restores your
place, keeps it steady as rows resize, and brings an action into view. The
large-map target strip follows scrolling and keyboard navigation in either
interface direction. If scrolling moves a focused row or cell out of view, focus
moves to the list’s scroll area so keyboard navigation can continue. If no action
is available after **Done**, focus stays in the Geotag panel.

Moving a photo to a new position clears any elevation saved at the old position.
**Undo location changes** restores the complete previous value, including
elevation when it was captured.

Only the exact selected versions are targeted. RAW+JPEG partners and other
versions are not added silently; the panel counts paired files left out and
selected photos outside the current view. Geotag staging keeps those hidden
selections. While the Geotag grid is open, other grid actions use only photos
shown in the current view. This includes ratings, keywords, pasted edits and
rotation, as well as moving, copying, virtual copies, merges and Export. A
filter-hidden open photo is not used as a fallback. Stack partners are included
only where the action normally includes them. **Places** and the photo editor
keep their usual targeting.

While dragging a photo, press **Escape** or release the pointer outside the map
to cancel without changing the drafts. A drop on a zoomed-out **Globe** is
marked **Approximate location**. Zoom in and click or drop again to choose a
more precise point.

The **Geotag** tab is manual. It does not use Immich reference photos or GPX
tracks, and it cannot write to Immich entries. Videos, Immich entries, and
photos known only from the Library Index are shown with a reason and skipped. A
drive that does not answer gets its own per-photo result.

## Find photos by place

See only the photos from one place.

1. Open a folder and select **Map** (the globe button) in the tool rail.
   Choose the **Places** tab. Each circle is a place, and its number is how many
   photos you took there. A place with more photos has a larger circle.
2. Drag the map to turn it. Scroll, or select **+** and **−**, to zoom.
3. Rest the pointer on a circle to see its photos, highest rated first. Select
   one of them to open it.
4. Select a circle on the map, or a place in the list. The photos from that
   place appear along the bottom of the map. Double-click a photo to open it.
5. To work with these photos in the grid, select **Show in grid**.
6. Select **Show all places**, or press **Escape** on the large map, to see all
   your photos again. They also come back when you close the panel or open
   another folder.

The map shows the photos that pass your filters in **Find**. A stack counts as
one photo. Under the list, the panel says how many photos have no location.

To change how photos appear around a circle, choose **Ring** or **Card** under
**Photos on hover**. A small map always uses the card.

## Rename a place

Give a place your own name, such as **Stafford Lake** instead of the nearest town.

1. In **Places**, double-click the place in the list. You can also right-click it
   and select **Rename**.
2. Type the name and press **Enter**. Press **Escape** to keep the old name.

The new name also appears on the map, in **Search places**, in **Geotag**, in
**Play trip** and in videos you export afterwards.

Immage uses your name for all photos taken within about 1 km, in every folder,
including photos you add later. If two of your names are that close, Immage uses
the nearer one. If the photos in a place are far apart, the name belongs to the
middle of them. A different folder or range of dates can then group the photos
differently and show another name.

To use the automatic name again, right-click the place and select
**Remove custom name**. Your names stay in Immage. They are not written to your
photos. A backup of **Preferences & library** includes them.

## Select an area

See the photos from a whole region, such as a coast or a city and its
surroundings.

1. In **Places**, select **Select an area** (the circle button) on the map.
2. Drag from the center of the area outward. A circle appears, with the number
   of photos in it and its radius. When you release, only those photos show.
3. To move the circle, drag its center or its line. To resize it, drag one of
   the four handles on the line.
4. To remove the circle, select **Clear area** or press **Escape**.

The button draws one circle. After that, dragging turns the map again, inside
the circle too. You can also hold **Shift** and drag to draw a circle without
the button.

## Choose the dates

See where you were on a trip, in a month or in a year.

1. In **Places**, select **Captured** above the list of places.
2. Enter the first and last day, or select a recent period, a year or a month.
   The map, the list and the grid show only the photos from those dates.
3. To see all dates again, select the **×** beside **Captured**.

**Captured** is the same filter as in **Find**, so a change in one place shows in
the other. If you selected an area, the circle stays when you change the dates.
**Play trip** and **Export Video…** also use only the photos from those dates.

## Go to a place

Type in **Search places** on the map. Places in your photos appear as you type.
Select one to go there and show its photos.

To find any other place, press **Enter** and select a result. The map goes there
and marks it. This needs a free Geoapify API key in **Preferences › General ›
Map search**, the same key as for [a photo’s location](library.md#location). You
can also search in the **Geotag** tab, then click the map to stage the location.

## Change the size of the map

The map opens large, in place of the grid. Select **Map in the panel** to see
the grid beside a small map, and **Large map** to change back. Immage remembers
the size you chose. In **Geotag**, the large map also shows the target strip
described above.

When you open a photo from the map, the editing tools replace the **Map**
panel. Select **Map** in the tool rail to return to the map.

## Play your trip

In **Places**, select **Play trip** under the map. The map flies from place to
place in the order you took the photos, and shows a photo at each place. Drag
the slider to go to any moment.

The photo at each place is your highest rated one. To show another photo, give
it a higher rating.

Immage uses the capture time of your photos. A photo without a capture time
appears on the map, but it is not part of the trip. Playback needs at least two
places.

## Export the trip as a video

In **Places**, save the trip as an MP4 file for your own videos or for social
media.

1. Choose a style for the map: **Dark**, **Light**, or **Satellite**. Choose
   **Globe** or **Flat**. The video looks the same.
2. Select **Export Video…**.
3. Choose the shape, size, and speed. The length of the video appears beside the
   speed.
4. Clear anything you do not want to see: the route line, the plane, the photos,
   or the place names.
5. Select **Export**, then choose a name and a folder.

You can keep working while Immage makes the video. The progress appears at the
bottom of the window, with **Stop**. If you stop the export, Immage does not
keep a file. Keep Immage open until the video is saved.

| Option | Choices |
| --- | --- |
| **Shape** | **Wide** (16:9), **Square** (1:1), or **Vertical** (9:16) |
| **Size** | **1080p** or **4K**. A 4K video takes longer to make. |
| **Speed** | **Slow**, **Normal**, or **Fast** |

The video has 30 frames per second and no sound. The names of the map’s sources
appear in a corner. Their licenses require this, so please keep them visible if
you publish the video.

## About the map

- **Internet:** Immage downloads the parts of the map you look at. The map
  servers can see which areas those are, and your IP address. They do not
  receive your photos. Immage contacts them only when you open **Map**.
  If you search for a place with **Enter**, Geoapify receives the text you typed.
- **Without a connection:** Areas you have already viewed still appear. The list
  of places always works.
- **Place names in the list:** Immage finds the nearest town on your computer,
  unless you [renamed the place](#rename-a-place).
  At sea or far from a town, you see the country or the coordinates.
- **Places in the list:** Photos taken close together become one place. The
  distance depends on the size of the trip, and a trip has 24 places at most. If
  you return to a place later, it appears again.
- **Satellite:** The pictures are from 2016 and 2017. They show regions well,
  but not single buildings.
