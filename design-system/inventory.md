# Immage component inventory (main @ 30d9d123, v0.49.1)

Framework: Tauri 2 + React 19 + TypeScript, zustand state, lucide-react icons plus custom SVGs in icons.tsx. Styling: one global stylesheet `app/src/styles.css` (3,392 lines) with CSS custom properties; themes in `themes.ts` and `themes/*.json` (18 tokens). Tailwind is a dev dependency but the UI uses plain CSS classes. Font: Poppins via @fontsource (boot.tsx). Strings: `locales/en.json` (5,485 keys; also de, es, fr).

Seen means visible in the Immage 0.49.1 audit captures. Inferred means the capture set did not show that component or state.

| Component | Level | Source files | CSS (styles.css lines) | Seen? |
|---|---|---|---|---|
| Button (.btn, primary, danger, small, icon-label) | Atom | used everywhere; e.g. ResetPhotosDialog.tsx, HealPanel.tsx | 1066-1077, 1350, 1655, 2511 | Seen (`.icon-label` pairs a decorative icon with a visible text label using the existing spacing and icon tokens) |
| Icon button (.tool, rail tool) | Atom | App.tsx, Toolbar.tsx, icons.tsx | 805-844, 1238-1240 | Seen |
| Card action button (.module-action-btn, .ch-pick-btn) | Atom | ModuleCard.tsx (pick buttons, ModuleAutoButton), ModuleLevels.tsx, ModuleCurves.tsx, ModuleClusters.tsx, ColorBalanceTools.tsx (PickButton, Auto optimizers), icons.tsx (PointPickIcon) | 2945 | Source (icon-only pick/auto actions inside a module card: a pipette for pick-from-image, a wand for auto, a spinner while busy. Each pairs a `title` mouse-over with `aria-label`; a disabled button keeps its title, which carries the reason. The black, gray and white point pickers carry a dot of their tone on the pipette — `PointPickIcon`, ringed in currentColor so it reads on dark and light themes; the tooltip names the point.) |
| Text field (6 recipes) | Atom | RenameDialog.tsx, MetadataPanel.tsx (including Lens; with several photos selected every field writes to all of them and a differing value shows a Mixed placeholder), Keywording.tsx, ExportDialog.tsx, PrintPanel.tsx, FindPanel.tsx | 892, 920, 1043-1056, 2010, 2191, 2595, 2933 | Seen (Find) |
| Number field / value edit | Atom | NumberField.tsx, Controls.tsx:162 | 1941-1944 | Inferred |
| Select (native, styled) and SelectMenu | Atom/Molecule | SelectMenu.tsx, LensPicker.tsx, Controls.tsx (Choice; camera noise profiles in ModuleCard.tsx) | 2942, 2965-2983 | Seen |
| Slider + labeled row | Atom/Molecule | Controls.tsx (SliderWidget), PanelView.tsx | 445-531 | Seen |
| Switch | Atom | PrefsUI.tsx (PrefSwitch) | 543-569 | Seen |
| Checkbox row | Atom | ResetPhotosDialog.tsx, App.tsx:9064, ExportDialog.tsx:886 | 1039, 1064 | Seen |
| Radio group (custom) | Atom | FindEditors.tsx:360, HealPanel.tsx:235 | 2290-2299 | Seen |
| Segmented control | Atom | SegmentedControl.tsx (canonical; Preferences.tsx, ExportDialog.tsx, PrintPanel.tsx, FindPanel.tsx, CullOptions.tsx, editing panels, tethering) | 489-537, 1471-1474 | Seen (Advanced module tabs use content-sized `flex: 1 0 auto` buttons so long labels wrap instead of overlapping) |
| Color swatch, label colors | Atom | PhotoMarkControls.tsx, ThemePrefs.tsx, library.ts:68 | 847-872, 1347, 2984-2988 | Seen |
| Tag / badge / thumb-type | Atom | ModuleCard.tsx, Filmstrip.tsx | 366, 631, 3154 | Seen |
| Set card and inline drawer | Molecule | CullGroups.tsx, Filmstrip.tsx | cull-set-card, cull-inline-drawer (Culling Preview puts set progress and active filename in the header beside the 1–6 Splits slider and Full screen toggle, per-pane stack selector, crispness, and decision controls, active pane highlight, and centered zoom) | Seen |
| Culling Preview decisions | Molecule | CullInspector.tsx, LightboxCompare.tsx | cull-decide, culling-set-button | One color per photo for its current decision. Compare shows 2 to 6 panes with a filename selector, crispness score, and Keep/Reject/Make best buttons inside each pane. Previous opens the previous set in Compare. The footer shows the set strip (`CullSetStrip`): each segment opens its set. |
| Kbd | Atom | Shortcuts.tsx | 1556 | Seen |
| Help "?" and tooltip | Atom | PrefsUI.tsx (PrefHelp) | `.pref-help`, `.pref-help::after` | Seen (16px visible circle; `::after` at `inset: -5px` around the 14px padding box gives a 24×24 hit target) |
| Edit-mode tooltip, find tip | Atom | App.tsx, FindPanel.tsx | 823, 2317 | Inferred |
| Spinner / working / progress | Atom | App.tsx, AnalysisStatus.tsx, PanoDialog.tsx | 232-248, 389, 1059, 2313 | Seen |
| Chevron + Collapse | Atom/Molecule | Collapse.tsx | 331-351, 1566-1575 | Seen |
| Group label / caption | Atom | App.tsx, PrefsUI.tsx | 110, 1874, 2481 | Seen |
| Panel head / panel card | Molecule | PanelCard.tsx (PanelHead, PanelAction, PanelCard), PanelView.tsx, App.tsx | `.panel-title`, `.panel-title-label`, `.panel-action`, `.chevron` | Seen (every card's title row: label button, 26px icon buttons, chevron last) |
| Group heading | Molecule | GroupHeading.tsx | `.group-heading`, `.count` | Source (production; start-side chevron, › shut and ⌄ open, optional count) |
| Row remove button | Atom | RemoveButton.tsx | `.remove-button` | Source (production; X hidden until row hover or focus; chips keep an always-shown X) |
| Module card | Molecule | ModuleCard.tsx, AdvancedPanel.tsx, InstanceMenu.tsx, ModuleSwitch.tsx | 3134-3168 | Inferred |
| Preferences row / card | Molecule | PrefsUI.tsx, Preferences.tsx, *Prefs.tsx, CullLearnPrefs.tsx | 2480-2498 | Seen (Auto Cull learning reuses the existing card and row pattern; switch, status and Forget action are new) |
| Context menu / submenu | Molecule | FileMenu.tsx, cardMenu.ts, AddModuleMenu.tsx, FamilySwitch.tsx, SavedFiltersPanel.tsx (Collections row menu: Rename, Update from current Find, Move up, Move down, Delete) | 2099-2123, `.saved-filter-menu` | Seen |
| Menubar (Windows/Linux) | Organism | MenuBar.tsx, menu.ts | 2077-2098 | Inferred |
| Keyword chips | Molecule | Keywording.tsx | 908-924 | Inferred |
| Histogram | Molecule | HistogramView.tsx, histogram.ts, ToneEqualizerCurve.tsx | Editor histogram and muted exposure histogram behind the Tone equalizer curve | Seen (editor), Source (Tone equalizer) |
| Point and parametric curves | Molecule | PointCurve.tsx, ModuleCurves.tsx, ColorZonesCurve.tsx, ColorEqualizerCurve.tsx, SaturationCurve.tsx, ToneEqualizerCurve.tsx, MonochromeFilter.tsx | 570-589, 1208-1212 | Seen (RGB channels inferred) |
| AgX tone mapping graph and actions | Molecule | ModuleCard.tsx | Read-only curve in Settings, Read exposure and Auto tune levels as card action icon buttons with tooltips, and Primaries reset menu. | Source |
| RGB levels photo pickers | Molecule | ModuleLevels.tsx | Black, medium gray and white point picker icon buttons with tooltips below the levels graph, with automatic levels and region selection. | Source |
| Filmic rgb graph and scene pickers | Molecule | ModuleCard.tsx | Read-only graph above tabs, view selector for look, linear and logarithmic mapping and scene-to-display ranges, axis labels toggle, standard photo picker buttons and reconstruction mask preview. | Source |
| Exposure area mapping | Molecule | ModuleCard.tsx | Standard photo picker, area mode choice, sampled lightness readout and target slider. | Source |
| White Balance pointer and live readout | Molecule | App.tsx, PanelView.tsx, NegativePanel.tsx, icons.tsx | `.wb-picking`, `.wb-pointer`, `.wb-pointer-active` | Source (production; Simple and Negative WB stay armed for repeated picks, with an approximate Kelvin readout and pipette overlay. A crosshair fallback remains visible before the first hover, and panning restores the grab cursor. The follower uses physical pointer coordinates and its own compositor-transform layer to avoid repaint trails over the photo canvases. Other pickers keep their existing cursor and one-shot behavior.) |
| Color balance rgb range graph and photo pickers | Molecule | ColorBalanceRangeGraph.tsx, ModuleCard.tsx | Read-only tonal weighting curves on Masks, with standard photo picker buttons below the relevant fields. | Source |
| Color balance rgb mask preview | Molecule | ModuleCard.tsx | A menu in Masks selects one tonal mask. The preview and checker controls appear in the card. | Source |
| Color equalizer guided-filter previews | Molecule | ModuleCard.tsx | Standard toggles in Options select one preview at a time. The preview follows the selected color tab and opens below Options. | Source |
| Color equalizer photo pickers | Molecule | ModuleCard.tsx, ColorEqualizerCurve.tsx | Existing buttons below Node placement and White level. The sampled hue range and center line use the primary text token. | Source |
| Color wheel | Molecule | ColorWheel.tsx | — | Inferred |
| Navigator | Molecule | Navigator.tsx | 151-185 | Seen |
| Filmstrip thumbnail | Molecule | Filmstrip.tsx, useJustifiedFilmstrip.ts | 590-750 | Seen |
| Preset / film tiles | Molecule | Presets.tsx, FilmPanel.tsx | 1620-1628, 1956-1971 | Inferred |
| Status pill / activity | Molecule | ActivityBar.tsx, App.tsx | 220, 2144-2165, 3090 | Finished notices fade automatically and show a button when a follow-up action is available. |
| Folder tree | Molecule | FolderTree.tsx | 133-149, 1325 | Seen |
| Find panel and filters | Organism | FindPanel.tsx, FindFilters.tsx, FindEditors.tsx, SavedFilterMenus.tsx | 2184-2357 | Seen |
| App shell (titlebar, 3 panels, rail) | Organism | App.tsx, boot.tsx | 60-105, 1226-1243 | Seen |
| Bottom toolbar | Organism | App.tsx, Toolbar.tsx, PhotoMarkControls.tsx, LibraryLayoutToggle.tsx | 753-805, 1715-1734 | Seen (Grid pair stacking sits before Before / after with a separator) |
| Auto Cull review bar | Organism | CullReviewBar.tsx, CullSetStrip.tsx, CullEditDialogs.tsx (`ApplyDialog`) | `.cull-bar`, `.cull-chip`, `.cull-strip` | Source (production; replaces the review card. A bar at the top of the Library grid while a plan is shown: icon, one count line (a warning icon when there are notes; after Apply it carries the reject count, with the full result as its tooltip), Show chips, set strip without text, secondary and primary buttons (Start review, Resume at set N, Apply…, Done, Undo), More and Close menus (`useCardMenu`), and Show chips: Blurry and Duplicates after Reject, Closed eyes in a menu on the Reject chip. Apply always opens a dialog with the flag breakdown and the highlight rating and color.) |
| Culling drawer | Organism | CullingPanel.tsx, CullOptions.tsx | Culling | Run Auto Cull, Quick cull as the default above the shoot types, and model setup for unavailable options |
| Filmstrip / grid / floating drawer | Organism | Filmstrip.tsx, GridCulling.tsx | 590, 1398-1470 | Seen (filmstrip and grid culling) |
| Dialog (modal) | Organism | useDialogFocus.ts (shared focus trap & return); RenameDialog, ResetPhotosDialog, MoveDialog, FolderMoveDialog, CaptureTimeDialog, BackupDialog, AgxPresetDialog, HdrDialog, PanoDialog, DenoiseDialog, ModuleOrderDialog, SupportBundleDialog, CopySettings, PerformanceTuner, ExportDialog, Preferences, App.tsx | 1009-1065 | Seen |
| Editing Presets panel and apply review | Organism | EditingPresets.tsx, PanelCard.tsx, GroupHeading.tsx, App.tsx, Presets.tsx | `.editing-presets-body`, `.editing-preset-row`, `.editing-presets-selection`, `.panel-action`, `.group-heading` | Source (production) |
| Export dialog | Organism | ExportDialog.tsx, ExportFrame.tsx, ExportFilenamePattern.tsx | 2563-2692 | Seen. My Presets rows reorder by dragging (lifted `.order-float` row, dashed `.ghost` row, `.order-drop` line, shared with Module order) or Alt+Up/Down. |
| Preferences sheet | Organism | Preferences.tsx, PrefsUI.tsx, ThemePrefs, PluginPrefs, CachePrefs, SearchPrefs, ImmichPrefs, MorfPhotoPrefs, ModulePrefs, MapSearchPrefs, ModelCard.tsx, aiModels.css | 2062-2079, 2462-2518 | Seen (all eight tabs, including the Modules default description). AI model-card titles, license and size chips, and status labels wrap onto separate rows without overlap; Heal's Set up in Preferences action appears only while LaMa is missing and scrolls directly to its card. |
| Masks / Heal / Crop & Geometry / Zone / Film / Negative / Print panels | Organism | MasksPanel, MaskOverlay, HealPanel, SpotOverlay, CropTool, ZoneSystem, FilmPanel, NegativePanel, PrintPanel, GuidedSteps | various | Seen (Crop & Geometry includes Simple Transform controls; Film Simulation controls inferred beyond loading). Heal also has an experimental generative-removal preview and an Apply removal action using the existing button, icon-label, status-text, tooltip and canvas patterns; its AI-object and brush buttons reuse the Masks panel's object-selection and brush icons beside their labels. AI-object clicks accumulate a counted pending selection shown with the read-only mask overlay; the dynamic Remove selected objects action combines those outlines into one preview and Apply mask. Apply removal pairs a check icon with its label. The preview is temporary, but Apply removal writes a new derivative beside the photo (<stem>-removed.jpg for a JPEG, <stem>-removed.dng otherwise) with the removal in its pixels and the photo's complete edits kept unchanged; the original file is never modified, and a derivative made from an earlier edit is labelled as such and not opened over a newer one. Workflow instructions are button tooltips rather than a panel paragraph. Set up in Preferences beside the section title appears only while LaMa is missing and opens General at its model card. Its AI actions wait for other AI work, and changing spots, their selection, or the photo edit clears pending objects and the preview and disables Apply. |
| Update banner | Organism | UpdateBanner.tsx | 1078-1100 | Inferred |
| Tour | Organism | Tour.tsx | 1817-1868 | Seen |
| Keyboard shortcuts dialog | Organism | Shortcuts.tsx | 1543-1556 | Seen |
| Tethering controls | Molecule/Organism | CameraControls.tsx, CaptureOptions.tsx (`CaptureOptionsButton`), ShutterButton.tsx, MoreSettings.tsx (`GroupButton`), OmPreview.tsx (`om-live-tools`, `IconButton`), LiveOverlay.tsx (`OverlayControls`), LiveGrid.tsx, liveViewTransform.ts | `.om-exposure-*`, `.om-opt-*`, `.om-more-*`, `.om-live-*`, `.om-overlay-*`, `.om-session-frames`, `.om-run-status`, `.om-shutter-*` in styles.css | Source (production) |
| Warning banner | Atom | EditInChoiceDialog.tsx | styles.css, .edit-in-warning | Unavailable defaults and launch refusals have a bold heading. A refusal is announced in the chooser. The blocking variant has a red bar. |
| Radio card | Molecule | EditInChoiceDialog.tsx | styles.css, .edit-in-option | Disabled titles fade while inline reasons stay readable. Arrows, Home, and End move between enabled options. |
| DxO PureRAW preset card | Organism | PluginPrefs.tsx, PrefsUI.tsx | design-system/prototypes/edit-in-settings.html#plugin=pureraw | RAW Preprocessor preset with Name, Application, RAW Copy availability, Results folder, return adjustments, a Default action select, and the same row dividers as other program cards. The Results folder hint lists the RAW folder and its DxO subfolder when empty. |
| Edit In submenu | Organism | FileMenu.tsx, plugins.ts | design-system/prototypes/edit-in-settings.html | Each enabled program shows an action or asks hint at the end of its row. A single ellipsis marks chooser entries. Disabled entries show their reason. |
| Edit In chooser | Organism | EditInChoiceDialog.tsx, editInChoice.ts | design-system/prototypes/edit-in-dialog.html | Single RAW or TIFF and selections in PhotoCraft. Estimated PSB output adds an amber banner and a .psb tag, including when the rendered action is the saved default. A sharing refusal focuses a copy option. When all actions are unavailable, Cancel receives focus and Edit is disabled. Helicon Focus offers RAWs, 16-bit TIFFs, and Auto DNG, with frame and first-folder checks. A saved default runs when eligible. Option opens the chooser, and a banner explains an unavailable default. A read-only destination shows a recovery banner and gray volume chip. Macro Studio offers Raws and 16-bit TIFFs. RAWs need a writable first folder and TIFFs need every source folder writable. The chooser stays open if the job is refused. DxO PureRAW offers Process Original RAW and Process a RAW Copy. Both check the results destination. RAW copies also need a writable source folder. Hidden modes are absent from the chooser. Custom Raster and Generic editors share the chooser. The card settings determine which copy and original modes appear. |
| Add Program picker | Organism | PluginPrefs.tsx | design-system/prototypes/edit-in-settings.html | Preferences shows discovered apps and opens the system picker. The introduction describes presets for recognized apps and the processing strategy picker for custom apps. Every program card has a header link to preview the chooser with sample photos. Changing the strategy resets options and Default action and shows a notice. |
| Custom Edit In editor card | Organism | PluginPrefs.tsx, PrefsUI.tsx | design-system/prototypes/edit-in-settings.html | Raster Editor controls layers and copy format. Generic controls the file format and sends several files separately or together. Both cards let users enable Edit Original, choose a default, and hide offered modes. |
| Edit In preset card | Organism | PluginPrefs.tsx, PrefsUI.tsx | design-system/prototypes/edit-in-settings.html | PhotoCraft and Helicon Focus use the Preferences card controls. Helicon Focus shows Focus Stacker, Background Auto DNG, the TIFF staging destination and Default action. Macro Studio shows Name, Application, Look and the Default action select. Its TIFFs always go beside the source photos. The card omits Background Auto DNG and TIFF staging controls. All four presets list available modes in a collapsed disclosure and mark edited settings with Customized and Reset to preset. |
| PhotoCraft preset card | Molecule | PluginPrefs.tsx, PrefsUI.tsx | design-system/prototypes/edit-in-settings.html | Raster Editor preset with a Default action select and a chooser preview link. |

## Audit coverage

- **Seen.** Navigator zoom, accordion actions, folder tree and add-folder row,
  grid tile ratings, grouped mask picker, Preferences help and connection
  actions, Find and Culling drawers, Collections empty state, Metadata,
  History, the Advanced stack, the tour spotlight, and viewer and thumbnail
  status strips.
- **Seen dialogs.** Export, Copy Settings, Keyboard Shortcuts, Support Bundle,
  Backup, Rename, Capture Time, HDR Merge, Panorama Merge, Module Order,
  Performance tuner, Denoise, and Film Negative warning. The captured Move
  picker uses an operating system window outside the browser examples.
- **Inferred.** Update banner, Film Simulation controls beyond loading, Reset
  Photos confirmation, expanded Keywording, toasts, toolbar tooltips,
  per-control focus states, individual module cards, Windows menubar, number
  field, color wheel, keyword chips, curve RGB channels, preset and film
  tiles, and the Editing Presets panel.

Light and Grey recolor the filmstrip and toolbar through derived `--ui-*`
aliases, including `--ui-locked-row` (derived in `themes.ts`).

- **Selected day-folder plus (item 22).** Seen-not-sourced in the owner’s Negative panel reference. The demo shows the icon on the selected row and makes it reachable with Tab. Its label and demo action are illustrative.

## Tethering controls

Production patterns in the Camera card (catalog: Tethering controls). Sources are in the table row above.

- **Camera tiles.** `.om-exposure-values` fills a three-column grid with settings reported by the current camera. The remaining tiles keep their order when a setting is absent. Each tile reuses its icon or caption, and shows a readout when the value cannot be changed. Writable tiles use a native select. Controls disable in place while the camera is busy.
- **Capture options.** A 48px round `.om-opt-button` beside the shutter opens a `.context-menu.om-opt-menu` popover (`useCardMenu`): `.om-opt-row` label plus a small segmented control (self-timer, bracketing, step) or `NumberField` (shots, interval). A `.om-shutter-badge` dot shows a sequence is set. While one runs, `.om-take-photo.om-stop-run` shows a square icon and stops the run. Use for options that change how the shutter fires, not camera settings.
- **More settings.** `.om-more-row-icons` holds 40px round `.om-more-button` group icons under the Camera tiles. Each opens an `.om-more-menu` popover: heading, `fieldset.om-more-group` of `.om-more-row` (label + select), and `.om-more-note`. The badge dot marks a group that is on; rows disable while the camera is busy.
- **Live view tools.** `.om-live-tools` holds `.tool` icon buttons (rotate, flip, Layers overlay, Grid) with `.on` and `aria-pressed`. A momentary AF-ON button appears for cameras that expose remote autofocus. It disables while the camera is busy or while cropping. Overlay shows `.om-live-overlay-controls` (opacity slider, blend select, split checkbox) and a keyboard-focusable `.om-live-split` handle over the view. Grid draws `.om-live-grid` (white 0.7-opacity lines, drop-shadow) with a grid type select.
- **Film reference.** Capture review uses **Prepare reference** as the primary action in `CaptureReview.tsx`. The Film scan card lists the remaining setup steps above **Save reference**, then shows **Reference saved** with the filename.
- **Status lines.** `.om-session-frames` (frame count) and `.om-run-status` (one line, `flex: none`, never wraps into the shutter) sit above `.om-shutter-pill`.
