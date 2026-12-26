# Crop & Geometry

Crop, straighten, rotate and flip the photo.

**If you've used another editor:** it works like the usual crop tool, with
the usual keys: R opens it, X swaps landscape and portrait, and holding ⇧ draws a
straighten line.

Select **Crop & Geometry** on the rail or press R, either in the editor or with a
photo selected in Library view. While cropping, the whole photo shows with the
crop frame on top.

![The crop tool with its rule-of-thirds guides, and the Crop panel with crop and transform controls](images/crop.png)
<!-- screenshot: Crop tool on a landscape photo, guides showing, the Crop panel with Done -->

## Cropping

### Frame the photo

1. Drag a corner or edge to resize the crop. Drag inside the frame to move it.
2. Choose an **Aspect** if you need a fixed print or screen ratio. Choose
   **Free** to frame without a fixed ratio.
3. Choose a **Grid** to help place the frame, or press O for the next one.
   For the golden spiral and the triangles, press ⇧O to turn the guide.
   Immage remembers your choice. See [Guides](#guides).
4. Check the **Cropped** dimensions in the panel, then select **Done**.

Zoom in with the scroll wheel, pinch, `+`/`-`, Navigator or zoom bar. Hold
Space and drag (or use the middle mouse button) to pan while you place the
frame.

### Guides

| **Grid** | What it shows |
| --- | --- |
| **Thirds** | Rule-of-thirds lines. This is the default. |
| **Fine** | A 6×6 grid for precise placement |
| **Golden ratio** | Lines that divide each side by the golden ratio |
| **Golden spiral** | A spiral that you can turn four ways |
| **Diagonals** | A 45° line from each corner |
| **Triangles** | One diagonal, with a line at right angles to it from each of the other corners. You can turn it two ways. |

### Rotate by dragging

Turn the photo directly, without the **Rotate** slider.

1. Open **Crop & Geometry**.
2. Point outside the crop frame, on the dimmed area or beside the photo. The
   pointer changes to a curved arrow.
3. Drag around the frame. The photo turns in the same direction, and the angle
   shows beside the pointer. Press and hold ⇧ during the drag for fine steps.
4. Release. Press Esc before you release to put the angle back.

One Undo takes back the whole drag. If you hold ⇧ before you start to drag,
you draw a straighten line instead.

### Straighten a horizon

Level a tilted horizon by drawing a line along it.

1. Select the ruler button in the **Crop** panel.
2. Drag along the horizon and release. The signed angle beside the line shows
   the rotation that will be applied.
3. Check the crop edges and select **Done**.

If Auto follows a ridge instead of the horizon, draw the line by hand. You can
also hold ⇧ and drag, or drag with the right mouse button, without selecting
the ruler. Or adjust **Rotate** directly.

The **Crop & Geometry** panel shows both the **Cropped** pixel dimensions
(updated as you adjust the rectangle) and the **Original** uncropped
dimensions. It also holds Transform: **Perspective correction** (the
**Upright** buttons), the **Vertical**, **Horizontal**, **Shear** and
**Aspect** corrections, and **Constrain crop** are below Rotate and Flip. Leave
**Constrain crop** on to automatically trim empty edges after rotation or
perspective correction, or turn it off to display the complete transformed
result so you can frame the crop yourself. Use Lens Corrections in Adjustments
for lens profiles and chromatic aberration.

**Aspect**: **Free**, **Original**, **1 × 1**, **4 × 5 / 8 × 10**,
**5 × 7**, **2 × 3 / 4 × 6**, **3 × 4**, **16 × 9**, **16 × 10**, **1 × 2**
and **1 × 3**. Below them are your recent custom aspects, and the photo's
own if it is unusual. **Enter Custom…** takes any width and height,
decimals included, such as 1 × 2.35.

**Orientation**: the landscape / portrait button, or X, turns the aspect.
Dragging a corner across the diagonal turns it too. Opening **Crop &
Geometry** preserves the photo's current orientation; dragging an edge keeps
the selected orientation and aspect ratio.

### Keep the camera's aspect ratio

A RAW shot as RAW+JPEG at an in-camera aspect ratio, such as XPAN, 16:9 or
1:1, opens with the crop of its JPEG. The camera records the whole sensor in
the RAW and crops only the JPEG; Immage gives the RAW the same frame.

1. Open the RAW for the first time. The crop matches its JPEG, and History
   shows **camera JPEG crop**.
2. To change the frame, open **Crop & Geometry**. The crop starts at the
   JPEG's aspect, so you can move it or choose another **Aspect**.
3. To use the whole sensor, select **Reset** in the **Crop & Geometry**
   panel.

This needs the JPEG in the same folder with the same name, such as
`P1010001.ORF` and `P1010001.JPG`. Photos you have already edited keep their
crop. To turn it off, see [New Photos](preferences.md#new-photos).

## Straightening

- Click the straighten button (the ruler), then drag along something that
  should be level or upright.
- Or hold ⇧ and drag anywhere on the photo, or drag with the right mouse
  button. While you draw, a signed angle beside the line shows the rotation
  that will be applied when you release.
- Or click **Auto**, beside the Rotate slider, to level the photo from its own
  straight lines. It sets Rotate only, using the **Level** fit of
  **Perspective correction**, and is unavailable while an Upright mode is on,
  since Upright already sets the angle. A photo without enough straight lines
  shows a note instead. Auto weighs every straight line it finds, so on a
  landscape where slopes and ridges outnumber the horizon it can miss; draw a
  straighten line along the horizon instead.
- Or use the **Rotate** slider. While straightening or dragging the Rotate or
  perspective sliders, the crop guide hides so you can align against the grid
  clearly. The **Perspective correction** and manual perspective controls
  are available here too; see [Transform](adjustments.md#transform) for what
  each Upright mode and manual correction does.

## Rotating and flipping

| Button | Key |
| --- | --- |
| Rotate left | ⌘[ |
| Rotate right | ⌘] |
| Flip horizontal | |
| Flip vertical | |

The crop turns with the photo.

In Library Grid view, ⌘[ and ⌘] rotate the selected photos. A photo you opened
before, and did not select, stays as it is.

## Leaving the crop tool

- **Done**, R or Enter applies the crop frame. Rotation and Transform
  adjustments take effect as you make them.
- **Cancel**, Esc, **Library view**, or G discards unapplied crop-frame changes
  and leaves rotation and Transform adjustments in place. Choosing **Library
  view** or pressing G opens Library view.
- **Reset** immediately restores the camera orientation, **Original** aspect
  and whole frame, and clears the rotation, perspective corrections, Upright
  mode and guides. Undo restores the previous saved settings.

Opening another photo or browsing a folder in the Grid keeps the crop, as
**Done** does.

⌘Z and ⇧⌘Z work inside the crop tool. They undo and redo the angle, the
turns and flips, and edits made before the tool was opened; the crop
rectangle turns back with an undone turn. Changes to the rectangle become
a single step when you press Done. Undoing a settings paste onto several photos waits until you
leave the crop tool.

A photo that has never been cropped starts with the **Original** aspect.
