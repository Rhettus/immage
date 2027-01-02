# The workspace

The **Library** is on the left, the photo and filmstrip are in the center, and
adjustments open on the right above the **tool rail**.

<a href="images/workspace.png"><img src="images/workspace.png" width="960" alt="Library on the left, the photo and filmstrip in the center, and Adjustments next to the tool rail on the right"></a>

## The rail

Select a tool to open its panel. Select it again to close it (or apply a crop).

| Button | What it opens |
| --- | --- |
| **Import** | the importer (⇧⌘I). See [Import](import.md). |
| **Library view** | the grid (G); click again to return to the filmstrip. See [Library](library.md). |
| **People** | faces found in your photos (⇧P). See [People](people.md). |
| **Map** | where your photos were taken, and the trip they make. See [Map](map.md). |
| **Adjustments** | the develop panels. See [Adjustments](adjustments.md). |
| **Crop & Geometry** | the crop tool (R); second click applies. See [Crop & Geometry](crop.md). |
| **Masks** | local adjustments. See [Masks](masks.md). |
| **Heal** | heal and clone (Q). See [Heal and clone](heal.md). |
| **Zone System** | black and white tones as zones. See [Zone System](zone-system.md). |
| **Film Simulation** | the film rendering. See [Film Simulation](film-simulation.md). |
| **Negative** | a film negative turned positive. See [Film negatives](negative.md). |
| **Presets** | presets and film looks. See [Presets and looks](presets-and-looks.md). |
| **Export** | the export dialog (⇧⌘E). See [Export](export.md). |
| **Print** | printing, PDF, and soft proofing (⌘P). See [Print and soft proofing](print.md). |
| **?** | the quick start guide |
| Keyboard | keyboard shortcuts (⌘/) |
| Gear | **Preferences** (⌘,) |

Icons at the top of a panel pin it, switch **Simple** and **Advanced**, expand
or collapse groups, and reset. A green dot on the edit mode button means the
photo uses Advanced adjustments; hover or focus to see which.

### Hide optional rail tools

Remove tools you do not use from the tool rail and bring them back whenever you
need them.

1. Right-click an optional tool icon on the tool rail (**People**, **Map**,
   **Zone System**, **Film Simulation**, **Film Negative**, **Presets**, or
   **Print**).
2. Select **Hide** for that tool. The icon disappears from the tool rail. If
   that tool was open, Immage closes it or switches back to **Adjustments**.
3. To bring a hidden icon back, right-click an empty part of the tool rail and
   select **Show** for that tool, or select **Show all**.

Core tools (**Import**, **Library view**, **Adjustments**, **Crop & Geometry**,
**Masks**, **Heal**, **Export**, **Quick Start Guide**, **Keyboard Shortcuts**,
and **Preferences**) always stay on the tool rail. Hiding an icon does not turn
off its menu command or keyboard shortcut.

## The Library panel

| Card | Use it to |
| --- | --- |
| **Metadata** | Read camera settings and edit titles, captions, ratings, and labels. |
| **Keywording** | Read or change keywords. |
| **Folders** | Open folders and manage the [Library Index](library-index.md). |
| **Collections** | Open saved filters and Immich albums. |
| **History** | Review edit steps. |

Click a card title to collapse or expand it. Use **Mark** in the bottom
toolbar for ratings and color labels, or search and filter via **Find** in the
right sidebar of the grid view. See [Library](library.md).

## Looking at the photo

- **Zoom:** Click to toggle 100% and fit (or press Z). Scroll or pinch to zoom
  from half fit to 400%. The toolbar slider controls editor zoom or grid
  thumbnails.
- **Navigator:** Use buttons (**Fit**, **Fill**, **1:2**, **1:1**, **2:1**) or the
  split button for 75%, 150%, 300%, or 400%.
- **Pan:** Drag the photo (hold Space in an editing tool). Drag the Navigator
  rectangle.
- **Full screen:** Press F (or Escape to leave).
- **Info overlay:** Press I to cycle file name/date, exposure/lens, and none.

Use 100% to judge fine detail.

## Before and after

1. Press and hold the backslash key for the original photo (**Before** badge
   shows).
2. Release to return to edits.

Press Y to cycle side-by-side and split views. Drag the divider. Press and
hold an adjustment panel's eye icon to test its effect.

![Before and after views separated by a vertical divider](images/before-after-split.png)

## Compare

1. Open a photo and press C to compare with the next filmstrip photo (or select
   two in the grid and press C).
2. Use arrow keys to change the right photo, or the swap button to edit it.
3. Press Escape to leave.

### Compare two photos up close

1. Open a photo, press C, and pick the second photo.
2. Zoom with scroll, click, Z, or the zoom bar. Both zoom together.
3. Drag to pan both together.

### Line up a subject that moved

1. Zoom in on both photos.
2. Drag with the middle mouse button (or hold **Shift** + **Space** and drag)
   on the photo to move.

## Histogram and scopes

Drag across the histogram (**Blacks** to **Whites**) to adjust tones. Double-click
a region to reset. Hover over warning triangles for clipping; click to keep
visible, or press J to toggle. Right-click to choose **RGB channels** or
**Luminance only**. Use the scope button for waveform, parade, or vectorscope.

For RAW photos, select the **Raw overexposed indicator** button in the bottom
toolbar (or press Shift+O) to highlight clipped sensor pixels before
demosaicing. Right-click the button to choose **CFA color**, **Solid color**,
or **False color** mode, pick a solid color, or adjust the **Threshold**
slider (double-click to reset to 1.00). While the raw overexposed overlay is
active, the histogram keeps its previous reading.

![Vectorscope with the Complementary color harmony guides](images/scopes-vectorscope.png)

## The color under the pointer

Hover over the photo with **Tone Curve** open to see RGB values. With **HSL /
Color** or **B&W Mix** open, matching sliders light up.

## Arranging the panels

| To | Do this |
| --- | --- |
| Hide/show panels | Press Tab (side panels) or Shift+Tab (add filmstrip). |
| Resize a panel | Drag its inner edge. |
| Show multiple panels | Hold Option (Alt) while opening. |
| Reveal hidden panel | Move pointer to window edge. |
| Canvas background | Choose in **Preferences › General** or press L (Neutral Gray or White). |

## Menus

Find actions and shortcuts in **File**, **Edit**, **Photo**, **View**, and
**Help**.

## Undo and redo

Use **Edit › Undo** / **Edit › Redo** or the buttons below the filmstrip. See
[History and undo](history-and-sync.md).

## Messages in the corners of the photo

Notices report exports, save failures, or local copies. Click text to dismiss.

<span id="checking-interface-regressions"></span>

To report a problem with the interface, see [Troubleshooting](troubleshooting.md).
