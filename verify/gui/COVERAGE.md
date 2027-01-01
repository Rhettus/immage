# GUI coverage ledger

The target is every slider, menu, module and option, including fixes recorded
in Git. This is an incremental suite, not complete coverage. `inventory.json`
expands the editing manifest into 19 panels and 375 control declarations plus
global/mask module choices. All declarations start **pending**: merely appearing
in source or being discovered at runtime is never a GUI pass. Non-manifest
preferences, dialogs, library menus and service workflows must also be covered.
Regenerate with `node verify/gui/inventory.mjs`; check drift with `--check`.
This imports pure manifest/math code using Node >= 22.18, without launching an app.

## Implemented cases

| Case | Checks | Verification status |
|---|---|---|
| edit-in-choice (expanded) | 0.52.0 Edit In chooser: labelled radios, keyboard navigation, Escape/Cancel and copy/original launch; inline refusal reasons and warning chips; saved defaults and Alt override; shared, read-only, symlinked and hardlinked TIFF refusals; read-only destination and launch-time recheck | Written, not yet run. The earlier single-photo chooser passed live (run 2026-12-14T22-28-55.818Z_10057fcf_67b8c794); the expanded spec needs a fresh run |
| edit-in-refresh | 0.52.0 Edit In copy handoff and result grouping beside the original; an atomic external save over the existing result refreshes the open photo's pixels and Metadata dimensions through the real document watch; a new file arrival refreshes the folder without losing grouping | Written, not yet run; runs alone; needs the layered TIFF, the test launcher and ImageMagick (`magick`) |
| edit-in-plugin-prefs | 0.52.0 Preferences > Plugins: recognized PhotoCraft, Macro Studio and DxO PureRAW cards, configurable defaults and offered modes, Reset to preset, custom RAW/Focus/Raster/Generic strategies, chooser previews, persistence and removal | Written; rerun in progress after harness-only discovery/label/selector fixes; runs alone with isolated HOME and profile (seeds plugins.json between restarts) |
| edit-in-plugin-add | 0.52.0 Preferences > Plugins > Add Program on Linux: recognized and custom discovery, names and duplicate paths, strategy suggestions, keyboard radio navigation, add/cancel status, focus jump, duplicate refusal, saved plugin state and Add staying in view with a long program list (#162) | Passed 2026-12-23T01-05-39.647Z_4dc69a89_f34dc78e; runs alone with an isolated HOME (disposable `.local/bin` and `.desktop` candidates); macOS/Windows discovery needs platform fixtures |
| edit-in-program-choosers | 0.52.0 Edit In program menus and choosers: row hints and disabled reasons, Helicon/custom Focus Stacker modes and Auto DNG, Macro Studio Alt override and failures, DxO PureRAW original/copy handoffs, custom RAW/Raster/Generic programs, PhotoCraft layers, destination rechecks and launch arguments | Written, not yet run; runs alone; three distinct corpus RAWs, a layered TIFF, eight seeded programs and launch recorders |
| import-backup | 0.52.0 Import > Destination > Also copy to a backup folder: label and hint, off/on/off select visibility, placeholder and Browse… options, the adjacent browse button, and the recorded Import button state | Written, not yet run; toggle/select smoke only — the native folder chooser, the actual backup copy and the canImport backupRoot term are not asserted here |
| library-index | 0.52.0 Local Library Index: folder icons and hover add action, index progress popover, Pause/Resume/Stop, folded-card status, stopped state, remove-source cancel/confirm, partly indexed state, monochrome badges, All folders/Index only ordering and read-only photo folders | Written, not yet run; runs alone; disposable small folders plus 100,000 hard links in a second seeded root, fresh catalog |
| local-search-index | 0.52.0 Local Find over the Library Index: a never-opened folder is absent before UI indexing and found afterward; a corrupt-header photo is found by name with its sidecar rating | Passed 2026-12-19T05-21-56.361Z_70ec8fa1_4dee71b7; runs alone; JPEG fixture plus a never-opened subfolder with one good and two corrupt-header copies and valid XMP sidecars |
| statistics | 0.52.0 Statistics in the right-hand Library header: charts render, maker filtering and clearing, Open N in grid, Back to Statistics, Done/Escape and the results-bar close button, previous-folder restoration, and on-demand top-image thumbnails for photos the grid has not shown | Passed on 0.53.0; any JPEG, 12 varied-EXIF photos and 36 filler copies made by `statisticsFixtures`; requires exiftool |
| segmented-aria, focus-rings, keyboard-readout, curve-keyboard, modal-focus-trap, tooltip-escape | 0.52.0 UI interaction cases (a8156d6f, 8c812b9c, c7ff144b, 609e8740, 59eaee72): SegmentedControl tablist/radiogroup roles and arrow-key navigation, the unified `:focus-visible` ring, slider readout Enter/Space typed entry and Delete/Backspace reset, point-curve arrow/Shift/Delete editing, the shared modal focus trap, and tooltip-first Escape | Written, not yet run; any fixture; Linux WebKitGTK only |
| segmented-fit-de/en/es/fr/it/ja/pt, navigator-zoom | Eighteen selector groups covering Basic/inline choices, Heal/Fill/Blur/Show spots, color ranges, parametric channels, Navigator zoom, compact Auto Cull sort, Support Bundle tabs and Perf HUD tabs; computed tray/pill style, catalog labels, text and scroll overflow, overlap, containment, wrapping, ARIA and pin right-edge/order | All seven languages passed all 18 groups with no blocked coverage, errors or CSP violations on Linux ARM64 system WebKitGTK 2.54.2, app `41d739dc7ead142dbcbe0da6e40b7eb033e3253d6287f0cc775f0b3c0c2c6be1`, deployed engine `573acb0f96734666873de8ec346bd5bc9d849b822cfa60e68d760fa8a50dd281`. Navigator docked/pinned width sweep passed in `2026-12-21T02-23-31.569Z_57ebc9cf_b4ff97f2`; per-language run IDs are recorded in `suites.mjs` |
| hit-targets | 0.52.0 UI interaction case (8c812b9c): the targeted small icons (histogram clipping, module switches, Preferences help, Advanced card reset/menu) have at least 24px computed hit areas and hit-test throughout their computed shapes; visible text-node rectangles do not overlap, clipped text recorded separately | Passed at HEAD 2e68bb78 in run 2026-12-19T07-44-24.640Z_2e68bb78_4f4d5e54; all size/inside-shape hit assertions passed and formatting overlaps were empty. Clipped Highlights/Advanced labels and rounded outsideShape samples were recorded separately |
| clipping-mode | Both histogram clipping menus, RGB and luminance highlight overlays, left-click and J toggles, Escape and saved mode after restart | Passed at HEAD 2e68bb78 in run 2026-12-19T07-47-19.856Z_2e68bb78_a0e7eabd on Linux ARM64 system WebKitGTK 2.54.2, 1706×911 |
| thumbnail-backgrounds, preset-error-copy, job-notices | 0.52.0 UI interaction cases (4e27afe5, 65a89a14, b64120e5): distinct computed unselected/selected/active thumbnail backgrounds and the selected inset ring; a real preset save failure shows the clarified copy; a real completed export produces a role=status job notice that fades on the real timer and is removed after the 400 ms fade | thumbnail-backgrounds written, not yet run. preset-error-copy passed 2026-12-19T05-20-33.717Z_70ec8fa1_7ccfaef0 with a real permission-denied save failure. job-notices passed 2026-12-19T05-21-11.469Z_70ec8fa1_91d4a7a1, including the real fade/removal timer and exported file. Each runs alone |
| colorcalibration-cat, colorcorrection-grid, lowlight-curve | 0.52.0 Advanced cards (ef0fe43a): Color calibration CAT custom illuminant hue/chroma with the intentional 300% hard maximum, Color correction 8x8 Lab a/b grid with wheel/keyboard editing, Lowlight vision six-node transition curve with the intentional 1/6 initial pull radius. CAT and Lowlight also require no text overlap or clipping | All passed at HEAD 2e68bb78: CAT run 2026-12-19T08-03-47.183Z_2e68bb78_a91b5071 (300% and overlaps/clipped empty), Color correction run 2026-12-19T08-07-04.609Z_2e68bb78_19cecd2a, Lowlight run 2026-12-19T07-06-05.236Z_2e68bb78_da5dc933 (1/6 radius and overlaps/clipped empty) |
| crop-discard-on-grid | 0.52.0 an unapplied draft crop is discarded when G or the Library toolbar button switches to Library view; the grid opens and the photo pixels remain unchanged | Written, not yet run |
| heal-native-forms | Heal/Clone preserves darktable-native Retouch forms (e709f360): imported circle and brush forms project as pins, ellipse and path do not, edits keep every native form and the saved sidecar retains them | Written, GUI run pending; `--fixture retouch-native` and `run.mjs` generation are integrated. `verify/gui/support/retouch-native-fixture.py` generates a 1200×800 TIFF/native XMP and headlessly verifies four forms, projection, write preservation and non-vacuous render regions |
| generative-remove | Heal Generative remove: icon/label layout and workflow-specific hover help; installed-model setup visibility; removal-brush strokes that make no Heal spot, with erase, Undo and the covering-spot message; real brush and SAM object previews at viewer-following resolution; AI detection adds to the selection and waits for explicit Remove before LaMa; Back to selection, clicking a selected object away with Undo, and Clear selection without ordinary-render/history/sidecar/edit-log changes; in-flight stale-reply rejection; JPEG Apply with exact retained mask, derivative open, preserved source/history and a real subsequent Exposure edit | **Passed with the one-button panel** in run `2026-12-24T14-13-17.561Z_b44256ab_df6c8f2d`; the removal brush passed in run `2026-12-24T07-27-28.026Z_e3b011a7_ce938c3b`; the earlier flow passed in solo run `2026-12-20T21-27-48.797Z_16f9aec0_cbc193dc` on Linux ARM64 system WebKitGTK 2.54.2. App SHA-256 `6892247827df02012dc452903e7205fa05806b4738bbcdbef4994aab5a092bd4`; deployed engine `76ea7bc36a093b40a3930131f9c1d20a7f195e2ba5b453c447b7c5dac7bcae04`. Counted selection, Hide/restore with identical mask, invalidation/stale replies, exact Apply mask, one derivative with six History rows and a real Exposure edit passed. Zero runner errors/CSP violations; fixture unchanged. Exact bundled JPEG and staged models/ORT; other photos and platforms not covered |
| generative-remove-raw | Calibrated PC160631.ORF multi-object removal: two real clicks accumulate counted outlines without LaMa; one explicit Remove sends one combined 0.5%-expanded raster covering both birds; changed pixels and fill RGB are checked at each bird; `enhance_apply` reuses the exact mask and writes `PC160631-enhanced.dng`; its Applied removals entry, mask and Undo removal control are checked (not clicked: the last-enhancement question is a native dialog); reopened pixels and unchanged source bytes are checked | **Pending fresh GUI run** on the rebuilt shared-DNG app. The prior `-removed.dng` flow passed in `2026-12-20T21-25-37.365Z_16f9aec0_5e09ee66` on Linux ARM64 system WebKitGTK 2.54.2; that run does not validate the current output path or new undo UI. Exact fixture SHA-256 `5fc43fcad2c871e43284fe0134acf91eae2525f1f898f5bc1da8ad1859aa702d`; other RAWs, GUI brush removal and platforms not covered |
| shared-enhance-raw | One configured Bayer or X-Trans RAW: AI Denoise creates `<stem>-enhanced.dng` at Amount 40; reopened dialog shows 40; changing Amount updates the same DNG path/imgid; a real removal-brush preview and Apply add one removal to that DNG; undo removes only the removal and keeps Amount 55; the dialog then offers Undo Denoise | **Passed with the removal brush** in run `2026-12-24T07-32-44.950Z_e3b011a7_6146e945`, again on Bayer in `2026-12-25T16-57-09.674Z_438d0f43_17f88306` and on an X-T3 RAF in `2026-12-25T16-59-12.253Z_438d0f43_fa639eba`; the earlier flow passed in run `2026-12-24T07-17-04.512Z_08ca5de4_832cda23`. Undo Denoise is not clicked: with one enhancement left it asks in a native dialog, outside the app-only boundary. `verify/enhance-apply.py` covers the engine's `enhance_last_step`; Cancel and the move to the Trash are a manual check. The case starts Denoise from Detail, as a Library right-click leaves WebKitWebDriver's secondary button held and the Heal overlay then gets no press or release |
| removal-inplace | One Bayer RAW, In place chosen in Preferences: Remove applies at once with no preview, Save or DNG and writes a `.dtdata`; the mask shows on hover; Ctrl+Z and redo; photo switch; Undo removal in the panel; the object stays gone with AI Denoise in place and a second removal made with it on; the DNG setting still previews on a photo with no removals | Passed, run `2026-12-27T23-12-20.155Z_a1a2992d_f612add8` |
| removal-inplace-jpeg | One JPEG (`stairs-to-mountain.jpg`), In place chosen in Preferences: Remove applies at once with no preview, Save or `-removed.jpg` and writes a `.dtdata`; the mask shows on hover; Ctrl+Z and redo; photo switch; Undo removal in the panel; the DNG setting still previews on a JPEG with no removals | Passed, run `2026-12-30T18-40-07.947Z_55ced338_df0888d6` |
| generative-remove-virtual-copy | Independent fresh-engine normal Heal setup; real **Photo > Create Virtual Copy** with same-path/different-imgid completed-preview isolation; pending-selection and busy/armed/reset plus stale-reply checks during explicit Remove and in-flight LaMa AI; a different real Exposure edit | **Passed with the removal brush** in run `2026-12-24T07-30-58.799Z_e3b011a7_bf6dccfd`; the earlier flow passed in fresh-engine solo run `2026-12-20T21-32-21.196Z_16f9aec0_724eded7` on Linux ARM64 system WebKitGTK 2.54.2, app SHA-256 `6892247827df02012dc452903e7205fa05806b4738bbcdbef4994aab5a092bd4`, deployed engine `76ea7bc36a093b40a3930131f9c1d20a7f195e2ba5b453c447b7c5dac7bcae04`. Source imgid 1/copy imgid 3 at one path; completed and in-flight isolation, pending-selection clearing, stale replies and Exposure 0→1 on the copy passed. Zero runner errors/CSP violations; fixture unchanged, workspace 1 restored and workspace 9 empty. Exact bundled JPEG, models and ORT; separate launch required; no Apply claim in this case, Apply is covered in `generative-remove` |
| pixel-mask-select | AI object selection and refinement stored as real pixel masks; object-covered/corner-clear overlay alpha; mask-anchored Exposure at full opacity; a second object part; and saved XMP/`.dtdata` mask state | **Current final R5 pass.** Solo run `2026-12-20T09-19-46.890Z_c4676f48_d47d0a65` passed startup + pixel-mask-select on Linux ARM64 system WebKitGTK 2.54.2, empty floating workspace 9 and workspace 1 restored. Real `ai_object` requests used `pixels: true`; overlay centre/corner alpha was `[140,0]`; mask-anchored Exposure reached 1.0 at 100% opacity; the preserved XMP names Object #1/#2 and the valid `.dtdata` ZIP contains two pixel-mask PNGs. No errors, CSP violations, fixture change or resource stop. App SHA-256 `4b9d3251c3c23baef123c1422fe42ebb5a4a0b35c15c1f79ee75b36a8bc12e4b`; configured unstripped engine SHA-256 `9f3ebc3e7c7a89ea8ccc45782d1b626a767b03727a1d0835f71a3be45a274325`; packaged stripped engine SHA-256 `534970a807e8bfed260ee05b753344b00b225bb2d785741f3ee96900ff94edbd`. Evidence: `verify/results/gui/2026-12-20T09-19-46.890Z_c4676f48_d47d0a65/report.json` and `sidecars/`. The separate `pixel-mask-persist`, `pixel-mask-subtract` and `pixel-mask-darktable` cases were not executed |
| find-ranges-exposure | Find's Aperture, Shutter speed and Megapixels range sliders narrow the grid to the expected photos by drag and by typing, and clear | Passed on 0.53.0 |
| ai-models-moved | Models from before 0.53.0 are moved to `models/darktable` without a new download; Preferences, Heal and Select Object take them as installed | Passed on 0.53.0 |
| marks-in-stack | Bottom bar stars, color label and flag of an open JPEG hidden inside its collapsed RAW+JPEG stack; key and bar rating while hidden | Passed on 0.53.0 |
| rasterfile-loaded | External raster masks with an imported mask: named, cleared, restored by Undo | Passed on 0.53.0 |
| grid-transform | 0.51.0 Grid Transform submenu: two of three copies rotated twice, flipped and turned back, each step redrawing both thumbnails (successive rotations), the third unchanged | Written, not yet run |
| batch-metadata | Several selected photos: Editing N photos line, every text field written to all on Enter or blur, Mixed for differing values, a single photo unchanged; 0.52.0 expands this with the batch Location confirmation flow | Earlier spec passed live (run 2026-12-16T03-04-03.227Z); the expanded 0.52.0 spec is written, not yet run |
| collections-menu | 0.51.0 Collections saved-filter right-click menu: Rename, Update from current Find, Move up and down, Delete; the remove button only on hover | Written, not yet run |
| crop-rating-keys | Ratings in Grid, Edit and Crop. Arrows from a photo opened in the middle of the grid and after the open photo drops out of a rating filter. The bottom bar shows the open photo's stars, also while a filter hides it | Passed 2026-12-23T02-47-50.373Z_e4838430_41d722e4 |
| japanese-screens, portuguese-screens | 0.51.0 languages: the italian-screens walk in Japanese and Portuguese | Written, not yet run |
| export-dng | 0.52.0 Export > Format and size: DNG last plus engine-probed AVIF/HEIF/OpenEXR formats and bit depths (exact `export_formats` reply via `verify/gui/support/export-formats-probe.py`), per-format options and extensions, saved-unavailable **format** fallback to JPEG, and saved-unavailable **depth** retaining the format and selecting its first offered depth; settings only | Written, not yet run; two solo launches use `--export-fallback format` and `--export-fallback depth`. An explicitly requested branch with no engine-proven unavailable candidate is Blocked, not passed |
| export-hdr | 0.53.0 Export HDR output (5a249973): HDR row for PNG not JPEG, PQ/HLG color space lists, PQ peak field, no 8-bit, JPEG reverts to SDR spaces, and one exported PQ Rec. 2020 PNG parsed for 16 bits and cICP 9/16 | Passed live, run 2026-12-22T05-28-08.177Z_4ce5f458_8b958637 |
| assistant-window (suite; cases assistant-off, assistant-live, assistant-noop, assistant-stop-user, assistant-undo-during, assistant-dialog, assistant-turn-off, assistant-hidden, assistant-advanced, assistant-new-photo, assistant-render, assistant-grid, assistant-switch-photo, assistant-engine-restart, assistant-quit) | MCP phase C7: the assistant edits the open window. Each case runs `immage mcp` of the same binary with the test profile's folders and asserts on the webview: switch off stays headless; switch on moves Exposure live with one "Assistant: ..." History step and Undo; a no-op adds no step and keeps redo; a user drag, an undo, the grid key, another photo or an engine kill during Auto tone stops the call with a "(stopped)" step and a truthful reply; Preferences open refuses edits but not reads or render; Turn off disconnects and turns the switch off; a minimized window still completes calls and answers the next call within 10 s of a cancel, with no reply to the cancelled one; Advanced open does not stop set_module; a new photo's no-op is not marked edited; render matches image_stats in size and color direction; quitting tells the client Immage closed | Passed 15 of 15, run 2026-12-23T00-55-25.020Z_512d3596_a532ea92 (Linux ARM64, a JPEG fixture) |
| assistant-mask, assistant-mask-refused, assistant-mask-ai (in the assistant-window suite); mask-reset-sliders | Assistant mask add, rename, delete, render overlay, refusal of a bad slider or a missing model, an AI object mask; mask sliders after Reset Mask Adjustments. The three assistant cases passed live 2026-12-24; mask-reset-sliders fails at its first Undo (see suites.mjs). | Brush, radial, range, face and depth parts; refine and opacity; the headless copy |
| export-caption-fit | 0.51.0 Export caption controls stay inside their card, with a long caption | Passed on 0.53.0 |
| preset-tile-menu | 0.51.0 a preset tile's menu stays inside the Presets panel in each column | Written, not yet run |
| ai-models-page | Preferences > General > AI models: Faces, Select Subject, Generative removal and Eye state cards; wrapping title/license/size/status layout without overlap, clipping or overflow; Heal setup shortcut only when LaMa is missing and direct navigation to its card; Faces dialog keyboard focus trap/Escape; Auto Cull setup link; no download | **Final pass:** solo run `2026-12-20T17-34-33.104Z_33aceb54_ecdb65a0` on Linux ARM64 system WebKitGTK 2.54.2, same final app/engine hashes as `generative-remove`. Every card header recorded zero overflow/outside/clipped/overlapping elements, including wrapped LaMa size/status; missing/installed Heal states, dialog and Auto Cull link passed. Zero errors/CSP violations; fixture unchanged. No network download/removal; Auto Cull link is blocked when its models are installed |
| advanced-named-instance | 0.51.0 (#112) B&W Color calibration, Detail Diffuse or sharpen and a mask card deleted, added back and deleted again | Written, not yet run |
| hsl-custom | Issue #103 Custom Picked Colors in HSL: HSL / Color -> Custom tab, `+ Pick color`, chip and Hue/Saturation/Lightness/Uniformity + Color range controls, slider adjustments, Range overlay eye toggle (yellow non-transparent pixels), adding and removing a second picked color, Masks -> HSL -> Custom picking inside a mask, and reset/cleanup | Passed 2026-12-07T05-16-06.056Z_94b899e0_6eebc6cc (`verify/results/gui/2026-12-07T05-16-06.056Z_94b899e0_6eebc6cc/report.md`) on Linux ARM64 system WebKitGTK 2.54.2, maximized workspace 9 (1675x900) |
| shooting-sessions | Save and resume across restart, retained destination, filename pattern, sequence and review duration, original fixture byte check, preset reuse and watch stop, card focus, and Film scanning persistence | Original session workflow passed on Linux WebKitGTK in run 2026-12-06T06-50-16.982Z_1228a9cb_83963cdb. The updated sidebar awaits live verification. |
| advanced-exposure | Advanced mode Basic group's Exposure card: present (initial switch state recorded), +1 EV typed turns it on and brightens the frame, undo restores value and frame, redo reapplies, reset returns darktable's defaults with the module on, switching to Simple leaves the photo unchanged | Passed 2026-11-13T02-18-12.473Z_c42c29f_ae9f4d7f |
| exposure-area-mapping | Exposure area correction, undo, measurement, automatic readout on RAW | Passed 2026-12-18T01-32-46.185Z_56c0bd7a_c74532a9 |
| wb-picker | Simple and Negative WB repeated picks, approximate live Kelvin, compositor-transform pipette/readout follower, full hover path with unchanged photo pixels, Undo/redo, button/W/Escape/margin/outside-tool dismissal | Passed at HEAD 2e68bb78 on Linux ARM64 system WebKitGTK at 1706×911: Simple run 2026-12-19T07-50-22.392Z_2e68bb78_d583edfd; Negative run 2026-12-19T07-53-23.464Z_2e68bb78_c6418ef4. Both hover-path screenshots were reviewed. Right-click, native cursor appearance and native compositor trails remain manual checks. |
| advanced-instances | Advanced mode Exposure card instances: New instance (second open card, first tagged Simple), slider changes the frame, Rename, Duplicate, Move up in the pipe, Delete disabled on the first and removing a later one, undo and redo of the delete, no error notice | Passed 2026-11-13T02-18-12.473Z_c42c29f_ae9f4d7f |
| advanced-module-order | Advanced mode Module order dialog: numbered rows with a locked row and tooltip, Apply disabled until a change, Alt+ArrowUp move, Apply persists the order, undo and redo, Reset to default with Keep and Reset, undo of the reset | Written, not yet run |
| advanced-presets | Advanced Exposure applies a built-in preset with undo and redo, saves and deletes a user preset, and imports a file from the darktable exporter. Applying the imported preset changes the rendered pixels and undo restores them. | Passed 2026-11-19T22-47-54.094Z_45d09d2_4cde1009 on Linux system WebKitGTK with a JPEG fixture. |
| advanced-tonemapper | Advanced mode Basic group's single tone mapper card: switch menu lists agx, sigmoid, filmic rgb and base curve with the current one checked, picking another swaps the card and changes the frame, undo and redo move between them | Passed 2026-11-13T02-18-12.473Z_c42c29f_ae9f4d7f |
| color-balance-pickers | Advanced Color balance rgb luminance graph, both fulcrum pickers and global hue/chroma pick with undo | Passed 2026-12-17T21-35-06.442Z_ac5cab0b_eefad7c8 |
| color-equalizer-masks | Color equalizer adjustment and saturation weighting previews across the three color tabs, unchanged main photo, preview closed on toggle and on disabling the guided filter | Passed 2026-12-17T21-47-00.589Z_c0bd960b_80e56187 |
| color-balance-masks | Color Balance RGB checkerboard previews for the three tonal ranges, both swatches, checker size, unchanged main photo and Off | Passed 2026-12-17T22-04-22.050Z_7406731e_2b7a4117 |
| color-equalizer-pickers | Advanced Color equalizer White level photo pick and undo, plus a hue range sampled from the photo and shown on the graph | Passed 2026-12-17T19-50-58.805Z_b64120e5_847777c0 |
| module-pick-active | Advanced card pickers: lit while waiting for the photo, cancelled by a second press or Escape, Harmony rule label on one line, Light theme | Passed 2026-12-24T16-08-50.000Z_e1f0cf84_87f4cdc8 |
| color-harmonizer | Advanced Color harmonizer Auto detect, Anchor hue, harmony swatches, Anchor hue pipette pick and Custom rule sliders | Passed 2026-12-18T07-01-23.099Z_70577bef_020058ef |
| graduated-density | Advanced Graduated density on-photo overlay (.gnd-svg / .gnd-handle) and hue/saturation photo picker with undo | Passed 2026-12-18T07-01-23.099Z_70577bef_020058ef |
| vignette | Advanced Vignetting on-photo overlay (.vig-svg), center and ratio handle drags, and Automatic ratio toggle disabling/enabling Width/height ratio | Passed 2026-12-18T14-13-59.389Z_ef0fe43a_a57632f6 |
| splittoning | Advanced Split-toning Shadows and Highlights color swatches and photo picker buttons, photo picking with swatch update and undo | Passed 2026-12-18T14-13-59.389Z_ef0fe43a_a57632f6 |
| colorize | Advanced Colorize color swatch and photo picker button, photo picking with swatch update and undo | Passed 2026-12-18T14-13-59.389Z_ef0fe43a_a57632f6 |
| borders-pickers | Advanced Framing border and frame line color photo pickers, undo, and disabling when border size is 0 | Passed 2026-12-18T14-58-19.920Z_6b2c020b_2f9821ef |
| tonecurve-picker | Advanced Tone curve photo picker button and L/a/b sampled mean/range indicator on the curve graph | Passed 2026-12-18T14-58-19.920Z_6b2c020b_2f9821ef |
| rgbcurve-pickers | Advanced RGB curve photo color marker picker and area-based create curve nodes with undo in linked and independent modes | Passed 2026-12-18T14-58-19.920Z_6b2c020b_2f9821ef |
| watermark-picker | Advanced Watermark color photo picker button, color swatch update and undo | Passed 2026-12-18T15-44-38.998Z_73d552bc_b9d37354 |
| colorzones-controls | Advanced Color zones photo sample picker range marker, Edit by area curve drag, and Display selection mask preview | Passed 2026-12-18T15-44-38.998Z_73d552bc_b9d37354 |
| satcurvergb-controls | Advanced Saturation curve guided-filter protection center/width sliders, photo saturation picker range marker, and mask preview | Passed 2026-12-18T15-44-38.998Z_73d552bc_b9d37354 |
| colorchecker-pickers | Advanced Color look up table photo picker patch selection, shift+click replace and add, undo | Passed 2026-12-18T17-09-30.906Z_29cdd25c_cd841364 |
| contrastntexture-previews | Advanced Contrast & texture four mask previews, mutual exclusion, no parameter or photo change, cleared by turning the module off; 0.52.0 (91c9b5f9) adds typed Fine details values in percent through the 150% soft track to 300%, clamping at the 500% hard maximum | Preview-only spec passed 2026-12-18T17-09-30.906Z_29cdd25c_cd841364; the typed hard-limit expansion is written, not yet run |
| colorbalance-controls | Advanced Color balance control choice, hue and saturation, factor and neutralize pickers, auto optimizers, undo | Passed 2026-12-18T17-09-30.906Z_29cdd25c_cd841364 |
| toneequal-diagnostics | Advanced Tone equalizer histogram, refresh after Auto mask exposure, and exposure mask preview beside the edited photo | Passed 2026-12-17T16-56-08.620Z_13a350b5_90c19ea4 |
| advanced-groups | Advanced mode Tone Curve, Color, B&W, Color Grading, Detail, Lens Corrections, Transform, Effects and Technical groups: tone equalizer card with its three tabs, -4 EV band brightens the frame, Masking tab swaps controls, undo; shadows and highlights' eight controls; Add velvia changes the frame and undo returns it; rgb primaries hue in degrees; B&W group listed on a color photo, its color calibration card (Gray first) from Add module turns the frame gray and undo returns it; Add monochrome changes the frame; Color Grading's color balance rgb card with 4 ways first, color balance's factor and RGB sliders, Add colorize changes the frame; Detail's diffuse or sharpen card from Add module is Simple's Sharpening instance at 3 iterations, the only one Detail shows; denoise (profiled) card; Add lowpass changes the frame; the lens correction card's typed manual vignette strength changes the frame (the card sets has_been_set); a typed rotate and perspective rotation changes the frame with no black corners (the card refits the crop); the orientation card's rotate 90 degrees CW swaps the frame's sides and undo turns it back; a typed bloom threshold of 40 changes the frame; the blurs card shows the lens blur's sliders and not the motion blur's; the input color profile card's profile menus list the photo's profiles with its current one; the color reconstruction card hides hue until the hue precedence | Passed 2026-11-13T18-09-51.513Z_9cac7c5_31d767a5 (small raw fixture) |
| advanced-search | Advanced mode Search modules: typing lowpass lists the module and picking it opens Detail with a Lowpass card; ArrowDown/ArrowUp and Enter; Escape clears; picking an existing card opens and flashes it; picking another tone mapper switches the shared card and undo returns it; a setting label lists its module | Passed 2026-11-13T17-58-07.735Z_f14b403_06116d13 |
| advanced-hidden | Advanced mode hidden modules in Preferences > Modules: Lowpass switched off in Detail leaves search and Add module; a used hidden module (Exposure) keeps its card with the hidden tag; Essentials only; Show all for a group; pinning and workspace presets; cards under Focus mode; B&W's Color calibration deleted and added back (RAW fixture) | Passed 2026-12-09T15-25-38.283Z_5da17444_afacc0d4 |
| advanced-sync | Advanced mode sync: color balance rgb's global wheel click sets hue and chroma and tints the frame, undo returns it; an added lowpass is Simple's Detail badge (one advanced edit, no other group badged) and the badge opens Editing mode; Copy Settings' Advanced modules alone pastes the lowpass onto a second photo, whose badge counts it; a second paste keeps the frame and one lowpass card; the dialog lists Lowpass for the open photo and for a photo selected in the grid | Passed 2026-11-13T20-18-05.140Z_db953cc_f646903c (JPEG fixture) |
| advanced-editors | Advanced mode graph editors: rgb curve card point click brightens the frame and undo returns it, three interpolation methods, R/G/B tabs for independent channels; tone curve L/a/b tabs with a disabled outside Lab independent channels; contrast equalizer card without its own heading, a raised band changes the frame and undo returns it; saturation curve point click changes the frame; lens picker only with the Lensfun method; white balance temperature and tint readouts, a typed temperature moves the coefficients and the frame, undo returns them | Passed 2026-11-13T20-18-05.140Z_db953cc_f646903c (JPEG fixture) |
| advanced-color-cards | Advanced mode color cards: white balance Settings menu lists As shot, User modified, Camera reference and As shot to reference (no Finetune without camera presets); the color calibration is off note on the card and in Simple's White Balance section; Framing border and frame line color buttons (the frame line one greyed with its reason at border size 0, back with undo) and the Watermark color button; Color look up table patch grid (click selects, typed lightness alters the patch and the frame, undo, double-click reset, right-click delete and undo); Color mapping acquire as source and as target fill the previews and change the frame, a changed cluster count clears them | Passed 2026-11-14T00-14-11.400Z_88d5dce_da4bf69d (JPEG fixture); the native color chooser is not opened |
| advanced-checker | Advanced Color calibration chart overlay and corner dragging, recompute, accept, validate and undo | Passed 2026-11-19T05-35-30.529Z_a2e454a_07fd0c27 with `--fixture checker`. |
| filmic-base-levels | Base curve editing and undo, Filmic RGB graph views, scene pickers and reconstruction mask, RGB levels pickers and auto | Passed 2026-12-18T05-57-16.373Z_f090d9c2_b4d306aa (including Filmic range label spacing) |
| advanced-curve-cards | Advanced mode RGB levels handles (white handle drag brightens the frame, undo, redo, double-click reset, R/G/B tabs for independent channels) and Denoise (profiled) wavelet curves (only for wavelets modes, a drag raises a knot and changes the frame, other tab keeps its own curve, undo, redo, double-click reset) | Passed 2026-11-14T00-11-50.069Z_88d5dce_994d6107 (JPEG fixture) |
| retouch-shape-scales | Both crossings of Original image, an intervening Basic Heal edit, Undo/Redo, two consecutive Undos after deleting a moved spot, and a saved photo reopened with the same assignments and form IDs. | Passed 2026-12-17T14-22-03.180Z_6887f6c3_776c8957 |
| retouch-wavelet | Retouch wavelet and residual previews after adding a Heal spot. The main photo keeps its ordinary render. | Passed 2026-12-17T06-40-33.013Z_0edf3aef_0036ff0f |
| heal | Create a Heal and a Clone spot, adjust size, feather and opacity, then delete each spot. | Passed 2026-12-17T13-44-59.164Z_58b5488e_ee0cea47 |
| agx-diagnostics | Tone mapping curve, Read exposure, primaries configurations and reversal | Passed on synthetic RAW in 2026-12-18T00-03-42.415Z_c45a470b_9d15b23a |
| profiled-denoise-profiles | Advanced Denoise (profiled) camera noise profile selection, undo, redo and return to automatic | Passed on synthetic ISO 300 RAW in 2026-12-18T00-03-42.415Z_c45a470b_9d15b23a |
| advanced-raw-cards | Advanced mode raw cards: Raw denoise wavelet curves (all, R, G, B tabs, drag, undo, redo, double-click reset); white balance Settings Camera reference and As shot on a raw | Passed 2026-11-14T00-28-03.904Z_88d5dce_aa521717 (1024x576 hot-pixel DNG); Finetune not exercised, no camera presets |
| advanced-file-cards | Advanced mode file cards: LUT 3D lists a missing LUT as invalid, the typed Preferences > Modules > 3D LUT folder finds it and lists the cubes, another file changes the frame and undo returns it; Watermark marker menu, Refresh finds an added marker, 3x3 alignment grid moves it; Composite Choose photo modal, a pick composites it, alignment moves it, Clear removes it | Passed 2026-11-14T00-14-11.400Z_88d5dce_da4bf69d (JPEG fixture); the LUT file button and Choose folder button open native dialogs and are not exercised |
| editing-mode | Editing mode Simple/Advanced in Preferences: no Technical group or search in Simple; search above the same groups with Technical last in Advanced; photo pixels and history unchanged; setting stored; Simple layout returns | Passed 2026-11-12T23-32-04.094Z_159afeb_bb7dd929 |
| settings-store | settings.json upgrade from localStorage and loose files (marker in both stores, localStorage kept), Preferences showing migrated values, UI change written to settings.json and kept across relaunch, reset by moving settings.json away | Live-validated, run 2026-11-12T07-14-54.365Z_3fc4903_91c5644c |
| hostile-text | Markup in the photo name, Title, Caption, Creator, Copyright, Make, Model and keywords shown as text in the grid, Metadata panel and keyword chips: no element or script made from it, `window.__pwned` undefined; run with `--fixture hostile` | Live-validated on Linux 2026-11-10 |
| location-map | Photo-area expansion, wheel zoom, Escape collapse, dialog stacking, unchanged location draft | Passed Linux ARM64 system WebKitGTK, run 2026-11-09T23-59-45.887Z_ab0c885_6005ea2f. Provider/keyring integration unverified |
| preferences-help | Short descriptions, hover and keyboard help, tooltip bounds, ARIA and dismissal | Passed 2026-11-12T23-32-04.094Z_159afeb_bb7dd929 |
| workspace-layout | General Workspace row order, conditional Scroll amount, right-aligned theme swatches, separate import actions and hit targets across built-in themes | Passed Linux ARM64 system WebKitGTK, isolated floating/maximized workspace, run 2026-11-09T21-37-52.837Z_e47ad0c_edc54e26; native import chooser remains manual |
| saved-filters-sidebar | Click to apply, double-click to rename without applying, cancel and commit rename, drag before and after, menu and shortcut synchronization, app restart persistence, cancel and confirm deletion | See live validation in suites.mjs |
| map (suite; cases map-view, map-one-place, geotag-strip, geotag-apply, geotag-replace) | Map panel, places, trip playback and video dialog; one place offers no trip; Geotag strip on the large map, staging, Apply and Undo in the sidecar, skip and replace rules, Clear draft. Not driven: the native save dialog, dragging onto the map, Stop, Retry and conflicts | Passed live on Linux: `2026-12-31T07-24-34.784Z_983e0ef2_d8db818a`. |
| grid-timeline | Turn the grid's timeline on and off, date under the pointer, click to a place, Home and End, newest photo first and back, both layouts, choice kept after restart | Passed live on Linux: `2026-12-29T06-05-20.836Z_8e2fac49_59629873`. |
| justified-layout | Switch Grid/Justified, preserve selection, measure completed row alignment, navigate by keyboard, and restore Justified after restart | Panel toggle and its place beside the Timeline button passed live on Linux: `2026-12-29T06-05-34.741Z_8e2fac49_c8432ebc`. |
| photo-marks | Selection and tile marks, mixed state, pointer isolation, Find shown/total count and reset, compact keyboard menu and persisted marks | See live validation in suites.mjs |
| find-panel-memory | View-specific Find and Adjustments toolbar toggles, pressed state, shared width and independent visibility across view changes, and Find auto-hide and rail reveal | Shared-width assertions await an approved GUI run |
| color-range | Hue, Hue Range, Minimum Chroma and Smoothness: pointer/keyboard/numeric edits, overlay pixels and restoration, Escape, undo/redo, saved values and render after restart | Passed Linux ARM64 system WebKitGTK, maximized isolated floating workspace, run 2026-11-09T05-02-48.236Z_761252a_11ce1c3e |
| mask-range-hover, heal-range-hover | Mask Color and Luminance Range previews and Heal Fill's Limit to color preview: hover, clear on pointer leave, and O (Shift+O in Heal, since b7626da) to hide or pin while hovered | Passed live on Linux/WebKitGTK with the bundled JPEG. See `suites.mjs` for the run. Parametric and Depth Range are not included. |
| export-subfolders | Export's Inside a new folder takes {year}/{month}/{day}: example line, photos in year/month/day folders, an empty token part dropped, a plain name in one folder; destination seeded, no native chooser | Passed Linux ARM64 system WebKitGTK, run 2026-11-24T03-30-38.991Z_debdada_bf694350 |
| rename-photos | Single and bulk renaming in the Library grid, conflict blocks confirmation, photo bytes and XMP rating survive, selection follows the new names, and Find displays a renamed photo | Passed Linux ARM64 system WebKitGTK, run 2026-11-19T01-33-01.888Z_7cb7e41_76408da4; count and single example assertions await a rerun |
| startup, exposure | Real fixture, final photo, drag lighter/darker, exact reset | Previously passed on Linux system WebKit |
| fit-preview | Double-click different photos and the already-open photo in Library, then return via the Library toggle. Check visible Fit pixels before zooming. | Passed with an Olympus ORF on Linux ARM64 WebKitGTK, run 2026-11-29T16-31-28.902Z_27b7902_75230b02 |
| gui-benchmark | Run existing benchmark via Preferences, retain/validate report and final pixels | Passed on Linux ARM64 VM, system WebKitGTK 2.54.2, Wayland DPR 2; timings approximate |
| gui-benchmark-screen | Same benchmark with fractional draft on | Passed on Linux ARM64 VM, Wayland 125%, DPR 2, draftScale 0.625 |
| gui-benchmark-whole | Same benchmark with fractional draft off | Passed on Linux ARM64 VM, Wayland 125%, DPR 2, draftScale 1 |
| slider-input | Arrow keys, focus retention, double-click numeric editing, Enter, reset/photo | Passed on Linux system WebKit, Wayland, DPR 2 |
| slider-advanced-jump | Simple-mode Ctrl-click jump to Advanced: untouched inactive slider stays in Simple unchanged; active Adjustments Exposure jumps to open/flashed Basic Exposure card without changing value; untouched mask Exposure stays in Simple, edited mask Exposure jumps to open/flashed mask card without changing value | Live-validated on Linux (system WebKitGTK, run `2026-12-11T16-29-27.227Z_a8f5f5d1_01a1d531`) |
| shift-range | Five random plain-click then Shift-click ranges in the grid with random delays; selection must be exactly the run | Passed 2026-11-12T23-32-04.094Z_159afeb_bb7dd929 |
| agx-presets | Profile loader, database filtering, checkbox/Add state, cancel, rendered import, duplicates, profile switching, user-only deletion preserving pixels, restart persistence | Passed on Linux ARM64, system WebKitGTK 2.54.2, maximized, 2026-11-08T23-06-46.100Z_3890fc3_2fe8198f. Default-replacement extension passed in 2026-11-08T23-16-29.185Z_3c1857f_6d3f975a. Native file chooser remains manual |
| look-pad | Basic's Look tab: pad and Strength shown, Shift+Up to Bright 40 changes the photo and moves Exposure's orange knob to the value the photo gets, the Sliders tab note and Show, Reset back to the original photo | Passed 2026-12-27T07-02-45.864Z_5362a85d_49424a18 |
| look-pad-filled | Preferences' Filled sliders, right under Theme and off at first: on, Exposure has a 0 mark and one knob at the value the Look pad gives it, a press on the track and an arrow key move it and leave the pad, Backspace and Reset restore, off restores the slider | Passed 2026-12-27T07-03-04.167Z_5362a85d_1b91b1e6 |
| batch-paste | Two selected JPEGs, Kodak look/amount, batch undo/redo, both sidecars, reopening, unselected image, Auto on Paste and undo | Passed on Linux ARM64 with system WebKitGTK in run 2026-11-26T13-37-41.513Z_d2cc36c_9b16f383 |
| space-pan | Zoomed to 2:1, hold Space and drag in Heal and Masks (brush armed): the view pans, no spot healed, no mask painted (bc893e8); not Crop, which always shows the whole photo | Passed on Linux ARM64, system WebKitGTK, maximized 1596x840, 2026-11-13T08-12-29.565Z_e017746_147838b3 (full clean matrix, release-0.45.0 build f1e564f). Grab cursor not observable mid-hold |
| heal-show-spots | Heal dot cursor with no native cursor; Show spots Always/Selected/Never; H hides and restores the earlier choice; a click on a hidden spot heals a new one (6382ad7) | Passed on Linux ARM64, system WebKitGTK, maximized 1596x840, 2026-11-13T08-13-46.650Z_e017746_9bc35e8d (full clean matrix, release-0.45.0 build f1e564f) |
| heal-overlay | Heal Show overlay (O): a painted spot keeps its tint and yellow outline; the switch hides both without changing the photo; the choice survives a restart; O shows them again (b7626da) | Passed in run 2026-11-30T15-16-47.935Z_66eae6d_3a1579e3 |
| export-tokens | Export file-name pattern: `{` lists all tokens, typing filters, ArrowDown and Enter or a click insert, Escape closes only the list (1d1a85c) | Passed in run 2026-11-30T15-16-47.935Z_66eae6d_3a1579e3 |
| keyword-selection | Keywording card x removes a keyword from every selected photo (ef6ccd0); a keyword dismissed from Recent is not suggested until entered again (c14322c) | Passed in run 2026-11-30T15-16-47.935Z_66eae6d_3a1579e3 |
| find-missing | Find Unrated and No keywords (27b7902); With/Without GPS and Landscape/Portrait partition the folder (8c26730) | Passed in run 2026-11-30T15-16-47.935Z_66eae6d_3a1579e3 |
| library-menu-rate (0.49.0) | Pick and Clear pick in the photo menu, aligned with Reject (c7711dc, 03bee95) | Passed in run 2026-11-30T15-16-47.935Z_66eae6d_3a1579e3 |
| morfphoto-mirror (0.49.0) | Library index Rescan accepted, then already running; NAS activity indexed photo and video counts (f567bb3) | Passed 2026-11-30, run c5c59d5e (alone) |
| recent-keywords (0.49.0) | Remove label now ends "and hide it from suggestions" (c14322c); matched by prefix | Passed in run 2026-11-30T15-16-47.935Z_66eae6d_3a1579e3 |
| undo/redo in specs (0.49.0) | The bottom toolbar's Undo and Redo buttons were removed (158ada9); cases now use `undoRedo` in support/controls.mjs (Ctrl+Z, Ctrl+Shift+Z) | All 29 cases that undo passed 2026-11-30 on 4fa8b7f, in launches grouped by fixture: JPEG, `--fixture negative`, `portrait`, `checker`, a 1024x576 hot-pixel DNG (verify/gui/hotpixels-fixture.py) for the raw cases, and P1030105.RW2 for crop-auto-straighten. negative-profile-memory, advanced-editors and advanced-curve-cards fail after another case has edited the same photo (color-profiles converts the negative; crop-options turns it; advanced-color-cards) and pass in a launch of their own. A launch holding ai-mask-paste then color-range stopped on the memory guard (engine 4.4 GB on a 12 GB machine) |
| advanced-module-order (0.49.0) | Every Module order row shows a name, including modules without a card (beb0787) | Passed in run 2026-11-30T15-16-47.935Z_66eae6d_3a1579e3 |
| quit-saves | Ctrl+Q straight after an edit and while another photo opens, and Immage killed, each keep the edit after a restart; in a read-only folder quitting asks (Keep Immage open, Quit anyway) | Live-validated, run 2026-12-26T19-15-58.215Z_1d778841_a3b97704; runs alone; Linux only |
| mask-match | Copy Settings matches a brushed sky on each photo: opt-in, Copy waits for a mask still to be read, the pasted mask covers a mirrored photo's own sky, a photo without sky goes without it and is named, undo and redo of both. With little free memory the Subject model is left out and the dialog says so; its run is not covered | Live-validated, run 2027-01-01T03-29-32.883Z_8ddf2659_0e5d700a |
| photo-switch, grid-hidden-photo | An unsaved edit asks before the photo is left (Stay, Leave), a turn made just before a switch, Rotate in the grid beside the open photo, Delete Rejected with a kept virtual copy | Live-validated, runs 2026-12-26T15-15-32.848Z_709de997_4b16da48 and 2026-12-26T15-16-02.530Z_709de997_1137cea6 |
| snapshots | History card snapshots: take, compare in the before/after views (label and unchanged picture while editing, Y, Esc), rename, Restore with undo and redo, kept across a photo switch, delete; the name stays out of the sidecar | Live-validated, run 2026-12-23T13-55-33.919Z_487aa527_4341ed7a; runs alone; RAW fixture, runner copies a second photo |
| jpeg-preset | Preferences > New Photos > Also apply to JPEGs: off, a new JPEG gets no preset; on, it gets Bright & Airy's Exposure (bfbc555); JPEG fixture, runner copies two photos | Passed on Linux ARM64, system WebKitGTK, maximized 1596x840, 2026-11-13T08-13-46.650Z_e017746_9bc35e8d (full clean matrix, release-0.45.0 build f1e564f). Raw side and Paste Settings only in `verify/batch-paste.test.mjs` |
| brush-dot | One click with the mask brush then Tone Exposure: the click's pixels change, far pixels do not (79e45e7) | Passed on Linux ARM64, system WebKitGTK, maximized 1596x840, 2026-11-13T08-13-46.650Z_e017746_9bc35e8d (full clean matrix, release-0.45.0 build f1e564f) |
| history | Slider edit, toolbar undo/redo, value/photo agreement, basic Reset All | Awaiting approved GUI run |
| wheel-undo | Issue #61. A wheel drag with a pause longer than one second takes one undo, two quick drags take separate undo steps, and redo restores wheel positions and the final preview in Simple, Masks and Advanced | Passed on Linux ARM64, WebKitGTK 2.54.2, run `2026-11-18T23-53-47.999Z_5b1e905_645fd9a0` |
| rail | Presets, masks, zones, heal, adjustments, active state, hit geometry, screenshots | Awaiting approved GUI run |
| splash | Launch splash size stays 640x427 (not tiled to fill the workspace) | Environment-unverified: per-window floating behavior was not captured, and compositor sizing is not confirmed as an app bug |
| panel-scroll | 81d4441: a first open of Presets starts at the top; Adjustments returns to its own offset | Passed (run 2026-11-03T06-06-31.255Z_0f9ba08) |
| sliders | Current reachable panel ranges, pointer change, reset, final pixels, CSS, screenshots | Awaiting approved GUI run; hidden branches excluded |
| module-switch | Panel icon beside multi-module tools, its menu, pick, Escape and Set as default | Older pass covered global Contrast only; current Clarity clipping finding and mask behavior remain unverified |
| module-options | Every available Global/Masks option, independent Contrast choices, folding persistence | Awaiting a GUI run; preference UI only. Generated module-masks-contrast-1 passed (run 2026-11-03T06-28-57.870Z_8e9b538) |

## 0.52.0 integration status and focused resolution

Cases are marked `liveValidated` only from retained runs; implemented but unrun
cases remain pending. The full matrix has not started and no full-matrix pass is
claimed. Focused fixes and their retained evidence are recorded below and in
`suites.mjs`.

Expanded in 0.52.0 and pending a fresh retained rerun (earlier passes, where
they exist, are noted in `suites.mjs`): `edit-in-choice`, `editing-presets`,
`batch-metadata`, `export-dng`, `contrastntexture-previews`,
`lens-other-mount`, `crop-from-grid-info`, `auto-cull` (added WIDE sharp
fixtures), plus spec updates in `advanced-checker`, `advanced-groups`,
`batch-denoise`, `crop`, `grid-culling`, `lab-cards`, `lens`, `local-search`,
`overlay-overshoot`, `release-0490`, `release-0510` and `workflows`.

Focused passes at HEAD `2e68bb78` (Linux ARM64, system WebKitGTK 2.54.2,
1706×911, workspace restored):

- `colorcalibration-cat`, run `2026-12-19T08-03-47.183Z_2e68bb78_a91b5071`:
  readout/raw/track chroma 300, render/reset/area-pick checks, and both
  formatting measurements with `overlaps: []` and `clipped: []`.
- `colorcorrection-grid`, run
  `2026-12-19T08-07-04.609Z_2e68bb78_19cecd2a`: grid, saturation, independent
  handles, keyboard reset and rendered-frame restoration.
- `lowlight-curve`, run
  `2026-12-19T07-06-05.236Z_2e68bb78_da5dc933`: initial radius 1/6, visible-ring
  keyboard editing, curve/marker/Blue-shift render and reset checks, and
  `overlaps: []` / `clipped: []`.
- `hit-targets`, run
  `2026-12-19T07-44-24.640Z_2e68bb78_4f4d5e54`: all targeted size and
  inside-shape hit assertions passed. Rounded outside-shape samples and clipped
  Highlights/Advanced labels were recorded separately.
- `clipping-mode`, run
  `2026-12-19T07-47-19.856Z_2e68bb78_a0e7eabd`: menus, overlays, toggles,
  Escape and saved mode after restart.
- `wb-picker`, Simple run
  `2026-12-19T07-50-22.392Z_2e68bb78_d583edfd` and Negative run
  `2026-12-19T07-53-23.464Z_2e68bb78_c6418ef4`: compositor transform, unchanged
  hover-path photo hashes, repeated picks and dismissal checks passed. Both
  hover-path screenshots were reviewed; native compositor trails remain manual.

The earlier CAT/Lowlight failures are superseded by these runs. The histogram
failure was a harness pseudo-origin sign error, not an app CSS failure.
Preferences help's real 22px target and Advanced module-tab crowding were
separate app bugs, fixed with user approval and covered by the passing runs
above. Other harness corrections (visible-ring aiming, scrollport settling,
async waits and rounded-corner sampling) did not weaken the intended assertions.

Scope exclusions for this integration: Tethering and Immich integrations are
excluded, and the `library-index-away` variant (Immich-mapping drive-away) is
not in scope and is not seeded by the runner. `heal-native-forms` passed with
its `retouch-native` generator in run `2026-12-19T06-21-43.911Z_70ec8fa1_c43a5938`;
that earlier pass does not start or complete the paused full matrix.

`node verify/gui/run.mjs --list` lists selections without launching anything.
`--suite controls` runs all implemented control cases; `--suite regressions`
selects the linked cursor-CSS and module-scope cases. Both include startup.
A successful suite means only that selection passed. Review per-control
`photoChanged` observations: some controls legitimately need enabling another
option, a RAW, suitable image content, or a different module. Such observations
are not assertions of correct effect. Disabled controls are recorded as blocked
for the fixture, never as successfully exercised.

## Interaction versus rendered-effect coverage

Generated slider cases validate pointer movement, keyboard limits and step,
typed clamping/cancel, reset, and the reported value. Ordinary range cases also
require a rendered-frame change with the effect enabled. Contrast Equalizer
graph cases record `photoChanged` without asserting it; lens CA on a JPEG
explicitly leaves rendering unverified. Those interaction passes must not be
reported as rendered-effect coverage.

Slider drags move by at least one declared step. When the initial small edits
show no rendered change, range cases also probe both endpoints before requiring
a pixel difference. The report records each probe; reset and owner-restoration
assertions still apply.

For rendered-effect coverage, first establish the owning effect, capture a
baseline, change the control, and assert a pixel/frame difference when that
control is expected to affect the selected photo. Restore both the control and
the owner parameter, then verify the baseline is restored. If a control changes
state without necessarily changing pixels (for example, an overlay coordinate),
assert the relevant state or overlay instead. Use an appropriate fixture when
RAW-only behavior, image content, or an available profile is required. These
requirements describe intended coverage; they do not claim that unrun cases
have passed.

Some controls are secondary parameters of an effect that is neutral or disabled
at the default values. Seed the owner effect before requiring a rendered delta:

| Secondary controls | Owner prerequisite |
|---|---|
| Vignette midpoint, roundness, feather, and center | `vig_amount > 0` |
| Grain size | `grain_amount > 0` |
| Global/local Clarity and Texture detail level, halo control, and noise bias | At least one corresponding `gain_*` band is nonzero |
| Diffuse sharpening radius, sensitivity, and masking | `sharp_amount > 0` |
| Unsharp Mask radius, threshold, and masking | `usm_amount > 0` |
| Profiled denoise detail | `nr_luminance > 0` or `nr_color > 0` |
| Defringe radius | `defringe_amount > 0` |
| Hot-pixel strength and threshold | `hp_enable = 1` (RAW fixture) |
| Lens chromatic-aberration correction | `lens_profile = 1`; use a matched profile for a rendered-effect assertion |

Mode-selected controls also need their intended mode or treatment selected;
examples include parametric Tone Curve, B&W Mix, AgX versus sigmoid controls,
negative conversion, and spektrafilm. Record which branch the case exercised.

Local range cases wait for the selected mask's adjustment groups to mount,
then open the appropriate group. HSL cases select Hue, Saturation or Luminance;
Color Grading cases select Sliders. Defringe belongs to Detail. Sharpening
masking seeds the amount control actually mounted by the selected module.
The manifest also contains internal state such as `l_fulcrum`, which has no
independent mask slider and must not be counted as an untested visible control.

## Commit regressions

Use the commit's final behavior as the oracle. Link the commit in case metadata,
reproduce its original trigger, assert both interaction and visible output, then
retain before/after/reset evidence. A broad smoke case is insufficient when the
original trigger differs. Compare against the parent revision in a disposable
checkout where practical, after approval for each GUI run; keep the failing
report. Do not mutate production state or inject DOM events to reproduce a bug.

| Fix | Original trigger and acceptance | State |
|---|---|---|
| fe5dbc2 | Windows pointer over rail icon/SVG: cursor CSS stays default throughout subtree | `rail` implemented; native pointer stacking remains manual Windows verification |
| faa19d7, 9d956c7 | Choose different global/mask Contrast modules; fold/reopen and retain both | `module-options` implemented; actual mask rendering pending |
| b1d7c4c | Change a native module option, edit, Reset All; defaults restored in UI and photo; undo restores native choice | Pending; `history` covers basic Exposure only |
| 1f2f8b8 | Portrait-oriented fixture, resize each crop edge; orientation and displayed aspect stay correct | Pending portrait fixture/crop geometry case |
| b22bd4b | Locked crop, drag corner inward on only one axis; rectangle must shrink and retain aspect | Pending crop pointer case |
| 323cfa9 | First entry into crop; guides align before any drag | Pending crop screenshot/geometry case |
| 630672c | Scaled display, alternate draft/final previews; frame edges stay aligned | Pending approved scale environments, no compositor automation |
| de6adf7 | Synthetic dark/bright endpoint fixture; histogram endpoint peaks remain visible | Pending dedicated fixture and histogram assertions |
| 29b1591 | Enable loupe, enter grid; loupe rendering pauses | Pending loupe/grid observation and timing case |
| f023c4f | Disable loupe; detail edit still renders full resolution | Pending RAW/detail fixture and resolution oracle |
| 17ac5e6, 74cedc9 | Slow unrelated folder load, expand/open another folder; correct results arrive without stale replacement | Pending isolated folder fixture and reproducible delayed backend |
| baa8def | Reject/delete copied fixture; UI removes it promptly and visible thumbnails get priority | Pending disposable library fixture; never originals |
| 7b20937 | Same camera model, different body serials; filter independently and handle missing serial | Pending metadata fixture family/filter case |
| 33949b6, 22840b4 | Immich results and generated images: browse parent/show new image | Blocked until dedicated local service fixture; no real account/network UI |

Compiler/linker/packaging fixes belong to CI and release verification; GUI passes
do not prove compatibility or installation behavior.

## Full control matrix to build

| Area | Required coverage and prerequisites | State |
|---|---|---|
| Every manifest slider | Neutral, both directions, limits, step, nonlinear track mapping, keyboard, typed commit/cancel/clamp, wheel on/off, reset; separate interaction and rendered-effect assertions on a suitable photo | Ordinary ranges assert frame change and reset; CE graph bands and unmatched lens CA have explicit rendering limits |
| Panel/section/tab variants | Expand/collapse, focus mode/Alt, advanced controls, each tab, every module-controlled branch | Panel walk implemented; branches pending |
| Choices, menus and toggles | Every option, disabled states, selected label, persistence, keyboard, popup placement and clipping | Module preferences implemented; other choices pending |
| Every module | Global and mask scope, each backend option, effect/reset/undo, keep existing edits, reopen sidecar | Preference options only; output cases pending |
| Curves/wheels/graphs | Drag points, boundaries, channels, reset, photo effect, graph hit targets | Pending |
| Crop/transform | Free/locked/portrait, corners/edges, aspect options, rotation/flip, guides, cancel/apply, undo | Pending |
| Portrait automatic Transform | Crop a native/EXIF portrait, click Auto, Level, Vertical and Full; verify a rendered correction without a working-space error, then restore the crop and repeat | GUI case pending; headless CPU sampling covered by `verify/transform-sampling.py` |
| Masks/heal/negative/film simulation/zones | Creation and deletion, every shape/option, local module controls, outside-region invariance, reset/undo | Rail opening only; editing pending |
| Preferences | Every safe local setting, persistence, theme/canvas/font/preview, disabled hardware states | Module tab, and General's Overlay opacity (`overlay-opacity`, live-validated); external apps/services/relaunch excluded |
| Application menus (Windows/Linux) | Title strip, open/hover/Escape/outside click, item labels and shortcuts, effects of items, modal and text-field guards, drag region, and View availability in Edit and the grid | `menus` and `menus-guards` passed on Linux (run 2026-11-10T02-59-06.431Z). `menus-view-mode` passed on Linux (run 2026-11-18T22-39-44.201Z_1a109e6_cece5786); Quit, Add Folder and User Guide are outside the app-only boundary; macOS uses the native menu |
| Engine restart | Engine process killed after an edit; restart status and message, photo reopened from its sidecar, rendering, further edit saves | `engine-restart` (suite `engine`), live-validated on Linux 2026-11-10 |
| Failed save | Copied folder and sidecar made read-only after a saved edit: a lasting, visible notice names the sidecar and the reason, the old sidecar is unchanged, no copy is left; the next edit saves once the folder is writable and the notice goes | `save-failure` (suite `engine`), live-validated on Linux 2026-11-11 |
| Library/filter/history/presets | Every menu and option with disposable folder/metadata fixtures | Pending |
| Import/export/panorama | In-app settings, validation, format/projection options, preview/output | Pending; native chooser blocked, launch fixture argument only |
| Print/soft proof | Printer, paper, media, orientation, margins, size, place, profile, intent, BPC; soft proof and gamut warning on the photo; Print and Save PDF | `print` case written, pending live run: soft proof, gamut, S, layout and Save PDF readiness with a seeded profile. Printing and the save dialog are native or need a real printer; `verify/print.py` checks profiles, proof pixels and the engine's PDF headlessly |
| Visual correctness | Supported OS/webview/theme/scale/viewport, contrast/focus/clipping, approved regional references/diffs | Geometry/CSS and diagnostic screenshots only; approved references pending |

Before marking an area complete, enumerate its options, add suitable fixture
prerequisites, link cases, run with approval, inspect app screenshots, and record
which environments passed. References must be explicitly reviewed and approved,
never automatically blessed. A visible CSS fault in a disposable checkout must
be caught before claiming reliable visual regression protection.

## First expanded run

Approved `controls` run `2026-11-01T23-39-31.087Z_f8f31aa_bc0fb5a5`
passed startup and slider-input, then stopped at history: Undo was unreachable
in the 1025×600 viewport. The screenshot showed a horizontally overflowing
toolbar; the reveal helper supported only vertical scrolling. Horizontal
WebDriver wheel support and axis-specific clipping were added afterward and
passed non-GUI boundary checks, but have not yet been GUI-verified. The user
requested an empty workspace for the next run. Rail, slider walk and module
options did not execute. Preserve the failed report; this was not a suite pass.

## Expanded implementation status

The registry now contains 335 named and generated declarations. Generated range cases exercise
both pointer directions, keyboard limits/steps, typed minimum/maximum clamping,
Escape and reset; generated choices enumerate mounted options. Global/mask module
variants exercise a candidate control and rendered effect. Declarations do not
establish 335 passes: consult retained run reports. RAW-only controls and neutral/gated effects
can block or need stronger dedicated oracles.

A control that only one option of a module choice shows (the contrast
equalizer's 30 bands, contrast & texture's Clarity and Texture bands,
diffuse or sharpen's Amount/Radius/Sensitivity) records that option as
`module` in its generated case. The case chooses it in Preferences >
Modules first and restores the previous choice afterwards
(`withModule` in `specs/ranges.mjs`). Defringe has no module choice, so
its global and mask sliders always run on chromatic aberrations.

The saturation curve's `sc_*`/`sb_*` points are drawn on its graph, so they
generate no control cases either (`graphCoverage` in `generated.mjs`): the
`saturation-curve` case drives the global graph (passed live on Linux
2026-11-04, run `2026-11-04T04-47-50.800Z_0bf0f4f_8df48d28`), and the
`module-*-saturation-2` variants lift its muted end globally and in a mask.

Hidden panels generate no control cases (their state has no slider):
`hiddenPanelCoverage` in `generated.mjs` maps the point curve to `curves`,
crop and orientation to `crop-options`, zones to `zones`, negative to
`negative`, film simulation to `film` and modules to `module-options`. Upright, vignette center, exposure
compensation and the tone mapper have no written case yet: a coverage gap,
not a pass.

Written cases now include crop guides/locked corners/portrait edges/aspects,
crop Auto straighten (and Auto's being disabled while Upright is on; passed
live on Linux 2026-11-04 with P1030105.RW2, run
`2026-11-04T15-39-13.889Z_73c0bc2_c06b6626`),
curves, wheels, equalizer bands, masks, heal, negative conversion, film
simulation (on, the Film and Paper menus, a preset, off; the runner copies the
installed data pack into the run's profile; passed live on Linux 2026-11-03), zones,
preferences, wheel settings, export settings, filter layout, presets, shortcuts,
histogram endpoints, scaled final-frame alignment, loupe frame delivery in grid,
detail without loupe, camera-body options and native reset. Earlier table entries
marked pending for these areas now mean **pending live validation and oracle
review**, rather than no implementation. Use `--list` for exact case metadata.

Important incomplete triggers:

- Native reset does not yet seed hidden nondefault native parameters from b1d7c4c.
- Preview alignment checks final geometry; it does not fully assert a live draft.
- Camera-body/filter cases inspect options/layout, not complete filtered results.
- Deletion blocks before native confirmation; deletion scheduling is untested.
- Folder race and panorama need fixture adapters not provided by the CLI yet.
- Immich is a blocked prerequisite declaration, not an implemented service flow.
- Export covers settings only; output files and native destination selection are untested.
- Native Windows cursor, packaged WebKit, themes/scales and approved visual
  references still need their own environments and approved runs.

The second expanded run, `2026-11-01T23-45-21.396Z_f8f31aa_970ba574`,
was interrupted when systemd-oomd killed its terminal scope. It has screenshots
through Basic Shadows but no completed report; no additional case passes are
claimed. Memory admission, runtime sampling and durable checkpoints were added
subsequently. GUI execution remains paused while VM memory is increased.

## Assistant window: manual checks (not driven)

The `assistant-window` cases do not drive these. Each needs input outside the webview, an
exact timing the runner cannot hold, or a second window or program. Check them by hand
with an assistant connected:

- A virtual copy, or a second Immage window (the app's own single-instance link), made during a call.
- A remote (Immich or Accelerator) photo open: `photo_info` and the edits.
- `photo_info` while the user's own Auto or a paste is running: the reply must not wait on it.
- A Graduated density drag, or Simple keyboard adjust mode (the backquote key), during a call: the user's change wins.
- A Heal fill spot created during a call.
- The Before view (held backslash) or the Compare view during a call.
- A window covered by another window, as opposed to minimized (a compositor effect the webview cannot report).
- The Windows named pipe, the macOS socket and the administrator case: Linux WebDriver only here.
- Quit and relaunch: that the assistant's edit is in the XMP (the sidecar is written by the app's normal save; a case can compare it once a run is approved).
