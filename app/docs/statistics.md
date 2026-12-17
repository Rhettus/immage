# Statistics

Statistics turns the metadata of your library into a picture of how you shoot:
which cameras and lenses you use, which focal lengths you keep, and how many
of your frames you rate as keepers. It takes the place of the photo grid, beside
the Folders list. Open it from:

- the chart button between the grid layout toggle and the pin in the right-hand
  **Library** panel, for your whole library;
- **Statistics for this folder** in a folder's right-click menu;
- **View › Statistics**, for what you last looked at.

While it is open, click a folder in **Folders** to see only that folder and the
ones inside it. A folder whose drive is away works too, if it is in the Library
Index. The x beside **Showing** goes back to the whole library.

**Done** or Esc closes it and shows what was there
before; **Library view** and G show the grid. The panels and menu commands that
act on photos wait until then, as the grid is not in view.

Your library here is the folders in the Folders list and the folders in the
[Library Index](library-index.md). Each photo is read from one place only, so none is
counted twice:

- in the Immage Accelerator's folder: the Accelerator's local copy of its
  index. Until that copy has finished syncing, the folder's photos are left
  out rather than counted in part;
- in a folder of the Library Index: what the index already read;
- anywhere else: Immage's local search index.

All three live on your computer: counts and charts never open a photo,
list a folder or check a drive. A photo card only asks the Accelerator or
reads the photo if its thumbnail is not in the cache yet.

## Reading the page

- **Overview**: a headline, a coverage line and six cards: photos, top images,
  gear, favourite focal length, median setup and peak hour. Click a card to
  clear the filters (Photos), jump to Top images, jump to
  Cameras (Gear), filter to your favourite focal range, or filter to your peak
  hour and month.
- **Cameras**: the year chips show how many photos you shot in each year
  (**That year**) or up to it (**Cumulative**); the maker donut and its legend
  show each maker's share. Next to it, bodies are ranked by the share of
  their frames that reached your top-images rating, and below is the best
  frame of each body.
- **Lenses**: a ranking by most used, keeper rate or top images, either per
  exact lens model or grouped by focal range, and a field-of-view fan: each
  wedge is a focal range at its real angle of view on a 35 mm frame, and the
  busier the range, the longer its wedge. Hatched bars come from fewer than 100
  photos and are a hint rather than a measure.

- **Exposure**: five aperture rings (wide open to stopped down), where the
  hole in each ring shrinks as the f-number grows and the outer arc is the
  group's share of photos; six shutter regimes from Freeze to Long as bars with
  their counts; and a seven-step ISO ladder, 100 to 6400+. Each ring, bar and
  step filters the page. The header shows your median aperture, shutter speed
  and ISO, and the insights name your most-used stop, the stop whose frames
  reach your top-images rating most often, and your share of long exposures.
- **Time**: a 24-hour clock with one wedge per hour (hour 0 at the top), its
  length the photo count; hours 05-08 and 16-20 are amber (early and late
  light, by clock hour only, not sun position), 21-04 violet (night), the rest
  cyan, and the legend repeats this with shapes. The centre shows the busiest
  hour, or the one you picked; hover or focus a wedge to see its hour. Beside
  it, a column per month shows the photos of all years, with the share that
  reached your top-images rating on the same scale; click a month to filter.
  Below them, **When in the week do you shoot?** has a square for each hour of
  each weekday, and **Which weeks were you out shooting?** one for each week of
  each year: the stronger the color, the more photos. Click a square to see only
  its photos, and click it again to clear it. A week is seven days counted from
  1 January. In both charts Tab enters and the arrow keys move between squares.
  The idea for these two charts comes from
  [Immich Insights](https://github.com/laurinml/Immich-Insights).
  Times are the camera's local capture time.

- **Places**: a map of where the photos with GPS were taken, with the side
  panel of the selected area. Each small pin is an area; its size follows the
  photo count (the biggest area on screen is the largest pin) and its
  label gives the count (1.2k). Areas that overlap at the current zoom are
  merged into one bubble with a dashed outline; click it to zoom in and split
  it. A lone photo is a small green dot. The mode switch at the top left
  sizes bubbles by all photos, by top images only, or draws a Heat map. Click a
  bubble to select its area: it turns amber, a Place chip joins the filter
  bar (and every chart re-aggregates; the map itself keeps showing the other
  areas), and the panel shows its numbers, radius, usual body, lens and focal
  length, when it was shot, its six best frames (click to open) and **Open N
  in grid**. The x clears the area, and the chips at the bottom jump to the
  biggest areas, named by position (Statistics makes no network calls to name
  places). Zoom with the + and - buttons, or Ctrl/Cmd and the wheel or a
  trackpad pinch (a plain wheel scrolls the page); the button with four corners
  fits all photos. The map always fills its frame edge to edge on a dark base:
  you cannot zoom out past the whole world, so a wider window shows the world
  at a larger scale instead of empty strips. Panning and zooming ask for the cells in view, a moment
  after you stop. Tiles are OpenStreetMap's, through the same cached tile
  download as the location editor, loaded only for the part in view and only
  once the section is near the screen; the attribution stays at the bottom
  right. Without a connection the map keeps what was cached, says so, and
  draws the areas on a labelled grid that works the same. A line under the map
  counts the photos without GPS, which are not on it. If no photo has GPS the
  section is a short note; if the filters match none it says so with a way out.
  With the keyboard, Tab enters the bubbles and the arrow keys move to the
  nearest one; Enter selects.

- **Top images**: the frames rated at or above the Top images threshold
  (never rejected ones) under the current filters, best rating first, then
  newest, each with a rank badge, its stars, its lens, body and date, and its
  label and place. Click a card to open the photo in the editor with the
  loaded top images as its neighbours. The grid loads 24 at a time as you
  scroll (or with **Load more**); if you change a filter meanwhile, the old
  photos stay dimmed until the new first page arrives, and pages still on their
  way from the old filter are discarded. **Open N in grid** opens all the top
  images of the view (up to 20,000). Above the grid, the **Label** strip shows
  how many top images carry each colour label and toggles that label filter
  (Shift- or Cmd/Ctrl-click adds); **Only top images** restricts every chart on
  the page to top images, as the chip does. Above the grid too, **What is the best of each?** shows the best frame
  of each lens, camera or place (the places strip asks for the biggest areas
  only while it is shown): click a frame to open it, or **See all** to filter
  to that lens, camera or place. If nothing qualifies, the section says "No
  photos rated N stars or more in this view" and offers **Lower the threshold
  to N-1** (and **Clear filters**). A photo Immage has not shown before gets
  its picture as its card comes into view. One on a drive that is away, or that
  cannot be read, shows "No preview" in the same frame. The arrow keys
  move across the cards (Home, End, Page Up and Page Down too), Enter opens
  the card, and moving past the last loaded card loads the next page.

With the keyboard, Tab enters a chart and the arrow keys move between its
marks; Enter or Space filters.

## Library Index

The **Library Index** tab, the last one, is about the [Library Index](library-index.md)
itself: how many photos it holds, what is in it and how far each analysis has got. Its
headings are amber. The folder, dates, Top images and Label controls do not apply to it and
are hidden, the filter bar says **Filters do not apply here**, and **Open in grid** is not
offered. Your filters are kept: they are there when you come back.

It reads only what the Library Index, the Immage Accelerator's local
copy and the search index already hold: the Accelerator's folder is counted
from its copy, and its photos count as read once the copy has finished
syncing. It never scans a folder, opens a photo or checks a drive, so it is quick
on a network share and works with a drive unplugged. An offline source shows the
numbers from its last scan, dimmed, with "as of" and the date, and a line under the tabs
says that nothing was checked.

- **Hero and six cards:** "Your Library Index, in numbers" with a sentence (photos across
  sources, last scanned), then **Photos** (a bar per year), **Sources** (a bar per
  source, how many online and offline), **Last scan**, **Library Index size** (bars for RAW,
  JPEG and other), **Added** in the last 30 days (with the last 7) and **Health** (the
  number of issues, and a bar for Metadata and Search coverage). A card jumps to the
  section it comes from.
- **Capture dates:** the oldest and newest photo, a column for every year from the
  oldest to the newest (years with no photos stay as thin stubs so the chart does not
  jump; the busiest is lit), and a **Years** / **Months** switch for the last 24 months.
  Underneath: how many photos have no capture date, how many have a date before 1990 or
  in the future (left out of the chart), and how many were added in the last 7 and 30
  days. While the first index is still reading dates it says "Reading capture dates, N of M".
- **Analysis coverage:** a row each for Metadata and Search, each with a ring showing its
  percentage, and a bar that splits the photos into **Done**, **Pending**, **Not scanned**
  and **Failed**. Each part has its own pattern as well as a colour, and its count is
  written beside the bar, so you never have to tell colours apart. An analysis that is
  switched off says **Off**; one whose count is not available yet shows a dash, never a
  row of zeros. While
  indexing runs, the Search row has **Pause** / **Resume**, as the coverage line on the
  Overview has. That line links here with **Library Index details**.
- **Sources:** bars of the photos in each source (the largest six; the bright part is
  the share whose metadata is read), then a table of every source with its kind (local,
  network, drive or Immage Accelerator), whether it is online, how many photos, size, the RAW and JPEG
  shares, its last scan and how much of it has its metadata read. With
  more than 50 sources the table scrolls inside its card.
- **File types:** a ring of RAW, JPEG and other with their counts and shares, beside the
  most common extensions with their photo counts and sizes.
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
