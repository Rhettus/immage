# Release notes

The section for each version is the text of its release on GitHub, and
what Immage's update banner shows under Release Notes.

## 0.54.0

**Some RAW photos will open darker or brighter than before.** Immage now keeps
the exposure compensation you set on the camera.

Before, Immage reversed that setting. If you shot at -1 EV to keep a dark scene
dark, Immage made the photo 1 EV brighter when it opened. Now the photo opens
as you exposed it: a photo shot at -1 EV opens darker than before, and a photo
shot at +1 EV opens brighter. The result is usually closer to the camera's own
JPEG.

What changes, and what does not:

- RAW photos without an edit change the next time you open them, if you used
  exposure compensation on the camera.
- Photos you have already edited do not change.
- Photos shot at 0 EV do not change.

You can choose. If you used Immage before, a message appears on the first photo
this affects. Select **Keep** for the new behavior, or **Undo for new photos**
for the old one. You can change this later with **Undo camera exposure bias** in
**Preferences › New Photos**. The old behavior can suit you if you overexpose on
purpose to record more shadow detail, or underexpose only to protect highlights.

**Back up before you update if you may go back to 0.53.0.** The first time
0.54.0 starts, it updates your **Library Index**. Version 0.53.0 cannot open the
updated index, so the index and its statistics do not work there, and Smart
search has to analyze your photos again. Your photos and their edits are not
affected. To save your settings and presets first, open **Preferences › General ›
Backup** and select **Back Up…**. The backup does not include the Library Index.

Improvements

- **People (Preview):** Find the faces in your photos, see them grouped by
  who they look like, and name them. Open it from the People button on the
  right-hand rail, **View > People** or ⇧P. It is off until you turn it on and
  choose to scan the open folder or your whole library, and the face data
  stays on your computer. Click under a face to name it, right-click for more
  such as merge, hide and change cover, answer "Same person?" cards about
  faces that look alike, and undo any change. With Smart search on,
  faces that are probably not people, such as animals and statues, can move to
  **Hidden**, where **Unhide** brings them back. Each person has a page with
  their photos. Find gains a **People** row to keep or leave out photos of
  chosen people, the **People** card in the left column lists the open photo's
  faces, ⇧F draws named boxes over them that follow the crop and rotation,
  **Preferences › Faces** sets how faces are grouped and scanned, and Backup can
  include **People & face data**, which is never ticked for you. Find's People
  row also lists Immich's people when Immich is searched, and a saved filter
  keeps meaning the same person. Turning People off or deleting its data stops
  any scan, and a restore never turns it on. With **Immage Accelerator**
  running face detection on a NAS, Immage syncs NAS faces and face pictures
  from the server into your local People library without reading NAS originals,
  and **NAS activity** shows separate **Face detection** counts. As a Preview,
  its grouping and screens may still change.
- **AI Denoise and Generative remove in place (optional):** Both can now work
  as edits on the photo, without a new file. A DNG beside the RAW stays the
  default. To use the new way, select **In place** for **AI Denoise and
  Generative remove** in **Preferences › General**. **darktable and other apps
  cannot show these edits**, and darktable drops them when it saves the photo,
  so Immage explains this and asks before the setting is turned on. Each photo
  is denoised once, in the background, with the part in view first. Then
  **Amount** and **Detail** change it at once. The denoise is saved, copied,
  pasted and undone like any other edit, also works on JPEGs, and is always
  included when you export or print. On a Bayer or X-Trans RAW, **Remove** now
  changes the photo at once, and you can undo it, also after reopening the
  photo. The removed areas are kept in a `.dtdata` file beside the photo, and
  are not copied to other photos. AI Denoise in place by @ssarangi.
- **Look pad:** Set a photo's overall look with one dot in **Basic**'s new
  **Look** tab. Drag up for **Bright**, down for **Dark**, right for **Sharp**
  and left for **Soft**. The pad shows your photo in nine parts, each with the
  look of that part of the pad, and the photo follows the dot as you drag.
  **Strength** under the pad makes the whole look gentler or bolder, from
  50% to 200%. The pad's change is added to your own slider values: a
  slider that the pad changes has an orange knob at the value the photo gets,
  and you drag it like any slider. Point at the slider to see your own value
  and the pad's part. Each color theme shows that orange in a shade it can read.
  **Reset** under the pad undoes the look. The **Sliders** tab keeps Basic as
  it was. Thanks to Satyajit Sarangi.
- **Main colors:** Under the Look pad, the photo's main colors appear as small
  squares. Drag up in a square to make that color lighter, or right to make it
  richer. Click **+** and then the photo to add a color. The squares set the
  **HSL / Color** sliders, so you can refine the result there.
- **Editing Preset favorites and reordering:** Star any preset in **Editing
  Presets** to pin it to a **Favorites** section at the top of the list, and
  drag preset rows (or press **Alt+Up** / **Alt+Down**) to reorder them within
  their group. Favorites and custom order are included in Backup and Restore.
- **Timeline in the grid:** Jump to any date in a folder. Select the new
  **Timeline** button beside **Statistics** at the top of the **Library**
  panel, and the dates of your photos appear at the right edge of the grid,
  newest at the top. The grid and the filmstrip then show your newest photos
  first, and go back to oldest first when you turn the timeline off.
  Point at a date to see it and its number of photos, click to go there, or
  drag to move through the years. It follows your filters, and names the day
  when there is room. It is off by default, and not available for searches,
  whose results are in best-match order.
- **Filled sliders:** Turn on **Filled sliders** under **Theme** in
  **Preferences › General** to fill the slider knobs and mark 0 on the track.
  The setting is off by default. Thanks to Satyajit Sarangi.
- **Larger Preferences window:** Preferences is wider and taller, so more
  settings fit without scrolling.
- **Adjustments in the Grid menu:** Right-click a photo in Grid view and open
  **Adjustments** to copy its adjustments, paste them on the photos you
  right-clicked or selected, or reset them. **Reset Photo** is now
  **Adjustments › Reset Adjustments**. Thanks to Satyajit Sarangi.
- **Copy Settings and Advanced mode:** Each group in **Copy Settings** now also
  copies what you changed on its modules in Advanced mode. **Profiled Denoise**
  copies the whole module, for example, without **Advanced modules** checked.
  **Advanced modules** now lists the photo's other changed modules, so you can
  leave one out. Suggested by @fourdogslong (#176).
- **Preferences search:** Type in the search box at the top of **Preferences**
  (or press Cmd+F / Ctrl+F) to find settings across all tabs. Select a result
  to jump straight to its tab and highlight the setting.
- **Import pre-cull lightbox:** Double-click any photo in **Import** (or
  press Enter / E) to preview its full-resolution embedded JPEG before copying
  from your card. Pick (**P**), reject (**X**), or rate (**1**–**5** stars)
  in the lightbox or on highlighted grid tiles, zoom to 100% with **Z** or a
  click, and enable **Only import picked or rated** under **Pre-cull** to copy
  only the keepers. Your card stays read-only, and picks and star ratings are
  saved to each imported photo's XMP sidecar. The zoom and position stay the
  same from one photo to the next, so you can compare sharpness.
- **Import screen redesign:** **Import** now looks like the rest of Immage and
  follows your theme. Explanations moved behind a **?** next to each option.
- **Import screen in your language:** All of **Import**, including its error
  messages, dates and sizes, now appears in German, Spanish, French, Italian,
  Japanese or Portuguese when you use Immage in that language.
- **Keyword suggestions:** The **Keywording** card now suggests keywords under
  **Suggested**, from the picture itself and from photos taken nearby. Click
  one to add it, or dismiss it with **×**. Nothing is added by itself. Words
  from the picture need Smart search, or an Auto Cull with **Very accurate**
  grouping. They can be wrong. Choose their language in **Preferences › New
  Photos**.
- **Keyword keepers:** After an Auto Cull, give the photos you keep their
  keywords set by set. Tick the suggested words, type your own, and select
  **Apply**. **Undo** takes back what was added, and stays in **More** until
  you close the review.
- **Cleaner generative removal:** Large objects leave less trace. The filled
  area now has the fine detail and grain of the photo around it, so grass,
  stone and ground no longer turn soft at 100% zoom. Its brightness and color
  match at the edges, skies and walls stay smooth, and it has fewer stray
  color spots. If you change the denoise amount of an enhanced DNG you already
  have, its removals are filled again in the new way.
- **Fujifilm X-Trans RAWs:** Generative removal now works on them. AI Denoise
  and generative removal save to one enhanced DNG, as they do for Bayer RAWs.
  Open the DNG to change the denoise amount or undo a removal.
- **Curved gradients:** Bend a **Linear Gradient** mask to follow a hill or a
  curved horizon. Drag the new handle on its middle line, or use the
  **Curvature** slider in the mask's settings.
- **Rotate by dragging:** In **Crop & Geometry**, drag outside the frame to
  turn the photo. The angle shows as you drag. Hold ⇧ during the drag for fine
  steps, or press Esc to put the angle back.
- **More films for Film Simulation:** Add films such as CineStill 800T, Ilford
  HP5 and Fujifilm Velvia 50. Select **Get More Films…** in the Film Simulation
  panel, choose your films on the site, then open the file you downloaded with
  **Install Film Pack…**. Photos you already edited do not change.
- **Crop guides:** The crop frame can now show **Golden ratio**, **Golden
  spiral**, **Diagonals** or **Triangles**, as well as **Thirds** and **Fine**.
  Choose one under **Grid**, or press O to step through them. Press ⇧O to turn
  the golden spiral or the triangles.
- **Editing Presets:** Click a preset in Edit to apply it to the open photo.
  There is no longer a second step to confirm it. In the Library grid, one
  button applies it to the photos you selected. Immage still asks first when a
  preset has metadata or a lens name.
- **Film Simulation mist filter:** The lens **Diffusion Filter** is now in the
  **Grain & Glow** step, which was **Grain & Halation**. Turn it on there, then
  choose its type and strength. Its **Diffusion Size** and **Halo Warmth**
  stay in **Darkroom › Lens Diffusion**.
- **Unified Library Index:** The separate local photo cache is now merged into
  the **Library Index**. Local folders in the **Folders** list are indexed
  automatically by default, while network drives stay manual until you add
  them. Right-click any folder or subfolder to choose **Exclude from Library
  Index** or **Include in Library Index**, and manage automatic indexing,
  excluded folders, background Smart search analysis, and **Clear embeddings**
  together under **Preferences › General › Library Index**. Smart search
  analyzes indexed folders in the background, even if you never opened them.
  Existing Smart search embeddings migrate automatically on startup.
- **Immage Accelerator:** Folders browsed through Immage Accelerator now show
  exposure program and metering mode in the Metadata panel, matching local
  folders (requires Immage Accelerator 0.19.0 or later).
- **Preferences › New Photos:** The **Exposure compensation** setting is now
  called **Starting exposure**. It adds the same amount to every new RAW photo.
  Your amount does not change.
- **Denoise before sharpening:** In **Detail**, **AI Denoise** and **Profiled
  Denoise** now come before **Capture Sharpening** and **Sharpening**, so you
  can work from top to bottom. **Copy Settings** lists them in the same order.
- **Auto Cull sections:** **To review**, **Reviewed** and **No look-alikes** now
  open and fold one by one, also in **Focus mode**. Keep two open to compare a
  photo with the sets, or fold the ones you do not need. Hold Alt (⌥ on a Mac)
  and click a heading to open that section alone. Suggested by @cjoliprsf (#168).
- **Auto Cull:** Drag a photo from one section into a set in another. Hold the
  photo over a folded section, such as **To review**, and the section opens.
  After you drop the photo, the grid goes back to where you were. Reported by
  @cjoliprsf (#168).
- **Heal panel:** **Heal** now has two sections, **Spots** and **Generative
  remove**, so the AI tools no longer sit between the **Fill** settings. Click a
  heading to fold a section. Suggested by @cjoliprsf (#180).
- **Fill's eyedropper:** The pointer is now an eyedropper while you pick a color
  from the photo, as with **White Balance**. Right-click the photo, or click
  outside it, to stop without a pick. Suggested by @cjoliprsf (#180).
- **Export and Generative remove:** **Export** now tells you when a removal is
  only a preview, because the exported file does not include it. Save the
  enhanced copy from the same dialog, then export that copy. Suggested by
  @cjoliprsf (#180).
- **Minimum Chroma:** The slider now moves in much finer steps at low values,
  where most colors are. This applies to **Color Range** masks, **Custom HSL**
  and **Limit to color** in **Heal**. Reported by @fourdogslong (#182).
- **Export:** The message after an export now has a button that shows the files
  in Finder, Explorer or your file manager. When **Export** is not available
  yet, a note beside it says what is missing, such as a folder. **Chosen
  folder** is now called **Another folder**.

Performance

- **Immage Accelerator thumbnails:** Thumbnails that download while you browse
  now use your **Shared cache limit** in **Preferences**. Before, they had
  only 256 MB, so in a large library Immage downloaded the same thumbnails
  again and again. A saved thumbnail now shows without waiting for the server,
  and Immage checks for a newer one afterwards.
- **Slower computers:** Immage no longer prepares a full-size copy of a photo in
  the background when that would take too long. Before, on a computer without a
  usable graphics card, a 42 MP photo kept Immage busy for more than a minute
  after it opened, and edits waited. Zooming in now
  renders the part you look at.
- **Editing in a large folder:** While you edit a photo, Immage loads only the
  thumbnails you can see in the filmstrip. The rest of the folder loads after
  you pause for a few seconds, or when you open the grid. Before, the whole
  folder loaded at once and slowed editing.
- **High-resolution RAW photos:** Immage uses much less memory while you pause
  on a large photo. Before, a 50 MP photo could use more than 7 GB, which could
  fill the memory of a computer with 16 GB or less.
- **Sharp photo sooner without a GPU:** When Immage edits on the CPU, the photo
  shows the result of a change at the window's size first, and then at full
  detail a moment later. This helps most on a Retina screen. Opening a photo
  is quicker in the same way.
- **First slider move after previews:** Moving a slider after the preset
  previews (or other previews) were drawn no longer makes Immage start the
  photo again from the raw file.
- **Sliders without a GPU:** When Immage edits on the CPU, the **Balanced**
  preview profile now starts each drag with a smaller preview and keeps the
  same size for the whole drag, so the photo keeps up with the slider. The
  full-detail photo comes back when you release. **Smaller drafts for slow
  sliders** in **Preferences** still sets this yourself.
- **Starting Immage:** The photo you had open appears as soon as the window
  does, from a preview Immage keeps, or from the camera's own preview inside
  the RAW file. The editable photo replaces it when it is ready.
- **Thumbnails:** When a folder opens, thumbnails already on screen are no
  longer read from the disk a second time.
- **Look pad:** The pad's pictures no longer render again each time you move a
  slider, unless they are still being made. The pad fills in with small
  pictures first. The larger ones that let the photo follow the dot come
  after them, and on a computer without a GPU they wait until you pause.
- **Texture, Clarity, Dehaze, Noise Reduction and Grain without a GPU:** These
  sliders now show the photo while you drag and settle soon after you release.
  Before, each move could take several seconds, and the photo did not change
  until then.
- **Library Index and browsing:** Opening folders is faster, background
  indexing and Smart search discovery wait until you pause instead of competing
  with browsing or editing, and rating, flagging or editing photos in large
  folders keeps the interface and keyword suggestions responsive.
- **Switching photos and editing:** Moving between photos starts the new photo
  sooner, saves its opening preview faster, and loads only the open **Advanced**
  groups. Moving sliders, previewing **Looks** or presets, and toggling mask
  overlays stay smoother without restarting earlier work.
- **Large libraries and filtering:** Scrolling the filmstrip and grid, stepping
  through photos with the arrow keys, and opening filter categories in **Find**
  are much faster in large folders.
- **People, thumbnails and Smart search:** Opening the **People** view, loading
  cached JPEG thumbnails, and searching with **Smart search** are significantly
  faster in large libraries.

Bug fixes

- **Windows:** Nikon High Efficiency RAW photos (HE and HE★) from the Z6 III, Z8,
  Z9 and Z f now open for editing, as on Linux and macOS. So do Sony ARW 6
  compressed photos, and RAW photos from the Canon EOS C50, EOS R50 V,
  EOS R6 Mark III and PowerShot V1. Reported by @SubhamoyS.
- **Tethering:** A photo you take with the shutter button on an OM System camera
  during live view is now saved to your destination folder. Before, Immage never
  fetched the photo, and the camera could stop responding.
- **AI masks:** The `.dtdata` file beside a photo no longer keeps growing. When
  you change or delete an AI mask, Immage now removes the old mask's data after
  you go to another photo. Files that already grew are cleaned up the next time
  you edit the photo.
- **Delete Rejected Photo** no longer deletes a virtual copy you have not
  rejected. Before, rejecting an original deleted the file and every virtual
  copy of it. Now Immage keeps the file while one of its virtual copies is not
  rejected, and tells you which. The same applies when you undo the last
  enhancement of a photo.
- **Auto:** Going to another photo while **Auto** in **Basic** is still working
  no longer leaves the first photo with its tone sliders at 0. The photo keeps
  the settings it had before.
- **History:** The entries in the **History** card no longer pile up on one line
  after you open **Import**. Thanks to @fourdogslong and @J-GMann for the
  reports.
- **Stacks in Find results:** The stack button in the bottom toolbar now shows
  every file of a RAW, JPEG and DNG stack when it unstacks a filtered grid.
  Before, a file could disappear when only the other file matched, for example
  in a search for a person.
- **Similar file names:** A photo such as **IMG_01.jpg** no longer gives its
  edit to **IMG.jpg** in the same folder. **IMG.jpg** could open with the other
  photo's edit, rating and keywords, or show a virtual copy you did not make.
- **Command line:** `immage process --xmp FILE` with `--save-edits` now uses the
  edit in the file for photos that already have an edit. Before, it kept the
  photo's own edit without a message. Each photo now also keeps its own rating,
  title and keywords, and a file without an edit is reported.
- **Export:** A photo enlarged with **AI 2x** or **AI 4x** now exports correctly
  as a 16-bit TIFF or PNG. The file showed only noise before. If you have such
  exports, make them again.
- **Export:** Turning off an option under **Metadata** now also leaves out what
  other programs saved in the photo: IPTC captions and keywords, place names,
  the names of tagged people, and lens profile names. Before, these stayed in
  the exported file.
- In Library Grid view, Rotate Left and Rotate Right turn the photos you
  selected. Before, they turned the photo you had open last, which the grid
  hides. **Discard History**, **Reset all**, the histogram and the Heal keys
  no longer change that hidden photo from the grid. To start selected photos
  over, right-click them and choose **Reset Photo**.
- **Tethering:** If you quit Immage while a photo is still coming from the
  camera, Immage saves the photo first and then closes. Before, a slow transfer,
  such as a High Res Shot over Wi-Fi, or a shot without live view could be lost.
- **Tethering, other USB cameras:** With the camera set to RAW+JPEG, Immage now
  saves both files. Before, it saved only one of them. Photos in formats such as
  Hasselblad 3FR, Phase One IIQ, Sigma X3F and Leica RWL are now saved under
  their intended name.
- **Tethering:** A photo that reaches the computer but cannot be saved under its
  intended name is no longer deleted. It stays in the destination folder in a
  file whose name starts with **Recovered-**. Photos can also be saved to drives,
  such as some exFAT drives on macOS, where saving could fail every time.
- **Immich downloads:** HDR and panorama merges, exports to the same folder or a
  subfolder, and **Edit In** files made from a downloaded photo you had not
  edited are no longer deleted when you clear the cache or when it fills up.
- **Engine restarts:** On macOS and Linux, when the graphics driver stops
  Immage's engine, as some AMD graphics cards in Intel Macs do on large photos,
  Immage now uses the CPU until you quit and reopen it, and says so. Before,
  the engine restarted into the same failure again and again. Command-line
  exports also continue on the CPU. Reported by @ssarangi.
- **Presets:** **Clarity** and **Texture** in a preset now change the photo. The
  built-in **Vivid**, **Moody**, **Soft** and **B&W Contrast** presets, and your
  own presets saved with a different Clarity or Texture module, left them
  unchanged on most photos.
- **Masks:** A **Linear Gradient** you bent or softened in darktable keeps its
  shape when you edit the mask in Immage. It became straight before.
- **Masks, Heal and Liquify:** On a photo you rotated or flipped, shapes and
  spots now stay exactly where you put them. They could move slightly after a
  change.
- **Auto Cull:** The **To review**, **Reviewed** and **No look-alikes**
  headings now all stay in view when you scroll down **By set**. An open
  section no longer covers the headings above it.
- **Auto Cull:** After you choose a filter such as **Reject**, Ctrl+A (⌘A on a
  Mac) selects the photos of the set you have open. It could open another set
  and select a photo there.
- **AI Denoise and Panorama Merge:** The new DNG is no longer darker than its
  RAW photo when the camera protected the highlights. This affected Fujifilm
  photos taken with DR200 or DR400, and could affect other cameras with a
  similar setting, such as Nikon Active D-Lighting. DNGs you already made do not
  change.
- **3D LUT folder:** A new folder in **Preferences › Modules** works at once,
  and an open photo that uses a LUT updates. Before, Immage could keep the old
  folder until you restarted it.
- **Export Positive:** A film negative exported to the library as a TIFF opens
  as you converted it. Your **New Photos** settings, such as a preset, could be
  applied on top of the conversion.
- **Export:** The message after an export names the folder the files are in. It
  could say "the original folders" when they were in a subfolder. Export
  messages now also follow your language, and long choices such as **Immich
  album** no longer spill out of their selector.
- **Quitting:** Immage saves your last edit before it closes. On Linux, an edit
  made just before you closed Immage could be lost, and also when Immage stopped
  unexpectedly or you logged out. If the edit cannot be saved, Immage asks
  whether to quit anyway or stay open.
- **Windows and Linux:** **File › Quit** and **Ctrl+Q** close Immage again.
- **B&W Mix:** **Auto** no longer changes the wrong photo. If you selected it
  and moved to the next photo at once, the next photo could lose its own mix.
- **Copy, paste and batch changes:** Immage now waits for a photo that is still
  opening. If you copied settings in the grid and opened another photo at once,
  the copy could hold the other photo's settings. A paste, rotation or reset
  started while a photo was opening could also mix the two photos.
- **Custom HSL colors:** A pasted custom color with **Uniformity** now changes
  only its own color range. Before, it changed the whole photo until you hid the
  color and showed it again. To correct photos you already pasted onto, hide the
  color and show it again. Reported by @fourdogslong (#177).
- **Export:** **Replace it** no longer replaces the photo you are exporting when
  you choose its own folder. The export gets a number instead.
- **Export:** When you answer **Replace it** for all files, a RAW and a JPEG with
  the same name are now both exported. Before, the second replaced the first.
- **Print:** A **Save PDF…** that you stop, or that fails, no longer damages the
  PDF you were replacing. A full disk is now reported instead of leaving an
  incomplete PDF.
- **HDR Merge:** A photo that cannot be read now stops the merge, and the message
  names it. Before, Immage merged the others without telling you.
- **Immich:** An API key you typed for one server is no longer sent to another
  when you change the **Server URL**. Enter the key of the new server instead.
- **Auto Cull:** A review change made just before you open another cull no longer
  goes to a photo in that other cull.
- **Auto Cull:** Changes you make to the review just before or during a new run of
  the same folder are now always carried over. Before, they could be lost.
- **Auto Cull:** If a new run cannot read any photo, for example because the drive
  was disconnected, your earlier cull and its review are kept.
- **Move and Copy:** A photo no longer picks up the edit of another photo that an
  earlier move or deletion left in the destination folder. Immage reports it as a
  conflict, and **Keep both** gives the photo a number.
- **Support bundle:** Folder names below your home folder and on other Windows
  drives are now replaced, also when Immage is not showing those folders. Your
  creator and copyright texts, keywords, saved filters, shooting sessions and
  preset names are left out.
- **AI assistant:** After a photo failed to open, opening it again no longer
  brings back an edit you have reset since.
- **Library Index:** A photo or sidecar with damaged metadata no longer stops the
  index from reading the photos after it.
- **Windows:** Dragging a photo from a network drive out of Immage no longer
  closes Immage, and a drive that does not answer no longer freezes the window.
- **Export:** A **Custom name** with a slash, such as **Smith/Jones**, now exports
  into the folder you chose, as **Smith_Jones-001**.
- **Export:** A shared preset with damaged settings no longer keeps the **Export**
  dialog from opening. The settings Immage cannot use are left out.
- **Command line:** `immage process` now reports a photo whose name is not UTF-8
  as failed and goes on with the others. Before, it stopped there.
- **Auto Cull:** If **Undo** cannot reach some photos, for example because the
  drive is disconnected, you can now run it again when the drive is back. Before,
  those photos kept their reject flags for good.
- **Updates and Relaunch:** Immage now asks before it restarts while an export, a
  merge, AI Denoise or an Auto Cull is still running. Before, the restart stopped
  that work without telling you.
- **Masks:** Dragging a point of a mask's **Saturation curve**, or **Reset** on its
  **Contrast equalizer**, is now one step in the undo history. Before, a short
  drag pushed out all your earlier steps.
- **Basic sliders:** Moving a slider no longer changes the module's other settings
  when they lie past Basic's range, for example a sharpen radius of 8 set in
  darktable or in Advanced. The slider now shows the real value.
- **Masks:** A mask without adjustments that you delete, rename or reshape stays
  that way when you open the photo again. Before, it could come back as it was.
- **Starting Immage twice:** When Immage is already open, starting it again now
  says so. Before, the second Immage closed or reported that its engine keeps
  stopping.
- **Captions:** **Exposure compensation** in an export caption no longer prints
  a huge number for a photo that does not record it.
- **File name patterns:** **Rename**, export names and subfolders keep an
  underscore at the start of a name, such as **_DSC1234**, and separators as
  you type them, such as **" - "**.
- **Olympus and OM System folders:** Opening another folder while one on a slow
  drive still loads no longer leaves ORF photos out of the grid.
- **Lens corrections:** A photo whose edit names a lens Immage does not know can
  have its other lens settings changed in **Basic**.
- **Generative removal:** A removal stops with an error when part of the photo
  cannot be rendered, instead of filling from the wrong part of it.
- **Auto Cull:** Clearing Smart search's data while Auto Cull waits for a paused
  analysis no longer leaves the cull waiting forever. It ends with a message.
- **Library Index:** After a disk was full once, scans and metadata reading work
  again as soon as there is room, without a restart.
- **Move and Copy:** A transfer cut short by a crash or a lost network drive no
  longer makes each later move or copy of that photo fail.
- **Include Subfolders:** A folder that holds a link to itself or to a folder
  above it opens as usual, and each photo is listed once.
- **Immage Accelerator:** One photo or folder with a name your computer cannot
  use, such as one with a colon on Windows, no longer hides the whole folder.
- **Smart search:** **Load more** in a search of all folders reaches the rest of
  the results after one source has run out.
- **Auto Cull:** A cull that finishes after you opened another folder no longer
  shows its review over that folder. Find it in the Auto Cull card.
- **Auto Cull:** When you leave a review while **Apply** or **Undo** still runs,
  it stays closed. Photos that could not be changed are named in the status line.
- **Auto Cull:** **Undo** waits for a large change to an applied cull to finish,
  so no photo stays rejected after it.
- **Auto Cull:** Photos are grouped by the time you set with **Adjust Capture
  Time**, not by the time the camera first wrote.
- **Command line and assistant:** Choosing the subject, sky or an object with AI
  no longer crashes on a slow or busy computer. The crash lost the unsaved
  edits.
- **Auto Cull:** If a photo's capture time could not be read once, for example
  on a slow drive, the next cull reads it again. Before, that photo was grouped
  as if it had no time.
- **Auto Cull:** The **Closed eyes** check no longer judges a smaller face in the
  background instead of the portrait.
- **Statistics:** Dates or a folder without photos now say that no photo
  matches. Before, the page said that your folders were still being read, and
  hid the filters.
- **Culling lightbox:** A rating, color label, reject or Pick on a collapsed
  stack now changes every file in the stack, as in the grid.
- **Move and Copy:** Pressing Enter on **Cancel**, or on a choice such as
  **Skip all**, no longer starts the move.
- **AI Denoise:** Pressing Enter on **Cancel** or **Undo denoise** no longer
  starts the denoise. Nor does Enter when the denoise cannot run.
- **Statistics:** **Grid** on a camera maker and **Open in grid** under Lenses
  keep your other filters, so the grid shows the photos that the row counted.
- **Command line on Linux:** The AppImage finds photos and folders named
  relative to your current folder with `process`, `presets` and `mcp`, and when
  you open a photo by its name.
- **Masks:** A mask named like "Sky #2" no longer loses its adjustment when you
  reshape a mask named "Sky".
- **Masks:** Very long mask names no longer break a mask. A name is cut to 90
  characters, or to about 30 in Japanese or Chinese.
- **AgX presets:** Loading a darktable style (`.dtstyle`) into the **Profile**
  menu again after you exported it with new settings now loads the new settings.
- **Move and Copy:** A long video no longer fails with "stopped answering" on a
  slow USB drive or memory card that is still writing it.
- **Map search:** Opening its settings no longer freezes the window while the
  system asks for your keyring password.
- **Import:** A lens name with a slash, such as "EF24-105mm f/4L", no longer
  makes two folders when you sort photos into folders by lens.
- **Drag and drop:** On Linux, a photo dragged to another program arrives when
  its name or folder has a "#", a "%" or an accented letter.
- **Find:** Smart search over all folders no longer shows photos of a hidden
  folder that Immage Accelerator serves.
- **Find:** **Unedited only** works in Smart search on folders that Immage
  Accelerator serves.
- **Find:** Photos of a drive that is mounted at another place are found again
  without opening their folder first.
- **Find:** Searches keep working while background analysis is paused, however
  many photos are waiting for it.
- **Library Index:** A color label or keyword taken off a photo, or a deleted
  sidecar, no longer stays in searches and statistics.
- **Library Index:** A short read error on a network drive no longer marks
  photos as missing.
- **Smart search:** A model download cut short by quitting Immage no longer
  leaves up to 608 MB on the disk.
- **Library Index:** On macOS, external drives are recognized when plugged in
  again without confusing them with other drives, and local folders on the
  startup disk stay online after macOS updates.
- **Library:** Returning to the grid after launching directly into an open photo
  is now remembered on the next launch instead of reopening the editor.
- **Virtual copies:** Removing the open copy when only the copy is listed, as in
  search results, closes it instead of leaving a photo that cannot be edited.
- **Copy and paste:** Pasting HSL from a photo without custom colors removes the
  custom colors of the photos you paste onto.
- **Crop:** A new RAW photo first edited by pasting settings or by rotating it in
  the grid gets the crop of its camera JPEG too.
- **Graduated density:** Undo takes back a drag of the line on the photo in one
  step.
- **Auto Cull:** Other folders show their photos while a folder is being
  measured.
- **Film Simulation:** A preset with a film simulation applied to several photos
  or from the command line turns off a negative's conversion instead of adding to
  it. The AI assistant asks for the conversion to be turned off first.
- **AI assistant:** Choosing an AgX profile switches the photo to AgX, and one of
  your own profiles sets its black and white, as in the **Profile** menu.
- **Sliders:** Opening a slider's value and leaving it as it is no longer rounds
  the value or adds an undo step.
- **Export:** Two exports running at the same time no longer replace each
  other's files. When both have a photo with the same name, the second file gets
  a number.
- **Immich:** Two exports to Immich at the same time no longer disturb each
  other. Before, photos of the second export could fail when the first one
  finished.
- **Smart search:** With **Sync thumbnails for offline browsing** on, unedited
  photos on your NAS now show their synced thumbnail in every search of all
  folders. When Immich answered for the Immage Accelerator, some thumbnails
  were made again as you scrolled.
- **Quick start guide:** The notes in the **Edit** step no longer cover each
  other.
- Giving a photo a one-star rating it already has, or rejecting a photo that is
  already rejected, no longer clears the star or the reject flag. This affects
  selections of several photos, and applying or undoing an Auto Cull.
- **Sliders:** A value typed with a decimal comma, such as **0,5**, now sets 0.5.
  Immage dropped the comma and set 5.
- Moving or deleting a photo no longer takes along the edit of another photo
  whose name ends in a number, such as `IMG_01.JPG` beside `IMG.JPG`.
- **AI assistant:** When the assistant reads or changes a module, its open card
  keeps its curve. Before, the card showed a straight curve, and your next drag
  replaced the curve you had set.
- **Presets:** When Immage cannot read your editing or export presets, for
  example after you go back to an older version, it now says so and keeps the
  file as it is. Before, saving, importing or renaming a preset replaced all
  your presets with that one.
- **AI masks:** A mask you add after you flip the photo, turn it upside down or
  move the crop now lands on the right place. Before, it could be placed as if
  the photo still had its old framing.
- **Masks:** Undo now brings back a "(darktable)" AI object or raster mask that
  you deleted, or that part of a mask. Before, it was lost, and the shapes after
  it could go with it.
- A mask's custom HSL colors now follow the mask when you change **Invert**,
  **Opacity** or **Refine** after adding the color.
- Restoring a backup now refuses a file whose name holds a colon or a drive
  letter.
- **Library Index:** On Windows, folders on a local drive can be added to the
  index. Before, Immage could refuse them.
- **Library Index:** A file name with non-English characters no longer keeps
  the photos in its folder from being indexed.
- **Library Index:** A folder now shows as paused when you stop indexing before
  Immage has found all its photos. Click the folder's icon and select **Resume**
  to index the rest. Before, the folder looked fully indexed.
- **Switching photos:** A slider moved, a preset applied or an undo made while the
  next photo is still opening no longer changes that next photo. The same is true
  for an automatic adjustment, color pick or AI mask that finishes after you
  switch.
- **Saving edits:** When Immage cannot save an edit, for example because a network
  drive dropped out, it tries again at your next edit and when you open another
  photo. If the save still fails, Immage asks before it leaves the photo. Before,
  the edit was lost without a question.
- On macOS and Windows, a module you switch on or off, reset, or give a preset
  just before you quit now keeps that change.
- **Moving photos:** Moving a photo into a folder that holds a link to it, such
  as a folder of picks made of links, no longer deletes the photo. Before, when
  one of the photo's edit files was not in that folder yet, the move could remove
  the only real copy of the photo or of its edit. The photo now stays where it
  is.
- **Merging folders:** **Skip** now leaves the whole photo out. Before, when you
  skipped a photo, its edit files could still be copied beside the other photo
  of the same name, which then showed your photo's edits and rating. Skipping
  one of a photo's files now keeps the photo and all of them where they are.
  When you overwrite a photo, the list also shows the edit files that only the
  destination has, so that the new photo does not take over the old one's
  edits.
- After an import with a backup folder, the summary says how many files were
  copied to it. Before, it showed an internal text name instead.
- **Preferences:** Selectors such as **Window renderer** and **Lens correction
  method** now show their labels in full. Before, some labels were cut off.
- **Preferences:** The Discord button under **About** now opens the current
  invite to the Immage server.
- **Advanced:** The histogram in **Tone equalizer**, the computed exposure in
  **Exposure**, the curve in **Filmic RGB** and the handles of **Graduated
  density** no longer stay empty when you open the module while the photo is
  still updating.
- **Generative remove:** The save button is now dimmed for a moment when the
  preview appears. Before, it looked ready but ignored a click made at once.
- **Presets:** The menu of a preset near the bottom of the window now opens
  upward, so you can reach all of it.
- **Preferences:** The Discord button under **About** now opens the current
  invite to the Immage server.

## 0.53.0

Improvements

- **Face masks:** Mask skin, eyes, lips, hair and other parts of a face with
  **Face** in the Masks panel. Choose the parts, then every face or the ones
  you click in the photo.
  Download the model once in **Preferences › General › AI models**.
- **AI assistant:** Let an assistant that supports local MCP servers, such as
  Claude Code, Codex CLI or Gemini CLI, edit the photo you have open. Watch each
  change appear, undo it in History, or stop the assistant from the toolbar.
  Turn it on in **Preferences › General**. An assistant can also edit and export
  photos in the background, without the Immage window. It can add masks,
  including AI selections with models you have downloaded, adjust them, and look
  at a mask drawn over the photo. See the
  [AI assistant guide](https://github.com/Rhettus/immage/blob/main/app/docs/ai-assistant.md).
- **HDR export:** Save AVIF, HEIF, JPEG XL and PNG files with brighter
  highlights for HDR screens. Set **HDR** to **PQ** or **HLG** in the Export
  dialog.
- **Auto Cull:** Resume or discard unfinished culls from the **Culling** card.
  Drag one set onto another to merge them, or right-click a set for more
  actions. **Ctrl-click** (**⌘-click** on a Mac) to change several sets at once.
  **By set** now has three sections: **To review**, **Reviewed** and
  **No look-alikes**. Sets move to **Reviewed** as you confirm them.
- **Find:** Set ISO, aperture, shutter speed, focal length and megapixels with
  range sliders. Focal length can use 35 mm equivalents. The filters also take
  less space. With an updated Immage Accelerator, Smart search on the NAS uses
  these ranges too.
- **Generative removal:** Paint over what you want to remove with its own brush,
  or click one or more objects with AI. Click a selected object to take it away.
  One button leads you from **Remove** to **Save enhanced copy**, and the photo is
  marked while the preview is not saved. You no longer need to make Heal spots
  first.
- **Shared DNG:** AI Denoise and generative removal now update one DNG per
  Bayer RAW. Open the DNG to change the denoise amount or undo a removal
  while keeping your edits. The DNG appears on top of the RAW's stack.
- **Liquify:** Warp and reshape parts of a photo directly on the canvas in
  **Advanced mode › Effects**.
- **Snapshots:** Keep a moment of an edit with the camera button in the
  **History** card. Select a snapshot to compare it with your current edit, or
  restore it. Snapshots last until Immage closes. See
  [Compare snapshots of an edit](https://github.com/Rhettus/immage/blob/main/app/docs/history-and-sync.md#compare-snapshots-of-an-edit).
- **Raw Overexposed:** See which areas of a RAW photo are clipped in the
  original sensor data. Use the toolbar button or **Shift+O**, and right-click
  the button for display options.
- **More computers:** Immage now runs on Intel Macs with macOS 15 or newer
  (`macOS-x64.dmg`), thanks to @ssarangi (#160). An experimental version for
  Windows 11 on ARM is also available (`Windows-arm64-setup.exe`).
- **AgX presets:** Presets you save in Advanced mode now appear in
  **Basic › Profile › My Presets**, and presets you load from darktable appear
  in the **AgX** module in Advanced mode. Requested by @fourdogslong (#161).
- **Reset Photo:** Check **Also delete the sidecar** to remove ratings,
  keywords and other added metadata along with the edit. Undo restores
  everything. Requested by @cjoliprsf (#143).
- **External raster masks:** Import PNG or PFM masks in
  **Advanced mode › Technical**.
- **Advanced mode:** Pickers and auto buttons now sit on the row of the
  setting they change, or on its section heading, so module cards are shorter.
  A picker stays lit while it waits for the photo; click it again to cancel.
- **Command line:** Export photos with your presets, and save or restore
  Immage backups, from a script. See the
  [command line guide](https://github.com/Rhettus/immage/blob/main/app/docs/command-line.md).
- **AI models:** All downloaded models are now kept in one folder. Models you
  already have are moved there, so you do not need to download them again.

Bug fixes

- **New Photos:** A photo you open and leave without editing keeps your starting
  settings from **Preferences › New Photos** when you open it again. Before, it
  could lose its lens corrections, profile and starting preset. Photos already
  affected get them back the next time you open them. Reported by @cjoliprsf (#167).
- **Generative removal:** Fixed brushed removals showing an ordinary heal instead
  of the AI fill. A message now tells you when an existing spot would hide a
  removal, and lets you delete it.
- **Generative removal:** Fixed large removals being saved as a gray smudge
  although the preview looked right. The saved photo now matches its preview. To
  repair a photo saved before, remove the object again from the original.
- **Auto Cull:** Review shortcuts such as **X** and **K** now always change the
  cull's decision for the selected photos. Before, after you used a filter in
  the review bar, **X** could change the photo's reject flag instead.
- **Auto Cull:** The bar for selected photos no longer covers photos, and
  messages no longer cover the bar or its buttons.
- **Heal:** Fixed the spot names under **Select spots**, which showed curly
  braces around the tool and number.
- **Copy and paste:** AgX settings changed in Advanced mode are now pasted in
  full, and pasting a profile replaces them on the other photo. Before, the
  photo could get **AgX Default** or keep its old look. **Advanced modules**
  also copies the settings Basic does not show, such as Tone equalizer bands
  and Exposure options, and a vignette keeps its center. Reported by @fourdogslong (#161).
- **Copy and paste:** Pasting **Advanced modules** onto a photo with masks no
  longer fails with a "belongs to mask" message, and pasting twice does not add
  the same module again. Reported by @fourdogslong (#161).
- **Masks:** Sliders work again after **Reset Mask Adjustments**. Before, moving
  one could leave the photo unchanged.
- **Masks:** A mask whose sliders are all back at 0 stays visible when you open
  the photo again. Before, it could come back hidden, with sliders that did
  nothing. Masks no longer report advanced edits you did not make.
- **Find:** Search buttons no longer overlap in French and other languages
  with longer words, and the sample search text is clearly marked as an
  example. Reported by @cjoliprsf (#157).
- **Edit In:** The **Add** button in **Preferences › Plugins** stays in view
  when many programs are installed. Reported by @charlie-84 (#162).
- **Ratings:** The bottom bar always shows the open photo's stars, color label
  and flag, even when a filter or stack hides it from the filmstrip.
- **Culling:** **Keep**, **Reject** and **Make best** stay in place in the
  full-size view while a photo loads.
- **Auto Cull:** When a cull finishes, the grid arranged **By set** starts at
  the first set instead of partway down.
- **Export:** The controls of a caption in **Frame & Captions** fit inside their
  card, and longer labels are no longer cut off.
- **Export:** OpenEXR export now works when camera details, serial numbers,
  captions or keywords are left out. It failed with the default settings.
- **Library:** The grid returns to exactly where you left it when you quit
  while editing a photo.
- **Statistics:** The photo counts beside **Cameras** and **Lenses** make sense
  when you filter by a camera or lens.

## 0.52.0

Improvements

- **Darktable 5.8 stable:** Updated rendering engine. Immage now pins to
  darktable's stable release instead of development snapshots. Some film
  simulations are about 0.8 EV brighter, and GPU rendering is more accurate.
  Edits saved in 0.52 need Immage 0.52 or later.
- **Generative removal:** Remove AI-selected objects or brushed spots in
  **Heal**, preview the fill, and save the result to a new DNG or JPEG
  without changing the original. Download the optional LaMa model in
  **Preferences › General › AI Models**.
- **Library Index:** Right-click a folder and choose **Add to Library
  Index…** to browse its folders, counts, and camera details even when its
  drive or NAS is disconnected. Thanks to @ssarangi (#145) and the reporter
  in #143.
- **Statistics:** See your cameras, lenses, settings, shooting hours,
  locations, and keeper rates, and click any chart to filter. Open it from
  the chart button in the Library panel, the **View** menu, or a folder's
  menu. Inspired by [Immich Insights](https://github.com/laurinml/Immich-Insights).
  Thanks to @ssarangi (#147).
- **Advanced module controls:** Pick colors, levels, and points directly on
  the photo, drag curve handles, and run auto adjustments using new pipette
  and wand icon buttons.
- **Metadata:** Edit Title, Caption, Copyright, Creator, Lens, location,
  ratings, and color labels for multiple selected photos at once. Thanks to
  @cjoliprsf (#144).
- **Export:** Added **AVIF**, **HEIF**, and **OpenEXR** formats where
  supported.
- **Import:** New **Also copy to a backup folder** option copies and
  verifies imports to a second drive.
- **Auto Cull:** View 1 to 6 photos side by side with the new **Splits**
  slider, keep the **Best** frame pinned, and use **Full screen**.
- **Culling:** New **Auto advance** button moves to the next photo after
  rating or flagging, and **Pair format** lets you choose **RAW** or **JPEG**
  first for pairs.
- **Find:** **All folders** now searches the Library Index, including
  disconnected drives. Thanks to @ssarangi (#149).
- **Editing Presets:** Hover over a preset to preview it on the open photo.
- **Export presets:** Drag **My Presets** to reorder them, or use **Alt+Up**
  and **Alt+Down**. Thanks to @cjoliprsf (#151).
- **Transform:** New **Shear** slider slants photos sideways to fix skewed
  scans or leaning lines. Thanks to @cjoliprsf (#144).
- **White Balance:** The eyedropper stays active for repeated picks and shows
  an approximate temperature by the pointer. Thanks to @cjoliprsf (#152).
- **Compare:** Middle-drag pans only the photo under the pointer; left-drag
  pans all panes together.
- **Straighten:** Right-drag on the photo to draw a straighten line.
- **Tethering:** USB is now the default for OM SYSTEM cameras. Windows adds a
  WinUSB setup guide in **Preferences › Tethering**.
- **Interface:** Clearer window titles, unified segmented buttons, better
  theme contrast and focus rings, keyboard slider/curve editing, wrapping
  translated labels, and brief notices when background jobs finish. Thanks
  to @cjoliprsf (#157).

Performance

- **Statistics:** Reuses Accelerator thumbnails and loads them on demand.
- **Library Index:** Faster cached folder and Accelerator lookups, and
  lighter local folder browsing.

Bug fixes

- **Find:** Saved rating, date, and RAW filters now apply to local folders
  after restart. Thanks to @jmalm (#154).
- **Reset Photo** and **Start over** now remove XMP sidecars that held only
  the edit, also when Immage added your copyright, creator or keywords from
  **Preferences**. Reported by @cjoliprsf (#143).
- Undo works again after **Reset Photo** in the grid. It could refuse because
  the photo had changed.
- **Compare:** More consistent zoom, Fit scaling, panning limits, and 100%
  RAW sharpness. Thanks to @J-GMann and @cjoliprsf (#143).
- **AI Denoise:** Denoised DNGs now keep all edits, masks, and camera lens
  corrections (including Olympus, OM System, and Fujifilm).
- **Culling:** Holding **X** or a color label key no longer toggles
  repeatedly, and exiting review keeps your place.
- **Crop & Geometry and Library view:** Press **R** in Library view to open
  and crop directly; **G** discards unapplied crops. Keeps **Info Overlay**
  visible and improves multi-select highlights. Thanks to @cjoliprsf
  (#143, #144).
- **Advanced mode:** Typed slider values match shown units and allow full
  module range; long tabs wrap cleanly.
- **Masks:** Easier to grab handles outside the photo edge, and AI/Fit to
  Background overlays show soft edges immediately.
- **Retouch, Heal and Clone:** Undo restores spots to their previous layer,
  and imported spots keep their shape.
- **Color checker:** Delta-E values now match darktable.
- **Color calibration, Lowlight vision, and White Balance:** Custom **Chroma**
  reaches full range, Lowlight vision matches darktable, and the WB picker no
  longer leaves traces. Thanks to @cjoliprsf (#152).
- **Lens Corrections:** **Other mounts** hides profiles made only for
  smaller sensors. Thanks to @cjoliprsf (#143).
- **Library view:** Reopening after a search returns to your last folder and
  scroll position.
- **Navigation and rating:** Arrow keys step from the opened photo, and 0–5
  keys rate photos while cropping.
- **Preferences:** Larger, more even click area on **?** help buttons.
- **Tethering:** Fixed flickering on Windows when a camera cannot connect.

## 0.51.0

Improvements

- **Auto Cull:** Choose General, Portrait, Wildlife or Landscape, each with
  its own settings, or the default **Quick cull**. Subject focus checks faces
  or the main subject, and Portrait rejects closed eyes. Download the models
  in Preferences › General; analysis stays on your device. Thanks to
  @ssarangi (#129).
- **Auto Cull review:** A bar over the grid shows what Auto Cull found and the
  next step. Review each set of look-alikes side by side with **Keep**,
  **Reject** and **Make best**, see what **Apply…** will flag, or keep the
  review for later. **Learn from my reviews** (experimental) learns which
  frames you prefer. Thanks to @ssarangi (#130).
- **Edit In:** Send photos to PhotoCraft, Helicon Focus, Macro Studio, DxO
  PureRAW or your own app from Preferences › Plugins. Results come back
  beside their originals. Thanks to @mtomcal (#111, #135).
- **Crop & Geometry:** Crop now includes Upright, perspective and rotation,
  shows pixel size and angle, zooms while cropping and can crop freely. A RAW
  shot at an in-camera aspect ratio, such as XPAN or 1:1, opens with its
  JPEG's crop. Thanks to @cjoliprsf (#127, #131).
- **Editing Presets:** Save adjustments, darktable module presets and
  metadata in one preset. Apply it to selected photos, review them first and
  undo the batch in one step. Thanks to @cjoliprsf (#132).
- **Tethering:** The OM-1 Mark II works over USB on Linux, and experimentally
  on Windows 11; other USB cameras work experimentally on macOS and Linux.
  Shoot with a self-timer, intervals or bracketing, and frame with grids or a
  photo overlay. Film scanning sessions convert and crop each new scan.
- **Compare:** Both photos zoom and pan together. Hold Shift and middle-drag
  to line up one photo. In the Library grid, press C to compare one or two
  selected photos.
- **Lens Corrections:** Lenses that Lensfun lists only for other mounts
  appear under **Other mounts**, for adapted lenses or lenses with no profile
  for your camera. Thanks to @cjoliprsf (#116).
- **DNG and metadata:** Export edited photos as DNG. Apply a caption or lens
  name to selected photos, and JPEG exports include the lens name. Thanks to
  @cjoliprsf (#132).
- **Panels and grid:** Cards fold from one title row, the Navigator adds 2:1
  and more zoom levels, and saved filters can be renamed and moved.
  Right-click the grid to rotate or flip photos, and stack RAW+JPEG pairs.
  Thanks to @cjoliprsf (#127) and @J-GMann (#136).
- **Italian, Japanese and Portuguese:** Choose them in Preferences › General ›
  Language.
- **Smaller additions:** Cmd+click (Ctrl+click) a Simple slider to open its
  module in Advanced mode. Hold \ to see the Before view. AI Denoise works on
  Immich photos. Thanks to @lexastrom for the report (#98).

Performance

- Auto Cull reuses previews it already made.
- Edit In prepares photos from the same folder together.

Bug fixes

- A photo opened from the file manager, the command line or by dragging opens
  at once, without waiting for its folder to load.
- Photos with masks open again after an engine restart, such as after sleep.
- The Library grid keeps its scroll position, and thumbnails stay current
  through repeated rotations.
- Guided and Full Upright straighten skewed frames into rectangles. Thanks to
  @cjoliprsf for the report (#131).
- Tethered live view shows changes made on the camera, and shutter speed and
  ISO apply on an OM-1 Mark II over USB.
- Lens Corrections always shows the correction method and says when Lensfun
  has no profile for your lens. Thanks to @cjoliprsf (#116).
- Panels keep one card open per side, the left panel's pin stays in reach,
  and preset menus are no longer cut off. Thanks to @cjoliprsf (#127, #132).
- Export and Preferences › Modules are fully translated, and Export's caption
  controls fit their card. Thanks to @J-GMann (#123).
- In Advanced mode, B&W and Detail cards can be deleted and opened again after
  being re-added. Thanks to @J-GMann (#128, #112).
- Star-rating shortcuts work after using Crop, PhotoCraft TIFF saves refresh
  the preview, and Auto Cull's Compare and time remaining are more reliable.

## 0.50.1

Improvements

- **Auto Cull:** One click finds blurry photos and groups look-alikes into
  sets, suggesting which to keep. Review set by set, compare frames side by
  side, change any decision, then apply. Nothing is moved or deleted.
  Thanks to @ssarangi (#115).
- **Tethered shooting (experimental, OM-1 Mark II):** Shoot from Immage over
  Wi-Fi, or USB on macOS, with live view, camera settings and focus control.
  New photos appear in the Library as you take them.
- **Negative conversion:** New guided steps crop and level the frame and
  adjust color and tone, and Calibrate roll converts a whole roll
  consistently in one go.
- **Film scanning with a camera:** Tethered captures open straight into the
  negative steps, and a saved roll calibration applies to each new frame.
- **Shooting sessions:** Save a shoot's folder, file naming and crop guide,
  and pick it up again later.
- **Custom HSL colors:** Pick any colors from the photo and adjust each one
  on its own. Thanks to @J-GMann (#113) and @fourdogslong (#114) for their
  reports.
- **Import:** Memory cards and USB cameras show their photos straight away,
  and folder and file names can use more details from the photo. Requested
  by @cjoliprsf (#109).
- **Export destinations:** Save exports beside the originals or in a chosen
  folder, with an optional subfolder.
- **Advanced mode layouts:** Save and switch between sets of module cards,
  and pin the ones you always want. Requested by @J-GMann (#112).
- **Advanced mode cards** follow Focus mode: they start folded, one opens
  at a time, and each stays as you left it when you come back to its group.
- **Clipping warnings:** Switch between color channel and brightness-only
  warnings with a right-click on the histogram.
- **Batch progress:** Paste Settings, Reset and similar batch actions show
  their progress at the bottom left instead of blocking the window.
- **Film Simulation:** Check for and install newer film and paper data.
- **Slow slider drag:** Right-click and drag a slider to fine-tune it at a
  tenth of normal speed. Requested by @cjoliprsf (#117).
- **Culling preview:** The preview fills more of the window, and a zoomed
  photo pans with a plain drag; a click still zooms. Fit no longer enlarges a
  preview smaller than the window, so it stays sharp. Zooming eases in and
  out like the editor's, with the same 100% and 50% stops, and **?** lists
  the keyboard shortcuts.

Performance

- Marking many photos as imported finishes at once, without rereading the
  files.
- The culling preview prepares the next photos further ahead, into the next
  set during an Auto Cull review, so sharp previews appear without waiting.

Bug fixes

- On Windows, photos open for editing again. In 0.50.0 every photo failed
  with "module 'spektrafilm' not in the pipe", showed a low-resolution
  preview and ignored sliders and zoom (#125).
- Immage no longer crashes when zooming or editing a photo with Lens
  Corrections and a masked module such as Sharpen.
- The Linux ARM64 AppImage starts again.
- AI Denoise no longer brightens some RAW photos, and GPU rendering is more
  stable.
- Edited photos' thumbnails and previews now match the editor's colors.
- Lens correction falls back to the lens database when a RAW has no
  built-in correction data.
- Panorama Merge no longer leaves a halo along seams of frames with dark or
  bright borders.
- Picking a negative's film border no longer turns the conversion green when
  it catches a sprocket hole.
- A mask's Dehaze on a converted negative now works on the positive picture.
- Removing a reject flag restores the photo's earlier stars. Thanks to
  @ssarangi (#115).
- **Reset all** in Adjustments also resets the Profile.
- Right-clicking a slider no longer opens a Reload menu.
- Videos in the Library show a still frame on Linux.
- Long labels in Metadata and mask tabs wrap instead of overlapping.
- The option to show exported files names your file manager.
- The right rail no longer has a duplicate Culling button.
- In Advanced mode, deleting B&W's Color calibration or Detail's Diffuse or
  sharpen card no longer stops you from adding it back.
- Drop-down menus in Preferences match the rest of the app.

## 0.49.1

Bug fixes

- **AI model downloads:** Installing an AI model (denoise, upscale or object
  masks) for the first time failed after darktable republished its models;
  installs work again.

## 0.49.0

Improvements

- **Videos in the Library:** Browse and cull videos from your folders, Immich
  and Immage Accelerator. Hover over a thumbnail for a silent preview loop, and
  double-click to play it with sound. Find can filter by video type. The
  Linux AppImage brings everything it needs to play them.
- **Faster culling:** Mark photos with stars, color labels, Pick and Reject
  from the bottom bar or right on each thumbnail. Press P to toggle Pick, then
  use Find's **Picked** filter to return to your shortlist. Picks are saved
  with the photo, so Immich and Immage Accelerator can find them too.
- **Soft-edged AI masks:** Select Object, Subject, Background, Sky, People and
  the Landscape tools keep fine, soft edges such as hair and fur instead of
  rounding them into an outline, also when pasted onto other photos. Over a
  plain backdrop, Fit to Background trims the edge cleanly so no halo shows.
  The mask is kept in a file beside the photo that moves and copies with it.
- **Layers for Heal's Fill and Blur:** Each layer has its own Affects,
  Strength and Limit to color, so you can even out redness in one layer, a
  yellow cast in another and blur in a third. Add a layer with **+** and
  select one to edit it. A Fill color's Hue now shifts up to 30° either way
  from the color you picked, for finer control over skin tones. Press O to
  show or hide the spot overlays, and Shift+O for the color range overlay.
- **German and Spanish:** Choose Deutsch or Español in Preferences > General >
  Language.
- **AI Denoise for many photos at once:** Right-click RAWs in the Library to
  denoise them together. Preview one photo, pick an amount, and the denoised
  DNGs are made in the background.
- **Find more photos:** Find filters by capture time, location, size, shape,
  orientation and megapixels, and by missing ratings, keywords or
  descriptions. It searches titles, creators and other descriptive details,
  and remembers your **Search in** choice.
- **Collections:** Your saved filters and Immich albums sit together in
  Collections, above History. Apply a filter with one click, rename, reorder
  or delete it, or click an album to browse it.
- **Justified layout and a tidier workspace:** Switch the Library between Grid
  and Justified with the layout icon above Culling; Justified rows fill the
  width and keep each photo's shape. Culling and Find share one heading in
  the sidebar, the left panel starts with the Navigator, and the bottom
  toolbar is shorter. Undo, Redo and Culling Preview are in the menus and
  shortcuts.
- **Show more like this, everywhere:** Similar photos come from your own
  library, Immage Accelerator shares and Immich at once, and the option is
  offered on Immich results too. Accelerator shares need the updated
  Accelerator. A photo that can't be compared says so instead of showing
  nothing.
- **Adjust sliders from the keyboard:** In Simple editing, press `` ` `` (or the
  sliders button above the panel) and a slider's letter, then change it with
  the mouse wheel or arrow keys, or type an exact value, without leaving the
  photo.
- **Drag photos to other apps:** Drag photos from the grid or filmstrip into
  another application, such as a chat or an email. The original file is
  shared, without your edits.
- **Easier Immage Accelerator:** Install it on your NAS with one command, or
  from a Synology or Unraid template without SSH. It prints a connection code;
  paste it into Preferences > Immage Accelerator to fill in everything, then
  test the connection. You can also keep thumbnails for offline browsing,
  start a full library rescan, see photo and video counts, and connect over
  HTTPS. Its preferences now save as you change them.
- **Presets include Film Simulation,** with the film, paper and all its
  settings.
- **Export file names:** Type `{` in a file-name pattern to choose from every
  photo detail you can use.
- **Tidier lists:** Remove a keyword from the recent list with × (it stays on
  your photos), and remove all of a drive's folders at once with × on its
  heading, even when the drive is offline.
- **Linux software centres** show Immage's summary, description, homepage and
  license for the AppImage.

Performance

- After Select Subject, Background, Sky, People, the Landscape tools or Depth
  Range, Immage frees the several gigabytes of memory the AI used straight
  away, so computers with less memory stay responsive as you keep editing or
  paste AI masks.
- Pasting settings onto many photos is faster, and several times faster on
  photos that already have edits.
- Smart Search analysis pauses while you browse or edit, so previews no
  longer wait behind it.
- Smart Search across All folders is faster when some folders are analyzed
  by Immage Accelerator and others on this computer.
- Memory card scans are faster.
- The disk cache uses one shared size limit, with a breakdown by type in
  Performance preferences.

Bug fixes

- Masks no longer lose their shapes when you edit a photo within a few
  seconds of the editor restarting.
- Masks with an AI object made in darktable keep it when you edit the mask in
  Immage. It is listed as "AI object (darktable)" and is not copied to other
  photos.
- sRGB exports in JPEG, TIFF and WebP carry an sRGB color profile. Photos
  from a camera set to Adobe RGB no longer look oversaturated in macOS apps.
- The Linux AppImage starts on older systems such as Linux Mint 21.3.
- Importing from a memory card straight to a NAS share on macOS works.
- A photo with its own color profile, such as a JPEG or a DNG, can be set
  back to it in Input Profile after trying another one; choosing it again
  used to fail.
- In Heal, choosing Blur while a Fill spot is selected, or Fill with a Blur
  spot, no longer turns the spot into the other kind. It changes the brush
  for new spots and clears the selection.
- Panorama Merge previews no longer show yellow-green patches where photos
  overlap.
- History restores custom AgX edits fully, including highlight brilliance.
- Removing a keyword applies to all selected photos.
- Smart searches with a minimum star rating work on Immich and Immage
  Accelerator folders.
- Returning to Grid view scrolls to the photo you were editing, even in a
  large folder that is still loading.
- Returning from Library to Adjustments shows the photo again, and new photos
  open at fit.
- Switching photos clears the previous image straight away.
- Notes are saved where darktable and Immage Accelerator can read them.
- Opening a folder no longer shows a photo-count pop-up.
- The Module order dialog names every module.
- Long History labels end in an ellipsis, and their buttons stay in view.
- Saved filters' checkmarks and reorder arrows display correctly.

## 0.48.0

Improvements

- **Better results on JPEGs and other non-RAW photos:** They no longer get a
  RAW tone mapper applied, so they open looking as shot. Immage also warns
  before a second tone mapper is turned on. JPEGs you edited in earlier
  versions keep their look; to get the new rendering, reset them (**Reset
  Photo** in Grid view, or **Start Over** in History) and edit them again.
- **Fill and Blur in Heal:** Heal now also has **Fill** and **Blur** spots, so
  you can even out skin tones and other color blotches on part of a photo. Fill
  paints a spot with a color (picked from the photo) or a flat tone, changing
  only the color by default so light and texture stay; set its strength, and
  limit it to a hue range to leave the rest of the spot alone. Hover over
  **Limit to color** to preview the matching areas, or click the eye to keep
  the overlay visible while you pick a color. Drag a box with the Fill color
  eyedropper to sample an average, then adjust the replacement Hue and
  Saturation. The eye beside Strength compares the Fill and Blur effect on
  and off.
- **Find searches the whole library:** Under **All folders**, Find's filter
  lists show every camera, lens, keyword, file type, month and exposure setting
  in your library, with photo counts. With a morfPhoto library, filters answer
  almost instantly even across very large libraries.
- **Move, copy and export into dated folders:** **Move to Folder…** and **Copy
  to Folder…** are in the Photo and right-click menus. Moves, copies and
  exports can sort photos into folders named from their metadata, such as
  year/month/day, in one step.
- **Module order in Advanced mode:** A new **Module order** button lets you
  drag modules to change the order they run in for a photo.
- **Smoother panoramas:** Panorama Merge evens out exposure, color and
  vignetting between photos, so skies no longer show bands where they overlap.
- **Expandable RAW+JPEG stacks:** Stacked pairs show as a layered thumbnail.
  Click the format badge to spread the pair out and pick or edit either file on
  its own.
- **Auto white balance on paste:** Choose **Auto on Paste** under White
  Balance in Copy Settings to calculate temperature and tint for each destination.
- **Your morfPhoto library, on this computer:** With Immage Accelerator on,
  Immage keeps a local copy of the server's catalog and keeps it up to date in
  the background. Folders open at once, stay browsable when the server or share
  is offline, and your own changes show straight away. **Preferences > Immage
  Accelerator** shows the sync status, with a **Resync** button.
- **Smart search uses your server's analysis:** Folders already analyzed by
  morfPhoto or Immich are not analyzed again on this computer, and Smart search
  asks the server for them. Preferences > Performance shows which source each
  folder uses.
- **Range mask previews:** Hover over Color Range, Luminance Range,
  Parametric or Depth Range controls in Masks to see the selection. Press
  **O** to show or hide the overlay in Masks or Heal.
- **Color zones curves:** Color zones in Advanced mode now has its hue,
  chroma and lightness curves, so you can shift, saturate or brighten chosen
  colors, on the whole photo or under a mask.
- **Edit several Heal spots together:** Use **Select spots** to change
  brush settings or delete multiple spots in one Undo step.
- **Zoom out past Fit:** Zoom out to half the size of Fit with the wheel, pinch,
  **⌘-** or the zoom slider. The Navigator has a new **1:2** button.
- **Confirm photo resets:** **Reset all** in Adjustments and **Reset Photo**
  in the Library grid ask before resetting edits. Check **Don’t show this
  confirmation again** when confirming to skip both prompts in the future.
- **More in Grid view:** Right-click to **Reset Photo** on edited photos, or
  **Show in Library** to jump to a photo's folder from search results or the
  filmstrip. **Copy…**, **Paste** and **Previous** now stay at the bottom of
  the panel.
- **See which graphics card edits use:** Preferences → Performance now opens
  with a **GPU** section. **Edit on the GPU** comes first and names the
  graphics card photo processing runs on, or says the CPU is used because none
  was found. The former GPU row is now **AI upscaling**, which makes clear that it
  only covers AI upscaling at export (on Linux, AI always runs on the CPU).
  The rest of the editing speed settings are now under **Previews**.
- **PhotoCraft and Helicon Focus in Edit In:** Send photos to PhotoCraft as
  full-quality layers, or to Helicon Focus (Windows and macOS) for focus
  stacking. The results come back into Immage to keep editing.
- **Drag past the photo's edge:** Mask shapes, Heal spots and guide lines can
  be dragged past the edge of the photo and snap back to it on release.
- **Search in Keyboard Shortcuts:** Type to filter the shortcuts list.
- **Export themes:** Preferences > General > Theme can export any theme.

Performance

- **Faster culling of edited photos:** Immage prepares an edited photo's
  culling preview in the background, including each photo you paste settings
  onto, and keeps edited photos' previews longest when the thumbnail cache
  fills up.
- **Lighter Grid browsing:** Stepping through photos in Grid view no longer
  loads the full RAW until you open a photo to edit.
- **Faster Immage Accelerator folders and thumbnails:** Folders and thumbnails
  are kept on this computer, so unchanged folders open without downloading
  again, and the first photos show while the rest load.
- **Very large folders no longer freeze Immage:** Opening a folder with
  tens of thousands of photos, or a whole library with **Include
  subfolders**, used to lock the window for minutes or longer. The grid
  and filmstrip now stay responsive while the photos are read, and a photo
  opened from your file manager in such a folder opens as soon as its folder
  lists it.
- **Large TIFFs no longer hold up other photos:** While Immage reads a large
  TIFF or DNG from another app, or a Panasonic RAW, other photos' imports and
  thumbnails no longer wait for it, so a folder with big edited TIFFs or
  panoramas fills in as fast as the rest.
- **Less reading from slow drives:** Opening most RAW photos reads the file
  from disk once instead of twice, and drawing the thumbnail of a panorama or
  HDR merge reads its file once instead of three times.
- **Merges carry a preview:** New HDR and panorama DNGs include a preview, as
  a camera's raws do, so their thumbnails appear at once instead of after
  reading the whole file, and other apps that show previews show them too.
  Merging takes a moment longer to make it.

Bug fixes

- **Profile pastes include the tone mapper:** Copying **Profile** carries the
  source tone mapper and AgX exposure range, so custom AgX presets transfer
  to compatible photos.
- Heal Fill can sample colors and pick a color range on cropped photos.
- Overwriting the files a folder move skipped no longer fails at random with
  "A transfer already uses one of these folders" right after the first pass.
- Moving or copying photos and folders onto NTFS and other FUSE drives on
  Linux no longer fails at the end with "Invalid argument (os error 22)".
- Export's size fields (long edge, width and height) and the Frame editor's
  numbers can be typed into again: typing 5128 no longer snaps to 16 at the
  first digit. Out-of-range values are corrected when you leave the field.
- On Linux with an AMD graphics card and both AMD's ROCm and Mesa's RustiCL
  OpenCL drivers installed, Immage now uses ROCm and the GPU speeds up
  editing; before, it could be left with no working GPU and run on the CPU.
- A photo saved over in another program, such as a TIFF saved again in
  PhotoCraft, now shows its new version when you open it again or refresh
  its folder, and HDR and panorama merges use it, instead of only after
  restarting Immage.
- Renaming a photo in the Library grid keeps it selected.
- Smart search no longer tries Immich, or reports that Immich failed, while
  **Use Immich** is off in Preferences.
- Culling no longer shows a photo as it was before you pasted settings onto
  it, reset it, or undid or redid a paste.
- Exporting photos that share a name, such as a raw and its JPEG or a
  virtual copy, with **Replace it** or **Skip it** no longer leaves some of
  them out; the second gets a number.
- Find's file type and **Serial not recorded** filters no longer return
  nothing.
- Moving or copying with only raws showing no longer takes the stacked JPEGs
  along; the confirmation lets you choose.
- An external drive or share that stops responding no longer stalls the
  library; Immage skips it until it answers again.
- The History card shows every step, and on Linux its rows no longer pile up
  below the card.
- Viewing an unedited photo no longer saves a sidecar or restarts Smart search
  analysis.
- **Start Over** no longer fails with "close the photo first" on the open
  photo.
- Slider tooltips in the Masks panel show the module they adjust.
- Immich menu items are hidden when Immich is not set up.
- The importer follows the current theme and shows newly added photos when
  reopened.
- An offline Immich or morfPhoto share shows with a red dot in Folders instead
  of as an empty folder.
- With morfPhoto set up, Immage no longer reads photos on network drives for
  Smart search analysis, which could make the app unresponsive on a slow
  connection.
- With morfPhoto set up, a folder whose server isn't answering and that has no
  local copy yet shows as unavailable instead of being read from the share.
- Thumbnails of unedited photos in a morfPhoto folder come from the server,
  on screen or not, instead of being checked and rendered from the share. When
  the server isn't answering, the copies Immage already has are shown.
- Reading a photo from a slow network share no longer freezes Immage: other
  folders, photos on your own drive and editing stay responsive meanwhile. The
  photos you open or scroll to are read before Smart search's and those off
  screen, which pause for a minute on a share found to be slow.

## 0.47.1

Improvements

- **Darktable 5.8 rendering:** Immage now uses darktable's code from the 5.8
  feature freeze. Keep photos edited in this release in Immage 0.47 or later.
  Earlier versions drop the saved white balance, input color and demosaic
  steps.
- Find opens in the Library grid from any view and focuses the search box.
  Filters expand inline one at a time, show their selections and can be
  cleared individually. The header counts active filters, and Reset clears
  filters and search text. Exposure settings use tabs, rating and color
  labels have clearer buttons, and long lists scroll. Saved filters and the
  photo count are at the bottom.
- Rename photos individually or in bulk from the Library grid. Preview the
  batch count and an example name built from photo info and sequence numbers.
  Edits and sidecars follow the new names.
- Drag whole folders onto another folder, including a NAS destination.
  Transfers run in parallel using your Library worker setting. Immage verifies
  the full copy before removing originals, and cached thumbnails and virtual
  copies follow the photos.
- Save, import, apply and delete Advanced module presets, including darktable
  `.dtpreset` files and presets on module cards inside masks.
- The lightbox toolbar uses icons for Camera previews, Keywords and Edit.
  The highlighted camera icon shows when Camera previews is on, letting you
  view embedded previews for edited RAWs at Fit. Use 100% detail to inspect
  the edited image.
- Advanced white balance adds a From image area eyedropper and replaces As shot
  to reference with Prepare data for color calibration. Color calibration uses
  white balance as the default illuminant for RAWs, so Temp and Tint follow it.
  Other illuminants lock unused white balance controls, and both cards warn
  about conflicting settings.
- Calibrate colors from a photographed ColorChecker or SpyderCheckr in Advanced
  Color calibration. Align the chart overlay, review the measured color error,
  and apply the computed illuminant and channel matrix.
- Clarity and Texture use darktable's new local contrast filter and can look a
  little different. Existing edits retain their settings, with Base detail
  adjusted to match the new filter.
- **Immage Accelerator (Experimental):** Browse and filter mapped network
  shares using the morfPhoto index and search unedited originals by description
  with NAS Smart Search. Immage falls back to file-based browsing when the
  server is unavailable. Expand NAS activity in Preferences to see scan
  progress, the on-disk thumbnail count and CLIP indexing coverage.
- The Advanced mode button shows a green dot when edits use modules that
  Simple cannot show. Hover over the button to see their names.
- Messages in the corners of the photo fade after 15 seconds unless hovered.
  Click a message to dismiss it immediately.
- Choose from five new built-in themes in Preferences, with all built-in
  themes ordered from darkest to lightest.

Performance

- For visible, unedited originals on a mapped share, use morfPhoto camera
  previews when Immage has no cached thumbnail and the server can supply one.
  Updated morfPhoto servers generate grid thumbnails that fit within 400 × 400
  pixels and use a larger embedded preview when more detail is available.
- The culling lightbox uses the largest embedded camera preview for unedited
  RAWs when available, avoiding a RAW render even if the preview is smaller
  than the lightbox.
- The culling lightbox decodes compatible unedited JPEGs directly from the
  main image at Fit size for faster sharp previews.
- Culling starts read-ahead sooner when the next photo is edited. Moving to
  a photo whose Fit preview is already loading reuses the in-progress preview,
  avoiding a second engine request and frame transfer.
- Clearing or rebuilding the local photo cache is faster for large libraries.

Bug fixes

- On Windows, moving folders from a local drive to a network share via a UNC
  path or mapped drive verifies the copy before removing the originals.
- The Windows installer now includes the certificates needed to download
  spektrafilm data from GitHub for Film Simulation.
- Color calibration uses higher precision for chart fitting and rejects
  invalid measurements before solving the calibration matrix.
- Browsing mapped shares through morfPhoto loads the folder tree without
  paging through the entire photo catalog.
- Profile, White Balance and other editor dropdowns use the selected theme’s
  inset color.
- Texture, Clarity and Advanced module cards follow the selected theme.
- NAS activity keeps counts and status text aligned as values change.
- Library filters stay active when you switch folders.
- The Keywords dialog opens in front of the culling preview and uses the
  standard dialog layout. The preview toolbar groups the filename and photo
  position separately from its controls and uses the editor’s zoom slider in
  the center of the bottom bar. Both windows close with an X icon.
- Find and Adjustments remember their widths, visibility and auto-hide pins
  independently.
- Photo transfers to macOS SMB shares that reject a full file flush now use
  the standard flush. Immage still verifies the copy before removing originals.
  When launched from Terminal, Immage logs the failed operation and path if a
  photo transfer fails.
- Find finishes indexing photos that have only numbered darktable XMP sidecars.
- Browsing photos keeps their cached Smart search analysis and avoids
  unnecessary background processing.
- Each Color Grading wheel drag is a single undo step, including on masks
  and in Advanced mode.
- Module cards under Masks in Advanced mode show darktable presets. Applying
  one keeps the mask, its blend settings and the module's on/off state.
- View > Culling Preview is enabled only when the grid shows a local photo.
  Full Screen Preview and other editor-only View commands are dimmed in the grid.
- Find's analysis icon now shows how many photos are really waiting for Smart
  search analysis, and no longer says every photo is analysed while some are
  still pending. It stays visible, dimmed, without the CLIP model, a still arc
  shows photos that are waiting but not being worked on, and Smart/Filename
  and Search in always stay on one line. Find checks for missing and offline
  photos in batches, even while analysis is paused. The count excludes those
  photos until they return, and a green check means no photos are waiting.
- After a similar-photo search, opening a photo no longer leaves an "Image
  query" box in the lower left that could not be dismissed.
- Buttons in the lower-left notices, such as Stop while searching, can now be
  clicked.
- Immich search no longer lists photos that are in the Immich trash; opening
  one used to show a 404 error.

## 0.46.0

Improvements

- Advanced mode: a Simple/Advanced switch (the stacked-cards button at the top
  of Adjustments) gives you darktable's full set of modules. Search them, use
  presets, add instances and masks, undo, and include them in Copy Settings.
- Smart search finds photos by describing them, such as "sunset on a beach".
  It runs on this computer and nothing is uploaded. To turn it on, open
  Preferences > General, find the Smart search (CLIP) card, press Download or
  repair for the CLIP model (about 608 MB), then choose Smart in Find. Until
  then Find searches file names only. Show more like this finds photos that
  look like one you pick. Analysis runs in the background and uses the CPU,
  which the card warns about.
- Culling preview in the grid: press F, use the toolbar magnifier, or choose
  View > Culling Preview. Rate, label, reject and keyword (K) photos, scroll
  to zoom, click for Fit/100%, Space-drag to pan, double-click to edit.
- The photo right-click menu has Rating, Color Label, Reject and Keywords
  entries with their shortcut keys shown, so you can rate and label photos
  without the keyboard.
- Grid mode is now Library, with its own icon on the rail that switches
  between the filmstrip and the grid. Thumbnail size has a slider, trackpad
  pinch or ⌘-scroll, and is remembered.
- Find replaces Search photos and the Filters popup: search words, where to
  search (This folder, All folders, or Immich) and every filter in one place,
  shown as removable chips. Edit status (any, edited or unedited) is its own
  filter, an icon beside the search box shows Smart search's background
  analysis (queued photos, paused, or done) and pauses or resumes it, and File
  type lists every extension (DNG, ORF, JPG and so on) under
  All RAW. Saved filters open from Load filter in Find's footer or with Alt+1
  to Alt+9 (Option on Mac).
- Drag photos onto folders to move them, or hold ⌥ (Alt) to copy; sidecars go
  with them. Right-click a folder for New Folder…, Show in Finder, or Remove
  from List.
- History can discard all edits and restart from New Photos defaults. Hold a
  panel's eye button to see the photo without that panel's edits.
- Y cycles through side-by-side and split before/after views. The toolbar
  button also offers Hold for before.
- The interface language follows the system's and can be changed in
  Preferences > General. French is the first translation.
- Lens Corrections adds raw demosaic methods and a Correction method choice
  (Embedded metadata or Lensfun database). Turning it on uses the Lensfun
  profile when the lens has one, and Preferences > Photos > New Photos sets
  the method new raw photos start with. Heal shows its source as soon as you press.
- The quick start guide is shorter and follows the work: Import from SD cards
  and folders, the Library for folders already on your computer (or drag them
  in), Edit, Advanced mode, then Export and Print together.
- Preferences > Immich path settings are clearer: Destination as Immich sees
  it, External library path and Folder on this computer. Blank fields show the
  value they borrow from the import destination, a warning appears when the local folder is
  missing or unreachable, and an example shows how a result opens or why it
  downloads.

Performance

- Reopening an unchanged folder is faster.
- A new Library workers setting in Preferences > Performance > Memory sets how
  many thumbnails are built and photos moved or copied at once.
- The window no longer freezes while checking an export destination or a
  dropped folder on a slow network share.

Bug fixes

- The Library column no longer stays scrolled past its end when a card such as
  History folds or gets shorter, leaving blank space below the cards.
- Delete Rejected Photos works on a network drive, and says the photos will be
  deleted permanently.
- A photo that fails to open no longer leaves the editor stuck, and clicking
  several photos quickly opens only the last one.
- In the grid, rating, label and reject keys act on the selected photos, and
  changes made while a folder loads are kept.
- Linux: opening a folder on a slow network share no longer pauses, and
  touchpad pinch zooms the photo, not the window.
- Windows: preferences are no longer sometimes lost at startup.
- Startup shows the grid until the first preview is ready, and non-photo files
  such as `.ACR` sidecars stay out of the grid.
- Opening a photo from the grid no longer shows the previous photo while it
  loads.
- The Presets hover preview no longer gets stuck on one preset.
- Basic's Auto works on a photo with Film Simulation or a converted negative.
- DNG thumbnails use embedded previews, and an undecodable photo gets a smaller
  preview instead of a blank thumbnail.
- The profile chosen in Preferences > Photos > New Photos now applies to new
  raw photos even when the New photos preset also holds a profile.
- AI Denoise no longer fails while its model is still downloading, and works
  on photos opened from Find results and Immich external libraries mapped to
  this computer.
- Invert on a mask that combines a color, luminance or parametric range with
  drawn shapes now inverts the range: a shape that subtracts cuts its area
  out of the inverted range instead of selecting everything around it, and
  a shape that adds keeps to the inverted range.

## 0.45.0

Improvements

- Film Simulation and Negative are numbered steps. Film and paper tiles show a
  preview of your photo, and Negative's later steps wait for the film border.
- Film Simulation opens straight into its steps, with a "Start from a preset"
  menu.
- Export to JPEG XL, lossless at quality 100, in 8 to 16 bit.
- If the engine crashes, Immage restarts it and reopens your folder, filter
  and photo as last saved.
- Advanced settings sit behind a sliders icon in each panel's title, remembered
  per panel.
- Masks: duplicate a mask, or duplicate and invert it, without its
  adjustments, and Reset Mask Adjustments.
- Masks: AI Background can be added to or subtracted from a mask, not only
  start a new one.
- Whites has a Highlight Brilliance setting under AgX, so bright scenes such
  as snow can brighten further before clipping.
- Preferences > General > Backup saves and restores settings, presets, looks,
  plugins and keywords as one .zip.
- A slow engine offers Wait or Restart, without closing Immage.
- One Memory setting in Preferences replaces three, sized from the computer's
  memory.
- Help > Create Support Bundle… saves a .zip for bug reports, with personal
  details replaced and every line reviewable. Nothing is uploaded.
- Settings are kept in one settings.json file, carried over from earlier
  versions.
- AI models install only if they match the files this version expects.
- The Immich API key is used only with its own server. Enter a redirected
  server by its final address.
- The importer reads and writes only the cards, drives and folders you chose.
  Earlier destinations other than the current one need choosing again once.
- Preferences › Modules lists tools in panel order.
- GUI benchmark reports identify the computer by an anonymous id, not its name.
- Hold Space and drag to pan a zoomed-in photo in any tool, including Heal and
  Masks.
- Heal's pointer is the brush circles with a small center dot, without a
  crosshair over the spot. Show spots (Always, Selected, Never) and H hide
  earlier spots while you retouch.

Performance

- Exports, merges, prints, AI Denoise and read-ahead give way while you edit,
  so renders take about half as long during an export.
- Immage opens a little sooner.
- The location map loads tiles faster and shows cached ones at once.
- Editing uses less memory, and the first edit after a pause is as quick as
  the rest.

Bug fixes

- Dragging a Detail, noise reduction or grain slider at Fit no longer softens
  the photo until release. Sharpening and Dehaze drags, a mask's Sharpening,
  Noise and Dehaze included, now keep full detail at any zoom.
- The side panel no longer stays scrolled past its end when its content
  shrinks.
- A failed save no longer damages the sidecar; a notice says why it failed.
- Film and paper hover previews are sharp at the photo's shown size.
- Subtracting an AI selection with holes, such as Background, from a mask no
  longer applies the adjustment to the selected subject outside the mask.
- Very large photos, such as 50 MP, no longer use more memory with each edit
  (since 0.41.0).
- Photos with file names of 241 to 251 bytes can save their edits again.
- Moving a photo to the Trash also takes its version sidecars when its name
  contains [, *, ? or a backslash.
- Asking for details of a photo no longer in the library, or previewing its
  export, no longer stalls the engine.
- Importing a damaged or non-image file no longer crashes the engine.
- Adobe RGB, Display P3 and ProPhoto exports to JPEG, TIFF and WebP embed their
  color profile.
- A failed export, such as on a full disk, leaves no partial file and keeps the
  file it was replacing.
- Frames with three or more borders, counting a fixed canvas, keep their order
  and size, and a small photo fills a large canvas exactly.
- A brush mask painted with a single click adjusts only that spot, not the
  whole photo, including masks saved by earlier versions.
- The preset for new photos applies to raws only, so JPEGs no longer get Lens
  Corrections on top of the camera's own. Preferences > Presets > Also apply
  to JPEGs gives them the preset too, without lens or raw-only settings.

## 0.44.1

Improvements

- Lens Corrections has a Lens drop-down under Enable Profile Corrections. It
  shows the lens matched from the file (Auto) and lists the lenses that fit
  the camera, so a lens the file does not name, or names wrongly, can be
  chosen by hand (raws that carry their own correction switch to the lensfun
  profile when you do). Type in its search box to filter: "12-32" finds the
  Panasonic 12-32mm.
- File, Edit, Photo, View and Help menus list Immage's commands with their
  keyboard shortcuts. On macOS they are in the menu bar; on Windows and
  Linux they are always in the window's title strip, adding no height.
  Help > User Guide opens the guide on the Immage website.
- Profile > Load AgX Preset imports your AgX presets from darktable or exported
  preset and style files, including compatible older AgX presets. Added looks
  stay in My Presets after restarting and can also be chosen as the profile
  for new raw photos. Delete AgX Preset
  removes imported entries while keeping existing photo adjustments; built-in
  profiles cannot be deleted. Deleting the default requires choosing a replacement
  for new raw photos.
- Color Range masks now offer Hue, a wider Hue Range, Minimum Chroma and
  Smoothness controls, with the mask overlay visible while adjusting them.
- Each mask in the Masks panel has a chevron that folds its list of shapes
  away, so a mask with many brush strokes no longer has to stay open while
  it is selected.
- Preferences > General lets you choose the Dark (default), Darktable Grey or
  Light interface theme, or import a custom theme from a JSON file. Themes
  apply immediately and are remembered; imported themes can be removed.
- Location maps expand over the photo area, support wheel zoom and offer
  place-name search with a Geoapify key saved in General preferences.
- Negative has independent Input Profile and Working Profile menus, including
  installed ICC profiles. Choose profiles before sampling the film; settings
  are saved with the photo and included in Negative copies and presets.
  Negative remembers the profiles you chose last: picking the film border on a
  photo still on its default profiles sets them as part of the conversion, so
  each frame of a roll no longer needs them chosen again. Photos with profiles
  already set keep theirs.
- Refined Preferences layout, spacing, descriptions, help tooltips and module selectors.
- Immage accepts a folder on the command line, as well as a photo: the
  folder joins the library and shows as a grid, as a folder dropped on the
  window does.

Performance

- Immage uses less memory without slowing editing. After 20 seconds without
  an edit, and sooner when the computer runs short of memory, darktable's
  caches give most of their memory back (about 2 GB for a 60-megapixel raw).
  Whole-image renders keep a smaller cache, and library thumbnails scrolled
  out of memory free it at once.

Bug fixes

- An adjustment made to a hidden mask now shows when the mask is shown again.
- Updated the importer's bundled SQLite to fix a database memory disclosure
  vulnerability, preserving existing import history.
- On Windows and Linux, the Keyboard Shortcuts sheet shows Zoom Out as
  Ctrl+- instead of "Ctrl-".
- Tool module menus, including Clarity and Texture, stay inside the window
  when opened near an edge, keeping their options reachable.
- AI Denoise and HDR Merge retain the camera's portrait or rotated orientation
  in their generated DNGs, so they open upright in other photo applications.
- Fit previews now use valid whole-pixel dimensions at fractional display
  scaling, avoiding render errors for some window sizes.
- Pasting settings, including Previous settings, recalculates AI masks for each
  destination photo while preserving local adjustments and manual mask parts.
  Older AI selections without saved tool information must be recreated once
  on the source photo before copying. Preset previews also preserve paste
  undo/redo when the photo already has masks.
- Windows installer packaging resolves the bundled UAC plugin and scope includes
  correctly when built on Windows.
- Quality and Balanced retain more fine detail and sharpening in settled Fit
  previews by processing at up to 3072 pixels on the long edge before display.
  Performance and drag previews keep their smaller sizes.
- Windows setup requests administrator permission only when installing for
  everyone. Just for me installs without elevation under
  `%LOCALAPPDATA%\Programs\Immage`; updates keep the existing scope and location.
- Windows setup no longer stops with an uninstall error when an earlier
  install for everyone lost its uninstaller. It removes the leftover entry and
  installs normally. Setup also tells older uninstallers which copy to remove,
  so upgrading a computer with both a per-user and an all-users copy no longer
  leaves an entry in Installed apps that cannot be uninstalled.
- Windows setup installs for everyone again after the administrator prompt.
  It could show a blank page and go straight to Finish without installing.
- Undo after Reset all restores the previous negative conversion and color
  profiles, including after reopening the photo.
- Lens Corrections now knows cameras added to the lensfun database since 2023,
  such as the Sony ZV-1; the bundled lens database was the old one from
  lensfun 0.3.4, so those photos got no profile correction. Each build now
  bundles the current database. On Linux, as in darktable, a lensfun
  database installed on the system is used instead; update it with
  `lensfun-update-data`.
- Hovering a grain amount or a B&W filter swatch now previews at the size the
  photo is shown, instead of a smaller render stretched over it, so grain no
  longer looks soft while you hover.

## 0.43.0

Improvements

- Preferences > Performance has three profiles by computer: Quality (full-size
  drag previews), Balanced (75%) and Performance (50%, smaller drafts for slow
  sliders, detail loupe on). Choosing one sets its defaults. All the individual
  settings, now including the Detail loupe, are under Advanced, and Reset
  returns them to the selected profile's. Performance no longer leaves out
  noise reduction and HSL while dragging, and Quality leaves out Grain,
  Texture and Sharpening like the others until release.
- Tools that can run on more than one darktable module (Contrast, Saturation,
  Highlights and Shadows, Clarity, Texture, Sharpening) have a small icon
  beside their name, also inside masks. Click it to switch the module for
  that photo or mask from a menu, or choose **Set as default** to make it the
  choice in Preferences › Modules. A green dot on the
  icon shows when another module of the same tool holds adjustments, and the
  menu marks each module that has them. This covers a photo opened with edits
  in several modules and edits left behind by switching, such as Contrast on
  AgX after moving to the contrast equalizer.
- Preferences has icons under the version in the sidebar that open Immage's
  homepage, Discord server and GitHub page.
- Preferences has an Overlay opacity slider under Overlay color, to make a
  mask's overlay on the photo more or less solid, with a Reset button.
- Dropdown menus, such as Profile in Preferences and the export and print
  options, open in Immage's own menu styling, matching the right-click
  menus, instead of the system's grey list. They look the same on macOS,
  Windows and Linux.
- Print has a Cells layout that puts the photos you have selected on the page
  in a grid, as a contact sheet does: 38 fit on a Letter page with the
  default margins, more continue on further pages, and each photo's file
  name can print under it. Set the border, the cells per page, columns and
  cell size; custom cells are spaced evenly inside the border.
- Zooming into an open photo no longer stalls while a folder is still
  importing or its thumbnails are being made. Editing comes first; folder
  reading and thumbnails wait for it.

Performance

- Linux on Wayland at a fractional scale: drag previews that were full size,
  100% Balanced previews and the whole-view preview of Texture, Clarity,
  Luminance NR and Grain, now render at the screen's scale like other drag
  previews, which makes those slider drags about 2.5 times faster on a 125%
  screen. Preferences > Performance **Fit frames at the screen's
  scale** does the same for the settled Fit frame; it is on by default.

Bug fixes

- A network share that stops answering in the middle of a folder no longer
  freezes Immage. Files that don't answer within 5 seconds are skipped, with
  the rest of that folder for 30 seconds, instead of holding up opening a photo
  or another folder for minutes.
- Print Cells shows the photos soft proofed when Soft Proof is on, and sharper:
  they are drawn at the size of their cells instead of as filmstrip
  thumbnails.
- The print page in the viewer has no drop shadow, and the Soft Proof badge
  is hidden while the Print panel is open, where its settings already say it.
- Shift-click in the grid and filmstrip selects the run from the photo you
  clicked last, so it works at the first attempt instead of waiting for that
  photo to finish opening.
  Holding Shift over the grid no longer arms the straighten tool.
- In a Before / After view, the busy spinner no longer spins forever. The
  before side was fetched again after every render whenever its size
  differed from the edit's, as with Transform or lens corrections.

## 0.42.0

Improvements

- Film Simulation, a new tool in the rail below the Zone System, renders a
  photo as a film stock exposed, developed and printed on a paper, or
  scanned, with darktable's spektrafilm. Its film and paper data (about
  12 MB) downloads on first use into darktable's own data folder. The panel
  has darktable's presets, film and paper menus, the main exposure, color,
  grain and halation controls, and the rest under Advanced. It replaces the
  tone mapper while it is on, and Export to Library saves a positive copy.
- Print, a new tool in the rail below Export (⌘P), prints the photo or
  saves it as a PDF with darktable's print code: printer, paper and media
  type, orientation, margins, photo size and placement, shown on a to-scale
  page in the viewer with the photo rendered in place, and color managed by
  the printer or converted with a printer ICC profile, perceptual or
  relative, with black point compensation.
  Printer profiles installed on the computer are listed, and others can be
  added. Soft Proof (S) shows the photo on screen as that profile prints
  it, with a gamut warning that marks unprintable colors cyan; the proof
  stays on while editing in other panels.
- The crop tool has an Auto button beside Rotate that levels the photo
  from its straight lines, with Upright's Level fit.
- Saturation can run on darktable's new saturation curve module, chosen
  in Preferences › Modules for photos and for masks. A curve editor with
  Saturation and Brilliance curves replaces the slider, changing colors
  by how saturated they already are.
- The Negative panel's Export to Library and Turn Off Conversion now sit at
  the foot of the panel, with DNG and TIFF buttons for the format. The
  preference they share is now called Generated positive format.
- Immage is built on a newer darktable development commit, master
  879067695e (5.7.0+1793). Masks are saved as darktable's flexi masks,
  and edits made with earlier Immage versions open with the same shapes,
  ranges and looks, rendering as this darktable renders them.
- Import selects like a file browser: clicking photos highlights them
  (⇧-click for a range, ⌘-click to add one), and checking or unchecking
  any highlighted photo applies to the whole group. Checkboxes are always
  shown, with Check all and Uncheck all buttons above the grid.
- Import opens a card's folders expanded down to its camera folders, so
  FastRawViewer's `_Selected` and `_Rejected` folders are one click away.
- Clarity and Texture use contrast & texture by default, globally and in
  masks; Preferences › Modules › Custom brings back local contrast and
  diffuse or sharpen. Photos that already use either keep their module.
- New raws open with Capture Sharpening off, and Reset all turns it off.
- A mask's Defringe always uses chromatic aberrations, like the global
  Defringe: Preferences › Modules › Masks no longer offers darktable's
  deprecated defringe module. Masks already edited with it keep their look.
- Heal sits above Zone System in the tool rail.
- The startup splash shows the new Immage logo.

Bug fixes

- ⌘Z and ⇧⌘Z work inside the crop tool: they undo and redo the angle and
  the turns and flips, and the crop rectangle turns back with the photo.
  Before, undo did nothing until the tool was closed, and after Done the
  first ⌘Z on an uncropped photo seemed to do nothing as well.
- Basic's Auto adds about half as much Contrast to a flat photo. Its
  Whites and Blacks already widen the photo's tones, and the extra
  Contrast on top often looked too strong.
- Switching from a folder on a slow network share to one on your own drive
  no longer waits for the share's photos to finish reading. Before, the new
  folder, and opening a photo, could wait a minute or more over wifi.
- With Detail loupe on, a mask's Presence group shows the 100% loupe,
  as the main panel's Presence does, and its point picker works over mask
  tools and handles.
- Reset all puts each tool back on the module chosen in Preferences ›
  Modules, instead of keeping the module the photo had used.
- Each right panel tool keeps its own scroll position and opens at the top.
- Turning a converted JPEG or TIFF negative back to a positive no longer
  switches exposure on when the photo had not used it.
- A focused menu keeps its arrow keys, Space and Enter: choosing a crop
  aspect with the keyboard no longer applies the crop.
- Opening a panel after scrolling another no longer leaves the new panel's
  top out of reach above the Adjustments list on Linux.
- The contrast equalizer draws its end points whole: the first and last
  points, and any point pulled to the top or bottom, were cut in half at the
  graph's edge.
- Clicking a slider's track to jump it (to +20, say) changes the photo at
  once; it could keep its old look until the slider was dragged a little.
- The End key takes the Temp slider to its warmest setting; it had left
  the slider where it was.
- Clicking a contrast equalizer point focuses it, so the arrow keys adjust
  that point instead of switching the channel menu.
- Transform's automatic corrections work on cropped portrait and rotated
  images instead of reporting that the working-space image is not at hand.
- On Linux, frames a killed or crashed Immage left in shared memory are
  cleared at the next start, and a full shared memory fails that render
  instead of crashing the engine; the leftovers built up until they could
  crash the engine and other applications, the desktop included.
- Look previews preserve the applied look's mask and blend settings, keep
  temporary masks out of the photo and refresh when mask geometry changes.
  Applying a look records its masks with the edit history.
- On Windows, a second Immage window no longer shares the first one's
  darktable library: its engine finds the library in use and stops, as on
  Linux and macOS.
- A JPEG whose metadata names no color space looks the same the first
  time it is opened as when reopened. Its first view used to be
  scaled slightly differently, and undoing a paste onto it did not restore
  that view.

Performance

- The first zoom in on a photo no longer waits for a render: once the
  photo is up and editing pauses, its 100% view renders in the background
  while it is fitted, and zoomed in the fitted view does, so zooming back
  out is immediate as well.
- With darktable 879067695e, Grain, and Clarity and Texture set to the
  contrast & texture module, run on the GPU with OpenCL instead of falling
  back to the CPU. On an Apple M4, contrast & texture takes 8 ms instead
  of 20 and Grain 11 ms instead of 181.
- Drag and settled previews convert finished pixels directly into their output
  buffer, avoiding an intermediate full-frame copy on all platforms.
- GUI benchmarks reduce sampler overhead by collecting process CPU and memory
  only for Immage's process tree, with less frequent discovery of new processes.
- Slider edits queued during a render can start their next preview as soon as
  that render finishes, avoiding an extra display-frame wait.
- Repeated cache hits update access timestamps at most once a minute, reducing
  metadata writes while keeping recently used thumbnails and originals cached.
- Export dialog previews encode JPEG in memory and use memory-backed transfer,
  avoiding temporary-container metadata and regular-file output.
- AI Denoise previews transfer their before/after buffers through memory-backed
  storage, preserving the full linear-float preview data.
- Generating library thumbnails uses memory-backed intermediate buffers while
  retaining the persistent JPEG cache for subsequent visits.
- Mask, range and zone overlays use memory-backed intermediate storage,
  avoiding regular temporary-file writes during overlay updates.
- Engine drag and settled preview frames use reusable memory-backed output
  buffers on Windows, macOS and Linux, avoiding temporary RGBA allocations and
  copies without changing resolution. Native tests confirm lower frame-output
  costs on all three platforms; slider latency gains vary by workload.

## 0.41.1

Improvements

- Paste Settings applies the copied groups to every selected local photo,
  including virtual copies, while keeping the active photo and selection.
  Looks retain their strength. One undo or redo restores the whole batch;
  failures report recovery and sidecar write problems.

Bug fixes

- Select Object correctly recognizes installed AI models, including downloads
  made during the current session, fixing loading errors and repeated downloads.
- Linux AppImages use compatible system WebKitGTK with GBM disabled on
  NVIDIA/X11, fixing the startup failure and slow rendering seen on Mint.
  Wayland and other GPUs keep bundled WebKitGTK 2.54.2. Automatic selection
  falls back to the bundle if needed; environment switches override the
  WebKit selection and enable or disable GBM.

## 0.41.0

Improvements

- Preferences > Modules adds Contrast equalizer as a Contrast option, replacing
  the Contrast slider with a draggable graph for luminance, chroma, edges and
  noise thresholds across coarse-to-fine detail bands.
- Preferences > Modules offers Contrast & Texture alternatives for Clarity
  and Texture, with the module's native controls in adjustments and masks.
  Medium and Fine details stay visible; an Advanced chevron reveals the
  remaining controls in both adjustments and masks. Existing defaults remain
  in place.
- Optional compact 100% loupes above the Detail and Presence controls show
  the same selected area. It defaults to off; enable it in General > Workspace. Use its point
  picker, then click the photo to choose the area; Escape cancels picking.
  Disabling the loupe also disables its rendering. Detail and grain drags
  preview the selected area directly when the loupe is enabled; otherwise,
  they keep the visible image at full preview resolution while dragging,
  including Texture, Sharpening, and luminance and color Denoise. Release
  updates the full visible view. Contrast and tone adjustments keep their
  normal whole-image previews.
- Panorama Merge supports JPEGs and other non-RAW photos, including mixed
  RAW and non-RAW selections, and saves an editable DNG beside the first photo.
  A preview above the projection choices lets you compare
  projections, see which one Auto chooses, and toggle Auto Crop to see the
  edges it removes before merging.
- Adjust Capture Time in the photo context menu or Metadata panel shifts
  selected photos by the same amount to synchronize camera clocks. Preview
  and confirm the adjustment before saving it to XMP sidecars; the context
  menu can undo the last batch. Photos without a recorded time are skipped.
- Metadata adds Location: enter coordinates or drop and drag a pin on an
  optional OpenStreetMap map, then Apply to save GPS information to the photo's
  XMP sidecar. Remove location clears GPS coordinates and altitude. Maps offer
  dark and standard styles and require no API key.
- Negative adds Export to Library to save a separate positive beside the
  original, with the conversion and current edits baked in and normal editing
  tools available. Preferences > General > Workspace chooses losslessly
  compressed DNG (16-bit float, the default) or TIFF (32-bit float).
- Filters adds a Rejected category with All photos, Hide rejected and Only
  rejected options. The selection counts as an active filter and resets with
  Clear all.
- Filters adds Camera body: distinguish identical camera models by their body
  serial numbers, independently of the lens, or find photos without a serial.
- Immich search results add Import Parent Folder to the right-click menu:
  add a locally available result's folder to Folders and browse its photos.
  The action appears only when Immich is configured in Preferences.
- Generated HDR merges, panoramas, AI denoise results, positive exports and
  the first result from a plugin open for editing automatically. Preferences >
  General > Workspace can disable this. Successful completion notifications
  close after 30 seconds, or immediately when Open or OK is selected.
- Preferences > Modules groups settings under collapsible Global and Masks
  sections that follow Focus mode; Alt-click keeps both open. Custom module
  choices are independent, including contrast equalizer for masks while using
  AgX globally. Existing adjustments keep their modules.
- Windows downloads now provide a single `.exe` installer, with a choice of
  installation for your account or for everyone on the computer.
- The user guide now includes compact screenshots of the workspace and Basic
  adjustment controls, with links to the full-size images.
- User and developer guides now cover all module choices, the contrast equalizer
  graph, detail previews, metadata editing and generated-photo workflows.

Performance

- Linux AppImages bundle WebKitGTK and JavaScriptCore 2.54.2 while keeping
  the Ubuntu 22.04 runtime baseline, including Linux Mint 22.x, on x86-64
  and ARM64. Fractional-scale drag previews remain supported.
- Detail and Presence loupes pause while browsing or selecting photos in grid
  view and refresh on return to the photo view, avoiding extra detail renders.
- Thumbnail loading follows the visible grid or filmstrip as you scroll,
  rendering on-screen photos before checking the rest of the folder.
- Deleting rejected photos removes their thumbnails immediately after
  confirmation while the files move to the Trash in the background.
- Preview layers reuse canvas allocations and already uploaded frames,
  skip unchanged placement updates, and defer navigator drawing to reduce
  work when an exact frame arrives.
- Histogram, scope and clipping calculations run in background workers,
  with a fallback where workers are unavailable. Histogram input copies
  wait until after drawing to reduce work on the window's main thread.
- The engine retains scaled preview checkpoints on the GPU for reuse by
  downstream edits. Three recent scaled checkpoints survive ordinary cache
  replacement, while upstream changes and memory cleanup still invalidate
  them. This avoids retaining full-resolution demosaiced GPU buffers.
- Slider drags avoid redundant panel updates. Histograms and scopes update at
  a reduced cadence during interaction and refresh on release. Slider drags
  and wheel gestures combine engine edits once per display frame and skip
  unchanged values, while release immediately submits the final edit.
- Opening folders reads TIFF-based RAW metadata from small prefixes where
  possible. Grid thumbnails read suitable embedded JPEGs directly and decode
  them closer to the grid size, reducing file reads and temporary memory.
  Other preview layouts retain the full-read fallback.
- Balanced previews add a 75% size. The tuner uses median timing from the
  middle 10–90% of frames, defaults to an 80 ms latency target, and groups
  setup, targets and recommendations with advanced comparisons folded away.
- Preferences > Performance adds a tuner that starts at full preview quality
  and finds the highest tested quality meeting your FPS and latency targets.
  Review its recommended changes, apply them, and verify with another run.
  Load a representative RAW and use your usual window size for useful results.
  Other performance settings support measured comparisons and relaunch
  verification; AI and thumbnail caches are excluded.
- GUI benchmarks now record CPU usage per core and process, RAM and swap,
  supported GPU/VRAM counters, and the busiest Linux threads to help identify
  single-thread bottlenecks. The dashboard shows resource use by step,
  frame pacing, UI stalls and rendering-path evidence.
- GUI benchmark diagnostics trace input-to-frame latency, render queues,
  engine mutex waits, module timings and raw checkpoint cache reuse and
  eviction. Reports include the build commit and tracked-change status;
  a bottleneck analysis tool helps interpret the collected traces.
- Preferences > Performance has a Window renderer choice: Automatic,
  Mesa or NVIDIA. Relaunch to switch paths, then run the GUI benchmark
  to compare them on the same build. Photo processing keeps its own
  GPU setting. Automatic uses the system default renderer on all GPUs,
  removing the forced Mesa override on NVIDIA.

Bug fixes

- Fix Windows engine linking with the bundled OpenCV used by HDR alignment
  and Panorama Merge.
- Fix conflicting Linux build dependencies for the bundled webview on x86-64
  and ARM64.
- Windows icon buttons use a consistent arrow cursor so toolbar icons no
  longer appear to overlap the hand pointer.
- Windows builds correctly detect the bundled static OpenCV libraries, enabling
  Panorama Merge and its projection preview. Builds fail if stitching is missing.
- Opening Crop preserves portrait orientation, so resizing from the top edge
  no longer snaps a vertical photo to a horizontal crop.
- HDR, RAW panorama and AI Denoise DNGs retain their format and color
  calibration metadata, so thumbnails display and the generated photo opens
  for editing in Immage and darktable.
- Reset All clears native module settings as well as sliders, including edits
  imported from darktable that Immage has no controls for. Legacy Filmic and
  Base Curve tone mappers switch off so they cannot compress highlights after
  Immage's tone mapper. The reset remains undoable.
- Histogram graphs give clipped black and white peaks their full bin width,
  keeping endpoint spikes visible in scopes and tone curves.
- Preview and final frames stay aligned on scaled displays when adjusting
  sliders, including 75% previews with odd pixel dimensions.
- Expanding a folder shows its subfolders without waiting for other expanded
  folders on slow or disconnected drives to finish loading.
- Closing Immage stops an unresponsive engine after five seconds, even if
  it never answers the quit request. On Linux, an Immage crash also stops
  its engine so it cannot keep the library locked and block relaunching.
- Folder reads report an error after 30 seconds without an engine batch reply
  instead of waiting indefinitely. Switching folders ignores the previous
  read's progress and results.
- Changes in Preferences > Modules apply to unused tools on the current photo
  when Preferences closes, without restarting. Tools with edits keep their module.
- Object mask backdrop ranges use double precision when read back to avoid
  intermediate overflow with large boost values.
- Opening a generated positive or other local result from an Immich search
  switches the grid to its local folder, so the new image is visible there.
  Generated images also retain their information while the folder loads.
- Crop corners respond to the first inward drag with a locked aspect ratio,
  including pulls that are mostly horizontal or vertical.
- Windows builds compile positive export with or without panorama support
  and with Exiv2 builds that use UTF-8 paths.
- Crop guides appear immediately when entering crop and selecting an aspect
  ratio, including on photos that have not been cropped before.
- Clipping overlays and histogram/scope updates discard results from
  replaced frames, including same-sized frames and GPU/CPU transitions.
  Old clipping overlays clear as their source frame changes.

## 0.40.0

This release comes early, for one bug big enough to have a release of
its own: in a big folder, editing a photo all but stopped while its
thumbnails were made. It is the last of the bug fixes below.

Improvements

- the folder tree's drive headings have a dot, green while the drive
  answers and red while it doesn't, as when a network share has been
  disconnected. Its folders show their subfolders again when it comes
  back
- Preferences' Cache card shows a bar of how much of its limit each
  cache holds, red once it is full and letting the thumbnails or
  originals not looked at longest go

Bug fixes

- a folder on this computer opens while a network share is
  disconnected: if a photo had been sent to Edit In on that share,
  every folder stayed at "Reading folder…" until Immage was quit and
  the share reconnected
- Immage no longer waits for ever on a network share whose server has
  gone away, or a disk that stops answering: opening one of its folders
  says it isn't answering after a few seconds, and the folder tree, the
  drive headings and thumbnails carry on without it
- a photo can be edited while a big folder on a network share is read:
  the filmstrip redrew after every photo or two the share gave, and
  sliders and zoom barely moved until the folder was read
- a photo can be edited while a big folder's thumbnails are made: with
  the filmstrip hidden, its thousands of cells were still laid out
  again at every change on screen, seconds each, and sliders hardly
  moved

## 0.39.1

Improvements

- a folder you've opened before shows its photos at once, even on a
  NAS: the thumbnails, ratings and labels from last time fill the
  filmstrip in their final order, and the filters work on them, while
  the folder is read again behind them. A photo changed since is
  updated when the read reaches it, and you can open any photo before
  then
- reading a folder on a network share asks the share less on macOS and
  Windows: the folder is listed, and its thumbnails checked against
  their files, without a request for each file
- Select Subject, People and Select Object leave less halo on a plain,
  vivid background such as water or blue sky: a new mask over one goes
  just over the subject's edge and stops at the background's color, so a
  bird over water lifted a stop shows almost no glow around it, and its
  rim keeps the lift, even where its own colors match the background.
  Over a busy, gray or pale background the mask is made as before. The
  shape's Fit to Background switch turns it off, to the outline it would
  have had
- on Linux, sliders answer sooner: a slider's change now goes to the
  engine with the frame it asks for, in one request instead of one for
  each tool it moves, where each request could take 20 ms or more while
  the window was drawing
- sliders early in darktable's pipe, such as Exposure, White Balance,
  Highlights and noise reduction, follow the mouse more closely while
  dragged: where darktable takes longer than 60 ms on a frame, the next
  ones render smaller, down to 70% each way, and the size is remembered
  for that slider's next drag. The frame after letting go is full size
  as before. Preferences, Performance sets the time and how small the
  frames may get, or turns it off
- editing runs on the GPU where there is one: a slider's frames while
  dragged, and the frame after letting go, come about one and a half to
  three times sooner than on the CPU, and look the same. Measured on a
  Mac M4 and on an NVIDIA RTX 4070 Ti SUPER under Windows and Linux.
  Preferences, Performance, Edit on the GPU turns it off, for a GPU that
  is slower than the computer's CPU

Bug fixes

- Auto in the Basic panel works again with editing on the GPU, the
  default since 0.39.0: it stopped with "the working-space image is
  not at hand". Picking a color or luminance range for a mask, the
  Zone System and Upright failed the same way
- AI selections give their memory back: after Select Subject, Immage
  held on to as much as 18 GB until it was quit. The AI models are now
  let go half a minute after the last selection, which takes no longer
  to make again
- O shows and hides a mask's overlay straight after a switch in the
  Masks panel, such as Invert, is clicked: until something else was
  clicked, the switch took every key
- the photo no longer shifts by a pixel or so when a slider is let go:
  the smaller frames shown while dragging were placed half a pixel or
  more off the full frame that follows

## 0.39.0

Improvements

- a folder you've opened before shows its photos at once, even on a
  NAS: the thumbnails, ratings and labels from last time fill the
  filmstrip in their final order, and the filters work on them, while
  the folder is read again behind them. A photo changed since is
  updated when the read reaches it, and you can open any photo before
  then
- reading a folder on a network share asks the share less on macOS and
  Windows: the folder is listed, and its thumbnails checked against
  their files, without a request for each file
- Select Subject, People and Select Object leave less halo on a plain,
  vivid background such as water or blue sky: a new mask over one goes
  just over the subject's edge and stops at the background's color, so a
  bird over water lifted a stop shows almost no glow around it, and its
  rim keeps the lift, even where its own colors match the background.
  Over a busy, gray or pale background the mask is made as before. The
  shape's Fit to Background switch turns it off, to the outline it would
  have had
- on Linux, sliders answer sooner: a slider's change now goes to the
  engine with the frame it asks for, in one request instead of one for
  each tool it moves, where each request could take 20 ms or more while
  the window was drawing
- sliders early in darktable's pipe, such as Exposure, White Balance,
  Highlights and noise reduction, follow the mouse more closely while
  dragged: where darktable takes longer than 60 ms on a frame, the next
  ones render smaller, down to 70% each way, and the size is remembered
  for that slider's next drag. The frame after letting go is full size
  as before. Preferences, Performance sets the time and how small the
  frames may get, or turns it off
- editing runs on the GPU where there is one: a slider's frames while
  dragged, and the frame after letting go, come about one and a half to
  three times sooner than on the CPU, and look the same. Measured on a
  Mac M4 and on an NVIDIA RTX 4070 Ti SUPER under Windows and Linux.
  Preferences, Performance, Edit on the GPU turns it off, for a GPU that
  is slower than the computer's CPU

Bug fixes

- AI selections give their memory back: after Select Subject, Immage
  held on to as much as 18 GB until it was quit. The AI models are now
  let go half a minute after the last selection, which takes no longer
  to make again
- O shows and hides a mask's overlay straight after a switch in the
  Masks panel, such as Invert, is clicked: until something else was
  clicked, the switch took every key
- the photo no longer shifts by a pixel or so when a slider is let go:
  the smaller frames shown while dragging were placed half a pixel or
  more off the full frame that follows

## 0.38.0

Improvements

- the Folders card tells drives apart: with folders on more than one
  drive, each drive is a heading over its folders, and a NAS share shows
  a network icon and its server's name, so a 2026 on the Mac and a 2026
  on the NAS no longer look the same. A folder on a share that isn't
  connected stays under its share, dimmed. Double-click a server's name
  or address to give it a name of your own
- reading a large folder and loading its thumbnails no longer slow down
  editing: zooming, sliders and resizing the window stay responsive.
  The folder is read and its thumbnails load while you edit, beside the
  photo's own rendering, so a big folder fills in without waiting for
  you to stop
- exports run in the background: the Export dialog closes as soon as
  the export starts, and you go on editing while it runs. The bottom
  left of the photo shows how far it has got, with Stop, and then what
  it did. Each photo is exported as it was when you clicked Export, even
  if you edit it meanwhile
- AI Denoise runs in the background too: you go on editing while it
  writes the DNG, and when it's done, Open at the bottom left opens it.
  The DNG has the edit as it was when you clicked Denoise
- AI selections (Select Subject, Sky, People, an object, Depth Range
  and the rest) no longer hold up editing while the model runs: sliders
  and zoom stay responsive during the seconds it takes to find the
  subject. A selection that finishes after you have moved to another
  photo is left out
- AI selections fit more closely: the outline follows the photo's own
  edges, such as a treeline against the sky or the rim of a subject,
  instead of rounding them off, so less of the sky is left out around
  trees and less of the background is taken in around a subject. Select
  Sky and the Landscape choices look at the photo in more detail, and
  take about half a second longer. A new Sky or Landscape mask starts
  with Edge Aware at 20, which takes in the sky between branches without
  a halo along the horizon, and its overlay shows once, as Edge Aware
  leaves it, rather than first without it. An adjustment on a selected
  subject or object no longer spills onto a band of the background
  around it, and still reaches the subject's own rim, such as a bird's
  crest or the edge of its beak
- HDR Merge: select bracketed raws and press ⌃H (Ctrl+H on Windows
  and Linux), or right-click them, to merge them into one DNG with the
  range of them all, using darktable's HDR merge. Auto Align lines up
  brackets shot handheld. The DNG is written beside the first bracket
  while you go on editing, with its progress and Stop at the bottom
  left of the photo, and edits like any raw
- Panorama Merge: select overlapping raws and press ⌃M (Ctrl+M on
  Windows and Linux), or right-click them, to stitch them into one wide
  DNG. Choose Spherical, Cylindrical or Perspective, or let Auto pick,
  and Auto Crop cuts the empty edges. The DNG is written beside the first photo while you go on editing, with
  each stage's progress and Stop at the bottom left of the photo, and
  opens like that photo's raw, with the lens corrections made. It is
  stitched with OpenCV, as darktable has no panorama tool
- Edit In › Macro Studio, for focus stacking: select a focus bracket,
  right-click and choose Edit In › Macro Studio. The stack opens in
  Macro Studio to check and retouch, and when you save it there it
  comes back beside the first photo and opens, even if you save it after
  closing Immage. Set it up in Preferences › Plugins, sending the raws
  (the stack comes back as a raw DNG) or 16-bit TIFFs with the edit
- Linux on Wayland with fractional scaling (125%, 150%, ...): sliders
  update about twice as fast. Such a window is drawn at 200% and shrunk
  by the desktop, and the photo was rendered for the 200% while a slider
  moved; it is now rendered for the screen's own scale, which shows the
  same. The photo after you let go is as sharp as before. Preferences ›
  Performance › Editing › "Drag drafts at the screen's scale" turns it
  off

Bug fixes

- AI Denoise's small photo shows the part being previewed again: the
  box was drawn far too large, over the dialog and the photo behind it,
  instead of on the small photo
- a new photo with the name of one deleted from the same folder, such
  as a panorama or HDR merged again, no longer comes back rejected and
  with the deleted photo's edit
- picking another folder clears the grid at once: on a NAS, the last
  folder's photos stayed on show for seconds while the new one was read
- Edit In's Results folder is looked in again: a DxO PureRAW set to
  save somewhere other than beside the photo or its DxO folder had its
  DNGs never come back
- the overlay of a selected subject or object has a smooth edge when
  zoomed in, rather than one in steps, and shows the mask's soft edge
- Linux: the filmstrip and grid keep their thumbnails once a photo is
  open, where they went blank, all but the open photo's
- Linux: Immage's engine stops as soon as it is asked, where it was
  stopped only after five seconds, when quitting Immage
- a photo with no capture time, such as one from a camera whose clock
  battery was flat, is placed in the filmstrip, and in the Filters'
  Captured dates, by the date its file was last changed. It went to the
  end, and was left out of every date range

## 0.37.0

Immage is in alpha. Large changes are made often, from one release to the
next, so keep copies of photos you care about, and expect parts of the
interface to move.

Improvements

- exports leave out the camera's and lens's serial numbers, which sites
  such as Flickr show to everyone. The export dialog's Privacy section is
  now Metadata, with a box for each part of what a file carries: camera
  and lens, serial numbers and owner name, location, title and caption,
  keywords, and darktable's edit history. Presets keep the boxes
- the navigator stays the same size whatever the photo's shape: a
  portrait photo no longer makes it tall enough to push the panels
  below it down
- the crop frame is easier to take hold of: its corners can be grabbed
  further out, and an edge anywhere along it rather than only at its
  middle bar
- on the Mac, the first click in Immage while another app is in front
  goes to the photo or control under it, rather than only bringing
  Immage to the front
- film negatives: the Negative panel, on the film strip button in the
  rail, turns a photo of a color or black and white negative into a
  positive with darktable's negadoctor. Pick the film border, then the
  photo area, and the rest is set for you; each control has an
  eyedropper of its own. A converted negative turns off Temp, Tint,
  Exposure, Whites, Blacks, Dehaze and the tone mapper, which work before
  the inversion, after a warning, and runs Contrast, Saturation,
  Highlights and Shadows after it. Copy Settings' Negative group converts
  a whole roll from one frame
- the crop frame and its grid, and the other guides over the photo, have
  a thin dark edge, so they show on a light photo or a White canvas, and
  Preferences › General › Guide color sets their color: white, yellow,
  red or your own
- the toolbar's file type button is now Filters, which narrows the
  folder by file type, camera, lens, keywords (a keyword includes those
  under it), capture date (or a recent span, year or month), ISO,
  aperture, focal length and shutter speed, then shows the result in the
  grid. Each list holds only what your other choices leave: pick a camera
  and Lens lists the lenses used on it. On Immich results it holds the
  search's filters, which were under Advanced on the Immich card, and the
  stars filter the search too, so they cover all of Immich's photos and
  not only those loaded
- Preferences has a Performance tab, with the settings that were spread
  through General: Preview, the frame and disk caches, AI acceleration,
  the performance overlay and the GUI benchmark
- new in Performance: darktable memory, how much of the computer's memory
  darktable may take; Thumbnail memory, which caps what the library's
  thumbnails hold (a large folder could take gigabytes); and Read ahead,
  how many photos, ahead and optionally behind, are decoded while you edit
  so the arrow keys open them sooner, up to three at once
- a Frame cache setting, in Preferences › Performance under Memory,
  sets the memory kept for frames already shown, so zooming back out or
  returning to a view needs no render. On a 4K screen or larger it
  starts at 512 MB, double what 0.36.0 kept
- the Zone System's zones, and the overlay of a Color or Luminance Range
  mask, show as soon as they are ready, rather than after the render of
  the whole photo that follows an edit, which could take several seconds
  zoomed in
- H steps the scope over the photo's histogram: histogram, waveform, RGB
  parade, vectorscope, and waveform with vectorscope; ⇧H steps back
- opening another photo from Masks, Heal or the Zone System returns the
  right-hand panel to the adjustments; Presets stays open
- a mask made by an AI selection shows its overlay straight away, so
  you can see what was selected, until you press O or move one of its
  sliders
- a mask's handles and guides show while the pointer is over the photo,
  and step aside while it is over the panels, so the adjustment can be
  seen
- Whites reaches much further under AgX: it also brightens or darkens the
  photo's brightest tones, as a mask's Whites does, where it only reshaped
  the top of AgX's curve. Photos edited before keep their look until Whites
  is moved
- Clarity is fine near zero: ±1 already flattened the photo's contrast,
  more than ±10 did, and now each step adds a little. ±100 looks as
  before, and photos edited before keep their look until Clarity is moved
- Lens Corrections has Hot Pixels, which removes the stuck and hot
  pixels of long exposures and high ISO, with Strength and Threshold;
  raws only, and off until turned on
- the Export dialog's preview renders several times faster on an edited
  photo, and shows again at once a frame or preset you have already
  tried; under it is the name the file will be exported with, not the
  original's

Bug fixes

- zoomed in, moving or reshaping a drawn mask shows it in its new place;
  since 0.36.0 the view could keep showing it where it had been, or not
  at all
- after a quick slider move, zoomed in especially, the photo sometimes
  stayed soft until the next change or zoom; it now always renders sharp
  once the slider is let go
- Compare works from the grid: it shows the two photos side by side, and
  with two photos selected, compares them, the first opened for editing
- hiding a mask with its eye no longer makes it vanish from the Masks
  panel after the import screen has been opened; the mask was never
  deleted, and shows again in this version
- Crop, Masks, Zone System and Heal in the tool rail no longer go dim
  and stop responding while a photo is open, as they could when the
  folder shown no longer listed it
- the History card's rows are no longer at times drawn over each other
- Before/After shows the Before at the same size as the After on a
  photo with lens corrections or Transform; before, it came out larger
- HSL / Color acts at the colors its bands are named for: Blue on blue,
  which Purple used to gray, and Green on foliage. Saturation -100 turns its color
  gray and no more, where -50 already did and -100 grayed the colors
  around it too, so with Blue at -100 Aqua did nothing to the blues
  between them. Luminance and the B&W Mix at -100 darken a vivid color
  without turning it black. The same goes for HSL on a mask, and for
  saved presets, whose values are brought to the new strength. Photos
  edited before look as they did; their HSL sliders can read spread over
  neighboring bands, or past the end of a slider

## 0.36.0

Improvements

- Immage opens at the size and place it was closed at, and maximized if
  it was. On Linux under Wayland the size is kept but the desktop places
  the window
- the filmstrip and the grid show a folder's photos in the order they
  were taken, rather than by file name
- zooming is twice as quick, and a click, key or navigator zoom renders
  the sharp view while it zooms, so it is ready sooner. Zooming back to
  a view shown before, with nothing changed since, shows it at once.
  Zoomed in, the whole photo is kept sharp once rendered, so moving
  around it shows no blur and needs no wait
- switching between Before and After, undoing, or putting a slider
  back where it was shows the photo at once when it was shown that way
  before, zoomed in too
- a photo shows its thumbnail as soon as it is opened, rather than the
  photo before it, and the arrow keys' next photo is read ahead while
  the current one is open, so a compressed raw (an Olympus ORF, for
  one) opens about 0.3 s sooner

Bug fixes

- on Linux, an AMD graphics card with only AMD's ROCm OpenCL driver
  installed is used again for the whole-photo render and export; since
  darktable 5.6 it was left out unless Mesa's RustiCL driver was
  installed instead, and with ROCm 7.1 darktable's OpenCL code did not
  build, so Immage ran on the CPU alone
- on Linux with Mesa's RustiCL OpenCL driver and AMD's ROCm both
  installed, Immage no longer shows empty folders and a blank photo: its
  engine stopped at start while checking ROCm for AI acceleration, which
  the Linux build cannot use
- in Before/After's left and right split, the After label lines up
  with Before instead of sitting lower

## 0.35.0

Improvements

- the Tone Curve's Parametric sliders are named as in Basic and run light
  to dark: Whites, Highlights, Midtones, Shadows and Blacks. Midtones is
  new, and bends the middle of the curve. Curves made with the earlier
  sliders open with the same settings under the new names
- the Zone System's Color mask takes an object as well as Sky, Rocks,
  Vegetation and Subject: + Object, then drag a box around the object on
  the photo or click it, and the AI outlines it. Each object gets a
  button of its own, Object A, Object B, and so on
- the History card's rows of the opened edit have buttons on hover: a
  module added in darktable can be switched off or deleted, and one
  behind Immage's sliders reset, each as one undo step
- Preferences › New Photos has Exposure compensation: every new raw
  starts brighter or darker by the amount set, +1 EV for instance, while
  Basic's Exposure still starts at 0 and adds to it. Auto allows for it,
  and each photo keeps the amount it started with. Off by default
- Basic's Auto sets Blacks more gently: about half as far as before, and
  not at all when a photo's darkest parts are close to black already. A
  photo with nothing dark in it, such as a plane against clear sky, keeps
  its blacks; before, Auto darkened the sky to navy
- Post-Crop Vignetting's Amount no longer shows the vignette's guides
  while it moves, so the photo can be judged without them. Midpoint,
  Roundness and Feather still show them, and so does the pointer over
  the photo

Bug fixes

- O and the eye in the Masks panel hide the red overlay while a brush
  adds to or subtracts from a mask; before, the overlay stayed on until
  the brush was put down with Esc, whichever mask was selected. Moving
  one of the mask's sliders now also hides it, until the next stroke
- on Linux, installing an update from the banner no longer stays on
  "saving the edit and installing…" for good; an engine slow to stop is
  stopped after a few seconds, and an install that cannot finish says so
  and offers the release page. The update from 0.34.0 still runs
  0.34.0's installer, so on Linux it may stop there once more: download
  the AppImage from the release page instead

## 0.34.0

Bug fixes

- Color Range and Luminance Range masks work on JPEG and TIFF photos;
  before, picking a color failed with "the image is not in RGB at the
  mask stage", and the range's overlay never showed
- a range mask's overlay no longer streaks across the photo after
  zooming in to 100% and back out
- AI masks and AI Denoise download their models on Linux systems without
  curl or unzip installed, such as Arch and CachyOS, which have no unzip;
  before, the download or the unpacking failed
- an AI model left half installed, such as by an install cut short, is
  downloaded again the next time it is used; before, Select Object, the
  other AI masks and AI Denoise failed with "cannot load the model" until
  Immage's data folder was deleted
- on Linux, sliders respond several times faster when other programs are
  busy, such as on a system drawing in software without its graphics
  driver; before, a slider like Clarity could take over a second a frame

## 0.33.0

Bug fixes

- Sharpening's Masking and Noise Reduction's Detail change the photo as
  they are moved; before, the change showed only once the photo was
  opened again
- Remove Chromatic Aberration in Lens Corrections works; before, the
  correction stayed on whatever it was set to. On a photo edited in an
  earlier version, switch it off and on again for it to take effect
- a mask's Dehaze removes haze on every photo; before, a positive amount
  did nothing on some. A mask made in an earlier version keeps the old
  behavior: draw it again
- moving a slider on a mask just drawn no longer stops the photo from
  updating until it is opened again

## 0.32.0

Bug fixes

- a mask's Highlights, Shadows and Whites sliders now change the photo;
  in 0.31.0 they moved but did nothing
- a mask's Defringe works on photos whose Defringe is set to the defringe
  module in Preferences › Modules
- a mask's Color Grading highlights luminance no longer shows up as its
  Whites when the photo is opened again

Improvements

- drag a photo onto the window to open it, or a folder to add it to
  Folders
- subfolders in the folder tree can be hidden, and stay out of Include
  subfolders
- undo, redo, before/after and compare move from over the photo into the
  toolbar, beside a new Grid button
- the grid's columns widen to fill the row, and the grid makes room for a
  side panel shown over it rather than hiding under it
- the canvas color is picked from swatches in Preferences
- a progress bar while the engine starts, which can take 20-30 seconds on
  a slower computer or the first start after an update

## 0.31.0

The first public release of Immage, with builds for macOS (Apple Silicon),
Windows and Linux.

- the panels of a mainstream raw editor on darktable's engine: Basic, Tone
  Curve, HSL / Color, B&W Mix, Color Grading, Detail, Lens Corrections,
  Transform and Effects
- masks: brush, linear and radial gradients, color, luminance and depth
  ranges, and AI selection of the subject, the sky, people and more
- Heal and Clone spots, presets, film looks, export to a folder or an
  Immich album, and an import screen for memory cards
- edits are darktable XMP sidecars: darktable of the same version
  (5.7, its development branch) opens them and renders them the same
- Immage checks for new versions and installs them from inside the app
