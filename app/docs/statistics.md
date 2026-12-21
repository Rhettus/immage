# Statistics

See your cameras, lenses, exposure settings, shooting times, locations, and
keeper rates in place of the photo grid.

<a href="images/statistics.webp"><img src="images/statistics.webp" width="960" alt="Statistics view showing cameras, lenses, exposure, time, and top-image charts"></a>

## Open Statistics

- Click the chart button in the right-hand **Library** panel for your whole library.
- Right-click a folder and choose **Statistics for this folder**.
- Use **View › Statistics**.

Click any folder in **Folders** to filter to it—offline folders in the
[Library Index](library-index.md) work too. Click **×** beside **Showing** to
return to the whole library. Press **Done** or **Esc** to close.

Everything is read locally without opening originals (from the Accelerator
index, the Library Index, or the local search index; each photo is counted once).

## Reading the page

- **Overview:** totals, top images, gear, favorite focal length, median setup,
  and peak hour. Click a card to jump or filter.
- **Cameras:** photos per year (**That year** / **Cumulative**), maker donut,
  bodies ranked by keeper rate, and each body's best frame.
- **Lenses:** ranked by usage, keeper rate, or top images, with a field-of-view
  fan. Hatched bars mean fewer than 100 photos.
- **Exposure:** aperture rings, shutter-speed bars, and ISO ladder. Click any
  item to filter.
- **Time:** 24-hour clock (amber 05–08 / 16–20, violet 21–04), monthly totals,
  weekday/hour grid, and weekly calendar. Click any item to filter.
- **Places:** GPS map (bubbles sized by all photos or top images, or
  **Heat map**). Click a bubble to filter. Works offline on a labeled grid.
  Keyboard: `Tab` enters the bubbles, arrow keys move, `Enter` selects.

- **Top images:** photos rated at or above the Top images threshold (excluding
  rejects), sorted by rating then newest. Click a card to open it in the editor.
  Scroll or click **Load more** to load 24 at a time, or click **Open N in grid**
  (up to 20,000). Use the **Label** strip to filter by color label,
  **Only top images** to restrict all charts, and **What is the best of each?**
  for the top frame per lens, camera, or place.

Keyboard: `Tab` enters a chart, arrow keys move between marks, `Enter` or
`Space` filters.

## Library Index

The **Library Index** tab summarizes what is stored in your
[Library Index](library-index.md) without scanning folders or checking drives.
Filters do not apply here.

- **Hero & cards:** total **Photos**, **Sources**, **Last scan**, **Library Index size**,
  **Added** (last 30 days), and **Health**. Click a card to jump to its section.
- **Capture dates:** photo counts by **Years** or **Months** (last 24 months),
  plus undated/invalid counts and recent additions.
- **Analysis coverage:** Metadata and Search progress split into **Done**,
  **Pending**, **Not scanned**, and **Failed**, with **Pause** / **Resume** while
  indexing runs.
- **Sources:** photo counts, online/offline status, size, RAW/JPEG shares, last
  scan, and metadata coverage for each source.
- **File types:** ring chart and counts for RAW, JPEG, other, and top extensions.
- **Health:** what needs a look, each as an amber line: sources with an error or that need
  attention, offline sources, photos an analysis could not process, and photos missing
  from their folders. It only lists; nothing
  here starts work.

The page refreshes by itself: when a scan or metadata job reports
progress, at most every two seconds, and every two seconds while a job runs. **Refresh**
reads it again. With no folder in the Library Index it asks you to add one.

## Filtering by clicking

Every bar, slice, row, chip and wedge is a filter. Click one to set it, click
it again to clear it, click another in the same chart to replace it, and
Shift- or Cmd/Ctrl-click to add to it. The whole page re-aggregates, except
that each chart ignores its own filter so you can still see the alternatives.
Photo cards never filter: they open the photo. (On Top bodies the card filters
and a small button on the picture opens the frame.)

Active filters are chips in the bar under the tabs; the x removes one, **Clear
all** removes all, and Esc removes the last one added (a second Esc closes the
view). The bar always shows how many photos match and how many of them are top
images. **Open N in grid** shows the matching photos in the grid, best rated
first, as search results are, and opens them like any other photo (edits go to
the photo's own sidecar). A bar above the grid shows **Back to Statistics**,
the match count, and a close button to leave the results and return to the
folder you were viewing. Pressing **Done** or Esc in Statistics also closes
open Statistics results and returns to your folder. It shows at most 20,000
photos; with more matches, narrow the filter. The Grid button on a maker row
opens just that maker's photos.

## Folder, dates, top images and labels

- **Showing**: the folder picked in the Folders list, or the whole library.
- **All dates**: a date range for that folder or library, with presets for this
  year, last year and the last 12 months.
- **Top images**: the stepper sets the rating that counts as "top" (1 to 5
  stars, default 4). It defines the amber parts of the bars, the top counts, the
  keeper rate and the Top images section everywhere, and is remembered. It does
  not filter by itself.
- **Label**: the five colour dots filter by colour label; select several to
  match any of them.

## Coverage

The line under the headline says what the numbers are based on: how many photos
are analysed, how many are still being indexed (including Library Index photos
whose metadata is not read yet), and **Add folders...** (the same as the
Library panel's). While indexing runs the counts update every two
seconds, and the charts refresh once when it finishes; **Pause** and **Resume**
control the indexing. A section's pill (for example "44,602 / 46,880 photos with
camera data") shows how many photos had the data that chart needs. With no
folders added, the page explains what is needed instead of showing empty charts.
**Refresh** reads the numbers again; they also update about a second after a rating
changes.

Keyboard: every control is focusable; arrow keys move between the marks of a
chart and Enter or Space press one.
