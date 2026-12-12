# Crop

Crop, straighten, rotate and flip the photo.

**If you've used another editor:** it works like the usual crop tool, with
the usual keys: R opens it, X swaps landscape and portrait, and holding ⇧ draws a
straighten line.

Open it with **Crop** on the rail, or R. While cropping, the whole photo
shows, with the crop on top.

![The crop tool with its rule-of-thirds guides, and the Crop panel with Aspect, Rotate and Rotate & Flip](images/crop.png)
<!-- screenshot: Crop tool on a landscape photo, guides showing, the Crop panel with Done -->

## Cropping

### Frame the photo

1. Drag a corner or edge to resize the crop. Drag inside the frame to move it.
2. Choose an **Aspect** if you need a fixed print or screen ratio. Choose
   **Free** to frame without a fixed ratio.
3. Check the framing, then select **Done**.

Zoom in with the scroll wheel, pinch, `+`/`-`, Navigator or zoom bar. Hold
Space and drag (or use the middle mouse button) to pan while you place the
frame.

### Straighten a horizon

Level a tilted horizon by drawing a line along it.

1. Select the ruler button in the **Crop** panel.
2. Drag along the horizon and release. Rotate follows the line.
3. Check the crop edges and select **Done**.

If Auto follows a ridge instead of the horizon, draw the line by hand. You can
also hold ⇧ and drag without selecting the ruler, or adjust **Rotate** directly.

**Aspect**: **Free**, **Original**, **1 × 1**, **4 × 5 / 8 × 10**,
**5 × 7**, **2 × 3 / 4 × 6**, **3 × 4**, **16 × 9**, **16 × 10**, **1 × 2**
and **1 × 3**. Below them are your recent custom aspects, and the photo's
own if it is unusual. **Enter Custom…** takes any width and height,
decimals included, such as 1 × 2.35.

**Orientation**: the landscape / portrait button, or X, turns the aspect.
Dragging a corner across the diagonal turns it too. Opening Crop preserves the
photo's current orientation; dragging an edge keeps the selected orientation
and aspect ratio.

## Straightening

- **Auto**, beside Rotate, levels the photo from straight lines. It sets Rotate
  only, uses Transform's Upright **Level** fit, and is unavailable while
  Upright is on. It may miss on landscapes where slopes and ridges outnumber
  the horizon.
- Or adjust the **Rotate** slider in Transform.

## Rotating and flipping

| Button | Key |
| --- | --- |
| Rotate left | ⌘[ |
| Rotate right | ⌘] |
| Flip horizontal | |
| Flip vertical | |

The crop turns with the photo.

## Leaving the crop tool

- **Done**, R or Enter applies the crop.
- **Cancel** or Esc leaves without applying it.
- **Reset** takes the crop and angle back to the whole photo.

Opening another photo while cropping keeps the crop, as Done does.

⌘Z and ⇧⌘Z work inside the crop tool. They undo and redo the angle, the
turns and flips, and edits made before the tool was opened; the crop
rectangle turns back with an undone turn. Changes to the rectangle become
a single step when you press Done. Undoing a settings paste onto several photos waits until you
leave the crop tool.

A photo that has never been cropped starts with the **Original** aspect.
