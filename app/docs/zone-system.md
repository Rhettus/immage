# Zone System

The Zone System panel shows a black and white photo's tones as eleven zones, from pure black to pure white. Track, move, and fine-tune any tonal band.

![A black and white photo with the Zone System panel: the zones histogram from 0 to X and the placement curve](images/zone-system.png)
<!-- screenshot: Zone System mode on a black and white photo, zones histogram and Placement curve showing -->

## Place a shadow and highlight

1. Open **Zone System** on a black and white photo and check shadow zones.
2. Pin the shadow zone in the histogram. In **Placement**, move it brighter to reveal texture.
3. Pin an important highlight and place it lower to preserve detail. Use **Local** for specific areas.

## What it is

Devised by Ansel Adams and Fred Archer, the Zone System divides the tonal range into eleven zones in Roman numerals:

| Zone | What it usually holds |
| --- | --- |
| 0 | pure black, no detail |
| I | near black, hint of tone, no texture |
| II | first deep shadows with texture |
| III | dark shadows with full detail and texture |
| IV | open shadow, dark foliage, dark stone |
| V | middle gray (18% gray card, clear north sky, weathered wood) |
| VI | average light skin, shadows on snow, light stone |
| VII | very light skin, light gray objects, bright textures |
| VIII | brightest whites with texture |
| IX | near white, hint of tone, no texture |
| X | pure white, specular highlights, light sources |

Each zone is one stop brighter than the one below. Zone V is middle gray. Immage measures zones in scene-referred light before tone mapping, so scene light, histogram counts, overlay pixels, and adjustments match.

## The objective

Previsualize your finished print, then work backward. 

1. **Decide** where tones should sit (e.g., lit face in zone VI, textured shadows in III, highlights in VII–VIII).
2. **Read** tones by pointing to light up matching areas on the photo.
3. **Place** tones to shift them and surrounding shades smoothly.
4. **Refine** single bands or specific areas where global moves aren't enough.

- **Texture lives in zones II to VIII.** Zones 0–I and IX–X lose detail unless intended.
- **Keep tones in order.** Brighter scene parts stay brighter; crossing over causes halos and banding.

## Opening the panel

Click the **Zone System** button on the right rail.

Works only on black and white photos. Color photos prompt you to **Convert to Black & White** (same as setting **Treatment** to **Black & White** in the Adjust panel).

## Reading the zones

### The zone histogram

At the top, bars 0 to X show photo distribution. A thin line shows finer detail in tenths of a zone. 

Percentages below show clipping: **◀** for darker than zone 0, **▶** for brighter than zone X. Bars dim briefly while re-measuring after edits.

### Pointing and pinning

- **Point** at a zone to highlight it on the photo.
- **Click** a zone to **pin** it; click again to unpin.
- **Drag** across bars or **shift-click** a second zone to pin a range (e.g., III–V).
- **Point at the photo** to highlight its zone in the histogram; **pointer** below the thumbnail gives exact readings (e.g., **zone VI.3**).

### The inspector

Below the histogram, a grayscale thumbnail shows the selection mask. Next to it:
- selected zone(s), marked **(hover)** while pointing
- **% of the image** coverage
- **mean** average zone (e.g., **V.4**)
- **image: median ... 5-95% ...** tonal range summary

### Show mask overlay

Toggles pinned zone highlighting on the photo (steps aside while dragging sliders; pointed zone always shows). Press **O** to toggle.

## Placement: moving tones to new zones

The **Placement** tab moves pinned zones using a tone curve. Surrounding tones follow smoothly. Each move builds on previous ones.

### The curve

Shows input zones versus output zones. The diagonal represents no change. Readouts above sliders (e.g., **Zone III → IV.2 (comes out at IV.1)**) show requested versus actual landing zones.

### Controls

- **Place at**: target zone for middle of pinned zones (up to two zones either way).
- **Transition**: zones on either side following the move (0.5 to 4, default 1.5). Small values isolate; large values mimic exposure changes.
- **Reset placement**: undo all placement (local adjustments remain).

### Notes you may see

- **zones 0 and I move with zone II**: cannot be placed independently.
- **transition widened to ... zones to keep tones in order**: widened automatically to preserve order.
- **tones cross over near zone ...: widen the transition**: increase transition or reduce move.

Dashed lines on the histogram show pre-placement tones.

## Local: adjusting a band of tones

Adjusts pinned zones via a mask. First slider move creates a mask named after the zones (e.g., **Zone VI**, **Zones III-V**) in the Masks panel.

### Saved adjustments

Chips at the top of the tab let you re-pin or delete (**×**) zone masks.

### Color mask: narrowing to part of the photo

Restricts adjustments using AI parts:
- **All**: whole photo (default)
- **Sky**, **Rocks**, **Vegetation**, **Subject**: AI-detected parts.
- **+ Object**: outline any object on the photo (**Esc** cancels). Creates buttons like **Object A**, **Object B**.
- **everything but it**: selects the rest of the photo.

Status shows **nothing found** if unavailable. Mask names combine zones and parts (e.g., **Zone V · Sky**). Overlaps must match pinned zones.

### Controls

- **Exposure**: brighten or darken selected tones (±2 EV).
- **Contrast**: -100 to +100 around the middle of pinned zones.
- **Mask strength**: adjustment amount (0–100%).
- **Transition**: edge softness into neighboring zones (0.1–2 EV, default 1).
- **Edge aware**: edge-following strength (0–100) to prevent halos.

### When tones turn around

Warnings appear if exposure pushes tones past outside pixels. Fix by widening **Transition**, lowering **Mask strength**, or using **Placement**.

### Placement or Local?

- **Placement**: overall tonality, smooth global range changes.
- **Local**: targeted work, texture within one band, or narrow adjustments.

## More controls

Click the sliders icon in the title row:
- **Overlay color**: blue, red, green, yellow, or magenta.
- **Overlay opacity**: 10–100%.
- **Reset zones**: removes placement and zone adjustments.

## Keyboard

| Key | Action |
| --- | --- |
| O | show/hide pinned zones overlay |
| ← → | move pinned zones down/up one zone |
| ⇧← ⇧→ | shrink/grow pinned zone run |
| Esc | unpin |

Arrow keys pin zone V if nothing is pinned.

## A worked example

1. Open **Zone System** and **Convert to Black & White**.
2. Point at zones to check foreground rocks (zone II) and clouds (zone IX).
3. Pin zone II and set **Placement** **Place at** to III to recover rock texture.
4. Pin zone IX and place at VIII to restore cloud tone.
5. On **Local**, pin VII–VIII, select **Sky**, and increase **Contrast** for cloud structure, adding **Edge aware** if needed.
6. Check **◀ ▶** clipping percentages.
