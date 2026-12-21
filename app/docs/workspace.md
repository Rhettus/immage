# The workspace

The **Library** is on the left. The photo is in the center, with the
filmstrip below it. Editing panels open on the right. The column of tool
buttons along the right edge is the **tool rail**.

<a href="images/workspace.png"><img src="images/workspace.png" width="960" alt="Library on the left, the photo and filmstrip in the center, and Adjustments next to the tool rail on the right"></a>

## The rail

Select a tool to open its panel. Select it again to close the panel.
Selecting **Crop & Geometry** again applies the crop. The editing tools need an
open photo.

| Button | What it opens |
| --- | --- |
| **Import** | the importer (⇧⌘I). See [Import](import.md). |
| **Library view** | the grid view of the folder (G); click again to return to the filmstrip. In the grid, the right sidebar shows Library with Culling and Find. See [Library](library.md). |
| **Adjustments** | the develop panels. See [Adjustments](adjustments.md). |
| **Crop & Geometry** | the crop tool (R); a second click applies it. See [Crop & Geometry](crop.md). |
| **Masks** | local adjustments. See [Masks](masks.md). |
| **Heal** | heal and clone (Q). See [Heal and clone](heal.md). |
| **Zone System** | black and white tones as zones. See [Zone System](zone-system.md). |
| **Film Simulation** | the photo rendered as a film, printed or scanned. See [Film Simulation](film-simulation.md). |
| **Negative** | a photo of a film negative turned positive. See [Film negatives](negative.md). |
| **Presets** | presets and film looks. See [Presets and looks](presets-and-looks.md). |
| **Export** | the export dialog (⇧⌘E). See [Export](export.md). |
| **Print** | printing, saving a PDF and soft proofing (⌘P). See [Print and soft proofing](print.md). |
| **?** | the quick start guide |
| Keyboard | the keyboard shortcuts sheet (⌘/) |
| Gear | **Preferences** (⌘,) |

The icons at the top of a panel let you pin it, switch between **Simple**
and **Advanced**, expand or collapse groups, and reset the panel. A green dot
on the editing mode button means this photo uses an Advanced adjustment.
Hover over the dot or focus the button to see which adjustments.

## The Library panel

| Card | Use it to |
| --- | --- |
| **Metadata** | Read camera settings and edit titles, captions, ratings, and labels. |
| **Keywording** | Read or change keywords. |
| **Folders** | Open folders you added, and put them in the [Library Index](library-index.md). |
| **Collections** | Open saved filters and Immich albums. |
| **History** | Review edit steps. |

Select a card's title row to expand or collapse it. A card's own buttons,
such as the refresh button in **Folders**, sit in the title row beside the chevron.
Use **Mark** in the bottom
toolbar to add a rating, color label, Pick, or Reject. To search or filter
photos, open the grid with **Library** in the tool rail and use **Find**
on the right. Select the reset icon in **Find** to clear the search and
filters. See [Library](library.md).

## Looking at the photo

- Click the photo to zoom to 100% at that point. Click again to fit it.
  You can also press Z.
- Scroll or pinch over the photo to zoom around that point. The zoom runs
  from half of fit to 400%. It pauses at fit, 50%, and 100%. The toolbar
  slider controls zoom in the editor and thumbnail size in the grid.
- Use the **Navigator** buttons to change zoom (the Navigator shows while you
  edit a photo, not in the Library grid): **Fit**, **Fill**, **1:2**
  (50%), **1:1** (100%) and **2:1** (200%). Use **2:1** to inspect noise
  and fine detail. In a narrow panel or with long translated labels, the zoom
  controls move to another row instead of clipping.
- For other zoom levels, use the split button after **2:1**. Click its arrow
  to pick 75%, 150%, 300% or 400%. The button then shows that level, so the
  next time you can click it to zoom straight there. Immage remembers your
  choice. It starts at 300%.
- To pan, drag the zoomed photo. Hold Space while dragging in an editing
  tool to avoid moving a mask or spot. You can also drag the rectangle in
  the **Navigator**. Below fit, the photo stays centered.
- For a full screen preview, press F. Press F again or Escape to return.
- Press I to cycle through the file name and date, exposure and lens,
  and no information.

Use 100% to judge fine detail. A fitted preview can look softer than a
full-resolution view.

## Before and after

1. Press and hold the backslash key to see the photo before your edits. A **Before**
   badge appears. The crop and orientation stay in place.
2. Release the backslash key to return to the edit.

Press Y to cycle through side-by-side and split views. Drag the divider
in a split view. To check one panel's effect, press and hold the eye icon
in its title row.

![Before and after views separated by a vertical divider](images/before-after-split.png)

## Compare

1. Open a photo and press C. The open photo is on the left. The selected
   photo, or the next photo in the filmstrip, is on the right.
2. Press an arrow key or select a photo in the filmstrip to change the
   photo on the right. Use the swap button to edit that photo instead.
3. Press Escape to leave Compare.

To start from the Library grid, select two photos and press C, or click
the Compare button in the toolbar. The first photo opens on the left, and
the second photo is on the right. Select one photo instead to compare it
with the next photo.

### Compare two photos up close

Zoom both photos together to check the same detail in each.

1. Open a photo, press C, and choose the photo on the right.
2. Zoom with the scroll wheel, a click, Z, or the zoom bar. Both photos
   zoom together, and each stays in its own half of the screen.
3. Drag a zoomed photo to pan. Both photos move together.

Fit shows each photo in its own half. If the photos have the same pixel size,
100% shows both at 100%. If they have different pixel sizes, both photos zoom
together by the same factor from Fit so they stay the same size on screen. The
right photo sharpens to full resolution shortly after you zoom in.

### Line up a subject that moved

Move only one photo so its subject sits in the same place as in the other
photo. Use this when the camera moved a little between the two shots.

1. Zoom in on both photos, as in the task above.
2. Drag with the middle mouse button on the photo you want to move. Without
   a middle button, hold **Shift** and **Space**, then drag with the left
   button.
3. Check that the subject is in the same place in both halves.

After you line up, zooming and panning keep the two photos lined up on that
subject. The alignment resets when either photo changes. It is kept when you
return to Fit and zoom in again.

## Histogram and scopes

Drag across the histogram to adjust the tones under the pointer. The
regions run from **Blacks** on the left to **Whites** on the right.
Double-click a region to reset its slider.

To see where shadows or highlights clip, hover over the matching warning
triangle. Click the triangle to keep the warning visible. Press J to
toggle both warnings. Right-click a triangle to choose how Immage checks
for clipping.

| Mode | What it flags |
| --- | --- |
| **RGB channels** (default) | At least one color channel reaches black or white. |
| **Luminance only** | The brightness reaches black or white in the preview. |

Use the scope button to switch to **Waveform**, **RGB Parade**,
**Vectorscope**, or **Waveform + Vectorscope**. In the vectorscope,
drag to rotate the color harmony guides.

![Vectorscope with the Complementary color harmony guides](images/scopes-vectorscope.png)

## The color under the pointer

Hover over the photo with **Tone Curve** open to see the red, green, and
blue values and the point on the curve. With **HSL / Color** or **B&W
Mix** open, the sliders for the color under the pointer light up.

## Arranging the panels

| To | Do this |
| --- | --- |
| Hide or show panels | Press Tab for the side panels or Shift+Tab to include the filmstrip. You can also use the three panel buttons in the bottom toolbar. |
| Resize a panel | Drag its inner edge. |
| Show more than one panel or card | With **Focus mode** on, hold Option (Alt on Windows or Linux) while opening another one. |
| Reveal a panel that hides automatically | Move the pointer to its window edge. Move the pointer below the toolbar to reveal the filmstrip. Select the pin to keep the panel visible. |
| Change the background behind the photo | Choose **Canvas** in **Preferences › General**, or press L. Use **Neutral Gray** to judge tones or **White** to preview against a print-like background. |

## Menus

On macOS, the menus are at the top of the screen. On Windows and Linux,
they are at the top of the Immage window. **File**, **Edit**, **Photo**,
**View**, and **Help** list actions and their shortcuts. A dimmed item is
unavailable in the current view.

Choose **Help › User Guide** to open this guide. To report a problem, see
[Create a support bundle](troubleshooting.md#support-bundle).

## Undo and redo

Use **Edit › Undo** or **Edit › Redo**. You can also use the buttons below
the filmstrip. See [History and undo](history-and-sync.md).

## Messages in the corners of the photo

Notices tell you when an export finishes, a save fails, or a folder uses
a local copy of its catalog. Rest the pointer over a notice to keep it
visible. Click its text to dismiss it. Progress notices stay until the
work finishes.

<span id="checking-interface-regressions"></span>

To report a problem with the interface, see [Troubleshooting](troubleshooting.md).
