
import { AgxPresetLoader } from "./AgxPresetDialog";
import { getGridTimeline, getLibraryLayout, setGridTimeline, setLibraryLayout, settings } from "./settings";
import { LibraryLayoutToggle } from "./LibraryLayoutToggle";
import { type LibraryNavigation } from "./useJustifiedFilmstrip";
import { FOLDER_PATTERN, folderPath } from "./exportTokens";
import { FolderEdits } from "./folderEdits";
import { useAgxProfiles } from "./agxProfiles";
import { profileSelection, PROFILE_MATCH, cameraRange, heldCameraLook, withCameraLook, AGX_USER_FIRST, agxRuns, isAgxProfile, isColorBalanceProfile, moduleName, REMOVAL_OP, TM_AGX, TONE_MAPPER_ALL_OPS, TONE_MAPPER_OPS } from "./manifest";



import { CheckerViewer } from "./ModuleChecker";
import { AdvancedSearch, AdvancedGroup, TECHNICAL_ID, subscribeActiveGraduatednd, subscribeActiveLiquify, subscribeActiveVignette, type AdvancedPick, type MaskAdvancedPick, type ToneMapperGuardRequest } from "./AdvancedPanel";
import { GraduatedNdOverlay, type GraduatedNdPoints } from "./GraduatedNdOverlay";
import { LiquifyOverlay } from "./LiquifyOverlay";
import { finishLiquifyPath, getLiquifyUi, resetLiquifyUi, setLiquifyTool } from "./liquify";
import type { LiquifyState } from "./commands";
import { resolveGlobalJump, resolveMaskJump, type GlobalJumpTarget, type MaskJumpTarget } from "./advancedJump";
import { advancedEdits, copyModules, type CopyModule } from "./advancedEdits";
import { LAYOUTS } from "./advancedLayout";
import { EditingPresets, type EditingPresetEntry } from "./EditingPresets";
import { presetLabel } from "./presetName";
import { fieldText } from "./fieldText";
import { loadPinnedModules } from "./hiddenModules";
import { AdvancedToggle, advancedEdited, useAdvanced } from "./advanced";
// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { filterValuesForPhoto, newPhotoDefaults as newPhotoDefaultsFor, jpegCropValues, newPhotoLensMethod, newPhotoPresetValues, preparePastePhoto, withModuleChoices } from "./pasteDefaults";
import { pasteTargets, replaceMasks, resetTargets, restorePaste, runPaste, runReset, runTransform, transformTargets, type PasteUpdate, type PasteOptions } from "./batchPaste";
import { runRollCalibration } from "./rollAuto";
import { CaptureTimeDialog } from "./CaptureTimeDialog";
import { ResetPhotosDialog } from "./ResetPhotosDialog";
import { UnsavedPhotoDialog, type UnsavedPhoto } from "./UnsavedPhotoDialog";
import { FolderMoveDialog } from "./FolderMoveDialog";
import { MoveDialog } from "./MoveDialog";
import { ModuleOrderDialog } from "./ModuleOrderDialog";
import { draggingOut, finishDragOut, pressPhoto } from "./photoDrag";
import { captureMillis, type CaptureTimeEntry } from "./captureTime";
import { Fragment, lazy, memo, Profiler, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { gridEntries } from "./statsGrid";
import { showStatsFolder, useStatsFolder } from "./statsStore";
import { emitTo, listen } from "@tauri-apps/api/event";
import { Channel } from "@tauri-apps/api/core";
import { ask, open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { choiceOn, choiceShows, colorNoiseEdit, controlById, displayed, mapOf, mapsWith, mirrored, controlUsable, routedControl, GUIDE_IDS, guidesOf, isExposureStart, isModuleSetting, MAX_GUIDES, UPRIGHT_GUIDED, UPRIGHT_MODES, uprightAspect, rotateOf, mapsFor, moduleOpFor, NEG_CHOICES, NEG_CONVERT_RESETS, NEG_OFF, NEG_OFF_UNMAPPED, SF_CHOICES, SF_OFF, SF_OFF_UNMAPPED, panels, profileLabel, turnPath, turnRect, type Control, type Values, type Turn } from "./manifest";
import { robustBorder } from "./negRoll";
import { autoArea, autoBlack, autoDmax, autoDmin, autoExposure as autoPrintExposure, autoOffset, autoWbHigh, autoWbLow,
         FILM_BW, FILM_COLOR, fromValues, PRESETS, toValues, type Stats } from "./negadoctor";
import { pickEnded, pickStarted } from "./modulePicking";
import { NegativePanel, negAdvancedIds, type NegPick } from "./NegativePanel";
import { FilmPanel, filmAdvancedIds } from "./FilmPanel";

import { PrintPanel } from "./PrintPanel";
import { CullPill, CullingPanel } from "./CullingPanel";
import { applyProof, cellsLayout, defaultPrintSettings, hasPrintSettings, LABEL_POINTS, layout as printLayout,
         loadPrintSettings, NO_PROOF, PDF, PDF_PAPERS, printerInfo, printRequest, sheetPages, sheetRequest,
         storePrintSettings, type Paper, type Printer, type PrinterInfo, type PrintSettings, type Profile, type Proof,
         type SheetPhoto } from "./print";
import { PositiveFooter } from "./PositiveFooter";
import { filmChanges, paperChanges, presetValues as sfPresetValues, packIdentityValues, SF_PACK_FIELDS, SF_PRESETS, sfId, type FetchStatus,
         type Stocks } from "./spektrafilm";
import { Camera, ChevronDown, Globe, Pipette, SlidersHorizontal, Users } from "lucide-react";
import { COARSE_FACTOR, FINE_FACTOR, adjustIdForCode, adjustStep, isTypedKey, parseTyped, typedAfter } from "./adjustMode";
import { AdjustBar } from "./AdjustBar";

import { FrameUpdates, Snapshot } from "./uiUpdates";
import { PixelCadence, PixelWorker } from "./pixelWorker";
import { CanvasFrames, FrameGeneration, layerStyle, placeCanvas, resizeCanvas } from "./canvasLayers";
import { easeZoom, ZOOM_EASE, KEY_ZOOMS, type Placement, type Zoom } from "./zoom";
import { Session, colorProfiles, framePlace, instanceKey, mapOpOf, type AdvancedState, type Frame, type InstanceEntry, type HistoryItem, type ModuleState, type View, type AgxCopy } from "./session";
import { editGroup, finishAside, pushAside, pushBatchStep, startsEditStep, truncateRedo, type AsideStep } from "./undoStack";
import { startAssistantLive, type Bridge as AssistantBridge, type BusyReason } from "./assistantLive";
import { AUTO_TONE_IDS, AutoToneRun, autoExposure, autoTone, type SceneKey } from "./autoTone";
import { beginPadOpening, endPadOpening, showPadOpening, type PadPaint } from "./LookPad";
import { lookCentered, lookHeld } from "./lookPadModel";
import { ownValue, shownControl, shownLayer } from "./filledSliders";

import { type ClipShow, type Histogram, type ScopeSettings } from "./histogram";
import { applyCacheLimits } from "./CachePrefs";
import { editedPreviews, PREVIEW_SIZE_KEY } from "./editedPreviews";
import { loadNewPhotosJpegCrop } from "./profileDefault";
import { CandPane, type CandGeom } from "./CandPane";
import { clampCenter, followB, mapAnchor, NO_OFFSET, panCenters, type Pt } from "./compareAlign";
import { PICK_KEYWORD, isPicked, isVideo, fetchCachedThumb, fetchKnownThumb, fetchThumb, fileKind, kindsInclude, isCompanion, loadIncludeSubfolders, newestFirst, openFolder, pairKey, behindCover, coverPartners, originalPartners, stackGroups, groupFiles, cullStackPartners, storeIncludeSubfolders, ThumbLoader, byCaptureTime, withKnown, knownKey, metadataFieldIncomplete, clearedMetadataFields, metadataErrorText, type ImageEntry, type Known } from "./library";
import { Collapse } from "./Collapse";
import { setTrip, tripState, useTrip } from "./tripStore";
import { SegmentedControl } from "./SegmentedControl";
import { PanelAction, PanelHead } from "./PanelCard";
import { buildStackView, movedCompanions, selectionAfterCollapse, splitStacks, stackGroupKey, toggleStackKey, type StackBadge } from "./stacking";
import { MetadataPanel, type TextFields } from "./MetadataPanel";
import { HistoryPanel, stepName } from "./HistoryPanel";
import { addSnapshot, keepSnapshots, removeSnapshot, renameSnapshot, snapshotsOf, MAX_SNAPSHOTS,
         type PhotoSnapshot, type Snapshots } from "./snapshots";
import { VignetteOverlay } from "./VignetteOverlay";
import { GuideOverlay } from "./GuideOverlay";
import { autoMix } from "./bwauto";
import { PendingAutoMix } from "./pendingAutoMix";
import { EngineTurns } from "./engineTurn";
import { QuitDialog, StopWorkDialog, type StopWork } from "./QuitDialog";
import { Quitting, type QuitView } from "./quitting";
import { begin, end, track, useWorking } from "./activity";
import { nextJobId, runCull, runGeotagJob, runningWork, runInBackground, runInBackgroundStaged, runMerge, runMove, runPhotoBatch, runRenderedEditIn, stopJob, useJobs } from "./background";
import { CullReviewBar } from "./CullReviewBar";
import { runCovers, arrange, arrangeCompact, arrangeProvisional, exifSeconds, decisionKey, displayedIds, underGrid, blurStopState, firstToReview, lightboxScopes, planIsOf, samePlace, restorable, reviewProgress, reviewOrder, scopeFor, scopeSource, scopeOf, scopeKey, setAll, viewFor, folderKeyPath, type CullAsk, type Row } from "./cullModel";
import { barShown, blurCheckedFor, clearedSessions, cullState, discardReview, keywordUndoNext, passKeywordUndo, startFill, openMenu, openSet, pickUp, setCull, setFolds, setNumberOf, showPlan, loadUnfinished, toggleFold, undoKeywords, useCull } from "./cullStore";
import { carryOver, decide as decideEdits, dropOn, makeBest as makeBestEdit, openSetCompare, removeFromSet, revert as revertEdits } from "./cullEdits";
import { errorText } from "./cullError";
import { useCullReview } from "./useCullReview";
import { CullMenus } from "./CullMenus";
import { CullDialogs } from "./CullEditDialogs";
import { ReviewOverlays, ToastOverlay } from "./CullTray";
import type { KeywordChange } from "./cullKeywords";
import type { Arranged } from "./CullGroups";
import { FACE_MODEL, FACE_MODEL_MISSING as FACE_MISSING, withInstalledModel, withModel } from "./aiModel";
import { PeopleMenu, type MenuItem as RailMenuItem, type MenuState as RailMenuState } from "./PeopleMenu";
import { SecondaryClickGuard } from "./secondaryClick";
import { hiddenRailItemsInOrder, hideRailItemInSet, isHideableRailItem, loadHiddenRailItems, RAIL_ITEM_LABEL_KEYS,
         saveHiddenRailItems, showRailItemInSet, type HideableRailItem } from "./railPrefs";
import { pixelAt, setProbe, type RGB } from "./probe";
import { NEG_DEFAULT_PROFILE, negativeProfiles } from "./negProfiles";
import { anchored, whitePatch, type WB, pickedCoefficients, previewWB, previewTemperature, WB_REFINEMENTS, NEGATIVE_WB_REFINEMENTS, wbConverged, cameraUsedAutoWB } from "./wb";



import { ExportDialog } from "./ExportDialog";
import { copiesModules, CopyDialog, loadCopyGroups, makeClip, type ByMeaning, type Clip, type CopySource } from "./CopySettings";
import { DenoiseDialog, type DenoiseChoice, type DenoiseColor, type DenoiseSharpening } from "./DenoiseDialog";
import { AiDenoiseStatus } from "./AiDenoiseStatus";
import { InPlaceDialog, useDenoiseMode } from "./AiDenoiseMode";
import * as aidenoiseQueue from "./aidenoiseQueue";
import * as denoiseModeStore from "./denoiseMode";
import { outputErrorText } from "./exportResult";
import { removesInPlace } from "./denoiseMode";
import { HdrDialog } from "./HdrDialog";
import { PanoDialog, type Projection } from "./PanoDialog";
import { Tour } from "./Tour";
import { tourSeen } from "./tourSeen";
import { UpdateBanner } from "./UpdateBanner";
import { CameraBiasNotice } from "./CameraBiasNotice";
import { cameraBiasNoticeDone, cameraBiasNoticePending, shotBias } from "./cameraBias";
import { autoCheck, relaunch } from "./updates";

import { loadFrameCacheMb, loadThumbMemoryMb, refreshMemoryBudget } from "./memoryBudget";
import { setCpuEdits, editsOnCpu, loadOpenGenerated, storeOpenGenerated, loadLoupe, storeLoupe, loadAutoHide, loadAutoToneNew, loadExposureCompNew, loadUndoCameraBias, storeUndoCameraBias, loadCanvas, loadEditedKeywords, loadEditedMeta, editedMetaFor, loadFocusMode, loadEditMode, storeEditMode, loadNewPhotosNonRaw, loadNewPhotosProfile, loadNewPhotosLensMethod, loadOverlayColor, loadGuideColor, guideRgb, loadPins, maskOverlayRgb, loadPreview, loadBalancedPreviewSize, loadDraftTarget, loadDraftSmallest, loadSliderScroll, loadStackPairs, loadGridSize, storeGridSize, clampGridSize, GRID_SIZE_MIN, GRID_SIZE_MAX, GRID_SIZE_DEFAULT, PreferencesDialog, storeOverlayColor, storeGuideColor, storeStackPairs, storeAutoHide, storeCanvas, CANVASES, storeFocusMode, storePins, type AccelProvider, type Canvas, loadNegWarn, loadNegProfiles, storeNegProfile, loadNegativeExportFormat, loadReadAhead, storeNegWarn, storeNegativeExportFormat, type PanelPins, type Pins, type PrefsTab, type EditMode } from "./Preferences";
import { addPlugin, isZereneStacker, kindOf, pluginHandoff, loadPlugins, loadReturns, pendingPluginWrite, returnValues, storePlugins, unfit, type PluginConfig,
         type PluginReturn, type EditInAction } from "./plugins";
import { FolderTree, unfoldTarget, type HeldFolders, type Volume } from "./FolderTree";
import { baseName, parentDir, within } from "./paths";
import { masksSkippedText } from "./pasteMessages";
import { engineText, isEngineExit, reopenPlan, reopening, START as ENGINE_START, step as engineStep, wait as engineWait,
         type EngineEvent, type EngineState, type Notice as EngineNotice } from "./engineState";
import { ImportView } from "./ImportView";
import type { ImportResult } from "@immporter/embed";
import { MaskOverlay, type BrushSettings, type MaskTool, type ObjectPrompt, type PathKeyActions } from "./MaskOverlay";
import { MasksPanel, type AiKind, type ToolTarget } from "./MasksPanel";
import { AI_KINDS, aiShape, DEPTH_MODEL, depthBandAt, depthShape, FACE_PARTS, faceFault, faceRecipe, OBJECT_MODEL, objectRecipe,
         outlineReply, takesBackdrop, type FacePart, type Outline } from "./aiSelect";

import { HealPanel, type RemoveTool } from "./HealPanel";
import { LOCAL_TRANSITION, ObjectBox, ZoneAdjust, ZoneSystem, type ZoneMaskInfo } from "./ZoneSystem";
import { DEFAULT_TRANSITION, loadZoneOverlay, offsetsOf, overlayRgb, paintRange, paintWeights, parseZones, placeIds,
         placeTable, nextObjectKind, partLabel,
         rangeCenter, samePart, saveZoneOverlay, ZONE_PARTS, zoneAt, zoneMaskName, zoneOfMask, zonePartOf, zoneShape,
         type ZoneData, type ZoneOverlay, type ZonePart, type ZoneRange } from "./zones";
import { SpotOverlay, type ShowSpots, type SpotTool } from "./SpotOverlay";
import { DEFAULT_FILL, FILL_LAYERS, anchorOf, decodeLamaRgb, hasSource, isLamaModelUnavailable, lamaApplyStale, lamaPreviewEdge, layerFor, removalMask, removalObjects, withoutObjectAt, enhancedCopy, NO_REMOVAL, removalRaster, spotsOverRemoval, type RemovalShape, type FillSettings, type LamaPreviewPixels, type NewSpot, type Spot } from "./spots";
import { aiRefine, type Backdrop, channelActive, faceAt, faceCenter, flipMode, followMaskSelection, hasPixels, isRange, isRefined, maskAt, readsBackdrop, maskKindName, nextMaskName, NO_REFINE, overlayShown, overlayStep, rangeChannels, sampledRange,
         type BlendifChannel, type ChannelRange, type ColorRange, type FaceBox, type Mask, type ObjectShape, type PixelRef, type OverlayToggle, type ParametricRange, type Range,
         type RangeMap, type Refine, type Region, type Shape } from "./masks";
import { matchable, readMaskMeanings, type MaskReadings } from "./maskScene";
import { fitMaskName } from "./maskName";
import type { CullUnfinished, CustomHslColor, DtPreset, EnhanceApplyReply, EnhanceChange, EnhanceRecipe, KeptFile, LamaApplyReply, MetaImage } from "./bindings";
import { MoodOutline, useMoodSubject } from "./moodSubject";
import { isMoodMask } from "./moodModel";
import { customHslUndoStep, type CustomHslPickMode } from "./CustomHslSection";
import { channelTint, type Picked } from "./ParametricEditor";
import { BUILTIN_PRESETS, loadLooks, loadNewPhotosPreset, loadPresets, NewPresetDialog, getPresetMetadata, presetMetadataDetails, presetHasHsl, presetPartLabels, PresetsPanel, presetsFailure, PreviewCache,
         readSharedPresets, savePresets, sharedPresets, storeNewPhotosPreset, type Look, type ModulePresetChoice, type Preset } from "./Presets";
import { ASPECTS, CropOverlay, cropPixels, customAspect, findAspect, fitAspect, FULL, loadCustomAspects, pixelAspect,
         rememberCustomAspect, loadCropGrid, storeCropGrid, loadCropFlips, flipCropGuide, type Aspect, type CropRect } from "./CropTool";
import { canFastRotate, rotateCanvasTransform, rotatePreviewScale, rotateValue, startTurning, turnTo, type Point, type Turning } from "./cropRotate";
import { CROP_GRIDS, asCropGrid, nextCropGrid, type CropGrid } from "./cropGuides";
import { ShortcutsDialog } from "./Shortcuts";
import { loadRawOverexposedSettings, RawOverexposedButton, saveRawOverexposedSettings, type RawOverexposedState } from "./RawOverexposedButton";
import { SupportBundleDialog, supportValues, type SupportValues } from "./SupportBundleDialog";
import { cmd, fieldKeeps, IS_MAC, keys } from "./keys";
import { chordAction } from "./actions";
import { MenuBar } from "./MenuBar";
import { gridTurnTargetsFromBase } from "./gridTurn";
import { splitKept } from "./trashPlan";
import { ACTION_IDS, disabledViewActions, forPlatform, MENUS, nativeSpec, withLabels, type ActionId } from "./menu";
import { followRename, followSelection, NO_FOLLOW, type Followed } from "./selectionIdentity";
import { videoIdentity } from "./VideoMedia";
import { gridActivePhoto, gridSelectionRange, photoToOpenOnLeaveGrid, shouldOpenOnPick, stepGridSelection } from "./gridSelection";
import { perf } from "./perf";
import { renderDimensions } from "./renderDimensions";
import { draftScale, settledScale } from "./pixelRatio";
import { settledFitView } from "./fitPreview";
import { runGuiBenchmark as runGuiBenchmarkDriver, runGpuCheck as runGpuCheckDriver, type BenchContext } from "./benchDrivers";
import { timeTunerWork } from "./tunerWorkload";
import { hasPendingTuner } from "./PerformanceTuner";
import { PerformanceTuner } from "./PerformanceTuner";
import type { TunerRun } from "./previewTuning";
import { PerfHud } from "./PerfHud";
import { GridCulling } from "./GridCulling";
import { KeywordingPanel } from "./Keywording";
import { MarkSelection } from "./PhotoMarkControls";
import { markEdits, markScope, markTargets, summarizeMarks, type PhotoMark } from "./photoMarks";
import { FindPanel } from "./FindPanel";
import { clipTipVisible, effectiveFilter, effectiveSearch, folderSearch, immichAlbumFind, localFilterFromSearch, needsSearch, normalizeFind, reach, sameFind, searchIn, setPeople, smartAvailable, withFilter, withSearchIn, type FindState, type SearchIn } from "./findModel";
import { loadClipState } from "./clipStatus";
import { ManageSavedDialog, SaveDialog, SavedLine, SavedMenu } from "./SavedFilterMenus";
import { SavedFiltersPanel } from "./SavedFiltersPanel";
import { addSaved, savedForDigit, skippedNote, updateSaved, useSaved } from "./savedFilters";
import { createCombinedSearchCoordinator } from "./combinedSearch";
import { indexChanged, localSearch, similarSearch, similarUnavailable, type SimilarSeed } from "./localSearch";
import { preferSearchEntry, preserveSearchEntries, remoteFieldsKnown, searchEntries, searchIdentity } from "./searchIdentity";
import { immichUrl, isRemote, loadSearch, pathMap, photoUrl, resolve, search as searchImmichPage, searchUrl, storeSearch, type ImmichSearch } from "./immich";
import { canShowResultsMenu, findTargetEntry, immichMenuState, showInLibraryTarget, type LibraryJumpTarget } from "./fileMenuModel";
import { hasCaptureTime, hasGeometry, hasTextQuery, needsRead, NO_FILTER, passes, passesSearch, type Filter } from "./filter";
import { Layout, Library, PanelKey, loadClosedSections, loadLayout, loadLibrary, saveLayout, saveLibrary } from "./layoutPrefs";
import { onLutFolder } from "./lutFolder";
import { GridZoomBar, ResetAll, Splitter, Toolbar, ZoomBar } from "./Toolbar";
import { CellCanvas, Filmstrip, INFO_MODE_KEY, InfoOverlay, ThumbCanvas, ThumbProgress, copyName, loadInfoMode } from "./Filmstrip";
import { ActivityBar, CameraCaptureActivity, JobActivity, Notice, keepPointer } from "./ActivityBar";
import { FileMenu, TRASH, hdrBrackets, panoFrames } from "./FileMenu";
import { RenameDialog } from "./RenameDialog";
import { bookPhotos, type NewBookRequest } from "./books/bookPhotos";
import { EditInChoiceDialog } from "./EditInChoiceDialog";
import { photoCraftChoiceKind, photoCraftModes, planHeliconEdit, planPhotoCraftEdit, planPureRawEdit, type ChoicePhoto, type ChooserSpec, type PhotoCraftRefusal, type PureRawMode } from "./editInChoice";
import { photoCraftErrorText, summarizePhotoCraft } from "./photoCraftStatus";
import { BeforeAfterIcon, CompareIcon, CropIcon, DriveIcon, ExportIcon, FilmIcon, FilmSimIcon, FlipIcon, FoldIcon, FolderIcon, GearIcon, HealIcon, HelpIcon, ImportIcon, KeyboardIcon, LayersIcon, LibraryIcon, ModulesIcon, PipetteIcon, NetworkIcon, PinIcon, PresetsIcon, PrintIcon, RefreshIcon, RotateIcon, RulerIcon, SlidersIcon, StackPairsIcon, StatsIcon, TimelineIcon, ZonesIcon } from "./icons";
// Statistics and its styles load with the view, not with the shell
const Statistics = lazy(() => import("./Statistics"));
const MapPanel = lazy(() => import("./MapPanel").then((m) => ({ default: m.MapPanel })));
const MapDates = lazy(() => import("./MapDates").then((m) => ({ default: m.MapDates })));
import type { MapDropReader, MapGeotagPoint, MapMode, MapPointReader, MapRefineReader } from "./MapPanel";
import { ownPlaceName } from "./ownPlaces";
import { GeotagDiscardDialog, GeotagPanel, GeotagTargetStrip } from "./GeotagPanel";
import { planGeotagApply, planGeotagUndo, runGeotagApply, runGeotagUndo } from "./geotagApply";
import { geotagPublicationValue, type GeotagWireReply } from "./geotagWire";
import { cachedGeotagPhotoIndex, clearCachedGeotagPhotoIndexes, geotagIndexedTargetEligibility, geotagIntrinsicSkip, geotagTargetEligibility, geotagTargetKey, geotagTargetPhoto, geotagTargetProposal, geotagTargets, type EngineGeolocation, type GeoCoordinates, type GeolocationValue, type GeotagAuthoritativeRead, type GeotagDraftTarget, type GeotagUndoTarget } from "./geotagModel";
import { assignGeotagDraft, clearGeotagDraft, geotagOperationActive, geotagState, labelGeotagGroup, recoverGeotagDraftTarget, revalidateGeotagTarget, rereadGeotagTarget, rereadGeotagUndoTarget, reviewGeotagGroup, useGeotag } from "./geotagStore";
import { PeoplePane } from "./PeoplePane";
import { FaceOverlay } from "./FaceOverlay";
import { PeopleCard } from "./PeopleCard";
import { NO_PEOPLE, immichAnswers, wantFaceSets } from "./facesFilter";
import { useFaceSetsVersion } from "./useFaceSets";
import "./people.css";
import { peopleState, setPeopleOn, setScanFolderTotal, startPeople, useFacesOn, usePeopleBadge, usePeopleOn } from "./peopleStore";
// the menu commands that still mean something over Statistics; the others act on photos it covers
// the books view draws over the whole window; the app behind it re-renders on its own background events, and the open
// book has no part in those. Its callbacks read refs and set state, so a newer copy of one changes nothing
const BooksView = memo(lazy(() => import("./books/BooksView")), (a, b) => a.request === b.request && a.show === b.show);
// Books covers the whole window: only what leaves it, or has nothing to do with the photos it hides, runs
const BOOKS_ACTIONS: ReadonlySet<ActionId> = new Set<ActionId>(["books", "preferences", "shortcuts", "support-bundle", "quit", "about", "user-guide"]);
const STATS_ACTIONS: ReadonlySet<ActionId> = new Set<ActionId>(["import", "add-folder", "grid", "stats", "people", "hide-panels", "preferences", "shortcuts", "support-bundle", "quit", "about", "user-guide"]);
// a text field's own, which runMenuAction gives it before it looks at Statistics
const TEXT_ACTIONS: ReadonlySet<ActionId> = new Set<ActionId>(["undo", "redo", "cut", "copy", "paste", "select-all"]);
import { HistogramView, SCOPE_MODES, loadScope } from "./HistogramView";
import { Navigator } from "./Navigator";
import { PanelView, UPRIGHT_ICONS, UPRIGHT_TITLES, WBTools, isMono, loadBasicView, presetValues, sampleSpot } from "./PanelView";
import { Choice, OptionPreview, Slider, Toggle } from "./Controls";
import { commands, type CaptureProgress, type FilmPackIdentity, type CullChange, type CullPlan, type CullScopeItem, type CullSettings, type GphotoDevice, type Instance, type FolderConflict, type FolderMovePlan, type FolderMoveRequest, type MovePlan, type MoveRequest, type MoveSummary, type CameraRef, type PrintReply, type RenameItem, type Value, type HeliconMode, type PhotoCraftEdit, type LamaRemoveMask, type ResetOptions, type InPlaceRemoval } from "./commands";
const USB_CAMERA_REF: CameraRef = { driver: "Om", connection: { kind: "usb" } };
const gphotoDeviceKey = ({ model, port }: GphotoDevice) => JSON.stringify([model, port]);
import { OmPreview } from "./OmPreview";
import { ShutterButton } from "./ShutterButton";
import { TetheringCard, type TetheringSection } from "./TetheringCard";
import { useOmPairing, type OmTransport } from "./TetheringPrefs";
import { defaultReviewDuration, saveDefaultReviewDuration, ShootingSessions, useShootingSessions, type RollCalibration, type ShootingSession } from "./ShootingSessions";
import { buildRollCalibration, calibrationApplyPlan, isReference, referenceMissing, type ReferenceFrame } from "./rollCalibration";
import { formatDate, formatNumber, t, t as translate } from "./i18n";
import { titleParts, windowTitle } from "./windowTitle";
import { isOffline, mirrorChangeTouches, type FolderSource, type MirrorChange } from "./folderSource";
import { isIndexed, useCatalogUi } from "./catalogUi";
import { SectionStatus } from "./SectionStatus";
import { RemoveButton } from "./RemoveButton";

const MAX_PREVIEW = 2560;
// a sharp fitted frame predicted slower than this settles in two steps (quickFit)
const QUICK_FIT_MS = 700;

// what a layer keeps of its frame to be placed (framePlace)
type Placed = Pick<Frame, "x" | "y" | "view" | "fullWidth" | "fullHeight" | "width" | "height">;
const placed = (f: Frame): Placed => ({ x: f.x, y: f.y, view: f.view, fullWidth: f.fullWidth, fullHeight: f.fullHeight,
                                        width: f.width, height: f.height });

// the before/after views, in the order the button and Y step through them
type BaMode = "off" | "side" | "vsplit" | "hsplit" | "overlay";
// a modal is open: the menus' actions wait, and the window's assistant edits nothing
const MODAL_OPEN = ".modal-backdrop, .reset-photos-dialog[open], .saved-filter-confirm[open], .editing-presets-dialog[open], .batch-metadata-dialog[open]";
const BA_MODES: BaMode[] = ["off", "side", "vsplit", "hsplit", "overlay"];
const BA_NAMES: Record<BaMode, string> = {
  off: t("app.beforeAfter.off"), side: t("app.beforeAfter.side"), vsplit: t("app.beforeAfter.vertical"),
  hsplit: t("app.beforeAfter.horizontal"), overlay: t("app.beforeAfter.hold"),
};

// the overlay view explains its hold the first few times it opens
const bumpHoldHint = () => {
  try {
    const n = Number(settings.get("immage.holdHintSeen") ?? 0);
    if (n >= 3) return false;
    settings.set("immage.holdHintSeen", String(n + 1));
  } catch { /* shown every time */ }
  return true;
};

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

// a move or copy as the confirmation asks it: the photos, the stacked
// companions among them and whether they go too, and the subfolder pattern
// that sorts them in the destination (null for none)
type MoveAsk = { all: ImageEntry[]; companions: ImageEntry[]; withCompanions: boolean; dest: string; copy: boolean;
                 pattern: string | null; map: MoveRequest["map"]; denoiseSource?: Session };
// the confirmation's subfolder choice, kept for the next one
const MOVE_SUBFOLDERS = "immage.moveSubfolders", MOVE_PATTERN = "immage.movePattern";
// the face parts last chosen for a face mask, comma separated
const FACE_PARTS_KEY = "immage.faceParts";
const loadMovePattern = () => {
  try { return settings.get(MOVE_PATTERN) || FOLDER_PATTERN; } catch { return FOLDER_PATTERN; }
};
const loadMoveSubfolders = () => {
  try { return settings.get(MOVE_SUBFOLDERS) === "1" ? loadMovePattern() : null; } catch { return null; }
};
const storeMoveSubfolders = (pattern: string | null) => {
  try {
    settings.set(MOVE_SUBFOLDERS, pattern === null ? "0" : "1");
    if (pattern !== null) settings.set(MOVE_PATTERN, pattern);
  } catch { /* not kept */ }
};

const cropGridLabels: Record<CropGrid, string> = {
  thirds: "app.panel.gridThirds", fine: "app.panel.gridFine", golden: "app.panel.gridGolden",
  spiral: "app.panel.gridSpiral", diagonals: "app.panel.gridDiagonals", triangles: "app.panel.gridTriangles",
};

const photoOnly = (item: ImageEntry) => !isVideo(item);
const localPhoto = (item: ImageEntry) => photoOnly(item) && !isRemote(item);
const canMark = (item: ImageEntry) => !isRemote(item) || isVideo(item);
const openCulling = (imgid: number, compare = false) =>
  window.dispatchEvent(new CustomEvent("grid-culling-open", { detail: { imgid, ...(compare ? { compare: true } : {}) } }));
// <input> types with no text to copy or paste: the web view's menu is blocked on them
const NO_TEXT_INPUTS = new Set(["range", "checkbox", "radio", "button", "submit", "reset", "color", "file", "image"]);

// Color noise on photos of a selection, tried on the previewed one's saved edit.
// what that has is not read, so every value is sent
const BATCH_COLOR: DenoiseColor = { value: -1, edits: (v) => [colorNoiseEdit(v)] };
// the Sharpening sliders AI Denoise's dialog shows too
const SHARPENING = panels.find((p) => p.id === "detail")!.sections.find((s) => s.title === "Sharpening")!.controls;
// how often the editor around the panels catches up during a panel slider's drag
const CATCH_UP_MS = 250;
// sliders whose drag moves something drawn over the photo (VignetteOverlay,
// the crop and straighten guides): the editor follows them every frame
const DRAWN_OVER = /^(vig_|tf_|crop_)/;

export default function App() {
  const agxRevision = useAgxProfiles();
  perf.count("react.appRenderAttempts");
  const [folder, setFolder] = useState<string | null>(null);
  const [saveFolderPosition, setSaveFolderPosition] = useState(true);
  const folderRef = useRef(folder);
  folderRef.current = folder;
  // where the open folder's photos came from, when it is under the morfPhoto
  // mapping: its drive offline (a red dot on each photo), the local copy
  const [folderSource, setFolderSource] = useState<FolderSource | null>(null);
  const folderSourceRef = useRef(folderSource);
  folderSourceRef.current = folderSource;
  // with versions stacked, each cover's partners (set at render); every rating,
  // reject, label and delete of a photo takes its partners too
  const partnersRef = useRef(new Map<number, ImageEntry[]>());
  const withPartners = (list: ImageEntry[]) =>
    [...new Set(list.flatMap((i) => [i, ...(partnersRef.current.get(i.imgid) ?? [])]))];
  // the camera original of a collapsed stack: what works from the raw takes it,
  // so a DNG cover is never denoised twice
  const originalOf = (photo: ImageEntry) => {
    const members = partnersRef.current.get(photo.imgid);
    return (members && stackGroups([photo, ...members])[0]?.original) || photo;
  };
  const [folders, setFolders] = useState<string[]>(() => loadLibrary().folders);
  const foldersRef = useRef(folders);
  foldersRef.current = folders;
  // the tree's open folders, kept between launches, and a count bumped to
  // read their subfolders again
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(loadLibrary().expanded));
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const [folderRefresh, setFolderRefresh] = useState(0);
  const heldFolders = useRef<HeldFolders>(new Map());   // the folder tree's subfolders, kept while its card is folded
  const [folderRevealKey, setFolderRevealKey] = useState(0);
  // the Folders list shows only the folders in the Library Index; and the line over an unindexed folder's grid, until closed
  const [indexOnly, setIndexOnly] = useState(() => loadLibrary().indexOnly ?? false);
  const [thumbRevealKey, setThumbRevealKey] = useState(0);
  // subfolders taken off the tree; adding one again brings it back
  const [hidden, setHidden] = useState<Set<string>>(() => new Set(loadLibrary().hidden));
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden;
  const unhide = (dir: string) => {
    const next = new Set([...hiddenRef.current].filter((h) => !within(dir, h)));
    if (next.size === hiddenRef.current.size) return;
    hiddenRef.current = next;
    setHidden(next);
    saveLibrary({ hidden: [...next] });
  };
  const setExpandedTo = (next: Set<string>) => {
    setExpanded(next);
    saveLibrary({ expanded: [...next] });
  };
  // the drive each folder is on, for the tree's headings; kept between
  // launches, so a folder on a share not mounted stays under its share
  const [volumes, setVolumes] = useState<Map<string, Volume>>(
    () => new Map(Object.entries(loadLibrary().volumes ?? {}).map(([p, v]) => [p, { ...v, online: true }])));
  const volumesRef = useRef(volumes);
  volumesRef.current = volumes;
  const [foldedVolumes, setFoldedVolumes] = useState<Set<string>>(() => new Set(loadLibrary().foldedVolumes));
  const [hostNames, setHostNames] = useState<Record<string, string>>(() => loadLibrary().hostNames ?? {});
  useEffect(() => { void refreshMemoryBudget(); }, []);
  const [images, setImages] = useState<ImageEntry[]>([]);
  // the key handler and the loader outlive renders, so they read these refs
  const imagesRef = useRef<ImageEntry[]>([]);
  const currentRef = useRef<Opened | null>(null);
  // whether a listed photo is the open one: by imgid, as a file's virtual
  // copies share its path; until the engine has said, the file's original
  const isOpen = (i: ImageEntry, o = currentRef.current) =>
    !!o && (o.imgid !== null ? i.imgid === o.imgid : i.path === o.path && !i.copy);
  // the listed photos by imgid, built again when the list is replaced: the
  // loader looks one up for every thumbnail, and a scan of a 140,000-photo
  // list for each made a folder read quadratic
  const imageById = useRef<{ of: ImageEntry[]; map: Map<number, ImageEntry> }>({ of: [], map: new Map() });
  // the photos a folder read has asked thumbnails for but not shown yet
  // (showFolder shows batches together, later): without them the loader
  // skipped their disk cache and rendered them without a path, so they
  // were never kept on disk
  const readingById = useRef<Map<number, ImageEntry> | null>(null);
  const entryOf = (imgid: number) => {
    const list = imagesRef.current;
    if (imageById.current.of !== list) {
      const map = new Map<number, ImageEntry>();
      // the first of an imgid wins, as find() did
      for (const i of list) if (!map.has(i.imgid)) map.set(i.imgid, i);
      imageById.current = { of: list, map };
    }
    return imageById.current.map.get(imgid) ?? readingById.current?.get(imgid);
  };
  const loader = useRef<ThumbLoader | null>(null);
  if (!loader.current)
    loader.current = new ThumbLoader(entryOf,
                                     () => loadThumbMemoryMb() * 1024 * 1024,
                                     // the server's refusal is said once, not hidden behind placeholders
                                     (imgid, e) => {
                                       if (imgid >= 0 || thumbError.current) return;
                                       thumbError.current = true;
                                       setStatus(t("app.status.immichThumbnails", { error: e }));
                                     });
  const thumbError = useRef(false);
  // renders edited photos' culling previews ahead (editedPreviews.ts); it waits
  // while the grid's thumbnails are still loading
  useEffect(() => {
    editedPreviews.configure({
      // a photo left without new edits may already have its preview on disk
      fetch: async (entry, size) => (await fetchCachedThumb(entry, size, false, false, true))
        ?? fetchThumb(entry.imgid, size, entry, false, false, false, false, true, true),
      // after a saved edit, wait for its thumbnail: that render brings the
      // cache names up to date, so the disk check above is not a stale hit
      idle: () => { const p = loader.current!.progress(); return p.done >= p.total && !loader.current!.refreshing(); },
      loadSize: () => { try { return Number(settings.get(PREVIEW_SIZE_KEY)) || 0; } catch { return 0; } },
      kind: fileKind,
      setTimer: (fn, ms) => window.setTimeout(fn, ms),
      clearTimer: (h) => window.clearTimeout(h as number),
    });
    return () => editedPreviews.clear();
  }, []);
  const [current, setCurrent] = useState<Opened | null>(null);
  // the open photo's filmstrip cell, kept while the filmstrip shows another
  // folder or an Immich search, so the tools and panels that need it still work
  const [openCell, setOpenCellState] = useState<ImageEntry | null>(null);
  // the latest, for a turn that waited while another photo opened
  const openCellRef = useRef<ImageEntry | null>(null);
  const setOpenCell = useCallback((next: ImageEntry | null | ((was: ImageEntry | null) => ImageEntry | null)) => {
    openCellRef.current = typeof next === "function" ? next(openCellRef.current) : next;
    setOpenCellState(openCellRef.current);
  }, []);
  // Automatic metadata writes can follow a patch before React renders again.
  // Read the synchronously updated open cell first, then the listed photo.
  const currentEntryOf = (imgid: number): ImageEntry | null => {
    const open = openCellRef.current;
    return open?.imgid === imgid ? open : entryOf(imgid) ?? null;
  };
  const [values, publishValues] = useState<Record<string, number>>({});
  // the values as they are this frame. the adjustment panels read these
  // (PanelView), so a panel slider's drag redraws that panel alone; the
  // editor's own `values` follow every CATCH_UP_MS and on release. a render
  // of the whole editor per input filled WebKitGTK's page thread, where the
  // engine's replies wait too (notes in app/docs/dev/performance-tracing.md)
  const [liveValues] = useState(() => new Snapshot<Record<string, number>>({}));
  const panelDrag = useRef(false);
  const editorBehind = useRef(false);
  const catchUpTimer = useRef(0);
  const catchUp = useRef(() => {
    window.clearTimeout(catchUpTimer.current);
    catchUpTimer.current = 0;
    if (!editorBehind.current) return;
    editorBehind.current = false;
    publishValues(liveValues.get());
  });
  const valueUpdates = useRef<FrameUpdates<Record<string, number>> | null>(null);
  valueUpdates.current ??= new FrameUpdates((update) => {
    const next = update(liveValues.get());
    liveValues.set(next);
    // a drag that ended without the release handler (the GUI benchmark's)
    // stops deferring too
    if (panelDrag.current && dragging.current) {
      editorBehind.current = true;
      catchUpTimer.current ||= window.setTimeout(catchUp.current, CATCH_UP_MS);
      return;
    }
    panelDrag.current = false;
    window.clearTimeout(catchUpTimer.current);
    catchUpTimer.current = 0;
    editorBehind.current = false;
    publishValues(next);
  });
  // undo, a preset or another photo reaches the whole editor at once, even during a drag
  const setValues = (update: React.SetStateAction<Record<string, number>>) => {
    panelDrag.current = false;
    valueUpdates.current!.immediate(old => typeof update === "function" ? update(old) : update);
  };
  useEffect(() => () => { valueUpdates.current?.dispose(); window.clearTimeout(catchUpTimer.current); }, []);
  const [status, setStatusRaw] = useState(t("app.status.openFolder"));
  // changes with every status set, so the same words set again are shown again
  const [statusStamp, setStatusStamp] = useState(0);
  // a command the engine's exit cut off reports it as an error; while the
  // engine restarts, and just after, that goes to the console: the restart
  // has its own words (engineEvent)
  const quietUntil = useRef(0);
  // a batch's result, set as its photo reopens, is kept a while: the reopened
  // photo's first frames clear the status, which would wipe it unread
  const keepStatusUntil = useRef(0);
  const setStatus = useCallback((s: React.SetStateAction<string>) => {
    if (typeof s === "string" && isEngineExit(s) && performance.now() < quietUntil.current) {
      console.warn(s);
      return;
    }
    setStatusRaw(s);
    setStatusStamp((n) => n + 1);
  }, []);
  const [morfPhotoFallback, setMorfPhotoFallback] = useState<
    { path: string } | { reason: string; fallback?: "immich" | "local" } | { immichReason: string } | null
  >(null);
  const [morfPhotoCoverage, setMorfPhotoCoverage] = useState<{ indexed: number; eligible: number } | null>(null);
  useEffect(() => {
    const off = listen<{ indexed: number; eligible: number }>("morfphoto-coverage", ({ payload }) => setMorfPhotoCoverage(payload));
    return () => { void off.then(unlisten => unlisten()); };
  }, []);
  useEffect(() => {
    const off = listen<string>("morfphoto-fallback", ({ payload }) => setMorfPhotoFallback({ path: payload }));
    const offSemantic = listen<string | { reason: string; fallback?: "immich" | "local" }>("morfphoto-semantic-fallback", ({ payload }) =>
      setMorfPhotoFallback(typeof payload === "string" ? { reason: payload, fallback: "local" } : payload));
    const offImmich = listen<string | { reason: string }>("immich-semantic-fallback", ({ payload }) =>
      setMorfPhotoFallback({ immichReason: typeof payload === "string" ? payload : payload.reason }));
    return () => {
      void off.then(unlisten => unlisten());
      void offSemantic.then(unlisten => unlisten());
      void offImmich.then(unlisten => unlisten());
    };
  }, []);
  // how far the open folder's reading has got, while it is read
  // `files` lists them all, in the order they are read, once `listed`;
  // `known` are the photos the folder's last read found, shown until read
  const [reading, setReading] = useState<{ done: number; total: number; files: string[]; listed: boolean;
                                           known: Known[] } | null>(null);
  const [folderIssues, setFolderIssues] = useState<{ key: string; names: string[] }[]>([]);
  const readingRef = useRef(reading);
  readingRef.current = reading;
  const [openPanels, setOpenPanels] = useState<Set<string>>(() => {
    try {
      const raw = settings.get("immage.openPanels");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return new Set(parsed.filter((k): k is string => typeof k === "string" && !!k));
      }
    } catch { /* default */ }
    return new Set(["basic"]);
  });
  const openPanelsInit = useRef(false);
  useEffect(() => {
    if (!openPanelsInit.current) { openPanelsInit.current = true; return; }
    try { settings.set("immage.openPanels", JSON.stringify([...openPanels].sort())); } catch { /* not kept */ }
  }, [openPanels]);
  const [layout, setLayoutState] = useState<Layout>(loadLayout);
  const setLayout = (f: (l: Layout) => Layout) =>
    setLayoutState((l) => { const n = f(l); saveLayout(n); return n; });
  // panels slide open and closed; the transition is on only while a toggle
  // runs, so dragging a splitter still follows the pointer exactly
  const [sliding, setSliding] = useState(false);
  const slideTimer = useRef(0);
  const slide = () => {
    setSliding(true);
    window.clearTimeout(slideTimer.current);
    slideTimer.current = window.setTimeout(() => setSliding(false), 260);
  };
  const toggleSide = (k: PanelKey) => {
    if (k === "right" && layoutRef.current.right && rightMode === "map" && geotagState().draft) {
      askMapClose(() => toggleSide(k));
      return;
    }
    slide();
    if ((k === "find" || k === "right") && !layout[k]) revealRightPanel();
    setLayout((l) => ({ ...l, [k]: !l[k] }));
  };
  const ensureRightOpen = () => {
    if (layoutRef.current.right) return;
    slide();
    revealRightPanel();
    setLayout((l) => (l.right ? l : { ...l, right: true }));
  };
  // Lightroom's Tab and ⇧Tab: the panels away, and back as they were
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const stashed = useRef<Record<string, Partial<Layout>>>({});
  const hidePanels = (keys: PanelKey[]) => {
    const l = layoutRef.current, id = keys.join();
    if (keys.includes("right") && l.right && rightMode === "map" && geotagState().draft
      && keys.some((key) => l[key])) {
      askMapClose(() => hidePanels(keys));
      return;
    }
    let next: Partial<Layout>;
    if (keys.some((k) => l[k])) {
      stashed.current[id] = Object.fromEntries(keys.map((k) => [k, l[k]]));
      next = Object.fromEntries(keys.map((k) => [k, false]));
    } else {
      next = stashed.current[id] ?? Object.fromEntries(keys.map((k) => [k, true]));
      delete stashed.current[id];
    }
    slide();
    setLayout((old) => ({ ...old, ...next }));
  };
  const leaveGridRef = useRef<() => void>(() => setGrid(false));
  const [confirmMapClose, setConfirmMapClose] = useState(false);
  const mapCloseAction = useRef<(() => void) | null>(null);
  const geotagExitBlocked = () => {
    if (!geotagOperationActive() && !geotagRecoveryRef.current) return false;
    setStatus(t("geotag.operationActive"));
    return true;
  };
  const askMapClose = (action: () => void) => {
    if (geotagExitBlocked()) return;
    mapCloseAction.current = action;
    setConfirmMapClose(true);
  };
  const inspectedRef = useRef<ImageEntry | null>(null);
  // a rail button: switch the right-hand panel to its mode, or, already
  // showing it, slide the panel shut
  const showRight = (mode: RightMode, forceOpen = false) => {
    if (mode !== "tether" && mode !== "map" && gridRef.current && inspectedRef.current && isVideo(inspectedRef.current)) return;
    if (layoutRef.current.right && rightMode === "map" && geotagState().draft && !(mode === "map" && forceOpen)) {
      askMapClose(() => showRight(mode, forceOpen));
      return;
    }
    cropRequestRef.current++;
    // leaving the crop tool for the mode it was opened over is not a second click
    const wasCropping = croppingRef.current;
    if (wasCropping) leaveCrop(true);
    // Photo editing tools leave the grid for the selected or open photo.
    const leaving = gridRef.current && mode !== "print" && mode !== "map" && mode !== "tether";
    if (leaving) leaveGridRef.current();
    const rightVisible = layoutRef.current.right;
    if (!forceOpen && rightVisible && rightMode === mode && !wasCropping && !leaving) { toggleSide("right"); return; }
    setRightMode(mode);
    if (!rightVisible && !(leaving && mode === "adjust")) toggleSide("right");
  };
  const [filter, setFilter] = useState<Filter>(() => localFilterFromSearch(loadSearch()));
  const [metaText, setMetaText] = useState<TextFields | null>(null);
  // the open photo's keywords, tagged by imgid so switching photos never drops
  // the panel or flashes the previous photo's tags
  const [keywordsState, setKeywordsState] = useState<{ imgid: number; list: string[] } | null>(null);
  const setKeywordsFor = (imgid: number, list: string[]) => setKeywordsState({ imgid, list });
  const [knownKeywords, setKnownKeywords] = useState<string[]>([]);
  const [exporting, setExporting] = useState(false);
  // Copy Settings: the dialog, what it copied, and the last photo's whole
  // edit for Previous
  const [copying, setCopying] = useState(false);
  const clip = useRef<Clip | null>(null);
  const [hasClip, setHasClip] = useState(false);
  // the photo a grid photo's Adjustments > Copy Adjustments… copies from, while
  // its dialog is open: the photo right-clicked, which may not be selected
  const copyFromMenu = useRef<ImageEntry | null>(null);
  // the photo open when that dialog opened: reading another photo closes it,
  // so it is opened again as the dialog closes, copied or not
  const reopenAfterCopy = useRef<{ path: string; imgid: number | null } | null>(null);
  const previous = useRef<Omit<Clip, "agx"> & { agx?: AgxCopy } | null>(null);
  // the quick start guide: by itself on first start, then from the title bar
  const [touring, setTouring] = useState(() => !tourSeen());
  const [tunerOpen, setTunerOpen] = useState(false);
  useEffect(() => { if (current && hasPendingTuner()) setTunerOpen(true); }, [current]);
  const [prefsOpen, setPrefsOpen] = useState<false | true | PrefsTab>(false);
  // a card to scroll Preferences to (Find's CLIP tip: the local photo cache card on General)
  const [prefsCard, setPrefsCard] = useState<string | undefined>();
  // the Immich card: shown once Immich is set up (checked again as
  // Preferences closes), with the server's URL for links into its web app.
  // with `immich` set, the filmstrip holds that search's results, not a folder
  const pendingSearchMetadata = useRef(new Set<Promise<unknown>>());
  const [immichBase, setImmichBase] = useState<string | null>(null);
  // without Immich configured, a stored search that asks for it is turned to this computer's, once,
  // as the Search in choices hold no Immich then
  const immichChecked = useRef(false);
  useEffect(() => {
    if (prefsOpen) return;
    void immichUrl().then((u) => {
      setImmichBase(u);
      if (immichChecked.current) return;
      immichChecked.current = true;
      if (!u && immichFormRef.current.source !== "local") {
        const next = { ...immichFormRef.current, source: "local" as const };
        immichFormRef.current = next; setImmichForm(next); storeSearch(next);
      }
    });
  }, [prefsOpen]);
  // the local CLIP package and remote CLIP providers (morfPhoto / Immich): asked
  // after the first paint and again as Preferences closes, then while a download runs
  const [clipReady, setClipReady] = useState(false);
  const [remoteClip, setRemoteClip] = useState(false);
  const [allRemoteClip, setAllRemoteClip] = useState(false);
  // not shown before the first status answer, so the tip never flashes for an installed model
  const [clipKnown, setClipKnown] = useState(false);
  const [clipTipGone, setClipTipGone] = useState(() => { try { return settings.get("immage.findClipTipDismissed") === "1"; } catch { return false; } });
  const clipReadyRef = useRef(false);
  const remoteClipRef = useRef(false);
  useEffect(() => {
    if (prefsOpen) return;
    let alive = true, timer = 0;
    const ask = () => void loadClipState().then((c) => {
      if (!alive) return;
      if (c.known) {
        clipReadyRef.current = c.installed;
        remoteClipRef.current = c.remoteClip;
        setClipReady(c.installed);
        setRemoteClip(c.remoteClip);
        setAllRemoteClip(c.allRemote);
        setClipKnown(true);
      }
      if (c.downloading) timer = window.setTimeout(ask, 2000);
    });
    timer = window.setTimeout(ask, 0);
    return () => { alive = false; clearTimeout(timer); };
  }, [prefsOpen]);
  const [immich, setImmichState] = useState<{ search: ImmichSearch; next: string | null; busy: boolean } | null>(null);
  const immichRef = useRef(immich);
  const setImmich = (v: typeof immich) => { immichRef.current = v; setImmichState(v); };
  // the Find popup's search half; `filter` is the other. a change searches
  // again a moment later while its results show (changeFind)
  const [immichForm, setImmichForm] = useState<ImmichSearch>(loadSearch);
  const [preferredSearchIn, setPreferredSearchIn] = useState<SearchIn>(() => {
    const saved = settings.get("immage.findSearchIn");
    return saved === "folder" || saved === "library" || saved === "immich" || saved === "both"
      ? saved : searchIn(immichForm);
  });
  const restoreSearchScope = useRef(true);
  const immichFormRef = useRef(immichForm);
  const immichTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(immichTimer.current), []);
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const immichBaseRef = useRef(immichBase);
  immichBaseRef.current = immichBase;
  const find: FindState = { search: immichForm, filter };
  // the saved filter the Find state came from, and its dialogs
  const [savedId, setSavedId] = useState<string | null>(null);
  const [saveDialog, setSaveDialog] = useState(false);
  const [manageSaved, setManageSaved] = useState(false);
  const savedList = useSaved();
  const savedNow = savedList.find((f) => f.id === savedId) ?? null;
  const checkedSavedId = savedNow && sameFind(savedNow.state, find) ? savedNow.id : null;
  // every change of what is searched or filtered, from the popup, the
  // toolbar and the saved filters. `now` runs the search at once, else after
  // a 400 ms pause (typing)
  // the "Immich was skipped" note: only right after a saved or restored search asked for Immich without it
  const [skipShown, setSkipShown] = useState(false);
  const skipRef = useRef(false);
  const showSkip = (v: boolean) => { skipRef.current = v; setSkipShown(v); };
  const changeFind = (next: FindState, now = false, restored = false) => {
    const avail = !!immichBaseRef.current;
    // the query now running, not the form: keystrokes have already changed the form
    const running = combined.current?.getState().query as SearchQuery | null;
    const smart = smartAvailable(clipReadyRef.current, avail, remoteClipRef.current);
    const sameSearch = !!running && JSON.stringify(running.form) === JSON.stringify(effectiveSearch(next.search, smart));
    showSkip(restored && reach(next.search, avail).skipped);
    window.clearTimeout(immichTimer.current);
    const leaving = !needsSearch(next, avail) && !!immichRef.current && !!folderRef.current;
    // back to the open folder, as choosing it does, with the filter on at once
    if (leaving) void showFolder(folderRef.current!);
    immichFormRef.current = next.search; setImmichForm(next.search);
    filterRef.current = next.filter; setFilter(next.filter);
    storeSearch(next.search);
    if (!needsSearch(next, avail)) return;
    restoreSearchScope.current = false;
    const run = () => {
      // only the filters changed: the same search again, so a similar-photos query stays
      const q = combined.current?.getState().query as SearchQuery | null;
      if (sameSearch && immichRef.current && q) {
        const active = Object.entries(combined.current!.getState().sources).filter(([, v]) => v.status !== "idle").map(([k]) => k as "local" | "immich");
        void combined.current!.search({ ...q, filters: effectiveFilter(next, avail) }, active);
      } else void searchImmich(next.search, false, undefined, next.filter);
    };
    if (now) run();
    else immichTimer.current = window.setTimeout(run, 400);
  };
  const changeFindFromPanel = (next: FindState, now?: boolean) => {
    const scope = searchIn(next.search);
    if (scope !== searchIn(immichFormRef.current)) {
      restoreSearchScope.current = false;
      settings.set("immage.findSearchIn", scope);
      setPreferredSearchIn(scope);
    }
    changeFind(next, now);
  };
  // a saved filter sets the whole state; "This folder" is the open folder
  const applySaved = (f: { id: string; state: FindState }) => {
    setSavedId(f.id);
    changeFind(normalizeFind(f.state), true, true);
    restoreSearchScope.current = false;
  };
  const applySavedRef = useRef(applySaved);
  applySavedRef.current = applySaved;
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  // the filmstrip's selection, by image: ratings, labels and rejects apply
  // to all of it, as in Lightroom; the open photo is the active one
  const [selection, setSelection] = useState<Set<number>>(new Set());
  // a batch paste, reset or undo of one: its line under the photo, while the
  // window takes no input
  const [pasting, setPasting] = useState<{ label: string; done: number; total: number; onStop?: () => void } | null>(null);
  const rollCancelRef = useRef(false);
  const pastingRef = useRef(false);
  // every edit, undo, redo, History jump and engine restore of the user's
  // bumps this; an assistant call in the window (assistantLive.ts) stops at its
  // next change when it moved. bumped where the change starts, before
  // record's early return under holdRecord
  const userEdits = useRef(0);
  const menuActionsRef = useRef<Partial<Record<ActionId, () => void>>>({});
  const [supportBundle, setSupportBundle] = useState<SupportValues | null>(null);
  const openSupportBundleRef = useRef<() => Promise<void>>(async () => {});
  // the dialog scrubs the engine's log, so it is told the folders and photo names the app has shown
  openSupportBundleRef.current = async () => {
    setSupportBundle(await supportValues({
      folders: [folder, ...folders],
      photos: images.flatMap((i) => [i.filename, i.path]),
    }));
  };
  const lastKeyActionRef = useRef<{ id: ActionId; t: number } | null>(null);
  const addFolderRef = useRef<() => void | Promise<void>>(() => {});
  const pasteUndoSession = useRef<Session | null>(null);
  // how many times a paste, reset, undo or redo saved each photo: part of
  // GridCulling's in-memory preview key, so it lets go of the one from before
  const pasteRevisions = useRef(new Map<number, number>());
  // the selection's photos by identity, for an id that changes (selectionIdentity.ts)
  const followed = useRef<Followed>(NO_FOLLOW);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  // Lightroom's Grid (G): the filmstrip spread over the editing area
  const [grid, showGrid] = useState(false);
  // Statistics takes the grid's place, so it is only open while `grid` is
  const [statsOpen, setStatsOpen] = useState(false);
  const statsOpenRef = useRef(false);
  statsOpenRef.current = statsOpen;
  // a photo in the editor: the folder's other thumbnails wait while it is
  // worked on (ThumbLoader.holdOffscreen), those on screen load as ever, and
  // the rest load once the photo has been idle 10 s. reads in-memory state
  // only, once a second
  const holdKey = !grid && current ? current.path : null;
  useEffect(() => {
    const l = loader.current;
    if (!l || holdKey === null) return;
    let idleSince = 0;
    const tick = () => {
      const now = performance.now();
      if (!session.current?.idle) idleSince = 0;
      else idleSince ||= now;
      l.holdOffscreen(!idleSince || now - idleSince < 10_000);
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => { window.clearInterval(timer); l.holdOffscreen(false); };
  }, [holdKey]);
  // People (the faces in the photos) also takes the grid's place, while `grid` is and Statistics is not;
  // the face boxes over the open photo, and the face picked in them or the Library card
  const peopleFlag = usePeopleOn();
  const peopleOn = grid && peopleFlag && !statsOpen;
  const peopleBadge = usePeopleBadge();
  const [showFaces, setShowFaces] = useState(false);
  const [faceSel, setFaceSel] = useState<number | null>(null);
  const facesAvailable = useFacesOn();
  const facesAvailableRef = useRef(facesAvailable);
  facesAvailableRef.current = facesAvailable;
  const faceBox = useRef<HTMLDivElement>(null);
  // Books: the shelf and the book editor, over the whole window (books/BooksView.tsx)
  const [booksOpen, setBooksOpen] = useState(false);
  const booksOpenRef = useRef(false);
  booksOpenRef.current = booksOpen;
  const [bookRequest, setBookRequest] = useState<NewBookRequest | null>(null);
  // a book an assistant asked to show (open_in_immage, books_mcp.rs)
  const [bookShow, setBookShow] = useState<{ id: string; seq: number } | null>(null);
  useEffect(() => {
    const timer = setInterval(() => {
      void commands.bookOpenRequest().then((id) => {
        if (!id) return;
        booksOpenRef.current = true;
        setBooksOpen(true);
        setBookRequest(null);
        setBookShow({ id, seq: Date.now() });
      }).catch(() => {});
    }, 3000);
    return () => clearInterval(timer);
  }, []);
  // whatever shows the grid or the photo leaves Statistics
  const setGrid = (on: boolean) => {
    statsOpenRef.current = false;
    setStatsOpen(false);
    gridRef.current = on;
    showGrid(on);
    if (on) cropRequestRef.current++;
  };
  // Unstacking from the toolbar while a filter or search is active keeps every
  // file of each matching stack visible side by side until re-stacked or the
  // view changes.
  const [splitFiltered, setSplitFiltered] = useState(false);
  const [libraryLayout, changeLibraryLayout] = useState(getLibraryLayout);
  const [timeline, changeTimeline] = useState(getGridTimeline);
  const libraryNavigation = useRef<LibraryNavigation | null>(null);
  const keyboardFocus = useRef<number | null>(null);
  const gridRef = useRef(false);
  gridRef.current = grid;
  // Lightroom's Auto Hide & Show: with it on, an open side panel or the
  // filmstrip, if not pinned, floats over the photo, slides in when the
  // pointer reaches its edge of the window (the rail, on the right; the
  // toolbar, below) and away a moment after the pointer leaves it, so the
  // photo keeps the whole window and never re-renders as panels come and go
  const [autoHide, setAutoHide] = useState(loadAutoHide);
  const [pins, setPins] = useState<PanelPins>(loadPins);
  const [revealed, setRevealed] = useState<Pins>({ left: false, right: false, strip: false });
  const revealedRef = useRef(revealed);
  const revealRightPanel = () => {
    revealedRef.current = { ...revealedRef.current, right: true };
    setRevealed(revealedRef.current);
  };
  const leftAside = useRef<HTMLElement>(null);
  const leftScroll = useRef<HTMLDivElement>(null);
  const rightAside = useRef<HTMLElement>(null);
  const rail = useRef<HTMLElement>(null);
  const [hiddenRail, setHiddenRail] = useState<Set<HideableRailItem>>(loadHiddenRailItems);
  const [railMenu, setRailMenu] = useState<RailMenuState | null>(null);
  const railClickGuard = useRef(new SecondaryClickGuard());
  const commitHideRailItem = (id: HideableRailItem) => {
    if (id === "people" && peopleOn) setPeopleOn(false);
    else if (id === "map" && layoutRef.current.right && rightMode === "map") setRightMode("adjust");
    else if ((id === "zones" || id === "film" || id === "negative" || id === "presets" || id === "print") && rightMode === id) {
      setRightMode("adjust");
    }
    setHiddenRail((prev) => {
      const next = hideRailItemInSet(prev, id);
      saveHiddenRailItems(next);
      return next;
    });
  };
  const hideRailItem = (id: HideableRailItem) => {
    if (id === "map" && layoutRef.current.right && rightMode === "map" && geotagState().draft) {
      askMapClose(() => commitHideRailItem("map"));
      return;
    }
    commitHideRailItem(id);
  };
  const showRailItem = (id: HideableRailItem) => {
    setHiddenRail((prev) => {
      const next = showRailItemInSet(prev, id);
      saveHiddenRailItems(next);
      return next;
    });
  };
  const showAllRailItems = () => {
    setHiddenRail(() => {
      const next = new Set<HideableRailItem>();
      saveHiddenRailItems(next);
      return next;
    });
  };
  const onRailContextMenu = (e: React.MouseEvent<HTMLElement>) => {
    // Preserve existing rail button menus (e.g. Library's Immich results menu)
    if (e.defaultPrevented) return;
    railClickGuard.current.contextMenu(e.button);
    const target = e.target as HTMLElement | null;
    let button = target?.closest<HTMLElement>("button") ?? null;
    // Disabled buttons do not receive pointer events; hit-test them so
    // right-clicking a disabled optional tool still offers Hide.
    if (!button && rail.current) {
      for (const candidate of rail.current.querySelectorAll<HTMLElement>("button")) {
        const r = candidate.getBoundingClientRect();
        if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
          button = candidate;
          break;
        }
      }
    }
    e.preventDefault();
    if (button) {
      const railId = button.dataset.railItem;
      if (!isHideableRailItem(railId)) return;
      const name = t(RAIL_ITEM_LABEL_KEYS[railId]);
      setRailMenu({
        x: e.clientX,
        y: e.clientY,
        items: [{ label: t("app.rail.menu.hide", { name }), run: () => hideRailItem(railId) }],
      });
      return;
    }
    const hidden = hiddenRailItemsInOrder(hiddenRail);
    const items: RailMenuItem[] = hidden.length === 0
      ? [{ note: t("app.rail.menu.allShown") }]
      : [
          ...hidden.map((id) => ({
            label: t("app.rail.menu.show", { name: t(RAIL_ITEM_LABEL_KEYS[id]) }),
            run: () => showRailItem(id),
          })),
          ...(hidden.length > 1 ? ["sep" as const, { label: t("app.rail.menu.showAll"), run: showAllRailItems }] : []),
        ];
    setRailMenu({ x: e.clientX, y: e.clientY, items });
  };
  const onRailKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.code === "Enter" || e.code === "Space") railClickGuard.current.pointerDown(0);
    if (e.code !== "ContextMenu" && !(e.shiftKey && e.code === "F10")) return;
    const button = (e.target as HTMLElement | null)?.closest<HTMLElement>("button");
    const railId = button?.dataset.railItem;
    if (!button || !isHideableRailItem(railId)) return;
    e.preventDefault();
    const r = button.getBoundingClientRect();
    const name = t(RAIL_ITEM_LABEL_KEYS[railId]);
    setRailMenu({
      x: r.left,
      y: r.top,
      items: [{ label: t("app.rail.menu.hide", { name }), run: () => hideRailItem(railId) }],
    });
  };
  const stripSlot = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  // the floating filmstrip sits just above the toolbar
  const [toolbarSpace, setToolbarSpace] = useState(44);
  useEffect(() => {
    const el = toolbar.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setToolbarSpace(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const floatingRef = useRef<Pins>({ left: false, right: false, strip: false });
  const pinButton = (side: keyof PanelPins) => autoHide && (
    <button className={`tool pin${pins[side] ? " on" : ""}`}
            title={pins[side] ? t("app.pin.unpin") : t("app.pin.pin")}
            onClick={() => setPins((p) => { const n = { ...p, [side]: !p[side] }; storePins(n); return n; })}>
      <PinIcon on={pins[side]} /></button>
  );
  // the GPU providers this computer has for AI, asked of the engine once
  const [accel, setAccel] = useState<AccelProvider[] | null>(null);
  useEffect(() => { commands.aiAccel().then(setAccel).catch(() => setAccel([])); }, []);
  // Preferences' cache limits, which the app's caches start without
  useEffect(() => { applyCacheLimits(); }, []);
  // a photo's right-click menu, where it was clicked
  // the photos it acts on are the selection when the click is in it, else
  // that photo alone
  const [captureDialog, setCaptureDialog] = useState<{ targets: ImageEntry[]; reference: ImageEntry; undo?: CaptureTimeEntry[] } | null>(null);
  const [captureUndo, setCaptureUndo] = useState<CaptureTimeEntry[]>([]);
  const startCaptureAdjustment = (targets: ImageEntry[], preferred?: ImageEntry) => {
    const local = targets.filter(localPhoto);
    const valid = (i: ImageEntry) => Number.isFinite(captureMillis(i.exif.datetime));
    const reference = preferred && local.some((i) => i.imgid === preferred.imgid) && valid(preferred)
      ? preferred : local.find(valid);
    if (reference) setCaptureDialog({ targets: local, reference });
    else setStatus(t("app.status.noCaptureTime"));
  };
  const startCaptureUndo = () => {
    const reference = imagesRef.current.find((i) => i.imgid === captureUndo[0]?.imgid);
    if (reference) setCaptureDialog({ targets: [], reference, undo: captureUndo.map((e) => ({ imgid: e.imgid, before: e.after, after: e.before })) });
    else setStatus(t("app.status.captureUndoFolder"));
  };
  const applyCaptureTimes = async (entries: CaptureTimeEntry[]) => {
    const reply = await commands.captureTimes(entries);
    const changed = reply.updates.filter((e) => !e.error);
    const times = new Map(changed.map((e) => [e.imgid, e.after]));
    const changedPhoto = (i: ImageEntry): ImageEntry => ({
      ...i,
      exif: { ...i.exif, datetime: times.get(i.imgid)! },
      ...clearedMetadataFields(i, ["capture_time"]),
    });
    updateImages(byCaptureTime(imagesRef.current.map((i) => times.has(i.imgid) ? changedPhoto(i) : i)));
    setOpenCell((i) => i && times.has(i.imgid) ? changedPhoto(i) : i);
    if (captureDialog?.undo) {
      const restored = new Set(changed.map((e) => e.imgid));
      setCaptureUndo((old) => old.filter((e) => !restored.has(e.imgid)));
    } else if (changed.length) setCaptureUndo(changed);
    const failures = reply.updates.filter((e) => e.error);
    const message = `${changed.length} photo${changed.length === 1 ? "" : "s"} ${captureDialog?.undo ? "restored" : "adjusted"}.`
      + (failures.length ? ` ${failures.length} could not be saved; their capture times were left unchanged. ${metadataErrorText(failures[0].error)}.` : "")
      + (!captureDialog?.undo && changed.length ? " Undo Capture Time Adjustment is available in the photo context menu." : "");
    setStatus(message);
    return message;
  };
  const [renameGroups, setRenameGroups] = useState<ImageEntry[][] | null>(null);
  const [fileMenu, setFileMenu] = useState<{ x: number; y: number; imgid: number | null; targets: ImageEntry[]; selected: ImageEntry[] } | null>(null);
  // right-click on the Immich card or the results' empty space: the search
  // in Immich's web app
  const showResultsMenu = (e: React.MouseEvent) => {
    if (!canShowResultsMenu(immichBaseRef.current, immichRef.current?.search)) return;
    e.preventDefault();
    setFileMenu({ x: e.clientX, y: e.clientY, imgid: null, targets: [], selected: [] });
  };
  // Geotag staging keeps exact filter-hidden targets. Ordinary commands use
  // the visible grid only while Geotag owns it; the editor and other modes keep
  // their folder-wide behavior. Refs make mode and listing current when an
  // asynchronous handler constructs targets.
  const ordinaryGeotagGrid = () =>
    mapOpenRef.current && mapModeRef.current === "geotag" && gridRef.current;
  const ordinaryPhotoScope = () =>
    ordinaryGeotagGrid() ? shownRef.current : imagesRef.current;
  const ordinarySelectedPhotos = ({ from, selection, fallback = [] }: {
    from?: ImageEntry; selection: ReadonlySet<number>; fallback?: ImageEntry[];
  }) => {
    const geotagGrid = ordinaryGeotagGrid();
    const pool = ordinaryPhotoScope();
    const chosen = from ? markScope(from, pool, selection)
      : selection.size ? pool.filter((photo) => selection.has(photo.imgid)) : fallback;
    if (!geotagGrid || chosen.length === 0) return chosen;
    const visibleIds = new Set(pool.map((photo) => photo.imgid));
    // A hidden open-photo fallback is not an explicit target. Explicit menu,
    // dialog and paste snapshots bypass this constructor at write time.
    if (from && !visibleIds.has(from.imgid)) return [];
    return chosen.filter((photo) => visibleIds.has(photo.imgid));
  };
  const ordinaryTargetIds = (ids: readonly number[]) => {
    const chosen = [...ids];
    if (!ordinaryGeotagGrid() || chosen.length === 0) return chosen;
    const visible = new Set(shownRef.current.map((photo) => photo.imgid));
    return chosen.filter((imgid) => visible.has(imgid));
  };

  const showFileMenu = (e: React.MouseEvent, imgid: number) => {
    e.preventDefault();
    const sel = selectionRef.current;
    const hit = imagesRef.current.find((i) => i.imgid === imgid);
    const selected = hit ? ordinarySelectedPhotos({ from: hit, selection: sel }) : [];
    // Partners are intentional stack expansion, added after the base scope.
    setFileMenu({ x: e.clientX, y: e.clientY, imgid, targets: withPartners(selected), selected });
  };
  // the photos a thumbnail drags, as its menu takes them: the selection it
  // is in, or itself, with its stacked partners
  const dragSet = (i: ImageEntry) => {
    return withPartners(ordinarySelectedPhotos({ from: i, selection: selectionRef.current }));
  };
  // photos dropped on a folder, waiting for the confirmation (MoveDialog).
  // `all` is what was dropped, stacked companions included; `list` is what
  // the request sends, without the companions when they are left out
  const [resetConfirmation, setResetConfirmation] = useState<{ run: (deleteSidecar: boolean) => void; count?: number; sidecar?: boolean } | null>(null);
  const [moveDialog, setMoveDialog] = useState<(MoveAsk & { list: ImageEntry[]; req: MoveRequest;
                                                 plan: MovePlan | null; error: string | null }) | null>(null);
  const [folderMoveDialog, setFolderMoveDialog] = useState<{
    job: number; req: FolderMoveRequest; copy: boolean; plan: FolderMovePlan | null; error: string | null;
  } | null>(null);
  const [folderTransfer, setFolderTransfer] = useState<{ source: string; target: string } | null>(null);
  const folderMoveBusy = useRef(false);
  const [canvasColor, setCanvasColor] = useState<Canvas>(loadCanvas);
  const [focusMode, setFocusMode] = useState(loadFocusMode);
  const [cullingExpanded, setCullingExpanded] = useState(false);
  const [findPanelExpanded, setFindPanelExpanded] = useState(true);
  // Find folded by Culling / Focus mode, or after leaving a culling review:
  // expanding Find again keeps the folder browsed instead of switching back to
  // a saved library-wide Search in scope and jumping to the top.
  const findReopenQuiet = useRef(false);
  // bumped to close GridCulling's lightbox from outside
  const [lightboxClose, setLightboxClose] = useState(0);
  // leaving the review for Find or editing puts the grid back as it was before it; the review is kept for the
  // Culling card's Resume, as the bar's Close > Keep for later does (not while an Apply or Undo is writing)
  const parkReview = () => {
    const { plan, applying } = cullState();
    if (!plan || applying) return;
    setLightboxClose((n) => n + 1);
    showPlan(null);
  };
  // Culling and Find share the column: Focus mode keeps one open, and Alt does the reverse, as the editing panels do
  const toggleLibraryPanel = (panel: "culling" | "find", alt: boolean) => {
    const open = { culling: cullingExpanded, find: findPanelExpanded };
    const solo = focusMode ? !alt && !open[panel] : alt;
    const next = solo ? { culling: false, find: false, [panel]: !open[panel] } : { ...open, [panel]: !open[panel] };
    if (panel === "culling" && open.find && !next.find) findReopenQuiet.current = true;
    if (panel === "find" && !next.find) findReopenQuiet.current = false;
    if (panel === "find" && next.find && cullState().plan && !cullState().applying) findReopenQuiet.current = true;
    setCullingExpanded(next.culling); setFindPanelExpanded(next.find);
    if (panel === "find" && next.find) parkReview();
  };
  const [editMode, setEditMode] = useState(loadEditMode);
  // the Adjustments header's mode button and Preferences > General share this
  const chooseEditMode = useCallback((v: EditMode) => { setEditMode(v); storeEditMode(v); }, []);
  const [overlayColor, setOverlayColor] = useState(loadOverlayColor);
  // the guides' color, for the stylesheet (styles.css, --guide)
  const [guideColor, setGuideColor] = useState(loadGuideColor);
  useEffect(() => { document.documentElement.style.setProperty("--guide", guideRgb(guideColor).join(", ")); }, [guideColor]);
  // Preferences' performance overlay, and Rust told of it once
  const [perfHud, setPerfHud] = useState(perf.enabled);
  useEffect(() => { perf.init(); }, []);
  const [stackPairs, setStackPairs] = useState(loadStackPairs);
  const [expandedStacks, setExpandedStacks] = useState<Set<string>>(() => new Set());
  // the grid view's cell height (Preferences > General > Library; ⌘+ ⌘- and
  // a pinch or ⌘ wheel in the grid), any size in its range. a key step eases
  // there over 150 ms, as the photo's zoom does; a pinch follows the fingers.
  // the setting is written once the size settles, not every frame
  const [gridSize, setGridSize] = useState(loadGridSize);
  const gridAnim = useRef({ raf: 0, target: gridSize, now: gridSize, store: 0 });
  const settleGridSize = (v: number) => {
    const a = gridAnim.current;
    window.clearTimeout(a.store);
    a.store = window.setTimeout(() => storeGridSize(Math.round(v)), 250);
  };
  const applyGridSize = (v: number) => {
    const a = gridAnim.current;
    if (a.raf) { cancelAnimationFrame(a.raf); a.raf = 0; }
    a.target = a.now = clampGridSize(v);
    setGridSize(a.now);
    settleGridSize(a.now);
  };
  const chooseGridSize = (v: number) => applyGridSize(v);
  const zoomGrid = (factor: number) => applyGridSize(gridAnim.current.now * factor);
  const stepGridSize = (by: number) => {
    const a = gridAnim.current;
    const from = a.now;
    const to = clampGridSize((a.raf ? a.target : a.now) * 1.25 ** by);
    if (a.raf) cancelAnimationFrame(a.raf);
    a.raf = 0;
    a.target = to;
    if (Math.abs(to - from) < 0.5) return;
    const start = performance.now();
    const frame = (t: number) => {
      const k = Math.min(1, (t - start) / 150);
      a.now = from + (to - from) * (1 - (1 - k) ** 3);
      setGridSize(a.now);
      a.raf = k < 1 ? requestAnimationFrame(frame) : 0;
    };
    a.raf = requestAnimationFrame(frame);
    settleGridSize(to);
  };
  // the import screen, over the editor until closed
  const [importOpen, setImportOpen] = useState(false);
  const importOpenRef = useRef(false);
  importOpenRef.current = importOpen;
  const openImport = () => {
    if (importOpenRef.current) void import("@immporter/embed").then((m) => m.refreshImporter());
    else setImportOpen(true);
  };
  const endTour = () => setTouring(false);
  // the tour points at both side panels, the filmstrip and the Adjustments
  // panels, so they show while it runs
  useEffect(() => {
    if (!touring) return;
    setImportOpen(false);
    if (croppingRef.current) leaveCrop(true);
    setLayout((l) => ({ ...l, left: true, right: true, strip: true }));
    setRightMode("adjust");
  }, [touring]);
  // the crop tool: while it is open the crop module is bypassed, so the
  // whole image shows under the rectangle, which is applied on Done
  const [cropping, setCropping] = useState(false);
  // what the right-hand panel shows: the adjustments, or the presets
  const [rightMode, setRightMode] = useState<RightMode>("adjust");
  const previousRightMode = useRef(rightMode);
  useEffect(() => {
    const previous = previousRightMode.current;
    previousRightMode.current = rightMode;
    // Direct Library/open-photo switches also pass through the same draft guard.
    if (previous === "map" && rightMode !== "map" && geotagState().draft) {
      const destination = rightMode;
      setRightMode("map");
      askMapClose(() => setRightMode(destination));
    }
  }, [rightMode]);
  const [manageEditingPresets, setManageEditingPresets] = useState(false);
  const [editingPresetPick, setEditingPresetPick] = useState<string>();
  const [modulePresets, setModulePresets] = useState<DtPreset[]>([]);
  const [tethering, setTethering] = useState(() => settings.get("immage.tethering") === "1");
  const [omTransport, setOmTransport] = useState<OmTransport>(() => settings.get("immage.omTransport") === "wifi" ? "wifi" : "usb");
  const omCamera = useOmPairing(tethering);
  const [otherCamerasSupported, setOtherCamerasSupported] = useState(false);
  const [cameraSource, setCameraSource] = useState<"om" | "gphoto">("om");
  const [gphotoDevices, setGphotoDevices] = useState<GphotoDevice[]>([]);
  const [gphotoSelection, setGphotoSelection] = useState("");
  const [gphotoScan, setGphotoScan] = useState(0);
  const [gphotoStatus, setGphotoStatus] = useState<"scanning" | "ready" | "error">("scanning");
  const tetherPanel = tethering && rightMode === "tether" && !cropping;
  const tetherPanelRef = useRef(tetherPanel);
  tetherPanelRef.current = tetherPanel;
  // Only tools that work with the grid can open alongside it.
  const rightOpen = layout.right && (!grid || rightMode === "print" || rightMode === "map" || tetherPanel);
  const cameraPanelVisible = tetherPanel && rightOpen;
  const gphotoActive = otherCamerasSupported && cameraSource === "gphoto";
  const gphotoDevice = gphotoStatus === "ready"
    ? gphotoDevices.find(device => gphotoDeviceKey(device) === gphotoSelection) : undefined;
  const cameraRef = useMemo<CameraRef | null>(() => {
    if (gphotoActive) return gphotoDevice ? { driver: "Gphoto", model: gphotoDevice.model, port: gphotoDevice.port } : null;
    if (omTransport === "usb") return USB_CAMERA_REF;
    return omCamera.pairing ? { driver: "Om", connection: { kind: "wifi", ...omCamera.pairing } } : null;
  }, [gphotoActive, gphotoDevice, omTransport, omCamera.pairing]);
  useEffect(() => {
    if (!tethering) return;
    let active = true;
    // Native USB pairing and libgphoto2 share the macOS/Linux platform gate.
    void commands.omUsbPairingSupported().then(value => {
      if (active) setOtherCamerasSupported(value);
    }).catch(() => {});
    return () => { active = false; };
  }, [tethering]);
  useEffect(() => {
    if (!cameraPanelVisible || !gphotoActive) {
      setGphotoStatus("scanning");
      return;
    }
    let active = true;
    setGphotoStatus("scanning");
    void commands.cameraDiscover().then(devices => {
      if (!active) return;
      setGphotoDevices(devices);
      setGphotoSelection(previous => previous || (devices.length === 1 ? gphotoDeviceKey(devices[0]) : ""));
      setGphotoStatus("ready");
    }).catch(() => {
      if (!active) return;
      setGphotoDevices([]);
      setGphotoStatus("error");
    });
    return () => { active = false; };
  }, [cameraPanelVisible, gphotoActive, gphotoScan]);
  const activeUsbCamera = cameraPanelVisible && !gphotoActive && omTransport === "usb" ? USB_CAMERA_REF : null;
  useEffect(() => {
    if (!activeUsbCamera) return;
    return () => {
      void commands.cameraRelease(activeUsbCamera).catch(() => {});
    };
  }, [activeUsbCamera]);
  // in the grid the right-hand column holds Find, locked in place, in the tools' stead
  const findLocked = grid && rightMode !== "print" && rightMode !== "map" && !tetherPanel;
  const rightPanel = findLocked ? "find" : "right";
  const rightWidth = layout.rightWidth;
  // Statistics and People have their own filters and use the panel's width: Find would filter the grid they cover
  const rightPanelOpen = layout[rightPanel] && !statsOpen && !peopleOn;
  // the Map panel is on show. only then does the place picked on it narrow the grid: closed, nothing would say why
  const mapOpen = rightPanelOpen && rightMode === "map" && !cropping;
  const mapOpenRef = useRef(mapOpen);
  mapOpenRef.current = mapOpen;
  // tethering and the map are not about the open photo: without its histogram, edit buttons and Copy and Paste
  const photoTools = !tetherPanel && !mapOpen;
  const trip = useTrip();
  const geotag = useGeotag();
  const [mapMode, setMapMode] = useState<MapMode>("places");
  const [geotagNeedsOnly, setGeotagNeedsOnly] = useState(false);
  const [geotagRecovering, setGeotagRecovering] = useState(false);
  const geotagRecoveryRef = useRef<{ epoch: number; promise: Promise<void> } | null>(null);
  const geotagJobRef = useRef<number | null>(null);
  const mapModeRef = useRef(mapMode);
  mapModeRef.current = mapMode;
  useEffect(() => {
    // Weak keys retire old folder listings; leaving Geotag also releases the
    // current listing's index when only the panel closes.
    if (!mapOpen || mapMode !== "geotag") clearCachedGeotagPhotoIndexes();
  }, [mapOpen, mapMode]);
  const mapPointReader = useRef<MapPointReader["current"]>(null);
  const mapDropReader = useRef<MapDropReader["current"]>(null);
  const mapRefineReader = useRef<MapRefineReader["current"]>(null);
  useEffect(() => { if (!mapOpen && mapMode !== "places") setMapMode("places"); }, [mapOpen, mapMode]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!geotagState().draft) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);
  const [mapSlot, setMapSlot] = useState<HTMLElement | null>(null);
  const [mapThumbs] = useState(() => ({
    get: (id: number) => loader.current?.get(id),
    request: (ids: number[]) => loader.current?.request(ids, true),
    watch: (id: number, on: () => void) => loader.current?.watch(id, on) ?? (() => {}),
    retain: (id: number) => loader.current?.retain(id) ?? (() => {}),
  }));
  const rightPanelRef = useRef<"find" | "right">(rightPanel);
  rightPanelRef.current = rightPanel;
  const [zonesAdvanced, toggleZonesAdvanced] = useAdvanced("zones");
  // masks: the session's, mirrored for rendering, the one being edited, and
  // the drawing tool
  const [masks, setMasks] = useState<Mask[]>([]);
  const [maskSel, setMaskSel] = useState<string | null>(null);
  const [shapeSel, setShapeSel] = useState(0);
  const [maskTool, setMaskTool] = useState<MaskTool | null>(null);
  const pathActionsRef = useRef<PathKeyActions | null>(null);
  const maskDragGesture = useRef(0);
  const [toolTarget, setToolTarget] = useState<ToolTarget>("new");
  // the parametric component's pickers: show reads the photo under the
  // pointer onto its slider; set range is a tool, for one channel
  const [pickShow, setPickShow] = useState(false);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [pickChan, setPickChan] = useState<BlendifChannel>("g");
  // the tab the parametric editor shows: the overlay takes its color
  const [pmTab, setPmTab] = useState<BlendifChannel | null>(null);
  const [brush, setBrush] = useState<BrushSettings>({ size: 0.05, hardness: 0.5, density: 1, erase: false });
  // the red overlay starts off; it shows anyway while a shape is drawn or
  // dragged (MaskOverlay), and O or the panel's switch keeps it on
  const [maskOverlay, setMaskOverlay] = useState<OverlayToggle>({ on: false, hold: null });
  // the mask createShape last made, for the Masks panel to open its Tone
  const [freshMask, setFreshMask] = useState<{ name: string; n: number } | null>(null);
  // the overlay steps aside while a mask's sliders move, so the change can
  // be seen, and comes back a moment after they stop
  const [adjusting, setAdjusting] = useState(false);
  const adjustTimer = useRef(0);
  const adjusted = () => {
    setAdjusting(true);
    window.clearTimeout(adjustTimer.current);
    adjustTimer.current = window.setTimeout(() => setAdjusting(false), 900);
  };
  // a slider that shapes the mask moving (refinements, ranges, depth): the
  // overlay shows, overlays on or not, and stays a moment after so the
  // engine's mask can catch up
  const [refining, setRefining] = useState(false);
  const refiningRef = useRef(false);
  refiningRef.current = refining;
  const refineTimer = useRef(0);
  const rangeInteracting = useRef(false);
  const refined = () => {
    setRefining(true);
    window.clearTimeout(refineTimer.current);
    refineTimer.current = window.setTimeout(() => { if (!rangeInteracting.current) setRefining(false); }, 1500);
  };
  const maskBox = useRef<HTMLDivElement>(null);
  const liquifyBox = useRef<HTMLDivElement>(null);
  const masksMode = rightMode === "masks";
  useEffect(() => {
    rangeInteracting.current = false;
    window.clearTimeout(refineTimer.current);
    setRefining(false);
    return () => { rangeInteracting.current = false; window.clearTimeout(refineTimer.current); };
  }, [maskSel, current, masksMode]);
  // Mood's subject (MOOD_MASK) is Color Grading's, never a mask the user lists or edits
  const syncMasks = () => setMasks((session.current?.masks ?? []).filter((m) => !isMoodMask(m.name)));
  // Heal and Clone: the image's spots, the selected one, the brush for new
  // ones, and Visualize Spots' threshold (null when off)
  const healMode = rightMode === "heal";
  const [spots, setSpots] = useState<Spot[]>([]);
  const [spotSelection, setSpotSelection] = useState<number[]>([]);
  const spotSel = spotSelection.at(-1) ?? null;
  const setSpotSel = (index: number | null) => setSpotSelection(index === null ? [] : [index]);
  const toggleSpotSelection = (index: number) => setSpotSelection((selected) =>
    selected.includes(index) ? selected.filter((i) => i !== index) : [...selected, index]);
  const [spotTool, setSpotTool] = useState<SpotTool>({
    mode: "heal", size: 0.03, feather: 0.5, opacity: 1,
    fill_mode: 1, fill_color: null, fill_brightness: 0, blur_type: 0, blur_radius: 10,
  });
  // the photo's fill and blur layers' settings, the layer new spots and the
  // settings controls are for, and the eyedropper that is on (a spot's
  // color, or the color range the layer is limited to)
  const [spotLayers, setSpotLayers] = useState<FillSettings[]>([DEFAULT_FILL]);
  const [activeLayerState, setActiveLayer] = useState(0);
  const activeLayer = Math.min(activeLayerState, spotLayers.length - 1);
  const spotFill = spotLayers[activeLayer] ?? DEFAULT_FILL;
  const [fillHidden, setFillHidden] = useState(false);
  const [spotRangeHover, setSpotRangeHover] = useState(false);
  const [spotRangePinned, setSpotRangePinned] = useState(false);
  const [spotRangeMuted, setSpotRangeMuted] = useState(false);
  const spotRangePreview = spotRangePinned || (spotRangeHover && !spotRangeMuted);
  const toggleSpotRange = (on = !spotRangePreview) => {
    setSpotRangePinned(on);
    setSpotRangeMuted(!on && spotRangeHover);
  };
  const hoverSpotRange = useCallback((on: boolean) => {
    setSpotRangeHover(on);
    if (!on) setSpotRangeMuted(false);
  }, []);
  const spotRangeAvailable = (spotFill.ranges as unknown as Range[]).some((range) =>
    range.type !== "parametric" || Object.values(range.channels).some(channelActive));
  useEffect(() => {
    setSpotRangePinned(false);
    setSpotRangeMuted(false);
    setSpotRangeHover(false);
  }, [current, healMode, rightOpen]);
  useEffect(() => {
    if (!spotRangeAvailable) setSpotRangePinned(false);
  }, [spotRangeAvailable]);
  const [spotPick, setSpotPick] = useState<"color" | "range" | null>(null);
  const [customHsl, setCustomHsl] = useState<CustomHslColor[]>([]);
  const [customHslIndex, setCustomHslIndex] = useState(0);
  const [maskHslIndices, setMaskHslIndices] = useState<Record<string, number>>({});
  const [hslPick, setHslPick] = useState<{ scope: "global" | "mask"; mode: CustomHslPickMode; index?: number } | null>(null);
  const hslPickRef = useRef(hslPick);
  hslPickRef.current = hslPick;
  const hslRangeKeyRef = useRef<(toggle: boolean) => boolean>(() => false);
  const [hslCustomTabOpen, setHslCustomTabOpen] = useState(false);
  const [maskHslCustomTabOpen, setMaskHslCustomTabOpen] = useState(false);
  const [hslRangeHover, setHslRangeHover] = useState(false);
  const [hslRangePinned, setHslRangePinned] = useState(false);
  const [hslRangeMuted, setHslRangeMuted] = useState(false);
  const hslRangePreview = hslRangePinned || (hslRangeHover && !hslRangeMuted);
  const toggleHslRange = (on = !hslRangePreview) => {
    setHslRangePinned(on);
    setHslRangeMuted(!on && hslRangeHover);
  };
  const hoverHslRange = useCallback((on: boolean) => {
    setHslRangeHover(on);
    if (!on) setHslRangeMuted(false);
  }, []);
  const [visualize, setVisualize] = useState<number | null>(null);
  // Show Spots, remembered; H hides the spots and brings back the choice before
  const [showSpots, setShowSpotsState] = useState<ShowSpots>(() => {
    const v = settings.get("immage.healShowSpots");
    return v === "selected" || v === "never" ? v : "always";
  });
  const shownSpotsRef = useRef<ShowSpots>(showSpots === "never" ? "always" : showSpots);
  const setShowSpots = (v: ShowSpots) => {
    if (v !== "never") shownSpotsRef.current = v;
    setShowSpotsState(v);
    settings.set("immage.healShowSpots", v);
  };
  const [showSpotOverlay, setShowSpotOverlayState] = useState(() => settings.get("immage.healShowOverlay") !== "false");
  const setShowSpotOverlay = (show: boolean) => {
    setShowSpotOverlayState(show);
    settings.set("immage.healShowOverlay", String(show));
  };
  // Generative removal is a temporary preview, not a retouch edit. Separate
  // reply and run tokens drop stale pixels without re-admitting a second
  // inference while the first still owns the busy state.
  const [generativeBusy, setGenerativeBusy] = useState(false);
  const [generativePreview, setGenerativePreview] = useState<(LamaPreviewPixels & { path: string; imgid: number }) | null>(null);
  // the exact mask, source and edit generation the shown preview was made
  // from, retained so Apply uses that mask rather than a changed selection
  const [generativeApply, setGenerativeApply] = useState<{ mask: LamaRemoveMask; path: string; imgid: number; request: number } | null>(null);
  const [generativeApplying, setGenerativeApplying] = useState(false);
  const [lamaModelInstalled, setLamaModelInstalled] = useState<boolean | null>(null);
  useEffect(() => {
    if (!healMode || prefsOpen) return;
    let request = 0;
    const refresh = () => {
      const id = ++request;
      void commands.aiModelStatus("lama").then((m) => {
        if (id === request) setLamaModelInstalled(m.installed);
      }, () => {
        if (id === request) setLamaModelInstalled(false);
      });
    };
    window.addEventListener("ai-models-changed", refresh);
    refresh();
    return () => { request++; window.removeEventListener("ai-models-changed", refresh); };
  }, [healMode, prefsOpen]);
  // What to remove: strokes and AI objects gather here until Remove, and none
  // is a retouch edit. The tool in hand adds to it; null leaves the Heal brush.
  const [removeTool, setRemoveToolState] = useState<RemoveTool | null>(null);
  const [removeErase, setRemoveErase] = useState(false);
  // every selection so far, so Undo also brings back an object clicked away
  // or a cleared selection
  const [removeSteps, setRemoveSteps] = useState<RemovalShape[][]>([]);
  const removeShapes = removeSteps.at(-1) ?? NO_REMOVAL;
  const stepRemoval = (change: (shapes: RemovalShape[]) => RemovalShape[]) => {
    setRemoveSaved(null);
    setRemoveSteps((steps) => [...steps, change(steps.at(-1) ?? NO_REMOVAL)]);
  };
  // an object is being looked for, so the busy state is not a removal's
  const [removeFinding, setRemoveFinding] = useState(false);
  // the last saved removal, named in the panel until another selection starts
  // or a third photo opens. Opening the copy leaves Heal, so it outlasts that
  const [removeSaved, setRemoveSaved] = useState<{ from: string; to: string } | null>(null);
  useEffect(() => {
    setRemoveSaved((saved) => (saved && current && current.path !== saved.from && current.path !== saved.to ? null : saved));
  }, [current?.path]);
  // The memo keeps the overlay stable across unrelated page renders. With the
  // preview up only a stroke being painted is tinted.
  const removeOverlay = useMemo(() => removalMask(generativePreview ? [] : removeShapes), [removeShapes, generativePreview]);
  const setRemoveTool = (tool: RemoveTool | null) => {
    setRemoveToolState(tool);
    // the brush sliders are the tool's, not a selected spot's
    if (tool) { setSpotSel(null); setSpotPick(null); }
  };
  const generativeRequest = useRef(0);
  const generativeRun = useRef(0);
  const generativeActive = useRef(false);
  // A callback ref paints both when the preview changes and when crop or
  // compare unmounts and remounts the canvas without changing that preview.
  const generativeCanvasRef = useCallback((c: HTMLCanvasElement | null) => {
    const owner = currentRef.current;
    if (!c || !generativePreview || !owner || generativePreview.imgid !== owner.imgid
        || generativePreview.path !== owner.path) return;
    c.width = generativePreview.width;
    c.height = generativePreview.height;
    c.getContext("2d")?.putImageData(new ImageData(generativePreview.pixels, generativePreview.width, generativePreview.height), 0, 0);
  }, [generativePreview, current?.imgid, current?.path]);
  // Virtual copies share a path, so imgid is part of the preview's identity.
  // Reset before paint as well, preventing the previous copy's armed/busy
  // state from flashing on the newly opened one.
  useLayoutEffect(() => {
    generativeRequest.current++;
    generativeRun.current++;
    generativeActive.current = false;
    setGenerativeBusy(false);
    setGenerativePreview(null);
    setGenerativeApply(null);
    setGenerativeApplying(false);
    setRemoveToolState(null);
    setRemoveErase(false);
    setRemoveFinding(false);
    setRemoveSteps([]);
  }, [current?.imgid, current?.path, healMode]);
  useEffect(() => {
    // Spot, removal-selection and photo-edit changes make a preview stale.
    // Keep its run ownership and busy state until the worker actually returns;
    // only its reply is invalidated, so no second inference or ObjectBox prompt
    // can start behind it.
    generativeRequest.current++;
    setGenerativePreview(null);
    setGenerativeApply(null);
  }, [spots, removeShapes, values]);
  // a photo edit may move the image under the selection; a spot edit does not
  // (the same empty list kept: a new one would render the editor again after every edit)
  useEffect(() => setRemoveSteps((steps) => steps.length ? [] : steps), [values]);
  // bumped when the whole-image base is redrawn, for Visualize Spots
  const [baseTick, setBaseTick] = useState(0);
  const [biasPhoto, setBiasPhoto] = useState<number | null>(null);
  const syncSpots = () => {
    setSpots(session.current?.spots ?? []);
    setSpotLayers(session.current?.layers ?? [DEFAULT_FILL]);
  };
  // a selected fill or blur spot makes its layer the one edited
  const selectedLayer = spotSel !== null && spots[spotSel] && !hasSource(spots[spotSel]) ? spots[spotSel].layer ?? 0 : null;
  useEffect(() => {
    if (selectedLayer !== null) setActiveLayer(selectedLayer);
  }, [selectedLayer]);
  useEffect(() => setActiveLayer(0), [current]);
  // the engine's map of the selected mask's ranges, for the overlay
  const [rangeMap, setRangeMap] = useState<RangeMap | null>(null);
  // the Zone System: the engine's zones of the image, made again after
  // edits; the pinned run of zones and the one under the pointer, shown
  // over the image
  const [zoneData, setZoneData] = useState<ZoneData | null>(null);
  // the zones before the placement moved them, while it does
  const [zoneUnplaced, setZoneUnplaced] = useState<ZoneData | null>(null);
  const [zoneStale, setZoneStale] = useState(false);
  const [zoneError, setZoneError] = useState<string | null>(null);
  const [zonePinned, setZonePinned] = useState<ZoneRange | null>(null);
  const [zoneHover, setZoneHover] = useState<ZoneRange | null>(null);
  const [zoneOverlay, setZoneOverlayState] = useState<ZoneOverlay>(loadZoneOverlay);
  const setZoneOverlay = (o: ZoneOverlay) => { setZoneOverlayState(o); saveZoneOverlay(o); };
  const zoneBox = useRef<HTMLDivElement>(null);
  const zoneCanvas = useRef<HTMLCanvasElement>(null);
  const spotRangeBox = useRef<HTMLDivElement>(null);
  const spotRangeCanvas = useRef<HTMLCanvasElement>(null);
  const hslRangeBox = useRef<HTMLDivElement>(null);
  const moodBox = useRef<HTMLDivElement>(null);
  const hslRangeCanvas = useRef<HTMLCanvasElement>(null);
  // ⌥-dragging a detail slider: the module's mask in black and white, or
  // the photo in grayscale (Control.optionPreview)
  const [optPreview, setOptPreview] = useState<OptionPreview | null>(null);
  const detailBox = useRef<HTMLDivElement>(null);
  const detailCanvas = useRef<HTMLCanvasElement>(null);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [newPhotos, setNewPhotos] = useState<string | null>(loadNewPhotosPreset);
  // the New Preset dialog: closed, or open with "use for new photos" ticked or not
  const [newPreset, setNewPreset] = useState<false | "plain" | "newPhotos">(false);
  const [looks, setLooks] = useState<Look[]>([]);
  const looksRef = useRef<Look[]>([]);
  const [look, setLookState] = useState<string | null>(null);
  const [lookAmount, setLookAmount] = useState(100);
  // the daily update check: once the splash has made way and the first
  // photos are coming in, and again each hour for an app left open for days
  useEffect(() => {
    const first = window.setTimeout(autoCheck, 10_000);
    const hourly = window.setInterval(autoCheck, 3600_000);
    return () => { window.clearTimeout(first); window.clearInterval(hourly); };
  }, []);
  useEffect(() => {
    loadPresets().then(setPresets).catch(() => setStatus(t("dialogs.presets.notLoaded", { error: presetsFailure() })));
    loadLooks().then((l) => { looksRef.current = l; setLooks(l); }).catch((e) => setStatus(t("app.status.looksError", { error: e })));
  }, []);
  // the folder tree is read again when the window comes back, as folders
  // may have been made or moved meanwhile
  useEffect(() => {
    const back = () => setFolderRefresh((n) => n + 1);
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, []);
  // the web view's own context menu (Reload, Inspect Element) is no part of
  // the app; text fields keep theirs, for copy and paste. A slider, checkbox or
  // button is an <input> too but has no text, so it gets no menu (a right-press
  // on a slider, or a trackpad's two-finger press, showed Reload)
  useEffect(() => {
    const block = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      const field = t?.closest("input, textarea, [contenteditable]");
      if (field && !(field instanceof HTMLInputElement && NO_TEXT_INPUTS.has(field.type))) return;
      e.preventDefault();
    };
    window.addEventListener("contextmenu", block);
    return () => window.removeEventListener("contextmenu", block);
  }, []);
  // preview tiles for the presets panel, rendered while the engine is idle
  const [, setPreviewTick] = useState(0);
  // a hover preview in progress: tile thumbnails wait for it
  const presetHoverBusy = useRef(false);
  const previews = useRef<PreviewCache | null>(null);
  if (!previews.current)
    previews.current = new PreviewCache(() => (session.current?.idle ?? false) && !session.current?.comparing && !presetHoverBusy.current, () => setPreviewTick((t) => t + 1));
  const wantedTiles = useRef<string[]>([]);
  const PREVIEW_SIZE = 220;
  // the film panel's tiles share the cache: only one of the two panels is on
  // show, and each asks for its own keys when it opens
  const sfStocksRef = useRef<Stocks | null>(null);
  // a film or paper tile's edit: what choosing the stock would change, on
  // the edit as it is (film:<hash>, paper:<film hash>:<pick>)
  const isStockKey = (key: string) => key.startsWith("film:") || key.startsWith("paper:");
  const stockValues = (s: Session, key: string): Values | null => {
    const stocks = sfStocksRef.current?.stocks;
    if (!stocks) return null;
    const parts = key.split(":");
    if (key.startsWith("paper:")) return Object.fromEntries(paperChanges(stocks, s.values, Number(parts[2])));
    const film = stocks.find((x) => !x.printing && x.hash === Number(parts[1]));
    return film ? Object.fromEntries(filmChanges(stocks, s.values, film)) : null;
  };
  // looks by path: true for a black and white one, found from its tile.
  // a .dtstyle says nothing of Treatment, and users add their own
  const lookMono = useRef(new Map<string, boolean>());
  const requestTiles = () => {
    const s = session.current;
    if (!s) return;
    const all = [...BUILTIN_PRESETS, ...presetsRef.current];
    previews.current!.request(wantedTiles.current.flatMap((key) => {
      // a look's tile is in color whatever the photo's Treatment, so a color
      // film shows as one on a black and white photo; it also tells
      // whether the look is a black and white one
      if (key.startsWith("l:")) {
        const path = key.slice(2);
        return [{ key, run: async () => {
          const f = await s.preview(PREVIEW_SIZE, { bw_mode: 0 }, path);
          lookMono.current.set(path, isMono(f));
          return f;
        } }];
      }
      if (isStockKey(key)) {
        const v = stockValues(s, key);
        return v ? [{ key, run: () => s.preview(PREVIEW_SIZE, v) }] : [];
      }
      const p = all.find((q) => `p:${q.id}` === key);
      return p ? [{ key, run: () => s.preview(PREVIEW_SIZE, resolvedPresetValues(p, s)) }] : [];
    }));
  };
  const presetsRef = useRef<Preset[]>([]);
  presetsRef.current = presets;
  const newPhotosRef = useRef(newPhotos);
  newPhotosRef.current = newPhotos;
  // a shape drawn on the image: a new mask, or added to (or taken from) the
  // one being edited
  // returns the mask it went to
  // a new mask is named after what it is (`label`, or its shape's kind),
  // and the first of that name becomes "<name> 1" when a second arrives
  const createShape = (shape: Shape, target: ToolTarget = toolTarget, label?: string): string | null => {
    const s = session.current;
    if (!s) return null;
    leaveBefore();
    record(["mask:create"]);
    const m = s.masks.find((x) => x.name === maskSel);
    let name: string;
    if (target === "new" || !m) {
      const base = label ?? maskKindName(shape);
      name = nextMaskName(s.masks, base);
      if (name !== base && s.masks.some((x) => x.name === base)) {
        s.renameMask(base, `${base} 1`);
        if (maskSel === base) setMaskSel(`${base} 1`);
      }
      s.addMask(name, [{ ...shape, mode: undefined }]);
      setMaskSel(name);
      setFreshMask((f) => ({ name, n: (f?.n ?? 0) + 1 }));
      setShapeSel(0);
      setToolTarget("add");
    } else {
      name = m.name;
      // drawn as it reads on what is shown, which an inverted mask turns round
      const shown = target === "subtract" ? "subtract" : shape.mode ?? "add";
      const mode = m.invert ? flipMode(shown) : shown;
      s.setShapes(m.name, [...m.shapes, { ...shape, mode } as Shape]);
      setShapeSel(m.shapes.length);
    }
    syncMasks();
    overlayEvent("stroke");
    // a gradient is edited by its handles once drawn; the brush keeps painting
    if (shape.type !== "brush") setMaskTool(null);
    return name;
  };
  // a new spot copies from where the engine finds surroundings most like
  // its own; it can be moved after
  const createSpot = async (spot: NewSpot) => {
    const s = session.current;
    if (!s) return;
    leaveBefore();
    try {
      let made: Spot;
      if (spot.mode === "fill" || spot.mode === "blur") {
        // a layer of its own mode; a new one when the active layer holds the
        // other mode
        let layer = layerFor(s.spots, s.layers.length, activeLayer, spot.mode);
        // a new layer is a change before this step records (after the sample
        // below): an assistant call running now stops at its next change
        if (layer === null && s.layers.length < FILL_LAYERS) userEdits.current++;
        if (layer === null) layer = s.layers.length < FILL_LAYERS ? s.addLayer() : activeLayer;
        setActiveLayer(layer);
        // no source: a fill takes the color the photo has where it is made,
        // unless one was picked
        const t = spotTool;
        if (spot.mode === "blur")
          made = { ...spot, blur_type: t.blur_type, blur_radius: t.blur_radius, layer } as Spot;
        else {
          let color = t.fill_color;
          if (t.fill_mode === 1 && !color) {
            const [x, y] = anchorOf(spot as Spot);
            const ry = spot.type === "circle" && full.current ? spot.r * full.current.w / full.current.h : 0;
            const box = spot.type === "circle"
              ? [Math.max(0, x - spot.r), Math.max(0, y - ry), Math.min(1, x + spot.r), Math.min(1, y + ry)] : null;
            color = (await commands.sample(x, y, box, "retouch", layer, null)).picker?.mean ?? null;
          }
          made = { ...spot, fill_mode: t.fill_mode, fill_color: color, fill_brightness: t.fill_brightness, layer } as Spot;
        }
      } else {
        const { sx, sy } = await commands.spotSource(spot);
        const random = crypto.getRandomValues(new Uint32Array(1))[0];
        made = { ...spot, sx, sy, form_id: 1 + (random >>> 2) } as Spot;
      }
      if (!isLive(s)) return;
      record(["spot:create"]);
      s.setSpots([...s.spots, made]);
      setSpotSel(s.spots.indexOf(made));
      syncSpots();
    } catch (e) {
      setStatus(t("app.status.healError", { error: e }));
    }
  };
  const editSpots = (next: Spot[], key: string) => {
    const s = session.current;
    if (!s || JSON.stringify(next) === JSON.stringify(s.spots)) return;
    record([key]);
    s.setSpots(next);
    syncSpots();
  };
  // the active layer's settings, which its fill and blur spots share
  const editFill = (patch: Partial<FillSettings>) => {
    const s = session.current;
    if (!s) return;
    leaveBefore();
    record([`spot:fill:${activeLayer}`]);
    s.setFill(activeLayer, patch);
    syncSpots();
  };
  // a new, empty layer, made the active one
  const addLayer = () => {
    const s = session.current;
    if (!s || s.layers.length >= FILL_LAYERS) return;
    leaveBefore();
    record(["spot:layer:add"]);
    setActiveLayer(s.addLayer());
    setSpotSel(null);
    syncSpots();
  };
  // a layer and its spots removed
  const removeLayer = (k: number) => {
    const s = session.current;
    if (!s) return;
    leaveBefore();
    record(["spot:layer:remove"]);
    s.removeLayer(k);
    setSpotSel(null);
    setActiveLayer(Math.max(0, Math.min(k, s.layers.length - 1)));
    syncSpots();
  };
  const editSelectedSpots = (update: (spot: Spot) => Spot, field: string) => {
    const s = session.current;
    if (!s || !spotSelection.length) return;
    const indices = new Set(spotSelection);
    editSpots(s.spots.map((spot, i) => indices.has(i) ? update(spot) : spot),
      `spot:edit:${field}:${[...indices].sort((a, b) => a - b).join(".")}`);
  };
  // the eyedropper's pick: the photo's color there becomes the selected
  // fill spot's (and the brush's), or the color range the fill is limited to
  const pickSpotPoint = async (x: number, y: number, box: [number, number, number, number] | null = null) => {
    const s = session.current, kind = spotPick;
    if (!s || !kind) return;
    setSpotPick(null);
    try {
      if (kind === "color") {
        const targets = new Set(spotSelection.map((i) => s.spots[i]));
        const color = (await commands.sample(x, y, box, "retouch", activeLayer, null)).picker?.mean;
        if (!color || !isLive(s)) return;
        setSpotTool((tl) => ({ ...tl, fill_color: color }));
        editSpots(s.spots.map((spot) => targets.has(spot) && spot.mode === "fill"
          ? { ...spot, fill_color: color } : spot), "spot:edit:sample");
        return;
      }
      // the range reads the photo as the fill instance receives it
      const v = await commands.sample(x, y, null, "retouch_in", activeLayer, null);
      if (!isLive(s)) return;
      const r: Range = { type: "color", hue: v.hue, width: 0.04, feather: 0.04, chroma: v.chroma * 0.5 };
      const custom = ((s.layers[activeLayer] ?? DEFAULT_FILL).ranges as unknown as Range[]).some((q) => q.type === "parametric");
      editFill({ ranges: [custom ? { type: "parametric", channels: rangeChannels(r) } : r] as unknown as FillSettings["ranges"] });
    } catch (e) {
      setStatus(t("app.status.sampleError", { error: e }));
    }
  };
  const editCustomHsl = (next: CustomHslColor[], mask?: string | null, explicit?: { key: string; label: string }) => {
    const s = session.current;
    if (!s) return;
    const prev = mask ? (s.masks.find((m) => m.name === mask)?.customHsl ?? []) : s.customHsl;
    const step = customHslUndoStep(prev, next, mask, explicit);
    if (!step) return;
    leaveBefore();
    editLeavesBefore();
    setAmount(null);
    baseStale.current = true;
    record([step.id], step.label);
    s.setCustomHsl(next, mask, dragging.current);
    if (mask) syncMasks();
    else setCustomHsl([...s.customHsl]);
  };
  const startHslPick = (scope: "global" | "mask", mode: CustomHslPickMode | null, index?: number) => {
    if (!mode) { setHslPick(null); return; }
    setMaskTool(null);
    setPicking(false);
    setLoupePicking(false);
    setHslPick({ scope, mode, ...(index !== undefined ? { index } : {}) });
  };
  const pickHslPoint = async (x: number, y: number, box: [number, number, number, number] | null = null) => {
    const s = session.current, pick = hslPick;
    if (!s || !pick) return;
    setHslPick(null);
    const maskName = pick.scope === "mask" ? maskSel : null;
    if (pick.scope === "mask" && !maskName) return;
    const currentColors = pick.scope === "mask" ? (s.masks.find((m) => m.name === maskName)?.customHsl ?? []) : s.customHsl;
    const layer = pick.mode === "repick" ? (pick.index ?? 0) : currentColors.length;
    try {
      const v = await commands.sample(x, y, box, "hsl_in", layer, maskName);
      if (!isLive(s)) return;
      const baseRange: ColorRange = { type: "color", hue: v.hue, width: 0.04, feather: 0.04, chroma: v.chroma * 0.5 };
      const ucsHue = v.ucsHue ?? v.hue;
      const fulcrum = Math.max(0.01, Math.min(1, v.luminance || 0.1845));
      if (pick.mode === "add") {
        const nextId = currentColors.reduce((max, c) => Math.max(max, c.id), 0) + 1;
        const nextColor: CustomHslColor = {
          id: nextId,
          ucsHue,
          fulcrum,
          hue: 0,
          saturation: 0,
          lightness: 0,
          uniformity: 0,
          hidden: false,
          range: baseRange as unknown as Value,
        };
        const nextColors = [...currentColors, nextColor];
        if (pick.scope === "mask" && maskName) {
          setMaskHslIndices((prev) => ({ ...prev, [maskName]: nextColors.length - 1 }));
          editCustomHsl(nextColors, maskName);
        } else {
          setCustomHslIndex(nextColors.length - 1);
          editCustomHsl(nextColors);
        }
      } else {
        const idx = Math.min(pick.index ?? 0, Math.max(0, currentColors.length - 1));
        const existing = currentColors[idx];
        if (!existing) return;
        const existingRange = existing.range as Range | null | undefined;
        const isParametric = existingRange?.type === "parametric";
        const nextRange: Range = isParametric ? { type: "parametric", channels: rangeChannels(baseRange) } : baseRange;
        const nextColors = currentColors.map((c, k) => k === idx ? {
          ...c,
          ucsHue,
          fulcrum,
          range: nextRange as unknown as Value,
        } : c);
        editCustomHsl(nextColors, maskName, { key: `${existing.id}:repick:${performance.now()}`, label: t("fields.history.customHslRepick") });
      }
    } catch (e) {
      setStatus(t("app.status.sampleError", { error: e }));
    }
  };
  const deleteSpot = () => {
    const s = session.current;
    if (!s || spotSel === null) return;
    const indices = new Set(spotSelection);
    editSpots(s.spots.filter((_, i) => !indices.has(i)), "spot:delete");
    setSpotSel(null);
  };
  // a range tool's click: what the mask instances see there, as a band
  // around it; a mask holds one range of each kind, as darktable does
  const pickRange = async (x: number, y: number) => {
    const s = session.current, tool = maskTool;
    if (tool === "depth") { pickDepth(x, y); return; }
    if (tool === "face") { pickFaceAt(x, y); return; }
    if (!s || (tool !== "color" && tool !== "luminance")) return;
    try {
      const v = await commands.sample(x, y, null, null, null, null);
      if (!isLive(s)) return;
      const r: Range = sampledRange(tool, v);
      const m = s.masks.find((q) => q.name === maskSel);
      // on a mask with a Parametric component, the pick sets its channels
      const par = m && toolTarget !== "new" ? m.shapes.findIndex((q) => q.type === "parametric") : -1;
      if (m && par >= 0) {
        editParametric(par, { ...(m.shapes[par] as ParametricRange).channels, ...rangeChannels(r as Exclude<Range, ParametricRange>) },
                       "mask:range");
        setShapeSel(par);
        setMaskTool(null);
        return;
      }
      const same = m && toolTarget !== "new" ? m.shapes.findIndex((q) => q.type === r.type) : -1;
      if (m && same >= 0) {
        record(["mask:range"]);
        s.setShapes(m.name, m.shapes.map((q, i) => (i === same ? r : q)));
        setShapeSel(same);
        syncMasks();
        setMaskTool(null);
      } else createShape(r);
    } catch (e) {
      setStatus(t("app.status.sampleError", { error: e }));
    }
  };
  // a Parametric component: darktable's parametric mask, alone on a new mask
  // or narrowing the selected one's shapes. it takes over the mask's
  // luminance and color ranges, which would write the same channels
  const addParametric = (target: ToolTarget) => {
    const s = session.current;
    if (!s) return;
    const m = s.masks.find((q) => q.name === maskSel);
    if (target === "new" || !m) {
      createShape({ type: "parametric", channels: {} });
      return;
    }
    const at = m.shapes.findIndex((q) => q.type === "parametric");
    if (at >= 0) { setShapeSel(at); setMaskTool(null); return; }
    let channels: ParametricRange["channels"] = {};
    for (const q of m.shapes) if (q.type === "luminance" || q.type === "color") channels = { ...channels, ...rangeChannels(q) };
    const kept = m.shapes.filter((q) => q.type !== "luminance" && q.type !== "color");
    if (!kept.length) { createShape({ type: "parametric", channels }); return; }
    record(["mask:create"]);
    s.setShapes(m.name, [...kept, { type: "parametric", channels }]);
    setShapeSel(kept.length);
    setMaskTool(null);
    syncMasks();
  };
  const editParametric = (k: number, channels: ParametricRange["channels"], key = `mask:parametric:${maskSel}`) => {
    const s = session.current, m = s?.masks.find((x) => x.name === maskSel);
    if (!s || !m || m.shapes[k]?.type !== "parametric") return;
    refined();
    record([key]);
    s.setShapes(m.name, m.shapes.map((x, i) => (i === k ? { ...x, channels } as Shape : x)));
    syncMasks();
  };
  // the set range picker: the channel's markers just outside what the box
  // (or a few pixels round a click) holds, its polarity set to take it in;
  // a hue band across 0/1 is the complement, turned round (blend_gui.c's
  // blend_color_picker_apply)
  const pickArea = async (area: [number, number, number, number] | null, [x, y]: [number, number]) => {
    const s = session.current;
    const m = s?.masks.find((q) => q.name === maskSel);
    const k = m?.shapes.findIndex((q) => q.type === "parametric") ?? -1;
    if (!m || k < 0) return;
    try {
      const v = await commands.sample(x, y, area, null, null, null);
      if (!isLive(s)) return;
      const r = v.channels[pickChan];
      const par = m.shapes[k] as ParametricRange;
      if (!r) return;
      const cur = par.channels[pickChan] ?? { p: [0, 0, 1, 1], invert: false, boost: pickChan === "Jz" || pickChan === "Cz" ? -6.64385619 : 0 };
      const scale = (u: number) => (pickChan === "hz" ? u : u / 2 ** cur.boost);
      let lo = scale(r.min), hi = scale(r.max);
      const wrap = lo > hi;
      if (wrap) [lo, hi] = [hi, lo];
      const c = (u: number) => Math.min(1, Math.max(0, u));
      const p: ChannelRange["p"] = [c(lo - 0.01), c(lo + 0.01), c(hi - 0.01), c(hi + 0.01)];
      if (p[1] > p[2]) { p[1] = c(lo); p[2] = c(hi); }
      p[0] = Math.min(p[0], p[1]);
      p[3] = Math.max(p[3], p[2]);
      editParametric(k, { ...par.channels, [pickChan]: { ...cur, p, invert: wrap } }, "mask:range");
      setMaskTool(null);
    } catch (e) {
      setStatus(t("app.status.sampleError", { error: e }));
    }
  };
  // the show picker's reading under the pointer: one request at a time,
  // the latest point taken when it is in
  const hoverAt = useRef<[number, number] | null>(null);
  const hoverBusy = useRef(false);
  const hoverPick = (at: [number, number] | null) => {
    hoverAt.current = at;
    if (!at) { setPicked(null); return; }
    if (hoverBusy.current) return;
    hoverBusy.current = true;
    void (async () => {
      try {
        while (hoverAt.current) {
          const [x, y] = hoverAt.current;
          const v = await commands.sample(x, y, null, null, null, null);
          if (hoverAt.current) setPicked(v.channels);
          if (hoverAt.current && hoverAt.current[0] === x && hoverAt.current[1] === y) break;
        }
      } catch {
        // no reading where the pointer is; the band waits for the next
      } finally {
        hoverBusy.current = false;
      }
    })();
  };
  // the AI object tool: the engine segments the photo (a few seconds the
  // first time, while it reads the photo) and replies with an outline
  const [aiBusy, setAiBusy] = useState(false);
  // for the window's assistant, which reads it between renders
  const aiBusyRef = useRef(false);
  aiBusyRef.current = aiBusy;
  // an AI selection: its model installed first (downloaded on first use,
  // with the Rust side reporting progress), then run, then the outline
  // added as an object shape. the engine runs the model beside editing,
  // so the photo may have been left by the time it answers: the outline
  // is then dropped
  // `consent`: a model that downloads only from Preferences (Face masks), whose
  // errors `describe` may say in the page's words
  const runAi = async (model: string, working: string, run: () => Promise<ObjectShape["paths"]>,
                       done: (paths: ObjectShape["paths"]) => void,
                       consent?: { missing: string; describe: (e: unknown) => string | null }) => {
    const s = session.current;
    if (!s || aiBusy) return;
    setAiBusy(true);
    const stop = await listen<{ stage: string; mb?: number }>("ai-model", (e) => {
      const p = e.payload;
      setStatus(p.stage === "downloading" ? t("app.status.modelDownload", { size: p.mb ?? "?" })
              : p.stage === "installing" ? t("app.status.modelInstall") : working);
    });
    try {
      const paths = consent ? await withInstalledModel(model, consent.missing, () => { setStatus(working); return run(); })
        : await withModel(model, () => { setStatus(working); return run(); });
      if (!isLive(s)) setStatus("");
      else if (!paths.length) setStatus(t("app.status.nothingFound"));
      else { done(paths); setStatus(""); }
    } catch (e) {
      setStatus(session.current === s ? consent?.describe(e) ?? t("app.status.aiMaskError", { error: e }) : "");
    } finally {
      stop();
      setAiBusy(false);
    }
  };
  // AI work runs for seconds: the viewer's busy indicator shows meanwhile
  useEffect(() => {
    if (!aiBusy) return;
    const job = begin();
    return () => end(job);
  }, [aiBusy]);
  const working = useWorking();
  const backgroundJobs = useJobs();
  const [denoising, setDenoising] = useState<(Pick<ImageEntry, "path" | "imgid"> & { recipe: EnhanceRecipe | null; inPlace?: boolean }) | null>(null);
  const [enhanceRecipe, setEnhanceRecipe] = useState<{ photo: Opened; recipe: EnhanceRecipe | null } | null>(null);
  const [enhanceRevision, setEnhanceRevision] = useState(0);
  const sharedRecipe = enhanceRecipe && enhanceRecipe.photo === current ? enhanceRecipe.recipe : null;
  const sharedRecipeRef = useRef(sharedRecipe);
  sharedRecipeRef.current = sharedRecipe;
  // the file a shown removal preview would be saved in
  const removalCopy = useMemo(() => {
    if (!generativePreview || !current) return null;
    const dir = parentDir(current.path);
    return enhancedCopy(baseName(current.path), !!sharedRecipe,
                        new Set(images.filter((i) => parentDir(i.path) === dir).map((i) => baseName(i.path))));
  }, [generativePreview, current, sharedRecipe, images]);
  const recipeLoading = !!current && /\.dng$/i.test(current.path) && enhanceRecipe?.photo !== current;
  useEffect(() => {
    if (!current || !/\.dng$/i.test(current.path) || current.imgid === null) return;
    let active = true;
    void commands.enhanceRecipe(current.path).then((recipe) => {
      if (active) setEnhanceRecipe({ photo: current, recipe });
    }).catch((error) => {
      if (active) {
        setEnhanceRecipe({ photo: current, recipe: null });
        setStatus(enhanceError(error));
      }
    });
    return () => { active = false; };
  }, [current, enhanceRevision]);
  const [denoiseRunning, setDenoiseRunning] = useState(false);
  const denoiseRunningRef = useRef(false);
  // AI Denoise and Generative remove: a DNG beside the raw, or the edit in
  // place (AiDenoiseMode.tsx)
  const denoiseMode = useDenoiseMode();
  // the open photo's removals made in place, read again after each change
  const [liveRemovals, setLiveRemovals] = useState<{ owner: Session; list: InPlaceRemoval[] } | null>(null);
  const [removalRevision, setRemovalRevision] = useState(0);
  // a raw the engine cannot edit in place, as one without a sensor mosaic:
  // Generative remove saves a copy of it, as of a JPEG
  const [copyOnly, setCopyOnly] = useState<Session | null>(null);
  const [batchDenoise, setBatchDenoise] = useState<{ preview: ImageEntry; photos: ImageEntry[]; skipped: number; inPlace: boolean } | null>(null);
  // the brackets Merge to HDR's dialog is asking about
  const [hdrMerging, setHdrMerging] = useState<ImageEntry[] | null>(null);
  // the photos Panorama Merge's dialog is asking about
  const [panoMerging, setPanoMerging] = useState<ImageEntry[] | null>(null);
  // its model, downloaded on first use, for the dialog's preview
  const denoiseModel = async (inPlace?: { path: string; raw: boolean }) => {
    const stop = await listen<{ stage: string; mb?: number }>("ai-model", (e) => {
      const p = e.payload;
      setStatus(p.stage === "downloading" ? t("app.status.modelDownload", { size: p.mb ?? "?" })
              : p.stage === "installing" ? t("app.status.modelInstall") : "");
    });
    try {
      if (inPlace) await aidenoiseQueue.ensureModels(inPlace.path, inPlace.raw);
      else await commands.aiModelEnsure("rawdenoise-nind");
    } finally {
      stop();
    }
  };
  // the dialog's piece starts where the view is: the middle of the zoomed
  // window, or of the photo
  const viewCenter = () => {
    const p = placementRef.current;
    if (centeredZoom(zoom) || !p || p.scale <= 0) return { u: 0.5, v: 0.5 };
    return { u: clamp01((p.x + p.width / 2) / (p.fullWidth * p.scale)),
             v: clamp01((p.y + p.height / 2) / (p.fullHeight * p.scale)) };
  };
  // a background job's result, opened from the activity line as a double
  // click in the grid opens a photo: out of the grid and Compare, which
  // would otherwise cover it
  const openResult = (path: string, imgid?: number) => {
    setCompare(null);
    // Generated files are local and cannot appear in an Immich search.
    // Show their folder so returning to the grid also reveals the result.
    if (immichRef.current) {
      window.clearTimeout(immichTimer.current);
      void showFolder(parentDir(path));
    }
    void openFile(path, imgid);
    setGrid(false);
  };
  // Use the current preference when a background result arrives.
  const generatedAction = (path: string, imgid?: number, auto = true) => {
    if (auto && loadOpenGenerated()) {
      openResult(path, imgid);
      return undefined;
    }
    return { label: t("catalog.act.open"), run: () => openResult(path, imgid) };
  };
  const enhanceError = (error: unknown) => {
    const message = String(error);
    const code = message.split(":", 1)[0];
    if (code === "cached-original") return t("app.denoise.localOnly");
    if (code === "not-answering") return t("app.denoise.notAnswering", { dir: message.slice(14) });
    switch (code) {
      case "enhance_base_missing":
      case "enhance_base_changed":
        return t("app.enhance.baseUnavailable", { name: message.slice(code.length + 1).trim() });
      case "enhance_recipe_changed":
      case "enhance_no_dng":
      case "enhance_no_removal":
      case "enhance_no_denoise":
        return t("app.enhance.changed");
      case "enhance_trash_unavailable":
        return t("app.enhance.trashUnavailable");
      case "enhance_unsupported":
        return t("app.enhance.unsupported");
      default:
        return engineText(error);
    }
  };
  const refreshEnhanced = (path: string) => {
    if (currentRef.current?.path === path) setEnhanceRevision((n) => n + 1);
    for (const image of imagesRef.current) {
      if (image.path === path) loader.current?.invalidate(image.imgid);
    }
    const folder = folderRef.current;
    if (folder && !immichRef.current && (parentDir(path) === folder || (includeSubRef.current && within(path, folder))))
      void showFolder(folder, true);
  };
  const enhancedAction = (result: EnhanceApplyReply, owner: Session | null, auto: boolean, offer = true) => {
    if (!result.updated) return offer ? generatedAction(result.path, result.image.imgid, auto) : undefined;
    const open = currentRef.current;
    if (open?.path === result.path && owner && session.current === owner && auto) {
      // A guarded reload closes the session, saving its edits before opening
      // the updated pixels. Keep the open virtual copy if there is one.
      void openFile(result.path, open.imgid, owner);
      return undefined;
    }
    if (!offer) return undefined;
    if (auto && open?.path === result.original && session.current === owner && loadOpenGenerated()) {
      openResult(result.path, result.image.imgid);
      return undefined;
    }
    return { label: t("catalog.act.open"), run: () => {
      const active = session.current;
      const photo = currentRef.current;
      if (active && photo?.path === result.path) void openFile(result.path, photo.imgid, active);
      else openResult(result.path, result.image.imgid);
    } };
  };
  const denoisePhoto = async ({ path, imgid }: Pick<ImageEntry, "path" | "imgid">, { amount, detail }: DenoiseChoice, job: number, hideStop?: () => void) => {
    const owner = session.current;
    // a DNG with the edit in place on is denoised in its pixels instead, not
    // twice (the engine turns it off on the DNG's other versions)
    const twice = !!owner && owner.imgid === imgid && !!sharedRecipeRef.current && owner.values.aidn_on === 1;
    try {
      if (twice) changeMany([["aidn_on", 0]], t("dialogs.denoise.title"));
      if (owner?.imgid === imgid) await owner.saveForPreview();
      let result: EnhanceApplyReply;
      try {
        result = await commands.enhanceApply(job, imgid, path, { kind: "add", denoise: amount / 100, detail: detail / 100 }, 0);
      } catch (error) {
        if (!String(error).startsWith("enhance_unsupported:")) throw error;
        hideStop?.();
        const legacy = await commands.aiDenoise(path, amount / 100, detail / 100, imgid);
        returns.current.set(legacy.path, { original: legacy.original, result: legacy.path, plugin: "ai-denoise", applied: false });
        return { result: legacy, action: (offer: boolean) => offer ? generatedAction(legacy.path, legacy.image.imgid) : undefined };
      }
      if (!result.updated) returns.current.set(result.path, { original: result.original, result: result.path, plugin: "ai-denoise", applied: false });
      refreshEnhanced(result.path);
      return { result, action: (offer: boolean) => enhancedAction(result, owner, !lamaApplyStale(result), offer) };
    } catch (error) {
      if (twice && isLive(owner)) changeMany([["aidn_on", 1]], t("dialogs.denoise.title"));
      throw enhanceError(error);
    }
  };
  const runDenoise = (photos: Pick<ImageEntry, "path" | "imgid">[], choice: DenoiseChoice, batch = false) => {
    if (!photos.length || denoiseRunningRef.current) return;
    denoiseRunningRef.current = true;
    setDenoiseRunning(true);
    const title = t("dialogs.denoise.title");
    const refresh = (dirs: Set<string>) => {
      const folder = folderRef.current;
      if (folder && !immichRef.current && dirs.has(folder)) void showFolder(folder, true);
    };
    const job = batch ? runPhotoBatch(title, photos.length, async (advance) => {
      const dirs = new Set<string>();
      const errors: string[] = [];
      await denoiseModel();
      for (const [index, photo] of photos.entries()) {
        try {
          const { result, action } = await withModel("rawdenoise-nind", () => denoisePhoto(photo, choice, nextJobId()));
          action(false);
          dirs.add(parentDir(result.path));
        } catch (error) {
          errors.push(`${baseName(photo.path)}: ${engineText(error)}`);
        }
        advance(index + 1);
      }
      refresh(dirs);
      return errors;
    }, (errors) => {
      const summary = t("app.denoise.batchDone", {
        done: formatNumber(photos.length - errors.length), total: formatNumber(photos.length),
      });
      return { text: [summary, ...errors].join(" · "), ok: !errors.length };
    }) : runMerge(`${title}: ${baseName(photos[0].path)}`, 1, async (job, hideStop) => {
      await denoiseModel();
      return withModel("rawdenoise-nind", () => denoisePhoto(photos[0], choice, job, hideStop));
    }, ({ result, action }) => {
      refresh(new Set([parentDir(result.path)]));
      return { text: t("app.denoise.wrote", { name: baseName(result.path) }), ok: true,
               action: action(true) };
    }, title);
    void job.finally(() => {
      denoiseRunningRef.current = false;
      setDenoiseRunning(false);
    });
  };
  // Export to Library in the Negative and Film Simulation panels: the edit
  // baked into a positive beside the photo (positive_export in main.rs)
  const [positiveExporting, setPositiveExporting] = useState(false);
  const positiveExportRunning = useRef(false);
  const [positiveFormat, setPositiveFormat] = useState(loadNegativeExportFormat);
  const exportPositive = (kind: "negative" | "film") => {
    const s = session.current, from = currentRef.current?.path;
    const flag = kind === "negative" ? "neg_on" : "sf_on";
    if (!s || !from || s.values[flag] !== 1 || positiveExportRunning.current) return;
    positiveExportRunning.current = true;
    setPositiveExporting(true);
    const format = loadNegativeExportFormat();
    const title = kind === "negative" ? "Converted positive" : "Film simulation";
    void runInBackgroundStaged(`${title}: ${baseName(from)}`, async (stage) => {
      s.flushEdits();
      await s.settled();
      if (session.current !== s) throw new Error("the open photo changed; export it again");
      // AI Denoise not yet prepared is prepared first (export_cmds.rs,
      // positive_export): positive-denoise says so, and the editor's own
      // preparing of the photo, if it is the one running, gives the share
      const imgid = s.imgid;
      let shown: number | null = null;
      const step = (done: number | undefined, start: boolean) => {
        if (!start && shown === null) return;
        shown = (done ?? 0) >= 1 ? null : Math.max(shown ?? 0, Math.round((done ?? 0) * 100));
        stage(shown === null ? null : t("app.aidenoise.exportStage", { pct: shown }));
      };
      const offs = [
        listen<{ imgid: number; done?: number }>("positive-denoise", (e) => { if (e.payload.imgid === imgid) step(e.payload.done, true); }),
        listen<{ imgid: number; done?: number }>("aidenoise-progress", (e) => { if (e.payload.imgid === imgid) step(e.payload.done, false); }),
      ];
      try {
        return await commands.positiveExport(imgid, from, format, kind);
      } finally {
        offs.forEach((off) => void off.then((f) => f()));
      }
    }, (r) => {
      returns.current.set(r.path, { original: r.original, result: r.path,
                                    plugin: kind === "negative" ? "negative-positive" : "film-positive", applied: true });
      if (folderRef.current && !immichRef.current && parentDir(r.path) === folderRef.current)
        void showFolder(folderRef.current, true);
      return { text: `${title}: wrote ${baseName(r.path)}`, ok: true,
               action: generatedAction(r.path, r.image.imgid) };
    }, kind === "negative" ? "Export converted negative" : "Export film simulation").finally(() => {
      positiveExportRunning.current = false;
      setPositiveExporting(false);
    });
  };
  // Lightroom's Photo Merge › HDR on darktable's HDR merge: a float DNG
  // beside the first bracket, listed in the folder after it, opened from
  // the activity line. the engine merges on its export thread
  const runHdrMerge = (list: ImageEntry[], align: boolean) => {
    const first = list[0];
    void runMerge("HDR Merge", list.length, (job) => commands.hdrMerge(job, list.map((i) => i.imgid), align),
    (r) => {
      if (folderRef.current && !immichRef.current && parentDir(r.path) === folderRef.current)
        void showFolder(folderRef.current, true);
      return { text: `HDR Merge: wrote ${baseName(r.path)}`, ok: true,
               action: generatedAction(r.path, r.image.imgid) };
    }, `HDR Merge of ${first?.filename ?? "the photos"}`);
  };
  // Lightroom's Photo Merge › Panorama, stitched by the engine with OpenCV:
  // a DNG beside the first raw, listed in the folder after it as an Edit In
  // result, opened from the activity line. the engine stitches on its
  // export thread
  const runPanoMerge = (list: ImageEntry[], projection: Projection, crop: boolean) => {
    const first = list[0];
    void runMerge("Panorama Merge", list.length,
      (job) => commands.panoMerge(job, list.map((i) => i.imgid), projection, crop),
    (r) => {
      returns.current.set(r.path, { original: r.original, result: r.path, plugin: "panorama", applied: false });
      if (folderRef.current && !immichRef.current && parentDir(r.path) === folderRef.current)
        void showFolder(folderRef.current, true);
      const left = r.frames - r.used;
      return { text: `Panorama Merge: wrote ${baseName(r.path)}${left ? `, without ${left} photo${left > 1 ? "s" : ""} that overlapped no other` : ""}`,
               ok: true, action: generatedAction(r.path, r.image.imgid) };
    }, `Panorama Merge of ${first?.filename ?? "the photos"}`);
  };
  // an outline the mask adds is traced inside its edge, so its feather ends
  // there; one it takes away, or inverts (Background), on its edge, its
  // feather already on the selected side (main.c, _trace_json). one that
  // starts a mask over a plain, colorful background comes with that color
  // and its edge outline too, which end the feather at the color
  // (masks.ts, ObjectShape): the engine uses them in a mask's first shape
  const startsMask = (target: ToolTarget) =>
    target === "new" || (target !== "subtract" && !session.current?.masks.some((m) => m.name === maskSel));
  // `select` runs the AI command with the `backdrop` flag it is given
  // the engine stores the mask as pixels in the photo's sidecar (`pixels`),
  // with any backdrop it found beside them (ai.c, _trace_json)
  const outline = async (select: (backdrop: boolean | null) => Promise<Value>, backdrop: boolean,
                         got: (o: Omit<Outline, "paths">) => void) => {
    const { paths, ...rest } = outlineReply(await select(backdrop ? true : null));
    got(rest);
    return paths;
  };
  const selectObject = (prompt: ObjectPrompt) => {
    let got: Omit<Outline, "paths"> = {};
    return runAi(OBJECT_MODEL, "finding the object…",
      () => outline((bd) => commands.aiObject(prompt.points ?? [], prompt.box ?? null, toolTarget !== "subtract", bd, true),
                    startsMask(toolTarget), (o) => { got = o; }),
      (paths) => aiShown(createShape(aiShape({ paths, ...got },
        objectRecipe(prompt, toolTarget !== "subtract", startsMask(toolTarget))))));
  };
  // Generative removal shares the existing AI model path and tagged engine
  // command. It only keeps a temporary canvas preview; it never creates a
  // mask or writes a retouch edit.
  const beginGenerative = () => {
    if (generativeActive.current) return null;
    generativeActive.current = true;
    const run = ++generativeRun.current;
    const replyToken = ++generativeRequest.current;
    setGenerativeBusy(true);
    setGenerativePreview(null);
    return { run, replyToken };
  };
  const endGenerative = (run: number) => {
    if (generativeRun.current !== run) return;
    generativeActive.current = false;
    setGenerativeBusy(false);
    setRemoveFinding(false);
  };
  const runGenerativeMask = async (shapes: RemovalShape[], owner: Session, photo: Opened,
                                   image: { w: number; h: number }, replyToken: number) => {
    try {
      // Paint the busy state before rasterizing and waiting on the engine.
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
      if (generativeRequest.current !== replyToken || session.current !== owner) return;
      const maxEdge = lamaPreviewEdge(image, viewZ.current);
      // The retained raster, and thus Apply, is this same one.
      const raster = removalRaster(shapes, maxEdge, image.w, image.h);
      if (!raster) { setStatus(t("fields.heal.generative.nothing")); return; }
      const reply = await track(commands.lamaRemove(nextJobId(), owner.imgid, photo.path, [], maxEdge, raster));
      if (generativeRequest.current !== replyToken || session.current !== owner
          || currentRef.current?.imgid !== owner.imgid || currentRef.current?.path !== photo.path) return;
      const decoded = decodeLamaRgb(reply);
      setGenerativePreview({ path: photo.path, imgid: owner.imgid, ...decoded });
      // retain the exact mask and edit generation the preview used, so Apply
      // sends this mask rather than recomputing one from a changed selection
      setGenerativeApply({ mask: raster, path: photo.path, imgid: owner.imgid, request: replyToken });
    } catch (e) {
      if (generativeRequest.current === replyToken && session.current === owner) {
        const code = String(e);
        setStatus(code.startsWith("not-answering:")
          ? t("app.status.healNotAnswering", { dir: code.slice(14) })
          : isLamaModelUnavailable(code)
            ? t("app.status.healModelMissing")
            : t("app.status.healError", { error: e }));
      }
    }
  };
  const runGenerativeRemove = async () => {
    const owner = session.current, photo = currentRef.current, image = full.current;
    if (!owner || !photo || !image || aiBusy || !removeShapes.length) return;
    const token = beginGenerative();
    if (token === null) return;
    try {
      await runGenerativeMask(removeShapes, owner, photo, image, token.replyToken);
    } finally {
      endGenerative(token.run);
    }
  };
  // Undo with a removal tool in hand takes back the last change to its
  // selection before any photo edit; true when it did
  const undoRemovalStepRef = useRef<() => boolean>(() => false);
  const undoRemovalStep = () => {
    if (!healMode || !removeTool || !removeSteps.length) return false;
    if (!generativeActive.current) setRemoveSteps(removeSteps.slice(0, -1));
    return true;
  };
  undoRemovalStepRef.current = undoRemovalStep;
  // a painted stroke joins the selection; erasing nothing leaves nothing
  const addRemovalStroke = (shape: Shape) => {
    if (shape.type !== "brush" || (shape.mode === "subtract" && !removeShapes.length)) return;
    stepRemoval((shapes) => [...shapes, shape]);
  };
  const runGenerativeObject = async (prompt: ObjectPrompt) => {
    const owner = session.current, photo = currentRef.current, image = full.current;
    if (!owner || !photo || !image || aiBusy || generativeActive.current) return;
    // a click on a selected object takes it out of the selection
    const at = !prompt.box && prompt.points?.[0];
    const left = at ? withoutObjectAt(removeShapes, at[0], at[1], image.w, image.h) : null;
    if (left) { stepRemoval(() => left); return; }
    const token = beginGenerative();
    if (token === null) return;
    setRemoveFinding(true);
    try {
      await runAi("mask-object-sam21-small", t("fields.heal.generative.finding"),
        // Removal needs the whole object, not the inset used to keep an
        // adjustment from spilling onto its background. Detection only adds
        // an outline; Remove runs LaMa once for the accumulated selection.
        () => outline(
          (bd) => commands.aiObject(prompt.points ?? [], prompt.box ?? null, false, bd, false),
          false, () => {},
        ),
        (paths) => {
          if (generativeRequest.current !== token.replyToken || session.current !== owner
              || currentRef.current?.imgid !== owner.imgid || currentRef.current?.path !== photo.path) return;
          stepRemoval((shapes) => [...shapes, { type: "object", paths, feather: 0, mode: "add" }]);
        });
    } finally {
      endGenerative(token.run);
    }
  };
  // Apply uses the mask retained by the preview and publishes on the export thread.
  const runGenerativeApply = async () => {
    const owner = session.current, photo = currentRef.current, retained = generativeApply;
    if (!owner || !photo || !retained || aiBusy || generativeActive.current) return;
    // the retained mask is the exact preview generation: a spot, selection
    // or edit change has bumped the request counter even before the clearing
    // effect runs, so the check here closes that race
    if (generativeRequest.current !== retained.request) return;
    if (retained.imgid !== owner.imgid || retained.path !== photo.path) return;
    // Paint the busy state before waiting on the engine.
    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
    if (session.current !== owner || currentRef.current?.imgid !== owner.imgid
        || currentRef.current?.path !== photo.path || generativeActive.current
        || generativeRequest.current !== retained.request) return;
    generativeActive.current = true;
    const run = ++generativeRun.current;
    setGenerativeBusy(true);
    setGenerativeApplying(true);
    let published = false;
    try {
      const result = await runMerge<LamaApplyReply | EnhanceApplyReply>(t("fields.heal.generative.save"), 1,
        async (job) => {
          try {
            return /\.jpe?g$/i.test(photo.path)
              ? await commands.lamaApply(job, owner.imgid, photo.path, retained.mask, retained.request)
              : await commands.enhanceApply(job, owner.imgid, photo.path, { kind: "add", mask: retained.mask }, retained.request);
          } catch (error) {
            throw enhanceError(error);
          }
        },
        (r) => {
          if ("updated" in r && r.updated) refreshEnhanced(r.path);
          else returns.current.set(r.path, { original: r.original, result: r.path, plugin: "generative-remove", applied: true });
          if (!published && folderRef.current && !immichRef.current && parentDir(r.path) === folderRef.current)
            void showFolder(folderRef.current, true);
          // edited while the job ran: the derivative comes from the earlier
          // edit, so it is labelled so and offered, never opened over a newer
          // one; a photo no longer open is likewise never auto-opened
          const stale = lamaApplyStale(r);
          const auto = !stale && session.current === owner && currentRef.current?.imgid === owner.imgid
            && currentRef.current?.path === photo.path;
          return { text: t("updated" in r && r.updated ? "app.enhance.updated"
                           : stale ? "fields.heal.generative.appliedStale" : "fields.heal.generative.applied",
                           { name: baseName(r.path) }),
                   ok: true, action: "updated" in r ? enhancedAction(r, owner, auto) : generatedAction(r.path, r.image.imgid, auto) };
        },
        t("fields.heal.generative.applyFailed"),
        (path) => {
          // The engine publishes before import/inheritance. Refresh the open
          // folder now so the created file is visible while those checks run;
          // the final summary still controls whether it may be opened.
          published = true;
          if (folderRef.current && !immichRef.current && parentDir(path) === folderRef.current)
            void showFolder(folderRef.current, true);
        });
      if (result) setRemoveSaved({ from: photo.path, to: result.path });
      // the derivative is summarized by the job either way; a photo change
      // during it has already reset the panel's generative state
      if (result && session.current === owner && generativeRun.current === run) {
        setGenerativePreview(null);
        setGenerativeApply(null);
        setRemoveSteps([]);
      }
    } finally {
      if (generativeRun.current === run) {
        generativeActive.current = false;
        setGenerativeBusy(false);
        setGenerativeApplying(false);
      }
    }
  };

  useEffect(() => {
    const s = session.current;
    // also without Heal for a photo that has some, to say when they are missing
    if (!(healMode || s?.hasRemovals) || !current || !s || s.imgid !== current.imgid) return;
    let active = true;
    void s.inPlaceRemovals(current.path).then((list) => {
      if (active) setLiveRemovals({ owner: s, list });
    }, (error) => {
      if (!active || session.current !== s) return;
      setLiveRemovals({ owner: s, list: [] });
      // a photo being left refuses the read, which is no fault
      if (String(error).includes("removal_missing")) setStatus(t("app.status.removalMissing"));
    });
    return () => { active = false; };
  }, [healMode, current, removalRevision]);
  // Generative remove in place: Remove, and the undo of one removal, are each
  // one History step on the photo, with no preview and no file
  const runInPlaceRemoval = async (undoIndex: number | null) => {
    const owner = session.current, photo = currentRef.current, image = full.current;
    if (!owner || !photo || !image || aiBusy || generativeActive.current
        || (undoIndex === null && !removeShapes.length)) return;
    leaveBefore();
    generativeActive.current = true;
    const run = ++generativeRun.current;
    generativeRequest.current++;
    setGenerativePreview(null);
    setGenerativeApply(null);
    setGenerativeBusy(true);
    setGenerativeApplying(true);
    let asCopy = false;
    try {
      // Paint the busy state before rasterizing and waiting on the engine.
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
      if (session.current !== owner) return;
      const mask = undoIndex === null
        ? removalRaster(removeShapes, lamaPreviewEdge(image, viewZ.current), image.w, image.h) : null;
      if (undoIndex === null && !mask) { setStatus(t("fields.heal.generative.nothing")); return; }
      const title = undoIndex === null ? t("fields.heal.generative.title") : t("app.enhance.undo");
      const applied = await runMerge(title, 1, async (job) => {
        try {
          return { done: await owner.removalEdit(
            () => commands.removeInplace(job, owner.imgid, photo.path, mask, undoIndex),
            () => session.current === owner,
            () => record([`removal:${performance.now()}`],
              undoIndex === null ? title : t("fields.heal.generative.restored"))) };
        } catch (error) {
          const code = String(error);
          if (code.startsWith("unsupported:")) {
            if (undoIndex !== null) throw t("app.aidenoise.unsupported");
            asCopy = true;
            return { done: false };
          }
          if (code === "removal_limit") throw t("app.status.removalLimit");
          if (code === "removal_gone") {
            setRemovalRevision((n) => n + 1);
            throw t("app.status.removalGone");
          }
          if (isLamaModelUnavailable(code)) throw t("app.status.healModelMissing");
          throw enhanceError(error);
        }
      }, ({ done }) => {
        if (asCopy) return { text: title, ok: true };
        if (!done) setStatus(t("app.status.removalDropped"));
        return done ? { text: t(undoIndex === null ? "fields.heal.generative.removed" : "fields.heal.generative.restored"), ok: true }
          : { text: t("app.status.removalDropped"), ok: false };
      }, t("fields.heal.generative.applyFailed"));
      if (applied?.done && undoIndex === null && session.current === owner && generativeRun.current === run) {
        setRemoveSteps([]);
        setRemoveSaved(null);
      }
    } finally {
      if (generativeRun.current === run) {
        generativeActive.current = false;
        setGenerativeBusy(false);
        setGenerativeApplying(false);
      }
    }
    if (asCopy && session.current === owner && generativeRun.current === run) {
      setCopyOnly(owner);
      await runGenerativeRemove();
    }
  };

  const undoEnhancement = async (change: EnhanceChange) => {
    const owner = session.current, photo = currentRef.current;
    if (!owner || !photo || !sharedRecipe || denoiseRunningRef.current || generativeActive.current) return;
    generativeActive.current = true;
    const run = ++generativeRun.current;
    setGenerativeBusy(true);
    setGenerativeApplying(true);
    let lastStep = false;
    try {
      await runMerge(t("app.enhance.undo"), 1, async (job) => {
        try {
          await owner.saveForPreview();
          const apply = () => commands.enhanceApply(job, owner.imgid, photo.path, change, 0);
          if (change.kind === "undoRemoval" && sharedRecipe.denoise !== null && sharedRecipe.removals.length > 0) {
            await denoiseModel();
            return await withModel("rawdenoise-nind", apply);
          }
          return await apply();
        } catch (error) {
          if (String(error).startsWith("enhance_last_step:")) {
            lastStep = true;
            return null;
          }
          throw enhanceError(error);
        }
      }, (result) => {
        if (!result) return null;
        refreshEnhanced(result.path);
        return { text: t("app.enhance.updated", { name: baseName(result.path) }), ok: true,
                 action: enhancedAction(result, owner, !lamaApplyStale(result)) };
      }, t("fields.heal.generative.applyFailed"));
    } finally {
      if (generativeRun.current === run) {
        generativeActive.current = false;
        setGenerativeBusy(false);
        setGenerativeApplying(false);
      }
    }
    if (!lastStep) return;
    // asked once the job is over, so no progress or Stop shows behind the question
    const original = imagesRef.current.find((image) => image.path === photo.path && !image.copy);
    try {
      if (!original) throw t("app.enhance.trashUnavailable");
      await deleteRejected([original], true);
    } catch (error) {
      setStatus(enhanceError(error));
    }
  };

  // the one-click selections (aiSelect.ts, AI_KINDS): Background is the
  // subject's outline in a new mask, inverted, and everything but the subject
  // added to or taken from one (the engine's "background" kind)
  // Subject and People only: the Landscape kinds are the background
  const selectAi = (k: AiKind, target: ToolTarget) => {
    const a = AI_KINDS[k];
    const inverted = k === "background" && target === "new";
    const kind = k === "background" && !inverted ? "background" : a.kind;
    const inset = !inverted && target !== "subtract";
    let got: Omit<Outline, "paths"> = {};
    return runAi(a.model, a.working,
      () => outline((bd) => commands.aiMask(kind, null, inset, bd, true),
                    takesBackdrop(k) && startsMask(target), (o) => { got = o; }),
      (paths) => {
        const had = new Set(session.current?.masks.map((m) => m.name));
        const name = createShape(aiShape({ paths, ...got }, { kind, inset, backdrop: takesBackdrop(k) && startsMask(target) }),
                                 target, a.label);
        if (inverted && name) session.current?.setInvert(name, true);
        const refine = aiRefine(k);
        if (name && !had.has(name) && refine) session.current?.setRefine(name, refine);
        syncMasks();
        aiShown(name);
      });
  };
  // Face: the chosen parts of every face, or of the picked ones
  // (engine/facemask.c), as one pixel mask. its model downloads only
  // from Preferences, after the user agrees to its terms
  const [faceParts, setFaceParts] = useState<FacePart[]>(() => {
    const saved = (settings.get(FACE_PARTS_KEY) ?? "face").split(",");
    return FACE_PARTS.filter((p) => saved.includes(p));
  });
  const chooseFaceParts = (parts: FacePart[]) => {
    setFaceParts(parts);
    settings.set(FACE_PARTS_KEY, parts.join(","));
  };
  const [faceModelInstalled, setFaceModelInstalled] = useState<boolean | null>(null);
  useEffect(() => {
    if (rightMode !== "masks" || prefsOpen) return;
    let request = 0;
    const refresh = () => {
      const id = ++request;
      void commands.aiModelStatus(FACE_MODEL).then((m) => {
        if (id === request) setFaceModelInstalled(m.installed);
      }, () => {
        if (id === request) setFaceModelInstalled(false);
      });
    };
    window.addEventListener("ai-models-changed", refresh);
    refresh();
    return () => { request++; window.removeEventListener("ai-models-changed", refresh); };
  }, [rightMode, prefsOpen]);
  const faceError = (e: unknown) => {
    const fault = faceFault(e);
    return fault === "noFaceHere" ? t("app.status.noFaceHere") : fault === "tooSmall" ? t("app.status.faceTooSmall")
      : fault === "noFace" ? t("app.status.noFace") : fault === "missing" ? t("app.status.faceModelMissing") : null;
  };
  // the Face card, open while the face tool is in hand: the faces found (null
  // until they are), why none were, and those picked when not all are masked
  const faceOpen = maskTool === "face";
  const [faceBoxes, setFaceBoxes] = useState<FaceBox[] | null>(null);
  const [faceFail, setFaceFail] = useState<string | null>(null);
  const [facePick, setFacePick] = useState(false);
  const [facePicked, setFacePicked] = useState<number[]>([]);
  const facePicking = facePick && !!faceBoxes && faceBoxes.length > 1;
  useEffect(() => {
    if (faceOpen) setFacePick(false);
  }, [faceOpen]);
  const toggleFace = (k: number) => setFacePicked((l) => (l.includes(k) ? l.filter((x) => x !== k) : [...l, k]));
  const pickFaceAt = (x: number, y: number) => {
    if (!facePicking) return;
    const k = faceAt(faceBoxes!, x, y, full.current ? full.current.w / full.current.h : 1);
    setStatus(k < 0 ? t("app.status.noFaceHere") : "");
    if (k >= 0) toggleFace(k);
  };
  const createFaceMask = () => {
    const parts = faceParts, target = toolTarget;
    if (!parts.length || !faceBoxes?.length || (facePicking && !facePicked.length)) return;
    const points = facePicking ? facePicked.map((k) => faceCenter(faceBoxes[k])) : null;
    const inset = target !== "subtract";
    let got: Omit<Outline, "paths"> = {};
    void runAi(FACE_MODEL, t("app.status.makingFaceMask"),
      () => outline(() => commands.aiFace(parts, points, inset, true), false, (o) => { got = o; }),
      (paths) => aiShown(createShape(aiShape({ paths, ...got }, faceRecipe(parts, points, inset)), target, t("fields.masks.face"))),
      { missing: FACE_MISSING, describe: faceError });
  };
  // Depth Range: the depth where the image was clicked, give or take, as a
  // shape traced by the engine around that band of its depth map
  const pickDepth = (x: number, y: number) => {
    let depth: [number, number] = [0, 1];
    void runAi(DEPTH_MODEL, "finding depth…", async () => {
      depth = depthBandAt(await track(commands.aiDepth(256)), x, y);
      return commands.aiMask("depth", depth, null, null, null).then((r) => r as ObjectShape["paths"]);
    }, (paths) => aiShown(createShape(depthShape(paths, depth))));
  };
  // a Depth Range's sliders: the band traced again (a few ms once the
  // depth map is made); a reply overtaken by a newer move is dropped
  const depthToken = useRef(0);
  const editDepth = async (k: number, depth: [number, number], feather: number) => {
    const s = session.current, name = maskSel;
    if (!s || !name) return;
    const token = ++depthToken.current;
    try {
      const paths = await commands.aiMask("depth", depth, null, null, null) as ObjectShape["paths"];
      const m = s.masks.find((x) => x.name === name);
      if (!isLive(s) || token !== depthToken.current || !m || m.shapes[k]?.type !== "object") return;
      record([`mask:depth:${name}`]);
      s.setShapes(name, m.shapes.map((x, i) => (i === k ? { ...x, paths, depth, feather } as Shape : x)));
      syncMasks();
    } catch (e) {
      setStatus(t("app.status.depthRangeError", { error: e }));
    }
  };
  const editShapes = (f: (shapes: Shape[]) => Shape[]) => {
    const s = session.current, m = s?.masks.find((x) => x.name === maskSel);
    if (!s || !m) return;
    record([`mask:shapes:${m.name}`]);
    s.setShapes(m.name, f(m.shapes));
    syncMasks();
  };
  const deleteMask = (name: string) => {
    record(["mask:delete"]);
    session.current?.deleteMask(name);
    syncMasks();
    if (maskSel === name) { setMaskSel(null); setMaskTool(null); }
  };
  // a copy of a mask, inverted or not, to add to and take from on its own
  const duplicateMask = (name: string, invert: boolean, adjustments = true) => {
    const s = session.current;
    if (!s) return;
    record(["mask:create"]);
    const to = nextMaskName(s.masks, `${name} copy`);
    s.duplicateMask(name, to, adjustments);
    if (invert) s.setInvert(to, !s.masks.find((m) => m.name === to)!.invert);
    syncMasks();
    setMaskSel(to);
    setShapeSel(0);
  };
  // a mask's adjustments back to neutral, the mask itself kept
  const resetMaskAdjustments = (name: string) => {
    const s = session.current;
    if (!s) return;
    record([`mask:reset:${name}`], "Reset Mask Adjustments");
    s.resetMaskAdjustments(name);
    syncMasks();
    setMaskHslIndices((prev) => ({ ...prev, [name]: 0 }));
    if (hslPick?.scope === "mask" && maskSel === name) setHslPick(null);
  };
  // K and M pick a tool from anywhere, as in Lightroom
  const pickMaskTool = (t: MaskTool) => {
    if (!session.current) return;
    if (rightMode !== "masks") showRight("masks");
    setMaskTool(t);
    setToolTarget(maskSel ? "add" : "new");
  };
  // `sidecar` offers to delete the sidecar too, false when virtual copies need
  // it. a reset without the dialog never deletes it
  const requestReset = (run: (deleteSidecar: boolean) => void, count?: number, sidecar?: boolean) => {
    if (settings.get("immage.skipResetConfirmation") === "1") run(false);
    else setResetConfirmation({ run, count, sidecar });
  };
  const requestResetAll = () => {
    const activeSession = session.current;
    if (!activeSession || croppingRef.current || pastingRef.current || aiBusy) return;
    requestReset(() => {
      if (session.current === activeSession && !croppingRef.current && !pastingRef.current) resetAll();
    });
  };
  // everything back to the image's defaults: sliders, crop, look and masks
  // one undo step
  const resetAll = () => {
    const s = session.current;
    if (!s) return;
    profilePick.current++;
    record(["reset"]);
    holdRecord.current = true;
    try {
      // Capture native state before any reset slider writes, so undo has
      // the pre-reset conversion and profiles as well as unexposed params.
      s.resetModules();
      // the tone mapper and how its exposure starts are the photo's own, not
      // adjustments; the orientation stays too, as in Lightroom. each tool
      // goes back to the module Preferences picks
      changeMany([...Object.entries(s.neutral).filter(([id]) => !isModuleSetting(id)
                                                             && !isExposureStart(id) && id !== "orient"),
                  ...s.preferredModules()]);
      if (s.look) applyLook(null);
      for (const m of s.masks) s.deleteMask(m.name);
      if (s.spots.length) s.setSpots([]);
      if (s.customHsl.length) s.setCustomHsl([], null);
    } finally {
      holdRecord.current = false;
    }
    syncMasks();
    syncSpots();
    setCustomHsl([...s.customHsl]);
    setCustomHslIndex(0);
    setMaskHslIndices({});
    setHslPick(null);
    setSpotSel(null);
    setMaskSel(null);
    setMaskTool(null);
  };
  // a preset or look under the pointer, previewed over the image: a render
  // on the engine's preview pipe, so the edit itself is untouched. the
  // Presets panel's tiles, or a panel's swatches (the B&W filters, grain)
  const hoverCanvas = useRef<HTMLCanvasElement>(null);
  const [hoverShown, setHoverShown] = useState<"tiles" | "panel" | false>(false);
  // a hovered or dragged preview is over: the navigator shows the photo
  // again, unless its overview is out of date and about to be rendered
  useEffect(() => {
    const bc = baseCanvas.current;
    if (!hoverShown && bc?.width && !baseStale.current)
      navigatorUpdates.submit({ source: bc, owner: session.current, valid: () => bc.width > 0 && hoverFrom.current === null }, false);
  }, [hoverShown]);
  // zoomed in, a finished edit shows only part of the photo, and the base
  // takes seconds: a small frame of the whole image is there in a fraction
  // of one. once editing pauses, as it cannot be stopped for the next edit
  const navTimer = useRef(0);
  const quickNavigator = () => {
    const s = session.current;
    window.clearTimeout(navTimer.current);
    navTimer.current = window.setTimeout(async () => {
      const wanted = () => isLive(s) && baseStale.current && hoverFrom.current === null;
      if (!s || !wanted() || !s.idle || s.comparing) return;
      const activity = s.activity;
      const f = await s.preview(400, {}).catch(() => null);
      if (!f || !wanted() || s.activity !== activity) return;
      const c = document.createElement("canvas");
      c.width = f.width;
      c.height = f.height;
      c.getContext("2d")!.putImageData(new ImageData(f.pixels, f.width, f.height), 0, 0);
      navigatorUpdates.submit({ source: c, owner: s, valid: wanted }, false);
    }, 250);
  };
  const hoverToken = useRef(0);
  const hoverTimer = useRef(0);
  const hoverRendering = useRef<Promise<Frame> | null>(null);
  const hoverFrom = useRef<"tiles" | "panel" | null>(null);
  const hoverTile = (key: string | null) => {
    const all = [...BUILTIN_PRESETS, ...presetsRef.current];
    const p = key?.startsWith("p:") ? all.find((q) => `p:${q.id}` === key) : null;
    // a color look as it will be once chosen; a black and white one over
    // the photo's own B&W Mix
    const lookValues = (path: string): Values => (lookMono.current.get(path) === false ? { bw_mode: 0 } : {});
    showHover(!key ? null : "tiles", (s, size) => {
      if (key!.startsWith("l:")) return s.preview(size, lookValues(key!.slice(2)), key!.slice(2));
      if (isStockKey(key!)) { const v = stockValues(s, key!); return v ? s.preview(size, v) : null; }
      return p ? s.preview(size, resolvedPresetValues(p, s)) : null;
    }, !!key && isStockKey(key));
  };
  // the Look pad's drag, blended in the page from its map's frames, shown
  // over the photo at once; when the drag ends the engine renders the look
  // and the blend stays until the visible edit is in. a dropped drag made no
  // edit, and the photo may be another one: its blend goes at once
  const lookWait = useRef(0);
  const lookShow = (paint: PadPaint | null, dropped = false) => {
    const c = hoverCanvas.current;
    const token = ++hoverToken.current;
    presetHoverBusy.current = false;
    window.clearTimeout(lookWait.current);
    if (!paint) {
      const done = () => {
        if (token !== hoverToken.current) return;
        window.clearTimeout(lookWait.current);
        hoverFrom.current = null;
        setHoverShown(false);
      };
      if (dropped) { done(); return; }
      // Both Look and Mood hand off after the edit, before idle copies.
      // Retain a bounded fallback if the engine hangs.
      lookWait.current = window.setTimeout(done, 20000);
      void (session.current?.settled(true) ?? Promise.resolve()).then(done, done);
      return;
    }
    if (!c) return;
    paint(c);
    navigatorUpdates.submit({ source: c, owner: session.current, valid: () => hoverFrom.current !== null }, true);
    if (hoverFrom.current !== "panel") {
      hoverFrom.current = "panel";
      placeLayers();
      setHoverShown("panel");
    }
  };
  // the long side the photo is shown at, for the Look pad's drag frames
  const lookViewSize = () => {
    const f = full.current, z = viewZ.current;
    const shown = f && z ? Math.round(Math.max(f.w, f.h) * z) : 0;
    // rounded, so a small zoom or window change keeps the map
    return Math.min(1800, Math.max(800, Math.round((shown || 1600) / 200) * 200));
  };
  const hoverValues = (values: Values | null) =>
    showHover(values && "panel", (s, size) => s.preview(size, values!), true);
  const showHover = (from: "tiles" | "panel" | null,
                     render: (s: Session, size: number) => Promise<Frame> | null,
                     sharp: boolean) => {
    const token = ++hoverToken.current;
    presetHoverBusy.current = !!from;
    hoverFrom.current = from;
    window.clearTimeout(hoverTimer.current);
    if (!from) { setHoverShown(false); return; }
    const s = session.current;
    hoverTimer.current = window.setTimeout(async () => {
      // Never queue a row of previews behind a slow one. Only the latest
      // hover may proceed once the previous request and visible edits finish.
      if (hoverRendering.current) await hoverRendering.current.catch(() => {});
      if (token !== hoverToken.current) return;
      if (s && !s.idle) await s.settled(true).catch(() => {});
      if (token !== hoverToken.current) return;
      if (!s || session.current !== s || s.closing || s.closed) { presetHoverBusy.current = false; return; }
      const { w, h } = viewport();
      // tiles stay small except film and paper tiles, which like a panel's
      // swatches (grain above all, whose look depends on the pixels) render
      // at the size the image is shown at, so the hover is as sharp as the
      // edit and not stretched
      const f0 = full.current, z0 = viewZ.current;
      const shown = sharp && f0 && z0 ? Math.round(Math.max(f0.w, f0.h) * z0) : 0;
      const size = Math.min(sharp ? 3200 : 1600, Math.max(shown, Math.min(1600, Math.max(w, h))));
      let request: Promise<Frame> | null = null;
      try {
        const r = render(s, size);
        request = hoverRendering.current = r && track(r);
        const f = request && await request;
        const c = hoverCanvas.current;
        if (token !== hoverToken.current) return;
        if (!f || !c || session.current !== s || s.closing || s.closed) { setHoverShown(false); presetHoverBusy.current = false; return; }
        c.width = f.width;
        c.height = f.height;
        perf.time("pixels.canvasUpload", () => c.getContext("2d")!.putImageData(new ImageData(f.pixels, f.width, f.height), 0, 0));
        navigatorUpdates.submit({ source: c, owner: s, valid: () => token === hoverToken.current }, false);
        placeLayers();
        setHoverShown(from);
        presetHoverBusy.current = false;
      } catch {
        // no preview: hide the last one, the image stays as it is
        if (token === hoverToken.current) { setHoverShown(false); presetHoverBusy.current = false; }
      } finally {
        if (hoverRendering.current === request) hoverRendering.current = null;
      }
    }, 250);
  };

  // a preset's strength, as Lightroom's Amount: between the settings before
  // it was applied (0) and the preset's own (100), and beyond, to 200.
  // switches and choices take the preset's setting at any amount above 0, as
  // does a film or paper stock, a hash no amount between two can blend
  const [amount, setAmount] = useState<{
    name: string; value: number; before: Values; preset: Values; filmDisabled: HistoryItem[];
    customHsl?: { before: CustomHslColor[]; preset: CustomHslColor[] };
  } | null>(null);
  const isStepped = (id: string) => {
    const c = controlById.get(id);
    return !c || c.kind === "choice" || c.kind === "toggle" || id.endsWith("pn") || id === "tc_mode"
      || id.endsWith("_hash")
      // Match Camera's settings are one look with its range
      || id.startsWith("cam_") || (amount?.preset.profile === PROFILE_MATCH && (id === "agx_black" || id === "agx_white"));
  };
  // a preset with a film simulation turns it on or off as the Film
  // Simulation panel does: on, it turns off a converted negative, asking
  // first; off, its tools go back to the modules Preferences picks
  // the profile or preset picked last: a match still under way for another is dropped
  // and so is one from before an undo, a reset or a change of tone mapper: it
  // would land on what they left, and take the redo history with it
  const profilePick = useRef(0);
  const matchCanceled = (e: unknown) => /canceled/.test(String(e));
  const cameraMatchError = (e: unknown) => /no camera JPEG/.test(String(e)) ? t("app.status.cameraMatchNone")
    : /does not match/.test(String(e)) ? t("app.status.cameraMatchDiffers") : t("app.status.cameraMatchError", { error: String(e) });
  const resolvedPresetValues = (preset: Preset, s: Session) => {
    const values = withModuleChoices(filterValuesForPhoto(presetValues(preset), s.toneMappable, s.lensEmbedded), s.values);
    if (values.sf_on === 1 && s.values.neg_on === 1) {
      Object.assign(values, Object.fromEntries(negOffEntries(s)), SF_CHOICES);
    }
    if (values.sf_on === 0 && s.values.sf_on === 1) Object.assign(values, Object.fromEntries(sfOffEntries(s)));
    // Match Camera is this photo's own; before it has one, applyPreset asks for it
    const held = values.profile === PROFILE_MATCH ? heldCameraLook(s.values) : null;
    return held ? withCameraLook(values, held) : values;
  };
  const applyPreset = (preset: Preset, swap = false, matched?: Values) => {
    const s = session.current;
    if (!s) return;
    const values = matched ?? resolvedPresetValues(preset, s);
    if (values.profile === PROFILE_MATCH && !heldCameraLook(values)) {
      const pick = ++profilePick.current;
      let failed = "";
      setStatus(t("app.status.matchingCamera"));
      void s.withCameraMatch(values, (e) => { failed = cameraMatchError(e); }).then((own) => {
        if (profilePick.current !== pick || !isLive(s)) return;
        applyPreset(preset, swap, own);
        setStatus(failed || t("editingPresets.applied", { name: preset.name }));
      }, (e) => { if (profilePick.current === pick && isLive(s) && !matchCanceled(e)) setStatus(cameraMatchError(e)); });
      return;
    }
    // AI Denoise in place is put on a photo only once the user allowed it
    if (values.aidn_on === 1 && !denoiseModeStore.inPlaceAllowed()) {
      void denoiseModeStore.allowInPlace("paste").then((yes) => {
        if (session.current === s) applyPreset(yes ? preset : { ...preset, ...denoiseModeStore.withoutInPlace({ values: preset.values }) }, swap);
      });
      return;
    }
    const filmOn = values.sf_on === 1;
    if (filmOn && s.values.neg_on === 1 && !swap) {
      setExclusive({ title: t("app.panel.filmSimulation"),
                     body: t("app.film.presetTurnsOffNegative"),
                     go: () => { if (session.current === s) applyPreset(preset, true, matched); } });
      return;
    }
    const before = Object.fromEntries(Object.keys(values).map((id) => [id, s.values[id]]));
    const entries = Object.entries(values);
    const hasHsl = presetHasHsl(preset);
    const beforeCustomHsl = structuredClone(s.customHsl);
    const nextCustomHsl = hasHsl ? structuredClone(preset.customHsl ?? []) : null;
    const valuesChanged = entries.some(([id, v]) => s.values[id] !== v);
    const customHslChanged = nextCustomHsl !== null && JSON.stringify(nextCustomHsl) !== JSON.stringify(s.customHsl);
    if (valuesChanged || customHslChanged) {
      record(entries.length ? entries.map(([id]) => id) : ["custom_hsl"], `Preset: ${preset.name}`);
    }
    holdRecord.current = true;
    try {
      changeMany(entries, `Preset: ${preset.name}`);
      if (nextCustomHsl !== null && customHslChanged) {
        baseStale.current = true;
        s.setCustomHsl(nextCustomHsl, null);
        setCustomHsl([...s.customHsl]);
        setCustomHslIndex(0);
        setHslPick(null);
      }
    } finally {
      holdRecord.current = false;
    }
    const filmDisabled = filmOn ? offUnmapped(s, SF_OFF, SF_OFF_UNMAPPED) : [];
    setAmount({
      name: preset.name, value: 100, before, preset: values, filmDisabled,
      ...(nextCustomHsl !== null ? { customHsl: { before: beforeCustomHsl, preset: nextCustomHsl } } : {}),
    });
  };
  const changeAmount = (v: number) => {
    if (!amount) return;
    const s = session.current;
    const a = v / 100;
    const entries = Object.entries(amount.preset).map(([id, pv]): [string, number] => {
      const b = amount.before[id] ?? pv;
      if (isStepped(id)) return [id, a > 0 ? pv : b];
      const c = controlById.get(id)!;
      return [id, Math.min(c.max, Math.max(c.min, b + (pv - b) * a))];
    });
    const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
    const nextCustomHsl = amount.customHsl
      ? (a === 0 ? structuredClone(amount.customHsl.before)
        : amount.customHsl.preset.length === 0 ? []
        : amount.customHsl.preset.map((c) => ({
          ...c,
          hue: clamp(Math.round(c.hue * a), -100, 100),
          saturation: clamp(Math.round(c.saturation * a), -100, 100),
          lightness: clamp(Math.round(c.lightness * a), -100, 100),
          uniformity: clamp(Math.round(c.uniformity * a), 0, 100),
        })))
      : null;
    const valuesChanged = entries.some(([id, val]) => s?.values[id] !== val);
    const customHslChanged = !!s && nextCustomHsl !== null && JSON.stringify(nextCustomHsl) !== JSON.stringify(s.customHsl);
    if (valuesChanged || customHslChanged) {
      record(entries.length ? entries.map(([id]) => id) : ["custom_hsl"], `Preset: ${amount.name}`);
    }
    holdRecord.current = true;
    try {
      changeMany(entries, `Preset: ${amount.name}`);
      if (s && nextCustomHsl !== null && customHslChanged) {
        baseStale.current = true;
        s.setCustomHsl(nextCustomHsl, null, dragging.current);
        setCustomHsl([...s.customHsl]);
      }
    } finally {
      holdRecord.current = false;
    }
    if ((v > 0) !== (amount.value > 0)) {
      for (const h of amount.filmDisabled) s?.setModuleState(h, { enabled: v === 0 });
      if (amount.filmDisabled.length) setHistoryRev((n) => n + 1);
    }
    setAmount({ ...amount, value: v });
  };

  // a color look on a black and white photo makes it color, in the same
  // undo step: the photo then looks as the look's tile did
  const applyLook = async (l: Look | null) => {
    const s = session.current;
    if (!s) return;
    let toColor = false;
    if (l && s.values.bw_mode === 1) {
      let mono = lookMono.current.get(l.path);
      if (mono === undefined) {
        try {
          mono = isMono(await s.preview(64, { bw_mode: 0 }, l.path));
          lookMono.current.set(l.path, mono);
        } catch { mono = true; }
        if (!isLive(s)) return;
      }
      toColor = !mono;
    }
    leaveBefore();
    baseStale.current = true;
    record(["look"]);
    if (toColor) {
      holdRecord.current = true;
      try { changeMany([["bw_mode", 0]]); } finally { holdRecord.current = false; }
    }
    s.setLook(l?.path ?? null, l?.name ?? null);
    setLookState(l?.name ?? null);
    setLookAmount(100);
  };
  // false, and nothing kept, while presets.json has not loaded
  const storePresets = (next: Preset[]) => {
    const failure = presetsFailure();
    if (failure !== null) { setStatus(t("dialogs.presets.notLoaded", { error: failure })); return false; }
    setPresets(next);
    savePresets(next).catch((e) => setStatus(t("app.status.presetsError", { error: e })));
    return true;
  };
  // sharing: a preset or a look to a file, or files' presets and looks in
  const safeName = (name: string) => name.replace(/[/\\:*?"<>|]+/g, "_");
  const reloadLooks = async () => {
    const l = await loadLooks();
    looksRef.current = l;
    setLooks(l);
  };
  const exportPreset = async (p: Preset) => {
    await commands.exportPresetsExport(sharedPresets([p]), safeName(p.name), "Immage preset")
      .then((saved) => { if (saved) setStatus(t("app.status.exportedName", { name: p.name })); }, (e) => setStatus(t("app.status.exportPresetError", { error: e })));
  };
  const exportLook = async (l: Look) => {
    await commands.lookExport(l.path, safeName(l.name))
      .then((saved) => { if (saved) setStatus(t("app.status.exportedName", { name: l.name })); }, (e) => setStatus(t("app.status.exportLookError", { error: e })));
  };
  const deleteLook = async (l: Look) => {
    try {
      await commands.lookDelete(l.path);
      // a photo wearing it keeps it, as its edit holds the look; only putting
      // it back on after the Before view needs the file
      if (session.current?.lookPath === l.path) session.current.lookPath = null;
      await reloadLooks();
    } catch (e) { setStatus(t("app.status.deleteLookError", { error: e })); }
  };
  const importShared = async () => {
    const got = await commands.sharedImport()
      .catch((e) => ({ presets: [], looks: 0, failed: [String(e)] }));
    let added: Preset[] = [];
    const looksIn = got.looks;
    const failed = [...got.failed];
    for (const doc of got.presets) {
      try {
        const more = readSharedPresets(doc, [...BUILTIN_PRESETS, ...presets, ...added]);
        if (!more.length) throw new Error("it has no presets this version can use");
        added = [...added, ...more];
      } catch (e) {
        failed.push(t("app.status.presetFileError", { error: e instanceof Error ? e.message : e }));
      }
    }
    if (added.length && !storePresets([...presets, ...added])) {
      failed.push(t("dialogs.presets.notLoaded", { error: presetsFailure() }));
      added = [];
    }
    if (looksIn) await reloadLooks().catch((e) => failed.push(t("app.status.looksError", { error: e })));
    const done = [added.length && t("app.status.importedPresetCount", { count: added.length, plural: added.length === 1 ? "" : "s" }),
                  looksIn && t("app.status.importedLookCount", { count: looksIn, plural: looksIn === 1 ? "" : "s" })].filter(Boolean);
    if (done.length || failed.length)
      setStatus([done.length && t("app.status.importedSummary", { items: done.join(t("app.status.conjunction")) }), ...failed].filter(Boolean).join("; "));
  };
  useEffect(() => {
    if (!healMode || !rightOpen || !current || cropping) return;
    const s = session.current;
    return () => {
      setFillHidden(false);
      if (session.current === s && s?.setFillPreviewHidden(false)) baseStale.current = true;
    };
  }, [current, healMode, rightOpen, cropping]);
  useEffect(() => { setSpotPick(null); }, [current, healMode, rightOpen, cropping]);
  // the side panel scrolls once for every tool: each tool keeps its own
  // place, and a tool opened for the first time starts at the top
  const panelsRef = useRef<HTMLDivElement>(null);
  const panelScroll = useRef(new Map<string, number>());
  const panelKey = cropping ? "crop" : rightMode;
  const shownKey = useRef(panelKey);
  useLayoutEffect(() => {
    const el = panelsRef.current;
    if (!el || shownKey.current === panelKey) return;
    shownKey.current = panelKey;
    el.scrollTop = panelScroll.current.get(panelKey) ?? 0;
  }, [panelKey]);
  // WebKitGTK keeps the panel's scroll offset when its content shrinks (a
  // fold or Advanced closed) without clamping it: the top of the panel then
  // sits out of reach, with no scrollbar to bring it back. Clamp whenever a
  // panel changes size. The left column has the same flaw (History folded or
  // started over left it blank below its cards, #41)
  useEffect(() => {
    const stops = [panelsRef.current, leftScroll.current].map((el) => {
      if (!el) return () => {};
      const clamp = () => {
        const max = Math.max(0, el.scrollHeight - el.clientHeight);
        if (el.scrollTop > max) el.scrollTop = max;
      };
      const ro = new ResizeObserver(clamp);
      const watch = () => {
        ro.disconnect();
        ro.observe(el);
        for (const c of el.children) ro.observe(c);
      };
      watch();
      const mo = new MutationObserver(watch);
      mo.observe(el, { childList: true });
      return () => { ro.disconnect(); mo.disconnect(); };
    });
    return () => stops.forEach((stop) => stop());
  }, []);
  // the key handler is installed once; it reaches the latest of this
  const pickToolRef = useRef<(t: MaskTool) => void>(() => {});
  const masksModeRef = useRef(false);
  masksModeRef.current = masksMode && !cropping;
  const zonesModeRef = useRef(false);
  zonesModeRef.current = rightMode === "zones" && !cropping;
  // the Heal panel's keys: Escape deselects, Delete removes the spot, [ and ]
  // size the brush, A toggles Visualize Spots, H toggles pins, and O toggles outlines;
  // true when the key was used
  const healModeRef = useRef(false);
  healModeRef.current = healMode && !cropping && !grid;
  const healKeyRef = useRef<(e: KeyboardEvent) => boolean>(() => false);
  healKeyRef.current = (e) => {
    if (e.code === "KeyO") {
      if (e.shiftKey) {
        if (!rightOpen || !spotRangeAvailable) return false;
        if (!e.repeat) toggleSpotRange();
      } else if (!e.repeat && current && showSpots !== "never") {
        setShowSpotOverlay(!showSpotOverlay);
      }
      return true;
    }
    if (e.key === "Escape" && spotPick) { setSpotPick(null); return true; }
    if (e.key === "Escape" && removeTool) { setRemoveTool(null); return true; }
    if (e.key === "Escape" && spotSel !== null) { setSpotSel(null); return true; }
    if ((e.key === "Delete" || e.key === "Backspace") && spotSel !== null) { deleteSpot(); return true; }
    if (e.key === "a" || e.key === "A") { setVisualize((v) => (v === null ? 50 : null)); return true; }
    if ((e.key === "h" || e.key === "H") && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      setShowSpots(showSpots === "never" ? shownSpotsRef.current : "never");
      return true;
    }
    if (e.key === "[" || e.key === "]") {
      const f = e.key === "]" ? 1.15 : 1 / 1.15;
      setSpotTool((t) => ({ ...t, size: Math.min(0.2, Math.max(0.002, t.size * f)) }));
      return true;
    }
    return false;
  };
  // Lightroom's wheel over the image while a brush is in hand: its size,
  // or with ⇧ its feather; true when it took the wheel. a pinch (a wheel
  // event with ctrl) still zooms
  const brushWheelRef = useRef<(e: WheelEvent) => boolean>(() => false);
  brushWheelRef.current = (e) => {
    const brushing = masksModeRef.current && maskTool === "brush";
    if (e.ctrlKey || previewRef.current || (!brushing && !healModeRef.current)) return false;
    // macOS turns a ⇧ wheel sideways; about 40 per mouse notch, a notch
    // being one press of [ or ]; up grows the brush or its feather
    const d = Math.max(-50, Math.min(50, e.deltaY || e.deltaX));
    if (e.shiftKey) {
      const by = (-d / 40) * 0.05;
      if (brushing) setBrush((b) => ({ ...b, hardness: Math.min(1, Math.max(0, b.hardness - by)) }));
      else setSpotTool((t) => ({ ...t, feather: Math.min(1, Math.max(0, t.feather + by)) }));
    } else {
      const f = Math.pow(1.15, -d / 40);
      if (brushing) setBrush((b) => ({ ...b, size: Math.min(0.4, Math.max(0.005, b.size * f)) }));
      else setSpotTool((t) => ({ ...t, size: Math.min(0.2, Math.max(0.002, t.size * f)) }));
    }
    return true;
  };
  const showHealRef = useRef(() => {});
  showHealRef.current = () => { if (rightMode !== "heal" || !rightOpen) showRight("heal"); };
  pickToolRef.current = pickMaskTool;
  const selMask = masks.find((m) => m.name === maskSel) ?? null;
  // a mask whose name the pointer rests on in the Masks panel: its overlay
  // shows over the image, whether or not overlays are on
  const [peekName, setPeekName] = useState<string | null>(null);
  const [maskPreviewMuted, setMaskPreviewMuted] = useState(false);
  const peekMask = masksMode && rightOpen && !maskPreviewMuted ? masks.find((m) => m.name === peekName) ?? null : null;
  // a tool in hand to add to the selected mask or take from it: its overlay
  // shows whatever the toggle says, so the shape is drawn against what is
  // there, until O or an adjustment sets it aside (overlayStep)
  const addingTo = masksMode && !!maskTool && toolTarget !== "new" && !!selMask;
  const addingRef = useRef(false);
  addingRef.current = addingTo;
  const maskSelRef = useRef<string | null>(null);
  maskSelRef.current = masksMode ? maskSel : null;
  const maskShown = overlayShown(maskOverlay, addingTo, maskSelRef.current);
  const [maskRangeHover, setMaskRangeHover] = useState(false);
  const hoverMaskRange = useCallback((on: boolean) => {
    setMaskRangeHover(on);
    if (on) setMaskPreviewMuted(false);
  }, []);
  useEffect(() => {
    setPeekName(null);
    setMaskRangeHover(false);
    setMaskPreviewMuted(false);
  }, [current, maskSel, masksMode, rightOpen]);
  const maskEditingShown = !maskPreviewMuted && (refining || (rightOpen && maskRangeHover && !!selMask && !selMask.hidden));
  const maskToggleRef = useRef(() => {});
  const toggleMaskOverlay = () => {
    const shown = maskShown || (!!peekMask && !peekMask.hidden) || maskEditingShown;
    setMaskPreviewMuted(shown);
    if (shown) {
      window.clearTimeout(refineTimer.current);
      setRefining(false);
    }
    setMaskOverlay((state) => overlayStep(state, addingTo, "key", maskSel, shown));
  };
  maskToggleRef.current = toggleMaskOverlay;
  useEffect(() => {
    if (!peekName && !maskRangeHover && !refining) setMaskPreviewMuted(false);
  }, [peekName, maskRangeHover, refining, maskPreviewMuted]);
  const overlayEvent = (ev: "adjust" | "stroke") =>
    setMaskOverlay((t) => overlayStep(t, addingRef.current, ev, maskSelRef.current));
  // a mask an AI selection just made: its overlay shows (overlayShown)
  const aiShown = (name: string | null) => setMaskOverlay((t) => ({ ...t, fresh: name }));
  useEffect(() => setMaskOverlay((t) => (t.fresh && t.fresh !== maskSel ? { ...t, fresh: null } : t)), [maskSel]);
  // what O or an adjustment set aside lasts as long as the tool in hand
  useEffect(() => setMaskOverlay((t) => (t.hold ? { ...t, hold: null } : t)), [addingTo]);
  // the last full (not a drag's) sharp render's view, which a refined mask's
  // overlay is made for: its refinements depend on the scale
  const [shownView, setShownView] = useState<{ x: number; y: number; scale: number; width: number; height: number;
                                               fit: boolean } | null>(null);
  // the mask the range map was made for
  const [rangeFor, setRangeFor] = useState<string | null>(null);
  useEffect(() => {
    const s = session.current, f = full.current;
    const target = peekMask ?? selMask;
    const ranges = target?.shapes.filter(isRange) ?? [];
    if (!s || !f || !masksMode || (!maskShown && !peekMask && !maskEditingShown) || !ranges.length) { setRangeMap(null); return; }
    let stale = false;
    const timer = window.setTimeout(async () => {
      let stopped = false;
      while (!s.idle && !stale) {
        stopped = s.stopBase() || stopped;
        await new Promise((r) => setTimeout(r, 60));
      }
      if (stale) {
        if (stopped) resumeBase();
        return;
      }
      const width = 320, height = Math.max(1, Math.round((width * f.h) / f.w));
      try {
        const buf = await track(commands.rangeMap(ranges as unknown as Value[], width, height, null, null, null, null));
        if (!stale) {
          setRangeMap({ width, height, data: new Uint8Array(buf, 8) });
          setRangeFor(target!.name);
        }
      } catch (e) {
        setStatus(t("app.status.rangeMapError", { error: e }));
      } finally {
        if (stopped) resumeBase();
      }
    }, 150);
    return () => { stale = true; window.clearTimeout(timer); };
  }, [selMask, peekMask, values, look, masksMode, maskShown, maskEditingShown]);
  // darktable's own mask, for the overlay of a refined mask: refinements
  // follow the photo's edges and detail, which the shapes cannot show.
  // fetched again as soon as the last one is in while sliders move, and the
  // last one stays up until the next arrives
  // zoomed in, a range mask's map too: the engine's ranges map is of the
  // whole image, too coarse for the part shown
  const wantsFinal = (m: Mask) => isRefined(m) || readsBackdrop(m) || hasPixels(m)
    || (!!shownView && !shownView.fit && m.shapes.some(isRange));
  const [finalMap, setFinalMap] = useState<{ name: string; shapes: Shape[]; invert: boolean;
                                             map: RangeMap; session: Session } | null>(null);
  // the mask whose map the engine could not make, which its shapes show instead
  const [finalMissing, setFinalMissing] = useState<string | null>(null);
  const finalWant = useRef(0);
  const finalBusy = useRef(false);
  const finalTarget = useRef<{ name: string; shapes: Shape[]; invert: boolean } | null>(null);
  const finalView = useRef(shownView);
  useEffect(() => {
    const s = session.current, f = full.current;
    const target = peekMask ?? selMask;
    if (!s || !f || !shownView || !masksMode || !target || !wantsFinal(target) || target.hidden
        || (!maskShown && !peekMask && !maskEditingShown)) return;
    finalTarget.current = { name: target.name, shapes: target.shapes, invert: target.invert };
    finalView.current = shownView;
    finalWant.current++;
    if (finalBusy.current) return;
    finalBusy.current = true;
    void (async () => {
      let done = 0;
      try {
        while (done < finalWant.current) {
          done = finalWant.current;
          // the mask's latest settings reach the engine first
          while (s.masksPending) await new Promise((r) => setTimeout(r, 30));
          const { name, shapes, invert } = finalTarget.current!;
          const v = finalView.current!;
          const stopped = s.stopBase();
          // the window the sharp render shows, at its scale, so the
          // refinements come out as they did in it
          try {
            const buf = await track(commands.maskMap(name, null, v.width, v.height,
                                                     { x: v.x, y: v.y, scale: v.scale }, invert));
            const head = new DataView(buf, 0, 8);
            const width = head.getUint32(0, true), height = head.getUint32(4, true);
            const fw = v.scale * f.w, fh = v.scale * f.h;
            const at: Region = [v.x / fw, v.y / fh, (v.x + width) / fw, (v.y + height) / fh];
            setFinalMap({ name, shapes, invert, map: { width, height, data: new Uint8Array(buf, 8), at }, session: s });
            setFinalMissing(null);
            // keep showing it a moment once it is in
            if (refiningRef.current) refined();
          } catch {
            // a mask with no adjustment yet drives nothing: the shapes' overlay serves
            setFinalMap(null);
            setFinalMissing(name);
          } finally {
            if (stopped) resumeBase();
          }
        }
      } finally {
        finalBusy.current = false;
      }
    })();
  }, [selMask, peekMask, values, look, masksMode, maskShown, maskEditingShown, shownView]);
  // the range masks' maps for their thumbnails in the panel, small, made
  // again when their ranges change
  const [thumbMaps, setThumbMaps] = useState<Record<string, RangeMap>>({});
  const thumbKeys = useRef<Record<string, string>>({});
  useEffect(() => {
    const s = session.current, f = full.current;
    if (!s || !f || !masksMode) return;
    const due = masks.filter((m) => m.shapes.some(isRange)
                                    && thumbKeys.current[m.name] !== JSON.stringify(m.shapes.filter(isRange)));
    if (!due.length) return;
    let stale = false;
    const t = window.setTimeout(async () => {
      for (const m of due) {
        while (!s.idle && !stale) await new Promise((r) => setTimeout(r, 60));
        if (stale) return;
        const ranges = m.shapes.filter(isRange), width = 64, height = Math.max(1, Math.round((width * f.h) / f.w));
        try {
          const buf = await track(commands.rangeMap(ranges as unknown as Value[], width, height, null, null, null, null));
          if (stale) return;
          thumbKeys.current[m.name] = JSON.stringify(ranges);
          setThumbMaps((o) => ({ ...o, [m.name]: { width, height, data: new Uint8Array(buf, 8) } }));
        } catch {
          return;
        }
      }
    }, 400);
    return () => { stale = true; window.clearTimeout(t); };
  }, [masks, masksMode]);
  // the editor needs placing as soon as it appears
  // tiles show the image as edited, so an edit makes them stale; they are
  // redone once editing pauses, and only while the panel is on show
  const tilesShown = layout.right && (rightMode === "presets" || rightMode === "film") && !cropping;
  useEffect(() => {
    previews.current!.invalidate();
    if (!tilesShown) return;
    const t = window.setTimeout(requestTiles, 700);
    return () => window.clearTimeout(t);
  }, [values, look, masks, tilesShown]);
  // leaving the presets panel (mode change, crop, hidden) drops its hover
  useEffect(() => { if (!tilesShown && hoverFrom.current === "tiles") hoverTile(null); }, [tilesShown]);
  // another photo: a pending or shown preview was of the last one
  useEffect(() => { if (hoverFrom.current === "tiles") hoverTile(null); }, [current]);
  const [cropRect, setCropRect] = useState<CropRect>(FULL);
  const [cropAspect, setCropAspect] = useState("original");
  const [cropPortrait, setCropPortrait] = useState(false);
  const [cropGrid, setCropGridState] = useState<CropGrid>(loadCropGrid);
  const [cropFlips, setCropFlips] = useState(loadCropFlips);
  const chooseCropGrid = (g: CropGrid) => { setCropGridState(g); storeCropGrid(g); };
  // O and ⇧O in the crop tool; the key handler is installed once
  const cropGuideKeyRef = useRef<(turn: boolean) => void>(() => {});
  cropGuideKeyRef.current = (turn) => {
    if (turn) setCropFlips((f) => flipCropGuide(f, cropGrid));
    else chooseCropGrid(nextCropGrid(cropGrid));
  };
  // the customs typed in before, and the photo's own when it is not one of
  // them; the custom entry row, while open
  const [cropCustoms, setCropCustoms] = useState<Aspect[]>(loadCustomAspects);
  const [cropOwn, setCropOwn] = useState<Aspect | null>(null);
  const [cropEntry, setCropEntry] = useState<[string, string] | null>(null);
  const cropChoices = cropOwn ? [...cropCustoms, cropOwn] : cropCustoms;
  const cropOverlayBox = useRef<HTMLDivElement>(null);
  const [cropReady, setCropReady] = useState(false);
  const croppingRef = useRef(false);
  const cropRequestRef = useRef(0);
  // Lightroom's Full Screen Preview (F): the photo alone on black, with the
  // window taken full screen unless it already was (preview_fullscreen in
  // main.rs, which also keeps the keyboard with the page)
  const [preview, setPreviewState] = useState(false);
  // the window in macOS full screen (or another platform's): the title bar goes
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const w = getCurrentWindow();
    const check = () => void w.isFullscreen().then(setFullscreen).catch(() => {});
    check();
    const off = w.onResized(check);
    return () => { void off.then((f) => f()); };
  }, []);
  const previewRef = useRef(false);
  const madeFullscreen = useRef(false);
  const setPreview = (on: boolean) => {
    if (on === previewRef.current) return;
    previewRef.current = on;
    if (on) {
      cropRequestRef.current++;
      if (croppingRef.current) leaveCrop(true);
      setMaskTool(null);
      setPicking(false);
    }
    setPreviewState(on);
    const w = getCurrentWindow();
    if (on) {
      void w.isFullscreen().then((full) => {
        if (full || !previewRef.current) return;
        madeFullscreen.current = true;
        void commands.previewFullscreen(true);
      });
    } else if (madeFullscreen.current) {
      madeFullscreen.current = false;
      void commands.previewFullscreen(false);
    }
  };
  const cropRef = useRef({ rect: FULL, aspect: "original", portrait: false, choices: [] as Aspect[] });
  cropRef.current = { rect: cropRect, aspect: cropAspect, portrait: cropPortrait, choices: cropChoices };
  const [zoom, setZoomState] = useState<Zoom>("fit");
  const [placement, setPlacement] = useState<Placement | null>(null);
  const [histograms] = useState(() => new Snapshot<Histogram | null>(null));
  const pixelWorker = useRef<PixelWorker | null>(null);
  const pixelsWorker = () => pixelWorker.current ??= new PixelWorker();
  const [frameGenerations] = useState(() => ({ sharp: new FrameGeneration(), base: new FrameGeneration(), histogram: new FrameGeneration() }));
  const [canvasFrames] = useState(() => new CanvasFrames());
  // the whole image as the viewer shows it, drawn small in the navigator:
  // every picture of it, not only finished frames (a drag's, a pad's or a
  // preset's preview, the opening picture), so the two never disagree
  const drawNavigator = (source: HTMLCanvasElement | ImageBitmap) => {
    const t = navThumb.current;
    if (!t || !source.width || !source.height) return;
    resizeCanvas(t, 400, Math.round(400 * source.height / source.width));
    const ctx = t.getContext("2d")!;
    ctx.clearRect(0, 0, t.width, t.height);
    ctx.drawImage(source, 0, 0, t.width, t.height);
  };
  // `valid`: the canvas still holds what was to be drawn
  const [navigatorUpdates] = useState(() => new PixelCadence<{ source: HTMLCanvasElement; owner: Session | null; valid: () => boolean }>(
    ({ source, owner, valid }) => { if (session.current === owner && valid()) drawNavigator(source); }));
  const resetCanvases = () => {
    navigatorUpdates.cancel(); canvasFrames.clear();
    frameGenerations.sharp.next(); frameGenerations.base.next(); frameGenerations.histogram.next();
  };
  const histogramWorker = useRef<PixelWorker | null>(null);
  const [histogramUpdates] = useState(() => new PixelCadence<{ frame: Frame; owner: Session | null; generation: number }>(({ frame: f, owner, generation }) => {
    if (session.current !== owner || !frameGenerations.histogram.matches(generation)) return;
    (histogramWorker.current ??= new PixelWorker()).submit("histogram",
      { kind: "histogram", pixels: f.pixels, width: f.width, height: f.height }, result => {
        if (session.current === owner && frameGenerations.histogram.matches(generation)) histograms.set(result as Histogram);
      });
  }));
  const cancelHistogram = () => {
    frameGenerations.histogram.next();
    histogramUpdates.cancel();
    histogramWorker.current?.cancelAll();
  };
  useEffect(() => () => {
    pixelWorker.current?.dispose(); pixelWorker.current = null;
    frameGenerations.histogram.next();
    histogramUpdates.cancel();
    histogramWorker.current?.dispose(); histogramWorker.current = null;
    resetCanvases();
  }, []);
  useEffect(() => {
    pixelWorker.current?.cancelAll();
    cancelHistogram();
    histograms.set(null);
  }, [current]);
  const updateHistogram = (f: Frame) => {
    if (rawOverexposedRef.current.enabled && session.current?.raw) return;
    const generation = frameGenerations.histogram.next();
    histogramUpdates.submit({ frame: f, owner: session.current, generation }, dragging.current);
  };
  const placementRef = useRef<Placement | null>(null);
  const session = useRef<Session | null>(null);
  // the photo is still the one open, and takes edits: asked after every wait
  // that leads to one. session.current alone stays the old photo's until the
  // next one is open
  const isLive = (s: Session | null | undefined): s is Session => !!s && session.current === s && !s.closing;
  // edits the user asked for whose values are still being worked out (a turn
  // behind a render, a cropped negative's levels): they belong to the photo
  // being left, which waits for them and takes them through finishEdit()
  const pendingEdits = useRef(new Set<Promise<void>>());
  const pendingEdit = (run: Promise<void>) => {
    pendingEdits.current.add(run);
    return run.finally(() => pendingEdits.current.delete(run));
  };
  // a preset saved on the AgX card joins Basic › Profile after the open
  // photo's values were read: match the photo's profile again
  const agxRevisionSeen = useRef(agxRevision);
  useEffect(() => {
    if (agxRevisionSeen.current === agxRevision) return;
    agxRevisionSeen.current = agxRevision;
    const s = session.current;
    if (!s) return;
    void s.rereadAgxProfile().then((read) => {
      if (read && session.current === s) setValues({ ...s.values });
    }, (e) => console.error("AgX profile:", e));
  }, [agxRevision]);
  // AI Denoise's switch on: the photo's plane is prepared in the background,
  // the open photo first, and the photo drawn again once it is ready
  const aidnOpen = session.current?.imgid;
  const aidnImgid = values.aidn_on === 1 && aidnOpen !== undefined ? aidnOpen : null;
  const aidnPath = aidnImgid !== null ? current?.path : undefined;
  const aidnRaw = aidnImgid !== null ? session.current?.raw : undefined;
  // asked again whenever the state is unknown: Clear in Preferences forgets it
  const aidnUnknown = aidenoiseQueue.usePlaneUnknown(aidnImgid);
  const aidnWas = useRef<number | null>(null);
  useEffect(() => {
    if (aidnImgid !== null) void aidenoiseQueue.want("open", aidnImgid, aidnPath, aidnRaw);
    // turned off on the photo still open, which stops it; else that photo was left
    else aidenoiseQueue.unwant("open", aidnWas.current !== null && aidnWas.current === aidnOpen ? aidnOpen : undefined);
    aidnWas.current = aidnImgid;
  }, [aidnImgid, aidnOpen, aidnPath, aidnRaw, aidnUnknown]);
  // a DNG's denoise, and the preview in its dialog, have the model first
  const dngDenoise = !!denoising || !!batchDenoise || denoiseRunning;
  useEffect(() => { aidenoiseQueue.hold(dngDenoise); }, [dngDenoise]);
  useEffect(() => {
    aidenoiseQueue.setOnReady((imgid) => { if (session.current?.imgid === imgid) session.current.redraw(); });
  }, []);
  // the grid keeps the edited photo open, so no close queues its culling
  // preview: queue it here once its edits are saved (editedPreviews.ts)
  useEffect(() => {
    const s = session.current;
    if (!grid || !s) return;
    let left = false;
    void s.saveForPreview().then(() => {
      if (left || session.current !== s) return;
      const entry = imagesRef.current.find((i) => i.imgid === s.imgid);
      if (entry) editedPreviews.schedule(entry);
    }).catch(() => {});
    return () => { left = true; };
  }, [grid]);
  // a while in the grid, and the engine lets most of the open photo's render
  // caches go. it stays open, with its edits and Undo; a quick look at the grid
  // costs nothing
  useEffect(() => {
    if (!grid) return;
    let timer = 0, rested: Session | null = null;
    const rest = () => {
      const s = session.current;
      if (!s) return;
      if (s.idle) { rested = s; s.rested(); void commands.restPhoto().catch(() => {}); }
      else timer = window.setTimeout(rest, 1000);
    };
    timer = window.setTimeout(rest, 5000);
    return () => {
      window.clearTimeout(timer);
      // back to the photo: the next drag's first frame is made ready
      if (rested && rested === session.current) rested.warmDrafts();
    };
  }, [grid, current?.imgid]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewer = useRef<HTMLDivElement>(null);
  // the edit's pane: the whole viewer, or its half beside the before
  const pane = useRef<HTMLDivElement>(null);
  const navThumb = useRef<HTMLCanvasElement>(null);
  // the viewer shows two layers placed by one view: `viewZ` device pixels
  // per image pixel, and `center`, the image point (0..1) at the viewer's
  // middle. under everything a whole-image "base" render; over it the last
  // sharp render of the visible part. zooming and panning only move the
  // layers; a sharp render is asked for once the view settles, and fades in.
  // `zoomRef` is the zoom renders are made for
  const zoomRef = useRef<Zoom>("fit");
  // the level last picked in the navigator, which Z toggles with fit
  const navZoom = useRef<Zoom>(1);
  // the toolbar's zoom bar, told of every step of a zoom without a render
  const zoomShow = useRef<((z: number, fit: boolean) => void) | null>(null);
  const center = useRef({ x: 0.5, y: 0.5 });
  const viewZ = useRef(0); // 0 until the first frame
  const full = useRef<{ w: number; h: number } | null>(null);
  // existing spots that would hide the fill; the panel offers to delete them
  const coveringSpots = useMemo(() => {
    const image = full.current;
    return image ? spotsOverRemoval(spots, removeShapes, image.w, image.h) : [];
  }, [spots, removeShapes]);
  const shownW = full.current?.w, shownH = full.current?.h;
  // found again when a crop or a turn changes the shown image under them
  useEffect(() => {
    setFaceBoxes(null);
    setFaceFail(null);
    setFacePicked([]);
    if (!faceOpen || !faceModelInstalled) return;
    let left = false;
    track(commands.aiFaces()).then((boxes) => {
      // left to right, as their numbers read
      if (!left) setFaceBoxes(boxes.sort((p, q) => p[0] - q[0]));
    }, (e) => { if (!left) setFaceFail(faceError(e) ?? t("app.status.aiMaskError", { error: e })); });
    return () => { left = true; };
  }, [faceOpen, faceModelInstalled, shownW, shownH]);
  // `b`: the drag is on the Compare candidate, with its centre and the pane's own pixels; `solo`: it moves that pane alone
  const drag = useRef<{ x: number; y: number; cx: number; cy: number; moved: boolean; space?: boolean; b?: boolean; bx?: number; by?: number; solo?: boolean } | null>(null);
  // Compare: B follows A's view. `alignOffset` is B's centre less A's, `candGeom` B as placed, `candPlace` places it
  const alignOffset = useRef<Pt>(NO_OFFSET);
  const candGeom = useRef<CandGeom | null>(null);
  const candPlace = useRef<(() => void) | null>(null);
  // Lightroom's Straighten tool: a line drawn along what should be level
  // (or plumb), with ⇧ held or the crop tool's ruler armed; on release the
  // image turns by the line's angle off the nearest axis
  type Line = { x0: number; y0: number; x1: number; y1: number };
  const [line, setLine] = useState<Line | null>(null);
  const lineRef = useRef<Line | null>(null);
  const [straightening, setStraightening] = useState(false);
  // ⇧ held over the photo shows the straighten cursor before the drag
  const [shiftHeld, setShiftHeld] = useState(false);
  useEffect(() => {
    const on = (e: KeyboardEvent) => setShiftHeld(e.shiftKey);
    const off = () => setShiftHeld(false);
    window.addEventListener("keydown", on);
    window.addEventListener("keyup", on);
    window.addEventListener("blur", off);
    return () => {
      window.removeEventListener("keydown", on);
      window.removeEventListener("keyup", on);
      window.removeEventListener("blur", off);
    };
  }, []);
  const straighteningRef = useRef(false);
  straighteningRef.current = straightening;
  // a drag outside the crop frame turns the photo about the frame's middle
  // (cropRotate.ts). `turning` is null until the press has moved; the drag is
  // the viewer's, as the crop overlay hides while the angle changes
  const rotateRef = useRef<{ session: Session; pointer: number; press: Point; center: Point;
    start: number; gesture: number; turning: Turning | null; fast: boolean } | null>(null);
  // live compositor rotation preview during a Rotate drag (outside the frame
  // or on the Rotate slider); held with `settling: true` after release until
  // the engine's rendered frame lands so the photo never flashes back
  const rotatePreview = useRef<{ session: Session; start: number; value: number; baseR: number;
    mirrored: boolean; constrain: boolean; w: number; h: number; gesture: number;
    settling: boolean; fromSlider: boolean } | null>(null);
  const layerClip = useRef<HTMLDivElement>(null);
  const rotateBadgeRef = useRef<SVGTextElement>(null);
  const commitSliderRotateRef = useRef<() => void>(() => {});
  // the angle shown beside the pointer while it turns
  const [rotateShown, setRotateShown] = useState<(Point & { value: number }) | null>(null);
  const endRotateRef = useRef<(restore: boolean) => void>(() => {});
  // Space held over a photo pans it in any mode, overlays included
  const [spaceHeld, setSpaceHeld] = useState(false);
  const spaceHeldRef = useRef(false);
  const [spaceDragging, setSpaceDragging] = useState(false);
  useEffect(() => {
    const set = (v: boolean) => { spaceHeldRef.current = v; setSpaceHeld(v); };
    const on = (e: KeyboardEvent) => {
      if (e.code !== "Space" && e.key !== " ") return;
      if (e.ctrlKey || e.metaKey || e.altKey || !current) return;
      // text being typed keeps Space. a control that owns Space (button,
      // switch, menu) keeps it too, unless the pointer is on the photo: a
      // tool button clicked a moment ago keeps focus, and must not be
      // pressed again by a Space meant to pan
      const t = e.target as HTMLElement | null;
      const typing = t?.isContentEditable || t?.tagName === "TEXTAREA"
        || (t?.tagName === "INPUT" && !["range", "checkbox", "radio", "button"].includes((t as HTMLInputElement).type));
      if (typing) return;
      const overPhoto = !!viewer.current?.matches(":hover");
      if (!overPhoto && (fieldKeeps(t, " ") || t?.closest("button, a, select, [role=button], [role=option], [role=menuitem], [role=switch], [role=checkbox], [role=slider], [role=listbox], [role=combobox]"))) return;
      e.preventDefault();
      if (overPhoto && t !== document.body) t?.blur?.();
      if (!e.repeat) set(true);
    };
    const off = (e: KeyboardEvent) => { if (e.code === "Space" || e.key === " ") set(false); };
    const blur = () => set(false);
    window.addEventListener("keydown", on);
    window.addEventListener("keyup", off);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", on);
      window.removeEventListener("keyup", off);
      window.removeEventListener("blur", blur);
      set(false);
    };
  }, [current]);
  const baseCanvas = useRef<HTMLCanvasElement>(null);
  // the whole image at the zoom's scale (Session.onCopy), between the base
  // and the sharp frame: what a pan or a zoom brings into view is sharp
  const copyCanvas = useRef<HTMLCanvasElement>(null);
  const copyMeta = useRef<Placed | null>(null);
  const [copyOn, setCopyOn] = useState(false);
  // a copy dropped while its bitmap was being made is not drawn
  const copyGen = useRef(0);
  // Lightroom's clipping overlay, one layer over each image layer: shown
  // while its triangle is on (or J), or while the pointer rests on it
  const clipBase = useRef<HTMLCanvasElement>(null);
  const clipSharp = useRef<HTMLCanvasElement>(null);
  const [clipOn, setClipOn] = useState<ClipShow>({ low: false, high: false });
  const [scope, setScopeState] = useState<ScopeSettings>(loadScope);
  const setScope = useCallback((change: Partial<ScopeSettings> | ((s: ScopeSettings) => Partial<ScopeSettings>)) => setScopeState((s) => {
    const next = { ...s, ...(typeof change === "function" ? change(s) : change) };
    try { settings.set("immage.scope", JSON.stringify(next)); } catch { /* not kept */ }
    return next;
  }), []);
  const [clipPeek, setClipPeek] = useState<"low" | "high" | null>(null);
  const clipShown: ClipShow = { low: clipOn.low || clipPeek === "low", high: clipOn.high || clipPeek === "high" };
  const clipRef = useRef({ ...clipShown, mode: scope.clipMode });
  clipRef.current = { ...clipShown, mode: scope.clipMode };
  const invalidateClip = (layer: "base" | "sharp") => {
    frameGenerations[layer].next();
    pixelWorker.current?.cancel(layer === "base" ? "clipBase" : "clipSharp");
    const dst = layer === "base" ? clipBase.current : clipSharp.current;
    if (dst) dst.getContext("2d")!.clearRect(0, 0, dst.width, dst.height);
  };
  const paintClip = (layer: "base" | "sharp" | "both", frame?: Frame) => {
    const pairs: [HTMLCanvasElement | null, HTMLCanvasElement | null][] = [];
    if (layer !== "sharp") pairs.push([baseCanvas.current, clipBase.current]);
    if (layer !== "base") pairs.push([canvas.current, clipSharp.current]);
    const owner = session.current;
    const { mode: clipMode, ...show } = clipRef.current;
    const requests: { key: string; src: HTMLCanvasElement; dst: HTMLCanvasElement;
      generation: FrameGeneration; token: number; width: number; height: number; pixels: Uint8ClampedArray<ArrayBuffer> }[] = [];
    for (const [src, dst] of pairs) if (src && dst) {
      const base = dst === clipBase.current;
      const generation = base ? frameGenerations.base : frameGenerations.sharp;
      const { width, height } = src;
      if (dst.width !== width || dst.height !== height) { dst.width = width; dst.height = height; }
      dst.getContext("2d")!.clearRect(0, 0, width, height);
      if (!width || !height || (!show.low && !show.high)) continue;
      const pixels = frame?.pixels ?? canvasFrames.retained(src)?.pixels
        ?? perf.time("pixels.canvasReadback", () => src.getContext("2d")!.getImageData(0, 0, width, height).data);
      requests.push({ key: base ? "clipBase" : "clipSharp", src, dst, generation, token: generation.capture(), width, height, pixels });
    }
    const publish = (key: string, targets: typeof requests) => {
      const { pixels, width, height } = targets[0];
      pixelsWorker().submit(key, { kind: "clipping", pixels, width, height, show, clipMode }, result => {
        const now = clipRef.current;
        if (session.current !== owner || show.low !== now.low || show.high !== now.high || clipMode !== now.mode) return;
        const mask = new ImageData(result as Uint8ClampedArray<ArrayBuffer>, width, height);
        for (const { generation, token, src, dst } of targets) {
          if (!generation.matches(token) || src.width !== width || src.height !== height
              || (frame && !canvasFrames.matches(src, frame))) continue;
          perf.time("pixels.clippingUpload", () => dst.getContext("2d")!.putImageData(mask, 0, 0));
        }
      });
    };
    const [a, b] = requests;
    if (a && b && a.pixels === b.pixels && a.width === b.width && a.height === b.height) {
      pixelsWorker().cancel("clipBase"); pixelsWorker().cancel("clipSharp");
      publish("clipBoth", requests);
    } else for (const request of requests) publish(request.key, [request]);
  };
  useEffect(() => {
    paintClip("both");
  }, [clipShown.low, clipShown.high, scope.clipMode]);
  const baseMeta = useRef<Placed | null>(null);
  // a control in the panels, the histogram or the mask editor held down (or
  // a wheel turning one): frames are drafts until it lets go, and then one
  // full frame follows if a draft was shown
  const dragging = useRef(false);
  const draftShown = useRef(false);
  const [loupeShown, setLoupeShown] = useState(false);
  const [openGenerated, setOpenGenerated] = useState(loadOpenGenerated);
  const [loupeEnabled, setLoupeEnabled] = useState(loadLoupe);
  const [loupePicking, setLoupePicking] = useState(false);
  const loupeEnabledRef = useRef(true);
  loupeEnabledRef.current = loupeEnabled;
  const [loupePosition, setLoupePosition] = useState({ x: 0.5, y: 0.5 });
  const loupePositionRef = useRef(loupePosition);
  loupePositionRef.current = loupePosition;
  const loupeCanvas = useRef<HTMLCanvasElement>(null);
  const loupeDisplays = useRef(new Map<string, HTMLCanvasElement>());

  useEffect(() => {
    if (grid) {
      setLoupePicking(false);
      return;
    }
    if (loupeEnabled) session.current?.requestLoupe();
  }, [grid, loupeEnabled, loupePosition]);
  useEffect(() => {
    if (!loupePicking) return;
    const cancel = (e: KeyboardEvent) => {
      if (document.querySelector(".location-map-region.expanded")) return;
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); setLoupePicking(false); }
    };
    window.addEventListener("keydown", cancel, true);
    return () => window.removeEventListener("keydown", cancel, true);
  }, [loupePicking]);

  // ends a slider burst; adjust mode ends its own the same way
  const endDragRef = useRef<() => void>(() => {});
  useEffect(() => {
    const DRAG_AREAS = ".panels, .histogram, .mask-box";
    let wheelTimer = 0;
    const end = () => {
      if (!dragging.current) return;
      if (rotatePreview.current?.fromSlider && !rotatePreview.current.settling) {
        commitSliderRotateRef.current();
        return;
      }
      valueUpdates.current?.flush();
      dragging.current = false;
      panelDrag.current = false;
      catchUp.current();
      histogramUpdates.flush();
      if (draftShown.current || session.current?.pending) session.current?.requestRender();
      else session.current?.flushEdits();
    };
    endDragRef.current = end;
    const down = (e: PointerEvent) => {
      // a <select>'s native menu takes the pointer on macOS: its pointerup
      // never reaches the page, so a drag begun there would never end
      if ((e.target as Element).closest?.("select")) return;
      // a panel's eye held is a look, not a drag: its frames are final ones
      if ((e.target as Element).closest?.("[data-panel-peek]")) return;
      const target = e.target as Element;
      const rightSlider = e.button === 2 && !!target.closest?.('.slider input[type="range"]');
      if ((e.button === 0 || rightSlider) && target.closest?.(DRAG_AREAS)) dragging.current = true;
    };
    const wheel = (e: WheelEvent) => {
      if (!(e.target as Element).closest?.(".panels, .histogram") || !loadSliderScroll()) return;
      dragging.current = true;
      window.clearTimeout(wheelTimer);
      wheelTimer = window.setTimeout(end, 250);
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", end, true);
    window.addEventListener("pointercancel", end, true);
    window.addEventListener("blur", end);
    window.addEventListener("wheel", wheel, { capture: true, passive: true });
    return () => {
      window.clearTimeout(wheelTimer);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", end, true);
      window.removeEventListener("pointercancel", end, true);
      window.removeEventListener("blur", end);
      window.removeEventListener("wheel", wheel, true);
    };
  }, []);
  const sharpMeta = useRef<Placed | null>(null);
  // edits since the base was rendered; set on open and on every change
  const baseStale = useRef(true);
  // the base is a fitted frame at the viewer's size, not yet the sharper
  // one zooming wants
  const baseLowRes = useRef(false);
  // the fitted frame the base, histogram and navigator were last made from
  const overviewHash = useRef<bigint | null>(null);
  const baseTimer = useRef(0);
  // the large whole-image render holds the engine, so it waits for a pause
  // in editing. a short one will do: an edit during it cancels it
  // (Session.pump, cancel_base), waiting at most for the module under way
  const scheduleBase = (delay: number) => {
    window.clearTimeout(baseTimer.current);
    baseTimer.current = window.setTimeout(() => {
      const s = session.current;
      if (!s) return;
      if (!s.idle) { scheduleBase(400); return; }
      if (!(baseStale.current || baseLowRes.current)) return;
      // a quick fitted frame on show: its sharp one is the base too
      // (Session's fitted job), and the base alone leaves Grain and Diffuse
      // out, so it cannot be the sharp one
      if (zoomRef.current === "fit" && quickFit()) s.requestFit(settledFit());
      else s.requestThumb();
    }, delay);
  };
  // the whole image at the zoom's scale (100% above it), once the base and
  // the edits are done with; the session keeps one. fitted, it is the 100%
  // one, ready for the first zoom in; zoomed in, the fitted frame is
  // rendered too, ready for the zoom back out
  const copyTimer = useRef(0);
  const scheduleCopy = (delay: number) => {
    window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => {
      const s = session.current, f = full.current;
      if (!s || !f || anim.current.raf) return;
      if (!s.idle) { scheduleCopy(400); return; }
      if (centeredZoom(zoomRef.current)) {
        // a quick fitted frame on show: its sharp one first
        if (zoomRef.current === "fit" && quickFit()) s.requestFit(settledFit());
        // a photo that fits at 100% already shows every pixel
        if (fitScale() < 1) s.requestCopy(1, f);
        return;
      }
      s.requestFit(settledFit());
      s.requestCopy(Math.min(1, scaleFor(zoomRef.current)), f);
    }, delay);
  };
  // the idle base, or zoomed in the copy, holds the engine for seconds: an
  // overlay the user waits on stops it (Session.stopBase), and asks for it
  // again once its own request is in
  const resumeBase = () => { scheduleBase(0); scheduleCopy(0); };
  // the open photo's filmstrip thumbnail, from the whole edited image the
  // editor holds (the base canvas) once its renders are in: the engine's
  // own thumbnail is a render from the raw (2 to 4 s of CPU on an
  // i7-9750H), done once the photo has been left alone for a while
  const STAND_IN_EDGE = 480, ENGINE_THUMB_AFTER_MS = 20_000;
  // false when there was no picture to take
  const standInThumb = async (s: Session, edited: boolean): Promise<boolean> => {
    try { await s.settled(); } catch { return false; }
    // the base canvas of this edit: a save comes 600 ms after it, and the
    // base it is drawn from later (4 s on the CPU), so until then the canvas
    // still holds the edit before, which neither the filmstrip nor the next
    // open should show
    for (let waited = 0; baseStale.current || baseLowRes.current; waited += 250) {
      if (waited >= 30_000 || session.current !== s) return false;
      await new Promise((r) => setTimeout(r, 250));
    }
    const bc = baseCanvas.current, l = loader.current;
    if (!bc?.width || !bc.height || !l || session.current !== s || s.comparing) return false;
    // the engine draws the raw overexposure marks and the soft proof into the
    // editor's frames; neither belongs in a thumbnail or an opening picture.
    // turning one on or off makes the base stale, so the base on hand has
    // neither once both are off
    if ((rawOverexposedRef.current.enabled && s.raw) || rawOverexposedInFlight.current
        || proofRef.current.mode !== "off" || proofInFlight.current) return false;
    const k = Math.min(1, STAND_IN_EDGE / Math.max(bc.width, bc.height));
    const bitmap = await createImageBitmap(bc, { resizeWidth: Math.max(1, Math.round(bc.width * k)),
      resizeHeight: Math.max(1, Math.round(bc.height * k)), resizeQuality: "medium" }).catch(() => null);
    if (!bitmap) return false;
    if (session.current !== s || s.comparing) { bitmap.close(); return false; }
    l.invalidate(s.imgid, bitmap, ENGINE_THUMB_AFTER_MS);
    if (edited) void keepOpeningPreview(s, bc);
    return true;
  };
  // the edited photo's picture for its next open (showOpening), from the
  // settled base, at most the opening picture's size
  const OPENING_EDGE = 2048;
  const keepOpeningPreview = async (s: Session, bc: HTMLCanvasElement) => {
    const at = currentRef.current;
    if (!at || at.imgid !== s.imgid) return;
    const version = imagesRef.current.find((i) => i.imgid === s.imgid)?.version ?? 0;
    const k = Math.min(1, OPENING_EDGE / Math.max(bc.width, bc.height));
    const off = new OffscreenCanvas(Math.max(1, Math.round(bc.width * k)), Math.max(1, Math.round(bc.height * k)));
    const g = off.getContext("2d");
    if (!g) return;
    g.drawImage(bc, 0, 0, off.width, off.height);
    const blob = await off.convertToBlob({ type: "image/jpeg", quality: 0.88 }).catch(() => null);
    if (!blob || session.current !== s) return;
    const b64 = await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = typeof reader.result === "string" ? reader.result : "";
        const comma = res.indexOf(",");
        resolve(comma >= 0 ? res.slice(comma + 1) : null);
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
    if (!b64 || session.current !== s) return;
    await commands.openingPreviewPut(at.path, version, b64).catch(() => {});
  };
  const MARGIN = 16; // CSS pixels around a fitted image
  // the vignette's guides, while its panel is open and it does something,
  // and Grain, which shares the panel, was not the last thing changed
  const [grainLast, setGrainLast] = useState(false);
  const [gndActive, setGndActive] = useState<import("./commands").Instance | null>(null);
  const [gndPoints, setGndPoints] = useState<GraduatedNdPoints | null>(null);
  useEffect(() => subscribeActiveGraduatednd(setGndActive), []);
  const [vigActive, setVigActive] = useState<import("./commands").Instance | null>(null);
  useEffect(() => subscribeActiveVignette(setVigActive), []);
  const [liqActive, setLiqActive] = useState<import("./commands").Instance | null>(null);
  useEffect(() => subscribeActiveLiquify(setLiqActive), []);
  useEffect(() => { resetLiquifyUi(); }, [liqActive?.op, liqActive?.priority, current]);
  const liqState = liqActive && session.current ? session.current.liquify.get(liqActive.priority) ?? null : null;
  const liqOverlayShown = !!(liqActive && liqState && full.current && session.current && !cropping && !preview && (rightMode === "adjust" || rightMode === "masks") && editMode === "advanced");
  const liqOverlayRef = useRef(false);
  liqOverlayRef.current = liqOverlayShown;
  const liquifyWheelRef = useRef<((e: WheelEvent) => boolean) | null>(null);
  const vigAdvState = vigActive && session.current ? session.current.advanced.get(`${vigActive.op}#${vigActive.priority}`) : undefined;
  const vigAdvancedGuides = !!(vigActive && vigAdvState?.enabled && full.current && session.current && !cropping && !preview && (rightMode === "adjust" || rightMode === "masks") && editMode === "advanced");
  const gndState = gndActive && session.current ? session.current.advanced.get(`${gndActive.op}#${gndActive.priority}`) : undefined;
  const gndRot = gndState?.params.rotation ?? 0;
  const gndOff = gndState?.params.offset ?? 50;
  const gndEnabled = !!gndState?.enabled;
  useEffect(() => {
    const s = session.current;
    if (!gndActive || !gndEnabled || !s || !current) { setGndPoints(null); return; }
    let live = true;
    void s.graduatedndPoints(gndActive, "from_grad", gndRot, gndOff).then((res) => {
      if (!live || !res) return;
      if (typeof res.xa === "number" && typeof res.ya === "number" && typeof res.xb === "number" && typeof res.yb === "number") {
        setGndPoints({ xa: res.xa, ya: res.ya, xb: res.xb, yb: res.yb });
      }
    });
    return () => { live = false; };
  }, [gndActive, gndEnabled, gndRot, gndOff, current]);
  const vignetteGuides = editMode === "simple" && rightMode === "adjust" && openPanels.has("effects") && !!values.vig_amount && !grainLast
    && !!current && !cropping && !preview;
  useEffect(() => { placeLayers(); }, [masksMode, healMode, current, cropping, vignetteGuides, vigActive, vigAdvancedGuides, gndActive, gndPoints, liqActive, liqOverlayShown, showFaces, facesAvailable]);
  // the guides also show while a slider of the vignette's shape moves (not
  // Amount): until the button comes up after a drag, or a moment after a
  // wheel notch or a typed value
  const [vigSliding, setVigSliding] = useState(false);
  const vigButton = useRef(false);
  const vigTimer = useRef(0);
  // the Transform panel's grid shows the same way while its sliders move
  const [tfSliding, setTfSliding] = useState(false);
  const tfTimer = useRef(0);
  useEffect(() => {
    const down = () => { vigButton.current = true; };
    const up = () => { vigButton.current = false; setVigSliding(false); setTfSliding(false); };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
    };
  }, []);
  const vigMoved = () => {
    setVigSliding(true);
    window.clearTimeout(vigTimer.current);
    if (!vigButton.current) vigTimer.current = window.setTimeout(() => setVigSliding(false), 800);
  };
  const tfMoved = () => {
    setTfSliding(true);
    window.clearTimeout(tfTimer.current);
    if (!vigButton.current) tfTimer.current = window.setTimeout(() => setTfSliding(false), 800);
  };

  const viewport = () => {
    const el = pane.current ?? viewer.current!;
    const dpr = window.devicePixelRatio || 1;
    return { w: Math.round(el.clientWidth * dpr), h: Math.round(el.clientHeight * dpr) };
  };

  const fitScale = () => {
    const f = full.current;
    if (!f) return 1;
    const { w, h } = viewport();
    const m = 2 * MARGIN * (window.devicePixelRatio || 1);
    return Math.min(1, (w - m) / f.w, (h - m) / f.h);
  };

  // a view smaller than fit: half of fit, or any scale below fit. it is centered
  // and cannot be panned
  const belowFit = (z: Zoom) => z === "half" || (typeof z === "number" && z < fitScale() * 0.999);
  const centeredZoom = (z: Zoom) => z === "fit" || belowFit(z);

  const scaleFor = (z: Zoom): number => {
    const f = full.current;
    if (z === "fit" || !f) return fitScale();
    if (z === "half") return fitScale() * 0.5;
    const { w, h } = viewport();
    return z === "fill" ? Math.max(w / f.w, h / f.h) : z;
  };

  // the fitted view's box, the engine fitting the whole image into it
  const fitView = (): View => {
    const { w, h } = viewport();
    const m = 2 * MARGIN * (window.devicePixelRatio || 1);
    return renderDimensions(w - m, h - m, MAX_PREVIEW);
  };
  const settledFit = (): View => settledFitView(fitView(), loadPreview(), settledScale());
  // editing on the CPU, a fitted photo settles in two steps when its sharp
  // frame would be slow: first at the window's size in points (a quarter of
  // a Retina screen's pixels, and on other screens the window's own pixels
  // rather than the 3072 px box), then the sharp frame on the base pipe once the editor is
  // idle (scheduleCopy's requestFit), shown as soon as it is kept. null:
  // the sharp frame is in hand, or quick enough, or there is no gain
  // the quick frame shows the edit: its sharp one (seconds of CPU, all of
  // it given up to the next edit) waits for a pause in editing, unless an
  // Auto or a white balance pick is waiting to measure the base
  const SHARP_AFTER_MS = 4000;
  const sharpLater = () => zoomRef.current === "fit" && !!quickFit() && !autoPending.current.waiting
    && !tonePending.current && !wbTarget.current;
  const quickFit = (): View | null => {
    // while a photo opens, session.current is still the one before, whose
    // frame of the same size is not this photo's
    const s = session.current?.left ? null : session.current, f = full.current;
    if (!editsOnCpu()) return null;
    const dpr = window.devicePixelRatio || 1;
    const sharp = settledFit();
    const v = fitView(), quick = { width: Math.round(v.width / dpr), height: Math.round(v.height / dpr) };
    // worth it only when the sharp frame has at least twice the pixels: the
    // 3072 px box is well past the window on a screen of 1 or 2 pixels a point
    if (sharp.width * sharp.height < 2 * quick.width * quick.height) return null;
    // no session yet: a photo's first frame, asked for while it opens
    if (s?.hasFrame(sharp)) return null;
    // before the photo's size is known (its first frame), no rate either
    if (s && f) {
      const k = Math.min(1, sharp.width / f.w, sharp.height / f.h);
      const ms = s.predictRenderMs(f.w * k * f.h * k);
      if (ms !== null && ms < QUICK_FIT_MS) return null;
    }
    return quick;
  };
  // the view at k times the full frame's size each way, k < 1 a drag's
  // during a zoom that renders ahead (animateTo), the view it ends on
  const viewAt = (k: number, draft = false): View => {
    const { w, h } = viewport();
    const f = full.current;
    const a = anim.current;
    const ahead = !!a.raf && !!a.end;
    const zoom = ahead ? a.zoom : zoomRef.current, c = ahead ? a.end! : center.current;
    if (zoom === "fit" || !f) {
      const { width, height } = fitView();
      if (k === 1) {
        return draft ? settledFitView(fitView(), loadPreview(), settledScale(), false) : quickFit() ?? settledFit();
      }
      return { width: Math.round(width * k), height: Math.round(height * k), draft: true };
    }
    const scale = scaleFor(zoom) * k;
    const view = {
      width: Math.round(w * k), height: Math.round(h * k), scale,
      x: Math.round(c.x * f.w * scale - (w * k) / 2),
      y: Math.round(c.y * f.h * scale - (h * k) / 2),
    };
    return k === 1 ? view : { ...view, draft: true };
  };
  // a drag's frames, as a share of the full frame's width and height, by the
  // preview size preference. reduced previews also follow the screen scale on
  // displays drawn larger than they show, full-size drafts too (the detail
  // sliders' whole-view draft); Quality keeps every pixel
  const fullDraftK = () => loadPreview() === "quality" ? 1 : draftScale();
  const draftK = () => {
    const k = loadBalancedPreviewSize();
    return k < 1 ? k * draftScale() : 1;
  };
  const currentView = useCallback((): View => dragging.current
    ? { ...viewAt(draftK(), true), draft: true } : viewAt(1), []);

  const follow = (layer: HTMLCanvasElement, clip: HTMLCanvasElement | null) => {
    if (!clip) return;
    layerStyle(clip, "width", layer.style.width);
    layerStyle(clip, "height", layer.style.height);
    layerStyle(clip, "transform", layer.style.transform);
  };

  // place both layers for the current view
  // the zones, while the Zone System is open: after an edit, once the
  // engine is idle, so a slider drag does not wait on them
  const zonesOpen = !!current && values.bw_mode === 1 && rightMode === "zones" && layout.right;
  // the part of the photo the Local tab narrows the zones to, and the AI
  // outlines found for this photo so far, by kind
  const [zonePart, setZonePart] = useState<ZonePart | null>(null);
  const [zoneAiPaths, setZoneAiPaths] = useState<Record<string, ObjectShape["paths"]>>({});
  // a new object being boxed on the photo
  const [zoneBoxing, setZoneBoxing] = useState(false);
  const zoneBoxingRef = useRef(false);
  zoneBoxingRef.current = zoneBoxing;
  useEffect(() => {
    setZoneData(null); setZonePinned(null); setZoneError(null); setZonePart(null); setZoneAiPaths({});
    setZoneBoxing(false);
  }, [current]);
  useEffect(() => { if (!zonesOpen) setZoneBoxing(false); }, [zonesOpen]);
  // its layer may come without the overlay's, which places it otherwise
  useEffect(() => { if (zoneBoxing) placeLayers(); }, [zoneBoxing]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const s = session.current, f = full.current;
    if (!s || !f || !zonesOpen) return;
    setZoneStale(true);
    let stale = false;
    const t = window.setTimeout(async () => {
      let stopped = false;
      while ((!s.idle || s.masksPending) && !stale) {
        stopped = s.stopBase() || stopped;
        await new Promise((r) => setTimeout(r, 60));
      }
      if (stale) {
        if (stopped) resumeBase();
        return;
      }
      const width = 512, height = Math.max(1, Math.round((width * f.h) / f.w));
      try {
        const buf = await track(commands.zones(width, height, DEFAULT_TRANSITION, "before"));
        const placed = offsetsOf(s.values).some((o) => o !== 0);
        const unplaced = placed
          ? await track(commands.zones(width, height, DEFAULT_TRANSITION, "unplaced"))
          : null;
        if (stale || s !== session.current) return;
        setZoneData(parseZones(buf));
        setZoneUnplaced(unplaced ? parseZones(unplaced) : null);
        setZoneError(null);
        setZoneStale(false);
      } catch (e) {
        if (!stale) setZoneError(`${e}`);
      } finally {
        if (stopped) resumeBase();
      }
    }, 250);
    return () => { stale = true; window.clearTimeout(t); };
  }, [zonesOpen, current, values, look, masks]);
  // the zones' local adjustments: masks whose shape is a zone range
  const zoneMasks: ZoneMaskInfo[] = masks.flatMap((m) => {
    const z = zoneOfMask(m);
    return z ? [{ name: m.name, range: z.range, w: z.w, values: m.values, opacity: m.opacity ?? 100,
                  edge: (m.refine?.feather ?? 0) / 2.5, part: zonePartOf(m.name) }] : [];
  });
  const zoneMaskOf = (r: ZoneRange | null, part: ZonePart | null = zonePart) =>
    r ? zoneMasks.find((m) => m.range[0] === r[0] && m.range[1] === r[1] && samePart(m.part, part)) ?? null : null;
  // a part's outline: found for this photo, or kept by a zone mask of it
  const partPaths = (kind: string): ObjectShape["paths"] | null => {
    if (zoneAiPaths[kind]) return zoneAiPaths[kind];
    for (const z of zoneMasks) {
      if (z.part?.kind !== kind) continue;
      const o = masks.find((m) => m.name === z.name)?.shapes.find((x) => x.type === "object") as ObjectShape | undefined;
      if (o) return o.paths;
    }
    return null;
  };
  const pickZonePart = (kind: string | null, invert: boolean) => {
    setZoneBoxing(false);
    if (!kind) { setZonePart(null); return; }
    if (partPaths(kind)) { setZonePart({ kind, invert }); return; }
    const a = AI_KINDS[kind as AiKind];
    if (!a) return;
    void runAi(a.model, a.working, () => commands.aiMask(a.kind, null, null, null, null).then((r) => r as ObjectShape["paths"]), (paths) => {
      setZoneAiPaths((old) => ({ ...old, [kind]: paths }));
      setZonePart({ kind, invert });
    });
  };
  // the objects boxed on this photo so far, or kept by its zone masks
  const zoneObjects = [...new Set([...Object.keys(zoneAiPaths), ...zoneMasks.flatMap((z) => (z.part ? [z.part.kind] : []))])]
    .filter((k) => k.startsWith("object:")).sort();
  const boxZoneObject = (prompt: ObjectPrompt) => {
    setZoneBoxing(false);
    const kind = nextObjectKind(zoneObjects);
    if (!kind) { setStatus(t("app.status.noMoreObjects")); return; }
    const invert = zonePart?.invert ?? false;
    void runAi("mask-object-sam21-small", "finding the object…",
      () => commands.aiObject(prompt.points ?? [], prompt.box ?? null, null, null, null).then((r) => r as ObjectShape["paths"]),
      (paths) => {
        setZoneAiPaths((old) => ({ ...old, [kind]: paths }));
        setZonePart({ kind, invert });
      });
  };
  // an edit of a run of zones' adjustment, its mask made on first use, in
  // the one undo step; narrowed to the chosen part of the photo, the AI
  // outline multiplying the zones' range in the engine
  const zoneEdit = (r: ZoneRange, what: string, edit: (s: Session, name: string) => void) => {
    const s = session.current;
    if (!s) return;
    let name = zoneMaskOf(r)?.name;
    const want = zoneMaskName(r, zonePart);
    const paths = zonePart ? partPaths(zonePart.kind) : null;
    if (!name && zonePart && !paths) { setStatus(t("app.status.choosePhotoPart")); return; }
    record([`mask:${name ?? want}:${what}`]);
    if (!name) {
      name = s.masks.some((m) => m.name === want) ? nextMaskName(s.masks, want) : want;
      s.addMask(name, [zoneShape(r, LOCAL_TRANSITION) as Shape,
                       ...(paths ? [{ type: "object", paths, mode: zonePart!.invert ? "subtract" : "add" } as Shape] : [])]);
    }
    edit(s, name);
    syncMasks();
  };
  // the chosen part over the zones' grid, for the overlay and the preview
  const zoneCover = useMemo(() => {
    const d = zoneData, f = full.current;
    const paths = zonePart ? partPaths(zonePart.kind) : null;
    if (!d || !f || !zonePart || !paths) return null;
    const m: Mask = { name: "", invert: zonePart.invert, values: {},
                      shapes: [{ type: "object", paths } as Shape] };
    const c = new Float32Array(d.width * d.height);
    for (let j = 0; j < d.height; j++)
      for (let i = 0; i < d.width; i++)
        c[j * d.width + i] = maskAt(m, (i + 0.5) / d.width, (j + 0.5) / d.height, f.w, f.h, null);
    return c;
  }, [zoneData, zonePart?.kind, zonePart?.invert, zoneAiPaths, masks]);   // eslint-disable-line react-hooks/exhaustive-deps
  // the pinned overlay steps aside while its sliders move; the hovered one
  // shows anyway
  // the placement's transition while Placement is open: the pinned zones
  // show how much of a move each pixel follows
  const [placeReach, setPlaceReach] = useState<number | null>(null);
  const zoneShown = zonesOpen && zoneData && !cropping && !preview
    ? zoneHover ?? ((zoneOverlay.show && !adjusting) || refining ? zonePinned : null) : null;
  const zoneShownW = (zoneShown === zonePinned && zoneMaskOf(zonePinned)?.w) || DEFAULT_TRANSITION;
  useEffect(() => {
    const c = zoneCanvas.current;
    if (!c || !zoneData || !zoneShown) return;
    c.width = zoneData.width;
    c.height = zoneData.height;
    c.getContext("2d")!.putImageData(zoneShown === zonePinned && placeReach !== null
      ? paintWeights(zoneUnplaced ?? zoneData, placeTable(zoneShown, placeReach), overlayRgb(zoneOverlay), zoneOverlay.opacity)
      : paintRange(zoneData, zoneShown, zoneShownW, overlayRgb(zoneOverlay),
                   zoneOverlay.opacity, zoneShown === zonePinned ? zoneCover : null), 0, 0);
    placeLayers();
  }, [zoneData, zoneUnplaced, zoneShown?.[0], zoneShown?.[1], zoneShownW, zoneOverlay, zoneCover, placeReach]);   // eslint-disable-line react-hooks/exhaustive-deps
  // the ⌥-drag mask, made again as the slider moves: white where the module
  // acts. one request at a time, the latest values winning
  const detailWant = useRef(0);
  const detailBusy = useRef(false);
  const maskOp = optPreview?.kind === "mask" ? optPreview.op : null;
  useEffect(() => {
    const s = session.current;
    if (!s) return;
    s.setMaskPreview(!!maskOp);
    return () => { s.setMaskPreview(false); };
  }, [maskOp]);
  useEffect(() => {
    const s = session.current, f = full.current;
    if (!s || !f || !maskOp) return;
    detailWant.current++;
    if (detailBusy.current) return;
    detailBusy.current = true;
    void (async () => {
      let done = 0;
      try {
        while (done < detailWant.current) {
          done = detailWant.current;
          // the slider's latest value reaches the engine first
          s.flushEdits();
          await s.settled(true).catch(() => {});
          const width = 640, height = Math.max(1, Math.round((width * f.h) / f.w));
          let data: Uint8Array;
          try {
            data = new Uint8Array(await commands.maskMap(null, maskOp, width, height, null, null), 8);
          } catch {
            // no mask of its own (masking at 0): all of it, or none when off
            const on = mapsFor(maskOp).some((m) => m.enabled?.(s.values));
            data = new Uint8Array(width * height).fill(on ? 255 : 0);
          }
          const c = detailCanvas.current;
          if (!c) continue;
          c.width = width;
          c.height = height;
          const img = new ImageData(width, height);
          for (let k = 0; k < data.length; k++) {
            img.data[4 * k] = img.data[4 * k + 1] = img.data[4 * k + 2] = data[k];
            img.data[4 * k + 3] = 255;
          }
          c.getContext("2d")!.putImageData(img, 0, 0);
          placeLayers();
        }
      } finally {
        detailBusy.current = false;
      }
    })();
  }, [maskOp, values]);   // eslint-disable-line react-hooks/exhaustive-deps
  const placeLayers = () => {
    const f = full.current, z = viewZ.current;
    if (!f || !z || !viewer.current) return;
    const dpr = window.devicePixelRatio || 1;
    const { w, h } = viewport();
    if (!anim.current.raf) center.current = clampViewCenter(center.current, z);
    // where the image's top-left corner lands, in device pixels
    const ox = w / 2 - center.current.x * f.w * z, oy = h / 2 - center.current.y * f.h * z;
    const rp = rotatePreview.current && rotatePreview.current.session === session.current ? rotatePreview.current : null;
    const b = baseMeta.current, bc = baseCanvas.current;
    // A crop/rotation changes the image coordinate system. The old overview
    // cannot sit underneath the new frame while its replacement renders.
    const baseCompatible = !rp && !!b && b.fullWidth === f.w && b.fullHeight === f.h;
    if (bc) layerStyle(bc, "visibility", baseCompatible ? "" : "hidden");
    if (clipBase.current) layerStyle(clipBase.current, "visibility", baseCompatible ? "" : "hidden");
    if (b && bc) {
      const p = framePlace(b, z);
      placeCanvas(bc, b.width, b.height, { x: ox + p.x, y: oy + p.y, k: p.k }, dpr);
      follow(bc, clipBase.current);
    }
    const cm = copyMeta.current, cc = copyCanvas.current;
    if (cc) layerStyle(cc, "visibility", rp ? "hidden" : "");
    if (cm && cc) {
      const p = framePlace(cm, z);
      placeCanvas(cc, cm.width, cm.height, { x: ox + p.x, y: oy + p.y, k: p.k }, dpr);
    }
    const s = sharpMeta.current, sc = canvas.current;
    if (s && sc) {
      const p = framePlace(s, z);
      if (rp) {
        const deltaDeg = rp.value - rp.start;
        const sign = rp.mirrored ? 1 : -1;
        const startTotal = rp.baseR + sign * rp.start;
        const currentTotal = rp.baseR + sign * rp.value;
        const m = 2 * MARGIN * dpr;
        const scale = rotatePreviewScale(startTotal, currentTotal, rp.w, rp.h, rp.constrain,
                                         Math.max(1, w - m), Math.max(1, h - m));
        const tx = (ox + p.x) / dpr, ty = (oy + p.y) / dpr, sk = p.k / dpr;
        const cx = (ox + (f.w * z) / 2) / dpr, cy = (oy + (f.h * z) / 2) / dpr;
        layerStyle(sc, "width", `${s.width}px`);
        layerStyle(sc, "height", `${s.height}px`);
        layerStyle(sc, "transform", rotateCanvasTransform(tx, ty, sk, cx, cy, deltaDeg, scale));
        const ratio = String(dpr);
        if (sc.style.getPropertyValue("--canvas-dpr") !== ratio) sc.style.setProperty("--canvas-dpr", ratio);
      } else {
        placeCanvas(sc, s.width, s.height, { x: ox + p.x, y: oy + p.y, k: p.k }, dpr);
      }
      follow(sc, clipSharp.current);
    }
    const lc = layerClip.current;
    if (lc) {
      if (rp && rp.constrain) {
        const left = ox / dpr, top = oy / dpr;
        const right = Math.max(0, (w - (ox + f.w * z)) / dpr);
        const bottom = Math.max(0, (h - (oy + f.h * z)) / dpr);
        layerStyle(lc, "clipPath", `inset(${top}px ${right}px ${bottom}px ${left}px)`);
      } else {
        layerStyle(lc, "clipPath", "");
      }
    }
    const bm = beforeMeta.current, bcv = beforeCanvas.current;
    if (bm && bcv) {
      // the Before view leaves out lens corrections and Transform, which
      // change the size of the whole image: it is fitted into the edit's
      const k = Math.min(f.w / bm.fullWidth, f.h / bm.fullHeight);
      const bx = ox + ((f.w - bm.fullWidth * k) * z) / 2, by = oy + ((f.h - bm.fullHeight * k) * z) / 2;
      const sx = bx + (bm.x / bm.scale) * k * z, sy = by + (bm.y / bm.scale) * k * z;
      placeCanvas(bcv, bm.width, bm.height, { x: sx, y: sy, k: (z * k) / bm.scale }, dpr);
      // a snapshot drawn larger than its pixels: the full render, once
      if (snapRef.current && !snapFullRef.current && (z * k) / bm.scale > 1.02) {
        snapFullRef.current = true;
        setSnapFull(true);
      }
    }
    zoomShow.current?.(z, Math.abs(z / fitScale() - 1) < 0.001);
    candPlace.current?.();
    const hc = hoverCanvas.current;
    if (hc) {
      layerStyle(hc, "left", `${ox / dpr}px`);
      layerStyle(hc, "top", `${oy / dpr}px`);
      layerStyle(hc, "width", `${(f.w * z) / dpr}px`);
      layerStyle(hc, "height", `${(f.h * z) / dpr}px`);
    }
    // the mask editor, crop overlay and the zone overlay cover the whole image, wherever it is
    for (const mb of [maskBox.current, liquifyBox.current, faceBox.current, zoneBox.current, spotRangeBox.current, hslRangeBox.current, moodBox.current, detailBox.current, guideBox.current, negBox.current, checkerBox.current, cropOverlayBox.current]) {
      if (!mb) continue;
      layerStyle(mb, "left", `${ox / dpr}px`);
      layerStyle(mb, "top", `${oy / dpr}px`);
      layerStyle(mb, "width", `${(f.w * z) / dpr}px`);
      layerStyle(mb, "height", `${(f.h * z) / dpr}px`);
    }
  };

  // the view as the navigator and the crop tool read it
  const updatePlacement = () => {
    const f = full.current, z = viewZ.current;
    if (!f || !z) return;
    const { w, h } = viewport();
    const pl: Placement = {
      fullWidth: f.w, fullHeight: f.h, scale: z,
      x: center.current.x * f.w * z - w / 2, y: center.current.y * f.h * z - h / 2, width: w, height: h,
    };
    const old = placementRef.current;
    if (old && (Object.keys(pl) as (keyof Placement)[]).every(key => old[key] === pl[key])) return;
    placementRef.current = pl;
    setPlacement(pl);
  };

  const paintFrame = useCallback((f: Frame) => {
    draftShown.current = !!f.view.draft;
    // a draft back after the control let go (a short drag, or a slow draft
    // zoomed in) came too late for the release to ask for its full frame
    if (f.view.draft && !dragging.current) session.current?.requestRender();
    // the split view's before side: drawn on its own layer, and the session
    // goes back to the edit at once
    if (f.before && baModeRef.current !== "off") {
      // a late Before frame must not replace the snapshot being compared
      if (snapRef.current) { session.current?.showBefore(null); return; }
      const bc = beforeCanvas.current;
      if (bc) {
        resizeCanvas(bc, f.width, f.height);
        perf.time("pixels.canvasUpload", () => bc.getContext("2d")!.putImageData(new ImageData(f.pixels, f.width, f.height), 0, 0));
        const scale = f.view.scale ?? f.width / f.fullWidth;
        beforeMeta.current = { x: f.x, y: f.y, scale, width: f.width, height: f.height,
                               fullWidth: f.fullWidth, fullHeight: f.fullHeight, edit: editKey.current };
      }
      session.current?.showBefore(null);
      placeLayers();
      return;
    }
    if (f.view.loupe) {
      document.documentElement.dataset.loupeFrames = String(Number(document.documentElement.dataset.loupeFrames ?? 0) + 1);
      // a late draft must not cover the final frame after release
      if (gridRef.current || !loupeEnabledRef.current) return;
      setLoupeShown(true);
      const lc = loupeCanvas.current ?? (loupeCanvas.current = document.createElement("canvas"));
      if (lc) {
        resizeCanvas(lc, f.width, f.height);
        perf.time("pixels.canvasUpload", () => lc.getContext("2d")!.putImageData(new ImageData(f.pixels, f.width, f.height), 0, 0));
        for (const display of loupeDisplays.current.values()) {
          resizeCanvas(display, f.width, f.height);
          display.getContext("2d")!.drawImage(lc, 0, 0);
        }
      }
      return;
    }
    invalidateClip("sharp");
    frameGenerations.histogram.next();
    if (!gridRef.current && loupeEnabledRef.current && !f.view.draft) session.current?.requestLoupe();
    const c = canvas.current!;
    // Read-only observation for visible-app verification: distinguish a drag
    // draft from the final frame without exposing application commands.
    c.dataset.renderQuality = f.view.draft ? "draft" : "final";
    perf.time("pixels.canvasUpload", () => canvasFrames.draw(c, f));
    full.current = { w: f.fullWidth, h: f.fullHeight };
    const scale = f.view.scale ?? f.width / f.fullWidth;
    sharpMeta.current = placed(f);
    if (rotatePreview.current && (rotatePreview.current.settling || rotatePreview.current.session !== session.current)) {
      rotatePreview.current = null;
    }
    // a drag's frame is drawn once and placed; the histogram follows it. the
    // base, split view and fade wait for the full frame after, and the
    // navigator follows while the frame is the whole image
    if (f.view.draft) {
      if (clipRef.current.low || clipRef.current.high) paintClip("sharp", f);
      if (f.view.scale === undefined && zoomRef.current === "fit" && !anim.current.raf) {
        viewZ.current = fitScale();
        center.current = { x: 0.5, y: 0.5 };
      }
      placeLayers();
      if (f.view.scale === undefined) {
        updateHistogram(f);
        navigatorUpdates.submit({ source: c, owner: session.current, valid: () => canvasFrames.matches(c, f) }, true);
      }
      return;
    }
    const fit = f.view.scale === undefined;
    setShownView((v) => v && v.x === f.x && v.y === f.y && v.scale === scale && v.width === f.width
                        && v.height === f.height && v.fit === fit ? v : { x: f.x, y: f.y, scale, width: f.width, height: f.height, fit });
    // a fitted frame recenters the view, unless a zoom is under way. the
    // scale comes from the viewer as it is now: the frame may have been
    // asked for before a resize, or capped in size, and taking its scale
    // made the view jump once it landed
    if (f.view.scale === undefined && zoomRef.current === "fit" && !anim.current.raf) {
      viewZ.current = fitScale();
      center.current = { x: 0.5, y: 0.5 };
    }
    placeLayers();
    // the split view's before side follows the view: a new view asks for a
    // fresh one, once the view has settled
    if (baModeRef.current !== "off" && !f.before) {
      // compared by the edit frame it was captured for: the before frame
      // may differ in size (a crop), and comparing it would capture forever
      const key = `${f.x},${f.y},${f.view.scale ?? f.width / f.fullWidth},${f.width},${f.height}`;
      editKey.current = key;
      const b = beforeMeta.current;
      if (!b || b.edit !== key) captureBefore(300);
    }
    // Present completed edits immediately; fading reveals an older overview
    // and makes each render flash back to the previous image.
    updatePlacement();
    // Leaving Grid into Crop can fire viewer ResizeObserver before this frame
    // lands, publishing the identical placement while sharpMeta is still null.
    if (croppingRef.current && sharpMeta.current && full.current) setCropReady(true);
    // a fitted frame is the whole image, so it serves as the base, the
    // histogram and the navigator straight away; the sharper base follows
    // once editing pauses
    // zoomed back out with nothing changed, the frame is that one again:
    // made the overview, it replaced the sharper base, which then had to be
    // rendered again
    const again = f.hash === overviewHash.current && !baseStale.current && !autoPending.current.waiting
      && !tonePending.current && !wbTarget.current;
    if (f.view.scale === undefined && !again) {
      showOverview(f, true);
      if (clipRef.current.low || clipRef.current.high) paintClip("both", f);
      overviewHash.current = f.hash ?? null;
      // Keep this completed frame as the overview when it already meets
      // the background preview's resolution, including native-size photos.
      const box = baseSize();
      const scale = Math.min(1, box.width / f.fullWidth, box.height / f.fullHeight);
      baseLowRes.current = loadPreview() !== "performance"
        && (f.width + 1 < Math.floor(f.fullWidth * scale)
          || f.height + 1 < Math.floor(f.fullHeight * scale));
      scheduleBase(sharpLater() ? SHARP_AFTER_MS : 500);
    } else if (f.view.scale === undefined) {
      if (clipRef.current.low || clipRef.current.high) paintClip("sharp", f);
      updateHistogram(f);
    } else if (baseStale.current) {
      if (clipRef.current.low || clipRef.current.high) paintClip("sharp", f);
      quickNavigator();
      scheduleBase(300);
    } else if (clipRef.current.low || clipRef.current.high) {
      paintClip("sharp", f);
    }
    if (!f.before) scheduleCopy(sharpLater() ? SHARP_AFTER_MS : 600);
    // the drag pipe warmed at the view's size now (once per size, Session)
    if (!f.before && !f.view.draft) session.current?.warmDrafts();
    if (performance.now() >= keepStatusUntil.current) setStatus("");
  }, []);
  // timed for the performance overlay
  const drawFrame = useCallback((f: Frame) => {
    perf.drawStart(f.trace);
    try { paintFrame(f); } finally { perf.drawEnd(); }
  }, []);

  // the base: the whole image at about twice the viewer's size, which also
  // feeds the navigator and the histogram
  // the B&W Mix's Auto needs the image in color, which in black and white
  // only a render with the conversion bypassed shows: the next whole-image
  // frame after the bypass is read for the mix, then the conversion returns
  const autoPending = useRef(new PendingAutoMix<Session>());
  // Basic's Auto: the sliders follow the first frame rendered with AgX's
  // new range. `quiet` is a new photo's, its starting point rather than an
  // undo step
  const toneRun = useRef<AutoToneRun<Session> | null>(null);
  const tonePending = useRef<{ s: Session; key: SceneKey; look: [string, number][] } | null>(null);
  const quietly = (f: () => void) => {
    holdRecord.current = true;
    try { f(); } finally { holdRecord.current = false; }
  };
  // the photo is being left, or Auto failed: what Auto had set so far, the
  // sliders at 0 and the Look pad at its center, is not kept
  const dropAutoTone = () => {
    const run = toneRun.current;
    toneRun.current = null;
    tonePending.current = null;
    if (run && session.current === run.s) run.s.finishEdit(() => quietly(() => changeMany(run.undo())));
  };
  const applyAutoTone = (px: Uint8ClampedArray, width: number, height: number) => {
    const pending = tonePending.current, run = toneRun.current;
    if (!pending || !run) return;
    const v = autoTone(px, width, height, pending.key);
    if (!v) {
      dropAutoTone();
      setStatus(t("app.status.autoNothingToMeasure"));
      return;
    }
    toneRun.current = null;
    tonePending.current = null;
    // part of the step Auto began, the Look pad's position back with it
    quietly(() => changeMany([...Object.entries(v), ...run.own(pending.look)]));
  };
  const runAutoTone = async (quiet = false) => {
    const s = session.current;
    if (!isLive(s) || toneRun.current) return;
    const run = toneRun.current = new AutoToneRun(s);
    const gone = () => toneRun.current !== run || !isLive(s);
    // AgX measures, and the sliders are judged, without the sliders' own
    // work or the Look pad's, which goes back on top at the end
    const look = lookHeld(s.values);
    const zero = run.write([...AUTO_TONE_IDS.map((id) => [id, 0] as [string, number]), ...lookCentered(look)]);
    try {
      if (quiet) quietly(() => changeMany(zero)); else changeMany(zero, "auto tone");
      // exposure before AgX measures its range, which follows it
      await s.settled();
      if (gone()) return;
      // the scene's tones at the tone mapper's input, where exposure lands
      const z = parseZones(await commands.zones(320, 320, DEFAULT_TRANSITION, "after"));
      if (gone()) return;
      const { exposure, ...key } = autoExposure(s.values.exposure, z);
      const camera = cameraRange(s.values);
      const lit = exposure - (camera?.shift ?? 0);
      if (lit !== s.values.exposure) quietly(() => changeMany(run.write([["exposure", lit]])));
      let range: [string, number][] = camera?.range ?? [];
      if (agxRuns(s.values) && !camera) {
        await s.settled();
        if (gone()) return;
        const r = await commands.agxAuto();
        if (gone()) return;
        range = [["agx_black", r.black_ev], ["agx_white", r.white_ev]];
      }
      tonePending.current = { s, key, look };
      baseStale.current = true;
      const changed = range.filter(([id, v]) => Math.abs(s.values[id] - v) >= 0.005);
      if (changed.length) {
        quietly(() => changeMany(run.write(changed)));
      } else {
        // nothing new to render: the frame shown is the one to measure
        await s.settled();
        if (gone()) return;
        const bc = baseCanvas.current;
        if (bc?.width) {
          const img = bc.getContext("2d")!.getImageData(0, 0, bc.width, bc.height);
          applyAutoTone(img.data, img.width, img.height);
        } else dropAutoTone();
      }
    } catch (e) {
      if (toneRun.current !== run) return;
      dropAutoTone();
      setStatus(t("app.status.autoError", { error: e }));
    }
  };

  // Lightroom's Upright (the Transform panel): rotate and perspective
  // fitted to the photo's lines, or to the guides drawn with Guided, which
  // the Manual sliders then adjust on top of. Auto, Level, Vertical and Full
  // start the Manual sliders over, as Lightroom's do
  type Guide = [number, number, number, number];
  type UprightFit = { rotation: number; lensshift_v: number; lensshift_h: number; shear?: number };
  const UPRIGHT_FITS = ["", "auto", "guided", "level", "vertical", "full"];
  const uprightLabels = [t("prefs.off"), t("app.action.auto"), t("fields.upright.mode.guided"),
    t("fields.upright.mode.level"), fieldText("Vertical"), t("fields.upright.mode.full")];
  const [guiding, setGuiding] = useState(false);
  const guidingRef = useRef(false);
  guidingRef.current = guiding;
  const [uprightNote, setUprightNote] = useState<string | null>(null);
  const [uprightBusy, setUprightBusy] = useState(false);
  const uprightBusyRef = useRef(false);
  const guideBox = useRef<HTMLDivElement>(null);
  const negBox = useRef<HTMLDivElement>(null);
  const checkerBox = useRef<HTMLDivElement | null>(null);
  const [checkerHost, setCheckerHost] = useState<HTMLDivElement | null>(null);
  const setCheckerBox = useCallback((el: HTMLDivElement | null) => {
    checkerBox.current = el;
    setCheckerHost(el);
  }, []);
  const [checkerActive, setCheckerActive] = useState<string | null>(null);
  // the guides where they show, mapped from the input image after each frame
  const [guidesShown, setGuidesShown] = useState<Guide[]>([]);
  const baseOf = (r: UprightFit): [string, number][] =>
    [["tf_base_r", r.rotation], ["tf_base_v", r.lensshift_v], ["tf_base_h", r.lensshift_h], ["tf_base_s", r.shear ?? 0]];
  const busyUpright = (on: boolean) => { uprightBusyRef.current = on; setUprightBusy(on); };

  const runUpright = async (mode: number) => {
    const s = session.current;
    if (!s || uprightBusyRef.current) return;
    setUprightNote(null);
    clearStraighten();
    if (mode === UPRIGHT_GUIDED) {
      setGuiding(true);
      if (!s.values.tf_gn) setUprightNote(t("fields.upright.guided"));
      return;
    }
    setGuiding(false);
    if (mode === 0) {
      changeMany([["tf_upright", 0], ...baseOf({ rotation: 0, lensshift_v: 0, lensshift_h: 0, shear: 0 }), ["tf_gn", 0]],
                 "Upright Off");
      return;
    }
    busyUpright(true);
    try {
      await s.settled();
      if (!isLive(s)) return;
      const r = await commands.upright(UPRIGHT_FITS[mode], null, uprightAspect(s.values, s.context));
      if (!isLive(s)) return;
      changeMany([["tf_upright", mode], ...baseOf(r), ["tf_gn", 0],
                  ["tf_vertical", 0], ["tf_horizontal", 0], ["tf_shear", 0], ["tf_rotate", 0]], `Upright ${UPRIGHT_MODES[mode]}`);
    } catch (e) {
      if (session.current === s) setUprightNote(String(e));
    } finally {
      busyUpright(false);
    }
  };

  // the crop tool's Auto, as Lightroom's: Upright's Level fit, kept in
  // Rotate alone, so the Upright section stays Off
  const [autoAngleNote, setAutoAngleNote] = useState<string | null>(null);
  const runAutoStraighten = async () => {
    const s = session.current;
    if (!s || uprightBusyRef.current || (s.values.tf_upright ?? 0) !== 0) return;
    setAutoAngleNote(null);
    setGuiding(false);
    clearStraighten();
    busyUpright(true);
    try {
      await s.settled();
      if (!isLive(s)) return;
      const r = await commands.upright("level", null, uprightAspect(s.values, s.context));
      if (!isLive(s)) return;
      const c = controlById.get("tf_rotate")!;
      const to = Math.round(Math.min(c.max, Math.max(c.min, rotateOf(r.rotation, s.values.tf_base_r ?? 0, s.context)))
                            / c.step) * c.step;
      if (to !== (s.values.tf_rotate ?? 0)) changeMany([["tf_rotate", to]], "Auto Straighten");
    } catch (e) {
      if (session.current === s) setAutoAngleNote(String(e));
    } finally {
      busyUpright(false);
    }
  };

  // Guided's guides changed: kept, and fitted once there are two
  const fitGuides = async (s: Session, next: Guide[]) => {
    const entries: [string, number][] = [["tf_upright", UPRIGHT_GUIDED], ["tf_gn", next.length],
      ...GUIDE_IDS.map((id, i) => [id, next[i >> 2]?.[i & 3] ?? 0] as [string, number])];
    let base = baseOf({ rotation: s.values.tf_base_r ?? 0, lensshift_v: s.values.tf_base_v ?? 0,
                        lensshift_h: s.values.tf_base_h ?? 0, shear: s.values.tf_base_s ?? 0 });
    let note: string | null = null;
    if (next.length >= 2) {
      try {
        base = baseOf(await commands.upright("guided", next.flat(), uprightAspect(s.values, s.context)));
      } catch (e) { note = String(e); }
    } else {
      base = baseOf({ rotation: 0, lensshift_v: 0, lensshift_h: 0, shear: 0 });
      note = t("fields.upright.guided");
    }
    if (!isLive(s)) return;
    setUprightNote(note);
    changeMany([...entries, ...base], "Guided Upright");
  };
  const commitGuide = async (index: number | null, shown: Guide) => {
    const s = session.current;
    if (!s || uprightBusyRef.current) return;
    busyUpright(true);
    try {
      await s.settled();
      if (!isLive(s)) return;
      const p = await commands.points(shown, "input") as number[];
      const next = guidesOf(s.values);
      const guide = p.slice(0, 4) as Guide;
      if (index === null) {
        next.push(guide);
        if (next.length > MAX_GUIDES) next.shift();
      } else next[index] = guide;
      await fitGuides(s, next);
    } catch (e) {
      if (session.current === s) setUprightNote(String(e));
    } finally {
      busyUpright(false);
    }
  };
  const deleteGuide = async (index: number) => {
    const s = session.current;
    if (!s || uprightBusyRef.current) return;
    busyUpright(true);
    try {
      await s.settled();
      if (isLive(s)) await fitGuides(s, guidesOf(s.values).filter((_, i) => i !== index));
    } finally {
      busyUpright(false);
    }
  };
  const guideKey = guiding ? GUIDE_IDS.slice(0, 4 * (values.tf_gn ?? 0)).map((id) => values[id]).join(",") : "";
  useEffect(() => {
    const s = session.current;
    const g = guiding && s ? guidesOf(s.values) : [];
    if (!s || !g.length) { setGuidesShown([]); return; }
    let live = true;
    void (async () => {
      await s.settled();
      const p = await commands.points(g.flat(), "shown") as number[];
      if (live && session.current === s) setGuidesShown(g.map((_, k) => p.slice(4 * k, 4 * k + 4) as Guide));
    })().catch(() => {});
    return () => { live = false; };
  }, [guiding, guideKey, baseTick, current]);
  const transformView = cropping && cropReady && !!current && !preview
    && (guiding || tfSliding);
  useEffect(() => { placeLayers(); }, [transformView]);
  // Guided ends when its panel closes or another tool takes the photo
  useEffect(() => {
    if (guiding && (!cropping || !current)) setGuiding(false);
  }, [guiding, cropping, current]);

  // white balance from the image: a picked spot, or Auto's white patch. the
  // render bends the correction a little (tone mapping, saturation), so each
  // new whole-image frame refines it until the change is too small to see.
  // `anchor` is the camera's own setting when the camera balanced the photo
  // itself; Auto then only nudges it toward the estimate (anchored())
  const wbTarget = useRef<{ at: { ix: number; iy: number } | null; round: number; anchor: WB | null;
                           box?: [number, number, number, number] | null; quiet?: boolean; gesture?: number } | null>(null);
  // Only refinement's own synchronous write may keep its target alive. Any
  // newer edit, including a quiet automatic round, cancels the remaining rounds
  // instead of splitting the pick across Undo steps or overwriting newer values.
  const wbRefinementWrite = useRef(false);
  const [picking, setPickingState] = useState(false);
  const pickingRef = useRef(false);
  const setPicking = (on: boolean) => { pickingRef.current = on; setPickingState(on); };
  // Card pickers share the photo-area gesture or sample a single point.
  const moduleAreaPick = useRef<((box: [number, number, number, number], sampleHue: boolean, shift?: boolean) => void) | null>(null);
  const modulePointPick = useRef(false);
  const [wbPicking, setWbPickingState] = useState(false);
  const wbPickingRef = useRef(false);
  const setWbPicking = (on: boolean) => {
    if (!on) { moduleAreaPick.current = null; modulePointPick.current = false; }
    wbPickingRef.current = on;
    setWbPickingState(on);
    if (on) pickStarted(() => { wbDrag.current = null; setWbBox(null); setWbPicking(false); });
    else pickEnded();
  };
  const wbDrag = useRef<{ ix: number; iy: number; x: number; y: number } | null>(null);
  const [wbBox, setWbBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  // One cached readback serves the card probe, a WB click and its live
  // readout. The readout is refreshed on animation frames, not per event.
  const basePixels = useRef<{ tick: number; img: ImageData } | null>(null);
  const baseImage = () => {
    const bc = baseCanvas.current;
    if (!bc || !bc.width || !bc.height) return null;
    if (basePixels.current?.tick !== baseTick || basePixels.current.img.width !== bc.width
        || basePixels.current.img.height !== bc.height)
      basePixels.current = { tick: baseTick, img: bc.getContext("2d")!.getImageData(0, 0, bc.width, bc.height) };
    return basePixels.current.img;
  };
  const [wbPointer, setWbPointer] = useState<{ x: number; y: number; temp: number | null; flipX: boolean; flipY: boolean } | null>(null);
  const wbPointerAt = useRef<{ x: number; y: number } | null>(null);
  const wbPointerRaf = useRef(0);

  const refineWB = (px: Uint8ClampedArray, width: number, height: number) => {
    const t = wbTarget.current, s = session.current;
    // a frame rendered before the last correction landed would be read
    // against the new values; the next one will do
    if (!t || !s || s.pending) return;
    // a balance the app starts itself joins the step that caused it
    const write = (f: () => void) => {
      wbRefinementWrite.current = true;
      try { if (t.quiet) quietly(f); else f(); }
      finally { wbRefinementWrite.current = false; }
    };
    const rgb = t.at ? sampleSpot(px, width, height, t.at.ix, t.at.iy) : whitePatch(px, width, height, t.box);
    // a converted negative's white balance is its own pair (neg_temp,
    // neg_tint), D50-relative and with no camera anchor to keep
    const neg = s.values.neg_on === 1;
    const ids = neg ? ["neg_temp", "neg_tint"] : ["temp", "tint"];
    const cur: WB = { temp: s.values[ids[0]], tint: s.values[ids[1]] };
    const next = previewWB(cur, rgb, neg);
    const settled = !!next && (neg ? Math.abs(next.temp - cur.temp) <= 1 && Math.abs(next.tint - cur.tint) <= 1
                                   : wbConverged(cur, next));
    if (!next || settled || t.round >= (neg ? NEGATIVE_WB_REFINEMENTS : WB_REFINEMENTS)) {
      wbTarget.current = null;
      if (!next && t.round === 0) {
        setStatus(t.at ? translate("app.status.pickLighterSpot") : translate("app.status.noUsableColors"));
        return;
      }
      if (t.anchor && !neg) {
        const a = anchored(t.anchor, next ?? cur);
        write(() => changeMany([["temp", a.temp], ["tint", a.tint]], undefined, t.gesture));
      }
      return;
    }
    t.round++;
    write(() => changeMany([[ids[0], next.temp], [ids[1], next.tint]], undefined, t.gesture));
  };

  const startWB = async (at: { ix: number; iy: number } | null, quiet = false) => {
    const s = session.current;
    if (!s) return;
    let anchor: WB | null = null;
    if (!at && s.values.neg_on !== 1) {
      // "Auto", "AUTO1", "Auto (white priority)": the camera judged the light
      const m = await commands.meta(s.imgid)
        .catch(() => null);
      if (!isLive(s)) return;
      if (cameraUsedAutoWB(m?.image.exif?.white_balance)) anchor = { temp: s.neutral.temp, tint: s.neutral.tint };
    }
    // an uncropped negative shows the sprocket holes and the film border, bare
    // light that Auto would balance to: read the picked photo area instead
    // (the frame is the crop's input, as the area was picked on), or say to
    // crop first. the photo's own starting crop (a raw's camera aspect crop,
    // which still shows the strip) counts as uncropped
    let box: [number, number, number, number] | null = null;
    if (!at && s.values.neg_on === 1 && s.uncropped()) {
      if (negArea) box = negArea; else setStatus(translate("app.status.negAutoCropFirst"));
    }
    const img = baseImage();
    if (!img) return;
    // One gesture covers this pick's refinement rounds; the next pick gets a
    // new gesture and therefore its own Undo step even within one second.
    wbTarget.current = { at, round: 0, anchor, box, quiet, gesture: at ? performance.now() : undefined };
    refineWB(img.data, img.width, img.height);
  };

  const clearWbPointer = () => {
    wbPointerAt.current = null;
    setWbPointer(null);
  };
  const readWbPointer = (clientX: number, clientY: number) => {
    const s = session.current, v = viewer.current;
    if ((!pickingRef.current && !spotPick) || !current || !s || !v || !full.current || !viewZ.current) { setWbPointer(null); return; }
    const { sx, sy } = paneXY(clientX, clientY);
    const { ix, iy } = imageAt(sx, sy);
    if (ix < 0 || ix > 1 || iy < 0 || iy > 1) { setWbPointer(null); return; }
    const bounds = v.getBoundingClientRect(), x = clientX - bounds.left, y = clientY - bounds.top;
    const flipX = x > bounds.width - 140, flipY = y > bounds.height - 56;
    // Heal's eyedroppers have no temperature to show
    if (!pickingRef.current) { setWbPointer({ x, y, temp: null, flipX, flipY }); return; }
    const img = baseImage();
    const rgb = img && sampleSpot(img.data, img.width, img.height, ix, iy);
    const neg = s.values.neg_on === 1;
    const cur: WB = neg ? { temp: s.values.neg_temp, tint: s.values.neg_tint } : { temp: s.values.temp, tint: s.values.tint };
    const next = s.pending ? null : previewTemperature(cur, rgb, neg);
    setWbPointer({ x, y, temp: next ?? null, flipX, flipY });
  };
  const moveWbPointer = (e: React.PointerEvent<HTMLElement>) => {
    if (!pickingRef.current && !spotPick) { if (wbPointerAt.current) clearWbPointer(); return; }
    const target = e.target as Element | null;
    // The click path excludes these targets too; do not draw a readout through
    // a compare pane, a label, Crop, or an active pan.
    if (drag.current?.space || croppingRef.current || target?.closest?.(".split-label") || inCand(e)) {
      if (wbPointerAt.current) clearWbPointer();
      return;
    }
    wbPointerAt.current = { x: e.clientX, y: e.clientY };
    if (wbPointerRaf.current) return;
    wbPointerRaf.current = requestAnimationFrame(() => {
      wbPointerRaf.current = 0;
      const at = wbPointerAt.current;
      if (at) readWbPointer(at.x, at.y);
    });
  };
  useEffect(() => { if (!picking && !spotPick) clearWbPointer(); }, [picking, spotPick]);
  // Keep the pipette while a new render is pending, but not a temperature
  // computed against the previous correction. baseTick refreshes it at rest.
  useEffect(() => { setWbPointer((p) => p ? { ...p, temp: null } : p); }, [values]);
  useEffect(() => {
    const at = wbPointerAt.current;
    if (at && pickingRef.current) readWbPointer(at.x, at.y);
  }, [baseTick]);
  useEffect(() => {
    wbTarget.current = null;
    if (pickingRef.current) setPicking(false);
  }, [current]);

  const showOverview = useCallback((f: Frame, clipBoth = false) => {
    if (autoPending.current.take(session.current)) changeMany(Object.entries(autoMix(f.pixels, f.width, f.height)));
    baseStale.current = false;
    refineWB(f.pixels, f.width, f.height);
    if (tonePending.current && !session.current?.pending) applyAutoTone(f.pixels, f.width, f.height);
    const bc = baseCanvas.current;
    if (bc) {
      const changed = perf.time("pixels.canvasUpload", () => canvasFrames.draw(bc, f, canvas.current));
      if (changed) invalidateClip("base");
      if (!clipBoth && (clipRef.current.low || clipRef.current.high)) paintClip("base", f);
      baseMeta.current = placed(f);
      if (changed) setBaseTick((t) => t + 1);
    }
    full.current = { w: f.fullWidth, h: f.fullHeight };
    if (!viewZ.current) viewZ.current = fitScale();
    placeLayers();
    if (bc) navigatorUpdates.submit({ source: bc, owner: session.current, valid: () => canvasFrames.matches(bc, f) }, false);
    updateHistogram(f);
  }, []);

  // the size the base is rendered at: twice the viewer, within reason, and
  // only the viewer's size under Performance
  const baseSize = () => {
    const { w, h } = viewport();
    const side = Math.min(3072, (loadPreview() === "performance" ? 1 : 2) * Math.max(w, h));
    return { width: side, height: side };
  };

  // ease the view toward a zoom; anchored, an image point stays under a
  // screen point (the cursor) all the way. a zoom to one level renders the
  // view it ends on while it eases (`end`, read by viewAt), so the sharp
  // frame is ready when it settles; the wheel's target moves with every
  // notch, and it renders once settled
  type Anchor = { ix: number; iy: number; sx: number; sy: number };
  const anim = useRef<{ raf: number | null; target: number; zoom: Zoom; settleAt: number; anchor: Anchor | null;
                        end: { x: number; y: number } | null; asked: View | null }>(
    { raf: null, target: 0, zoom: "fit", settleAt: 0, anchor: null, end: null, asked: null });
  // the share of the way left that one frame eases: half the frames 0.3 took

  // keeps the photo centred on an axis where it fits the pane, and clamped to the pane's edges when larger
  const clampViewCenter = (c: Pt, z = viewZ.current): Pt => {
    const f = full.current;
    if (!f || !(z > 0)) return { x: clamp01(c.x), y: clamp01(c.y) };
    const { w, h } = viewport();
    return clampCenter(c, f.w * z, f.h * z, w, h);
  };

  // the view's center that keeps the anchor under its screen point at zoom z
  const anchoredCenter = (an: Anchor, z: number) => {
    const f = full.current!, dpr = window.devicePixelRatio || 1;
    const { w, h } = viewport();
    return clampViewCenter({ x: an.ix - ((an.sx - w / 2 / dpr) * dpr) / (f.w * z),
                             y: an.iy - ((an.sy - h / 2 / dpr) * dpr) / (f.h * z) }, z);
  };

  // the Print panel's page shows the whole photo in its place: no zoom
  const printViewRef = useRef(false);
  const animateTo = (z: Zoom, anchor: Anchor | null = null, settleDelay = 0, ahead = true) => {
    if (printViewRef.current && z !== "fit") return;
    const f = full.current;
    if (!f || !viewZ.current) {
      zoomRef.current = z; setZoomState(z);
      // before the first frame, whose size the view needs: that one is wanted now
      if (z !== "fit") session.current?.endPadTurn();
      session.current?.requestRender();
      return;
    }
    const a = anim.current;
    a.target = scaleFor(z);
    a.zoom = z;
    a.anchor = anchor;
    a.settleAt = performance.now() + settleDelay;
    a.end = !ahead ? null : centeredZoom(z) ? { x: 0.5, y: 0.5 }
          : anchor ? anchoredCenter(anchor, a.target) : clampViewCenter(center.current, a.target);
    a.asked = null;
    const running = !!a.raf;
    // viewAt reads `end` only while the ease runs
    if (!running) a.raf = -1;
    if (ahead) {
      a.asked = currentView();
      session.current?.requestRender();
    }
    if (running) return;
    const step = () => {
      const zz = easeZoom(viewZ.current, a.target);
      viewZ.current = zz;
      if (centeredZoom(a.zoom)) {
        center.current = { x: center.current.x + (0.5 - center.current.x) * ZOOM_EASE,
                           y: center.current.y + (0.5 - center.current.y) * ZOOM_EASE };
      } else if (a.anchor) {
        center.current = anchoredCenter(a.anchor, zz);
      } else {
        center.current = clampViewCenter(center.current, zz);
      }
      placeLayers();
      if (zz === a.target && performance.now() >= a.settleAt) {
        a.raf = null;
        if (centeredZoom(a.zoom)) center.current = { x: 0.5, y: 0.5 };
        placeLayers();
        zoomRef.current = a.zoom;
        setZoomState(a.zoom);
        updatePlacement();
        // the view rendered ahead is the one settled on, unless the window
        // changed meanwhile
        const asked = a.asked, now = currentView();
        a.end = a.asked = null;
        if (!asked || asked.width !== now.width || asked.height !== now.height || asked.scale !== now.scale
            || asked.x !== now.x || asked.y !== now.y || !!asked.draft !== !!now.draft) {
          session.current?.requestRender();
        }
        return;
      }
      a.raf = requestAnimationFrame(step);
    };
    a.raf = requestAnimationFrame(step);
  };

  // the image point under a viewer position (CSS pixels from its corner)
  // a point in the edit's pane; side by side, a point on the before half is
  // taken as the same point of the image on the after half
  const paneXY = (clientX: number, clientY: number) => {
    const r = (pane.current ?? viewer.current!).getBoundingClientRect();
    const x = clientX < r.left ? clientX - viewer.current!.getBoundingClientRect().left : clientX - r.left;
    return { sx: x, sy: clientY - r.top };
  };

  const imageAt = (sx: number, sy: number) => {
    const f = full.current!, z = viewZ.current, dpr = window.devicePixelRatio || 1;
    const { w, h } = viewport();
    return { ix: center.current.x + ((sx - w / 2 / dpr) * dpr) / (f.w * z),
             iy: center.current.y + ((sy - h / 2 / dpr) * dpr) / (f.h * z) };
  };

  // a zoom asked for before the photo's first frame, which comes fitted and
  // gives the size the zoom needs. `s` is the session just taken on, or the
  // one whose first frame is in
  const zoomAskedEarly = (s: Session) => {
    const z = zoomRef.current;
    if (z === "fit") return;
    if (!full.current) { s.endPadTurn(); return; }
    zoomRef.current = "fit";
    // a first frame that is a quick one leaves the zoom shown to the next
    if (!viewZ.current) { viewZ.current = fitScale(); center.current = { x: 0.5, y: 0.5 }; }
    animateTo(z);
  };
  const setZoom = (z: Zoom) => animateTo(z);

  // the next level in or out from the zoom shown, or being eased to. fit and
  // fill depend on the window, and a small photo's fit can be 100%, so the
  // levels go by scale and one the same as the current is skipped
  const stepZoom = (dir: 1 | -1) => {
    if (!full.current) return;
    const a = anim.current;
    const from = a.raf ? a.target : viewZ.current || scaleFor(zoomRef.current);
    const levels = KEY_ZOOMS.map((z) => ({ z, s: scaleFor(z) })).sort((p, q) => p.s - q.s);
    const next = dir > 0 ? levels.find((l) => l.s > from * 1.001)
                         : levels.reverse().find((l) => l.s < from / 1.001);
    if (next) animateTo(next.z);
  };

  // Refreshes must not restore thumbnails while their Trash job runs.
  const pendingDeletes = useRef(new Set<(image: ImageEntry) => boolean>());
  const folderEdits = useRef(new Set<FolderEdits<ImageEntry>>());
  const activeFolderRead = useRef<{ dir: string; edits: FolderEdits<ImageEntry> } | null>(null);
  const shootingSessions = useShootingSessions();
  // frames taken since the session was started or resumed; not saved
  const [sessionFrames, setSessionFrames] = useState(0);
  const sessionActiveId = shootingSessions.active?.id;
  useEffect(() => { setSessionFrames(0); }, [sessionActiveId]);
  const [reviewDefault, setReviewDefault] = useState(defaultReviewDuration);
  // in focus mode one card at a time: Session's on entering tethering, even
  // with a session left active, and the camera's once one is started or resumed
  const [tetheringOpen, setTetheringOpen] = useState(() => new Set<TetheringSection>(
    !focusMode ? ["session", "camera", "film"] : ["session"]));
  // opens a tethering card the app chose (not a click on its title): alone in
  // focus mode, beside the others otherwise; `close` folds cards that are done
  const showTetheringCard = (id: TetheringSection, close: TetheringSection[] = []) =>
    setTetheringOpen(old => focusMode ? new Set<TetheringSection>([id])
      : new Set<TetheringSection>([...old].filter(card => !close.includes(card) && card !== id).concat(id)));
  const [tetheringHistogramHost, setTetheringHistogramHost] = useState<HTMLDivElement | null>(null);
  const [tetheringFooter, setTetheringFooter] = useState<HTMLDivElement | null>(null);
  const [resumingShooting, setResumingShooting] = useState(false);
  const [captureFolder, setCaptureFolder] = useState<string | null>(null);
  const [captureReady, setCaptureReady] = useState(false);
  const capturePollInFlight = useRef(false);
  const [omRecoveryCheck, setOmRecoveryCheck] = useState(0);
  const [omShooting, setOmShooting] = useState(false);
  const [omCaptureProgress] = useState(() => new Snapshot<CaptureProgress | null>(null));
  const omShotInFlight = useRef(false);
  const updateImages = (next: ImageEntry[]) => {
    next = next.filter((image) => ![...pendingDeletes.current].some((gone) => gone(image)));
    imagesRef.current = next;
    setImages(next);
    const open = next.find((i) => isOpen(i));
    if (open) setOpenCell(open);
  };
  // one photo's fields, in the filmstrip and in the open photo's kept cell
  const patchImages = (patches: ReadonlyMap<number, Partial<ImageEntry>>) => {
    for (const [imgid, fields] of patches)
      for (const edits of folderEdits.current) edits.patch(imgid, fields);
    const update = (photo: ImageEntry) => {
      const fields = patches.get(photo.imgid);
      return fields ? { ...photo, ...fields } : photo;
    };
    updateImages(imagesRef.current.map(update));
    setOpenCell((photo) => photo ? update(photo) : photo);
  };
  const patchImage = (imgid: number, fields: Partial<ImageEntry>) => patchImages(new Map([[imgid, fields]]));

  // the Library panel's cards, each as it was left
  const [leftOpen, setLeftOpen] = useState(() => {
    const open = LEFT_CARDS.filter((id) => {
      const defaultOpen = id === "folders" || id === "savedFilters";
      try {
        const v = settings.get(`immage.${id}.open`);
        return defaultOpen ? v !== "0" : v === "1";
      } catch { return defaultOpen; }
    });
    // focus mode keeps one card open: Folders when it was, else the first
    if (focusMode && open.length > 1) return new Set([open.includes("folders") ? "folders" : open[0]]);
    return new Set(open);
  });
  // focus mode and ⌥ as for the right panel's panels (togglePanel)
  const toggleLeft = (id: LeftCard, alt = false) => setLeftOpen((old) => {
    const solo = focusMode ? !alt && !old.has(id) : alt;
    let next: Set<LeftCard>;
    if (solo) next = new Set(old.has(id) && old.size === 1 ? [] : [id]);
    else { next = new Set(old); if (next.has(id)) next.delete(id); else next.add(id); }
    try { for (const c of LEFT_CARDS) settings.set(`immage.${c}.open`, next.has(c) ? "1" : "0"); } catch { /* not kept */ }
    return next;
  });
  // opens a card the app chose (not a click on its title): alone in focus mode
  const showLeftCard = (id: LeftCard) => setLeftOpen((old) => {
    const next = focusMode ? new Set<LeftCard>([id]) : new Set([...old, id]);
    try { for (const c of LEFT_CARDS) settings.set(`immage.${c}.open`, next.has(c) ? "1" : "0"); } catch { /* not kept */ }
    return next;
  });
  const editingPresetsOpen = leftOpen.has("editingPresets");
  const showModulePresets = editingPresetsOpen || newPreset === "plain";
  useEffect(() => {
    if (!showModulePresets) return;
    let live = true;
    let revision = 0;
    const refresh = () => {
      const request = ++revision;
      void commands.presets("", 0, null, null, null, null).then(({ presets }) => {
        if (live && request === revision) setModulePresets(presets);
      }).catch((error) => {
        if (live && request === revision) setStatus(t("editingPresets.catalogError", { error }));
      });
    };
    refresh();
    window.addEventListener("immage:module-presets-changed", refresh);
    return () => { live = false; window.removeEventListener("immage:module-presets-changed", refresh); };
  }, [showModulePresets]);
  const foldersOpen = leftOpen.has("folders");
  // Lightroom's Include Photos from Subfolders, for every folder shown
  const [includeSub, setIncludeSub] = useState(loadIncludeSubfolders);
  const includeSubRef = useRef(includeSub);
  includeSubRef.current = includeSub;
  // a folder's photos, shown batch by batch as they are read. `again` reads
  // the open folder anew (Refresh): its thumbnails stay, and the list is
  // swapped whole at the end rather than shrinking and growing back.
  // `seen` has the photos listed so far, after each batch. null when the
  // folder could not be read
  const shownGen = useRef(0);
  // the photos "Open in grid" brought from Statistics, in the folder's place until another list shows
  const [statsResult, showStatsPhotos] = useState<{ id: number; title: string; count: number; previousFolder: string | null } | null>(null);
  const statsResultRef = useRef(statsResult);
  const setStatsResult = (r: typeof statsResult) => { statsResultRef.current = r; showStatsPhotos(r); };
  const showFolder = async (dir: string, again = false,
                            seen?: (got: ImageEntry[]) => void, startupFolder?: string): Promise<ImageEntry[] | null> => {
    window.clearTimeout(immichTimer.current);
    setImmich(null);
    setStatsResult(null);
    combined.current?.cancel();
    setFolderIssues([]);
    folderRef.current = dir;
    setFolder(dir);
    // Startup may try several folders while a share is offline. Keep the
    // saved destination so the next launch can try it again.
    if (!again) {
      if (!startupFolder) saveLibrary({ current: dir, searching: false });
      setSaveFolderPosition(!startupFolder || dir === startupFolder);
      shownGen.current++;
      loader.current!.clear();
      editedPreviews.clear();
      setExpandedStacks(new Set());
      // Browse the chosen folder until Find is reopened.
      restoreSearchScope.current = true;
      const fs = folderSearch(immichFormRef.current);
      immichFormRef.current = fs; setImmichForm(fs);
      showSkip(false);
      // the last folder's photos go at once: listing a folder on a network
      // share can take seconds before its first batch
      updateImages([]);
      setFolderSource(null);
    }
    // the photos in the order they were read, sorted and shown together:
    // sorting and drawing a 140,000-photo folder at every batch of a few
    // photos froze the page for minutes, so after the first batch they show
    // at most every few times the last showing took (`cost`), within 150 ms
    // to 2 s
    const read: ImageEntry[] = [];
    // this read's, until it ends or another read takes over
    const reading = new Map<number, ImageEntry>();
    readingById.current = reading;
    let files: string[] = [];
    let listed = false;
    let known: Known[] = [];
    let source: FolderSource | null = null;
    let progress = { done: 0, total: 0 };
    let timer = 0, dirty = false, newPhotos = false, shownAt = 0, cost = 0;
    const show = () => {
      timer = 0;
      if (!dirty || immichRef.current || statsResultRef.current) return;
      dirty = false;
      const start = performance.now();
      if (!again && newPhotos) {
        const got = byCaptureTime(edits.apply(read));
        updateImages(got);
        seen?.(got);
      }
      newPhotos = false;
      setReading({ ...progress, files: again ? [] : files, listed, known });
      requestAnimationFrame(() => { shownAt = performance.now(); cost = shownAt - start; });
    };
    const edits = new FolderEdits<ImageEntry>();
    const activeRead = { dir, edits };
    activeFolderRead.current = activeRead;
    folderEdits.current.add(edits);
    try {
      setReading({ done: 0, total: 0, files, listed, known });
      let skipped: string[] = [];
      const list = await openFolder(dir, includeSubRef.current, [...hiddenRef.current], (batch, done, total, all, last, syncedThumbnails) => {
        // an Immich search or Statistics' photos took the filmstrip while this was read
        if (immichRef.current || statsResultRef.current) return;
        // a refresh's photos are on show already
        if (last && !again) {
          known = last;
          knownRef.current = last;
          loader.current!.requestKnown(byCaptureTime(known), syncedThumbnails);
          // the last read's photos, from the cache: enough to show the window
          if (known.length) signalReady();
          if (known.length) onKnown.current?.(known);
        }
        if (all) {
          files = all;
          listed = true;
        }
        for (const image of batch) {
          read.push(image);
          // the first one read of an imgid wins
          if (!reading.has(image.imgid)) reading.set(image.imgid, image);
        }
        if (batch.length) newPhotos = true;
        loader.current!.request(batch.map((i) => i.imgid));
        progress = { done, total };
        dirty = true;
        if (!timer) {
          const wait = shownAt + Math.min(2000, Math.max(150, cost * 4)) - performance.now();
          timer = window.setTimeout(show, Math.max(0, wait));
        }
      }, (from) => {
        if (immichRef.current || statsResultRef.current) return;
        source = from;
        setFolderSource(from);
      }, names => { skipped = names; });
      if (immichRef.current || statsResultRef.current) return list;
      setReading(null);
      const sorted = byCaptureTime(edits.apply(list));
      const affected = new Map<string, string>();
      for (const photo of sorted) if (photo.metadata_incomplete) affected.set(photo.path, photo.filename);
      setFolderIssues([
        { key: "app.status.incompleteMetadata", names: [...affected.values()] },
        { key: "app.status.skippedFiles", names: skipped },
      ].filter(group => group.names.length));
      updateImages(sorted);
      // the server did not answer: say the photos are the local copy
      const shown = source as FolderSource | null;
      if (shown?.localCopy) {
        setStatus(t("app.status.localCatalog", {
          time: shown.syncedAt ? formatDate(shown.syncedAt * 1000, { dateStyle: "medium", timeStyle: "short" }) : "-",
        }));
      }
      if (!again) saveLibrary({ recent: [dir, ...(loadLibrary().recent ?? []).filter((d) => d !== dir)].slice(0, 10) });
      return sorted;
    } catch (e) {
      // another folder was opened meanwhile, and shows its own progress
      if (String(e) === "superseded") return [];
      setReading(null);
      if (String(e).startsWith("morfphoto-unavailable:")) {
        // neither the server nor a local copy can list it, and the share is not read instead
        setStatus(t("app.status.morfphotoUnavailable", { path: dir }));
      } else if (String(e).startsWith("Reading photos timed out")) {
        setStatus(t("app.status.error", { error: metadataErrorText(e) }));
      } else if (!(await commands.pathExists(dir))) {
        updateImages([]);
        setFolderRefresh((n) => n + 1);
        setStatus(t("app.status.folderNotFound", { path: dir }));
      } else setStatus(t("app.status.error", { error: metadataErrorText(e) }));
      return null;
    } finally {
      // a showing still to come would put back the progress the end cleared
      window.clearTimeout(timer);
      folderEdits.current.delete(edits);
      if (readingById.current === reading) readingById.current = null;
      if (activeFolderRead.current === activeRead) activeFolderRead.current = null;
    }
  };

  const publishCaptures = useRef<(dir: string, batch: ImageEntry[]) => void>(() => {});
  publishCaptures.current = (dir, batch) => {
    if (folderRef.current !== dir || immichRef.current || statsResultRef.current) return;
    const existing = new Set(imagesRef.current.map((image) => image.imgid));
    const reading = activeFolderRead.current;
    if (reading?.dir === dir) reading.edits.addArrivals(batch);
    const added = batch.filter((image) => !existing.has(image.imgid));
    if (added.length) {
      updateImages(byCaptureTime([...imagesRef.current, ...added]));
      loader.current!.request(added.map((image) => image.imgid));
    }
  };
  const captureAvailable = !immich && !folderSource;
  useEffect(() => {
    if (!captureFolder) return;
    if (folder !== captureFolder || !captureAvailable) {
      setCaptureFolder(null);
      setCaptureReady(false);
      return;
    }
    let stopped = false;
    let timer = 0;
    let seen: Set<string> | null = null;
    const pending = new Set<string>();
    const active = () => !stopped && folderRef.current === captureFolder
      && !immichRef.current && !folderSourceRef.current;
    const poll = async () => {
      if (!active()) return;
      if (capturePollInFlight.current) {
        timer = window.setTimeout(poll, 1000);
        return;
      }
      capturePollInFlight.current = true;
      let delay = 1000;
      const batch: ImageEntry[] = [];
      try {
        const paths = await commands.captureCandidates(captureFolder);
        if (!active()) return;
        if (!seen) {
          seen = new Set(paths);
          setCaptureReady(true);
          return;
        }
        const present = new Set(paths);
        for (const path of pending) if (!present.has(path)) pending.delete(path);
        for (const path of paths) if (!seen.has(path)) pending.add(path);
        // Rotate incomplete files through the bounded batch so they cannot
        // prevent later files from being checked.
        for (const path of [...pending].slice(0, 8)) {
          pending.delete(path);
          pending.add(path);
          const { images } = await commands.registerCapture(path, true);
          if (!active()) return;
          if (!images.length) continue;
          pending.delete(path);
          seen.add(path);
          batch.push(...images);
        }
      } catch (error) {
        if (!active()) return;
        console.warn("Capture folder watch", error);
        setStatus(t("app.library.captureWatchFailed"));
        delay = 5000;
      } finally {
        capturePollInFlight.current = false;
        if (active()) {
          if (batch.length) publishCaptures.current(captureFolder, batch);
          timer = window.setTimeout(poll, delay);
        }
      }
    };
    timer = window.setTimeout(poll, 0);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [captureFolder, folder, captureAvailable]);

  const resumeShooting = async (entry: ShootingSession) => {
    shootingSessions.activate(entry);
    setSessionFrames(0);
    // the session is set up: fold it and show the camera's controls
    showTetheringCard("camera", ["session"]);
    if (captureReady && captureFolder === entry.destination && folder === entry.destination && captureAvailable) return;
    setCaptureReady(false);
    setCaptureFolder(null);
    setResumingShooting(true);
    try {
      const listed = folder !== entry.destination || !captureAvailable
        ? await showFolder(entry.destination) : [];
      if (listed && folderRef.current === entry.destination && !immichRef.current && !folderSourceRef.current) {
        setCaptureFolder(entry.destination);
      }
    } finally {
      setResumingShooting(false);
    }
  };

  const captureEditsKey = (folder: string, filename: string) =>
    `immage.captureEdits:${folder.replaceAll("\\", "/").replace(/\/+$/, "")}/${filename}`;
  // `collect`: a shot made with the camera's own shutter, which the camera holds, is saved the same way; null when
  // the camera holds none after all
  const takeOmPhoto = async (crop: CropRect | null, collect = false) => {
    if (omShotInFlight.current || !captureReady || !captureAvailable
      || !captureFolder || folderRef.current !== captureFolder || immichRef.current || folderSourceRef.current) return;
    const entry = shootingSessions.active;
    if (!shootingSessions.isCurrent(entry) || (entry && entry.destination !== captureFolder)) return;
    const camera = cameraRef;
    if (!camera) return;
    const destination = captureFolder;
    omShotInFlight.current = true;
    setOmShooting(true);
    omCaptureProgress.set(null);
    let active = true;
    try {
      const progress = new Channel<CaptureProgress>();
      progress.onmessage = event => { if (active) omCaptureProgress.set(event); };
      const saved = await commands.cameraCapture(destination, camera,
        entry ? { pattern: entry.pattern, sequence: entry.sequence } : null, collect, progress);
      if (entry) setSessionFrames(count => count + 1);
      if (entry && saved.nextSequence !== null) shootingSessions.advance(entry, saved.nextSequence);
      // a reference frame converts the shot and crops it where the live
      // view guide does not; a calibration from before reference frames does not
      const reference = entry?.filmScanning && fileKind(saved.filename) === "RAW" && isReference(entry.calibration)
        ? entry.calibration : undefined;
      const shotCrop = crop ?? reference?.crop ?? null;
      if (shotCrop || reference) {
        settings.set(captureEditsKey(destination, saved.filename), JSON.stringify({ crop: shotCrop, calibration: reference }));
        await settings.flush();
      }
      setStatus(t("app.library.omSaved", { folder: destination }));
      return saved.filename;
    } catch (error) {
      // busy: the camera tells again
      if (collect && ["nothing", "busy"].includes(String(error))) return null;
      const messages: Record<string, string> = {
        busy: "app.library.omPreviewBusy",
        recovery: "app.library.omPreviewRecovery",
        destination: "app.library.omDestination",
        settings: camera.driver === "Gphoto" ? "app.tethering.gphotoCaptureFailed" : "app.library.omSettings",
        connect: "app.library.omConnect",
        usbMode: "prefs.tethering.usbMode",
        usbDriver: "prefs.tethering.usbDriver",
        usbPermission: "prefs.tethering.usbPermission",
        usbHeld: "prefs.tethering.usbHeld",
        unsupported: camera.driver === "Gphoto" ? "app.tethering.gphotoCaptureFailed"
          : camera.connection.kind === "usb" ? "prefs.tethering.usbUnsupported" : "app.library.omUnsupported",
        rawDisabled: "app.library.omRawRequired",
        singleShotRequired: "app.library.omSingleRequired",
        shortExposureRequired: "app.library.omExposureRequired",
        noRaw: "app.library.omNoRaw",
        pendingTransfer: "app.library.omPendingTransfer",
        jpegOnly: "app.tethering.jpegOnlySaved",
        ambiguous: "app.library.omAmbiguous",
        releaseUnconfirmed: "app.library.omReleaseUnconfirmed",
        save: "app.library.omSaveFailed",
        naming: "app.shooting.invalidNaming",
        sequence: "app.shooting.unavailableSequence",
      };
      if (String(error) === "recovery") setOmRecoveryCheck(check => check + 1);
      throw new Error(t(messages[String(error)] ?? (camera.driver === "Gphoto"
        ? "app.tethering.gphotoCaptureFailed" : "app.library.omUncertain")));
    } finally {
      active = false;
      omCaptureProgress.set(null);
      omShotInFlight.current = false;
      setOmShooting(false);
    }
  };

  const prepareOmCapture = async (filename: string): Promise<{ converted: boolean } | void> => {
    if (!captureFolder || folderRef.current !== captureFolder || !tetherPanelRef.current) return;
    const key = captureEditsKey(captureFolder, filename);
    const hasEdits = Boolean(settings.get(key));
    const generation = openGen.current;
    try {
      const path = `${captureFolder.replace(/[\\/]+$/, "")}/${filename}`;
      const existing = imagesRef.current.find(image => image.filename === filename && !image.version);
      const photo = existing ?? (await commands.registerCapture(path, false)).images.find(image => !image.version);
      if (!photo || generation !== openGen.current || folderRef.current !== captureFolder || !tetherPanelRef.current) return;
      if (!hasEdits) {
        publishCaptures.current(captureFolder, [photo]);
        if (fileKind(filename) !== "RAW" && shootingSessions.active?.filmScanning
          && isReference(shootingSessions.active.calibration)) return { converted: false };
        return;
      }
      if (!await openFile(photo.path, photo.imgid, false, undefined, undefined, true)) return { converted: false };
      const converted = session.current?.imgid === photo.imgid && session.current.values.neg_on === 1;
      // Publish after saving so capture review can render the edited image.
      const updated = (await commands.meta(photo.imgid)).image;
      publishCaptures.current(captureFolder, [updated]);
      return { converted };
    } catch (error) {
      setStatus(t("app.status.error", { error: metadataErrorText(error) }));
      return { converted: false };
    }
  };

  // the local copy of the catalog changed under the open folder (the sync
  // committed rows in its directory): read it again, once a burst of pages
  // has settled and no read or search is using the grid
  const showFolderRef = useRef(showFolder);
  showFolderRef.current = showFolder;
  useEffect(() => {
    let timer = 0;
    const off = listen<MirrorChange>("mirror-changed", ({ payload }) => {
      if (!mirrorChangeTouches(folderRef.current, includeSubRef.current, folderSourceRef.current?.root ?? null, payload)) return;
      window.clearTimeout(timer);
      let tries = 0;
      const run = () => {
        const dir = folderRef.current;
        if (!dir || immichRef.current) return;
        if (readingRef.current && tries++ < 8) { timer = window.setTimeout(run, 1500); return; }
        void showFolderRef.current(dir, true);
      };
      timer = window.setTimeout(run, 1500);
    });
    return () => { window.clearTimeout(timer); void off.then((f) => f()); };
  }, []);

  type SearchQuery = { form: ImmichSearch; filters: Filter; folder: string; recursive: boolean; seed?: SimilarSeed };
  const combined = useRef<ReturnType<typeof createCombinedSearchCoordinator<SearchQuery, { local: ImageEntry; immich: ImageEntry }>> | null>(null);
  if (!combined.current) combined.current = createCombinedSearchCoordinator<SearchQuery, { local: ImageEntry; immich: ImageEntry }>({
    sources: {
      local: (q, next, signal) => localSearch(q.form, q.filters, q.folder, q.recursive, next, signal, q.seed, [...pendingSearchMetadata.current]),
      immich: async (q, next, signal) => {
        const f = q.filters;
        // a People filter Immich cannot answer (facesFilter.ts `immichAnswers`) shows no Immich photos rather than all
        if (!remoteFieldsKnown(f) || hasCaptureTime(f) || (f.gps && f.gps !== "any") || hasGeometry(f) || hasTextQuery(f) || !immichAnswers(f.people))
          return { items: [], next: null };
        const page = await searchImmichPage(q.form, next);
        if (signal.aborted) throw new Error("Search cancelled");
        return { items: page.entries.filter(i => passes(i, f)), next: page.next };
      },
    },
    verifiedIdentity: searchIdentity,
    prefer: preferSearchEntry,
    restartOn: (source, error) => source === "local" && indexChanged(error),
    onUpdate: state => {
      const q = state.query as SearchQuery | null;
      if (!q) return;
      const sources = Object.entries(state.sources);
      const busy = sources.some(([, v]) => v.status === "searching");
      const next = sources.some(([, v]) => v.next) ? "more" : null;
      const entries = searchEntries(state.results, imagesRef.current,
        (cell) => selectionRef.current.has(cell.imgid) || isOpen(cell));
      const list = preserveSearchEntries(entries, imagesRef.current);
      updateImages(list);
      loader.current?.request(list.map(i => i.imgid));
      setImmich({ search: q.form, next, busy });
      const errors = sources.filter(([, v]) => v.error).map(([name, v]) => `${name}: ${indexChanged(v.error) ? t("app.status.searchIndexChanged") : similarUnavailable(v.error) ? t("app.status.similarUnavailable") : String(v.error)}`);
      setStatus(t("app.status.searchResults", { count: list.length.toLocaleString(), more: next ? "+" : "", busy: busy ? t("app.status.searchBusy") : "", errors: errors.length ? t("app.status.searchErrors", { errors: errors.join("; ") }) : "" })
        + (skipRef.current && skippedNote(reach(q.form, !!immichBaseRef.current)) ? ` ${t(skippedNote(reach(q.form, !!immichBaseRef.current))!)}` : ""));
    },
  });
  useEffect(() => () => combined.current?.cancel(), []);
  const searchImmich = async (q: ImmichSearch, more = false, seed?: SimilarSeed, filters?: Filter) => {
    if (more) {
      await Promise.allSettled((["local", "immich"] as const).map(source => combined.current!.loadMore(source)));
      return;
    }
    thumbError.current = false;
    setStatsResult(null);
    loader.current!.clear();
    editedPreviews.clear();
    setReading(null);
    setExpandedStacks(new Set());
    setGrid(true);
    // Immich not available: the local part only (reach.skipped)
    const avail = !!immichBaseRef.current;
    const enabled: ("local" | "immich")[] = !avail || q.source === "local" ? ["local"]
      : q.source === "immich" ? ["immich"] : ["local", "immich"];
    const f = filters ?? filterRef.current;
    saveLibrary({ searching: true });
    await combined.current!.search({ form: effectiveSearch(q, smartAvailable(clipReadyRef.current, avail, remoteClipRef.current)), filters: effectiveFilter({ search: q, filter: f }, avail), folder: folderRef.current ?? "", recursive: includeSubRef.current, seed }, enabled);
  };

  const showSimilar = async (hit: ImageEntry) => {
    try {
      // an Immich result is not on disk unless its file is on this computer: it
      // is ranked by Immich, and by the others only from that file
      const path = isRemote(hit) ? hit.remote?.localPath ?? undefined : hit.path;
      const variant = hit.localIndex?.variantId ?? (path ? await commands.localSearchSeed(path, hit.version ?? 0) : null);
      const q = similarSearch(immichFormRef.current);
      restoreSearchScope.current = false;
      immichFormRef.current = q; setImmichForm(q); storeSearch(q);
      window.clearTimeout(immichTimer.current);
      await searchImmich(q, false, { imageVariant: variant ?? undefined, path, immichAsset: hit.remote?.assetId });
    } catch (e) { setStatus(t("app.status.similarPhotosError", { error: e })); }
  };

  // a photo picked in the filmstrip. an Immich result opens the external
  // library's file when it is on this computer, else the original downloaded
  // first; from then on the cell is that file, the engine's like any other
  const resolving = useRef(new Set<number>());
  const openEntry = async (i: ImageEntry) => {
    if (isVideo(i)) return false;
    // a photo on an offline drive is listed from the local copy of the
    // catalog, not opened
    if (!isRemote(i) && isOffline(i.path, folderSourceRef.current)) {
      setStatus(t("app.status.photoOffline", { name: i.filename }));
      return false;
    }
    if (!isRemote(i)) return openFile(i.path, i.imgid);
    // a double click opens the cell twice, once for each of its clicks. the
    // second would find the first's open under way, take the session before
    // it for this photo's and give the cell its id, so the first's own id
    // never reached the cell and the open photo had no cell
    if (resolving.current.has(i.imgid)) return false;
    resolving.current.add(i.imgid);
    try {
      let resolved: Awaited<ReturnType<typeof resolve>> | undefined;
      const openedPhoto = await openFile(i.path, null, false, undefined, {
        previewId: i.imgid,
        resolvePath: async () => {
          setStatus(i.remote?.localPath ? t("app.status.immichOpening") : t("app.status.immichDownloading"));
          resolved = await resolve(i);
          return resolved.path;
        },
      });
      const s = session.current;
      if (!openedPhoto || !resolved || !s || currentRef.current?.path !== resolved.path
          || currentRef.current.imgid !== s.imgid) return false;
      const { path, downloaded } = resolved;
      const m = await commands.meta(s.imgid).then((x) => x.image).catch(() => null);
      if (session.current !== s) return false;
      const opened: Partial<ImageEntry> = m ? { rating: m.rating, rejected: m.rejected, labels: m.labels, edited: m.edited,
                                               width: m.width, height: m.height, exif: m.exif, keywords: m.keywords,
                                               metadata: m.metadata, location: m.location, version: m.version, copy: m.copy,
                                               metadata_incomplete: m.metadata_incomplete,
                                               metadata_incomplete_fields: m.metadata_incomplete_fields }
        : { metadata_incomplete: true };
      updateImages(imagesRef.current.map((x) => (x.imgid === i.imgid
        ? { ...x, ...opened, imgid: s.imgid, path, remote: { ...i.remote!, localPath: downloaded ? null : path } }
        : x)));
      setSelection(new Set([s.imgid]));
      loader.current!.request([s.imgid], true);
      return true;
    } catch (e) {
      setStatus(t("app.status.immichError", { error: e }));
      return false;
    } finally {
      resolving.current.delete(i.imgid);
    }
  };

  // the folder dialog does not block the page: each click on Add folder (the
  // button, the File menu, Statistics) would open another
  const addFolderOpen = useRef(false);
  const addFolder = async () => {
    if (addFolderOpen.current) return;
    addFolderOpen.current = true;
    let dir: string | string[] | null;
    try {
      dir = await open({ directory: true });
    } finally {
      addFolderOpen.current = false;
    }
    if (typeof dir !== "string") return;
    const next = folders.includes(dir) ? folders : [...folders, dir];
    setFolders(next);
    saveLibrary({ folders: next });
    unhide(dir);
    if (indexOnly) showIndexOnly(false);
    void showFolder(dir);
    setGrid(true);
  };

  const removeRoots = (roots: string[]) => {
    const next = foldersRef.current.filter((path) => !roots.includes(path));
    const leavesTree = (path: string) =>
      roots.some((root) => within(path, root)) && !next.some((root) => within(path, root));
    const nextHidden = new Set([...hiddenRef.current].filter((path) => !leavesTree(path)));
    const nextExpanded = new Set([...expandedRef.current].filter((path) => !leavesTree(path)));
    foldersRef.current = next;
    hiddenRef.current = nextHidden;
    expandedRef.current = nextExpanded;
    setFolders(next);
    setHidden(nextHidden);
    setExpanded(nextExpanded);
    const active = folderRef.current;
    saveLibrary({
      folders: next, hidden: [...nextHidden], expanded: [...nextExpanded],
      ...(active && leavesTree(active) ? { current: null } : {}),
    });
  };

  // a listed folder leaves the list; a subfolder is hidden from the tree
  const removeFolder = (dir: string) => {
    if (foldersRef.current.includes(dir)) {
      removeRoots([dir]);
      return;
    }
    const nextHidden = new Set(hiddenRef.current).add(dir);
    hiddenRef.current = nextHidden;
    setHidden(nextHidden);
    saveLibrary({ hidden: [...nextHidden], ...(dir === folder ? { current: null } : {}) });
    setExpandedTo(new Set([...expandedRef.current].filter((p) => !within(p, dir))));
    // the grid showing it among a parent's photos reads that parent again
    if (folder && folder !== dir && includeSub && within(dir, folder) && !immich) void showFolder(folder, true);
  };

  // what the Folders list shows of the Library Index (catalogUi.tsx)
  const indexUi = useCatalogUi({
    folders, expanded, indexOnly, cardOpen: foldersOpen, onMessage: setStatus,
    openFolder: (d) => { void showFolder(d); setGrid(true); },
    keepListed: (d) => {
      if (foldersRef.current.some((r) => within(d, r))) return;
      const next = [...foldersRef.current, d];
      foldersRef.current = next;
      setFolders(next);
      saveLibrary({ folders: next });
    },
    unlist: (d) => removeFolder(d),
  });
  // the folders at the top of the list, an indexed one that was never added included
  const listedRoots = [...foldersRef.current, ...indexUi.volumePaths];
  const showIndexOnly = (on: boolean) => { setIndexOnly(on); saveLibrary({ indexOnly: on }); };
  // read again every few seconds, for the drive headings' dots: a share
  // that comes back has its folders' subfolders read again
  useEffect(() => {
    let stale = false;
    const read = () => void commands.folderVolumes(indexUi.volumePaths).then((list) => {
      if (stale) return;
      const next = new Map<string, Volume>();
      let back = false;
      for (const v of list) {
        const seen = volumesRef.current.get(v.path);
        if (v.online && seen?.online === false) back = true;
        // an offline drive keeps what was learned while it answered, unless
        // the reply names another mount: an unmounted share's own root. an
        // indexed folder keeps its drive's heading all the same
        const keep = !v.online && seen && (!v.mount || v.mount === seen.mount || isIndexed(v.path));
        next.set(v.path, keep ? { ...seen, online: false } : v);
      }
      // an indexed folder's drive is asked about once the index has answered: its last one is kept until then
      if (!indexUi.loaded) for (const [p, v] of volumesRef.current) if (!next.has(p)) next.set(p, v);
      if (JSON.stringify([...next]) === JSON.stringify([...volumesRef.current])) return;
      setVolumes(next);
      saveLibrary({ volumes: Object.fromEntries(next) });
      if (back) setFolderRefresh((n) => n + 1);
    });
    read();
    const timer = setInterval(read, 10000);
    return () => { stale = true; clearInterval(timer); };
  }, [indexUi.volumePaths, indexUi.loaded, folderRefresh]);

  // a folder into the library: inside a listed folder, the tree opens down
  // to it; otherwise it is listed itself. its subfolders are read again
  const addPathToLibrary = (dir: string) => {
    unhide(dir);
    // the list must show it: Index only lists the indexed folders alone
    if (indexOnly) showIndexOnly(false);
    const root = listedRoots.find((r) => within(dir, r));
    if (!root) {
      const next = [...foldersRef.current, dir];
      foldersRef.current = next;
      setFolders(next);
      saveLibrary({ folders: next });
    } else {
      const open = new Set(expandedRef.current);
      for (let p = parentDir(dir); within(p, root); p = parentDir(p)) {
        open.add(p);
        if (p === root) break;
      }
      expandedRef.current = open;
      setExpandedTo(open);
    }
    setFolderRefresh((n) => n + 1);
  };

  const importImmichParent = (path: string) => {
    const dir = parentDir(path);
    window.clearTimeout(immichTimer.current);
    addPathToLibrary(dir);
    showLeftCard("folders");
    setLayout((old) => ({ ...old, left: true }));
    setGrid(true);
    void showFolder(dir);
  };

  // opens the drive heading a listed folder is under
  const unfoldDrive = (root: string | undefined) => {
    const mount = root ? volumes.get(root)?.mount : undefined;
    if (!mount || !foldedVolumes.has(mount)) return;
    const next = new Set(foldedVolumes);
    next.delete(mount);
    setFoldedVolumes(next);
    saveLibrary({ foldedVolumes: [...next] });
  };

  const showInLibrary = (target: LibraryJumpTarget) => {
    window.clearTimeout(immichTimer.current);
    addPathToLibrary(target.dir);
    unfoldDrive(listedRoots.find((r) => within(target.dir, r)));
    showLeftCard("folders");
    setLayout((old) => ({ ...old, left: true }));
    setFolderRevealKey((k) => k + 1);
    // the saved search's half too, or the next launch filters this folder again
    const cleared = withFilter({ search: immichFormRef.current, filter: filterRef.current }, NO_FILTER);
    immichFormRef.current = cleared.search; setImmichForm(cleared.search);
    filterRef.current = cleared.filter; setFilter(cleared.filter);
    storeSearch(cleared.search);
    setGrid(true);

    const wantGen = shownGen.current + 1;
    const selectMatch = (list: ImageEntry[]) => {
      if (shownGen.current !== wantGen || immichRef.current) return;
      const match = findTargetEntry(list, target.path, target.version);
      if (!match) return;
      if (stackPairs) {
        const files = stackGroups(list).map(groupFiles)
          .find((group) => group.some((p) => p.imgid === match.imgid));
        // behind the cover, the filters being clear
        if (files && files[0].imgid !== match.imgid) {
          const key = stackGroupKey(files);
          setExpandedStacks((prev) => (prev.has(key) ? prev : new Set([...prev, key])));
        }
      }
      pickAnchor.current = match.imgid;
      setSelection(new Set([match.imgid]));
      setThumbRevealKey((k) => k + 1);
    };

    void showFolder(target.dir, false, (got) => selectMatch(got)).then((sorted) => {
      if (sorted) selectMatch(sorted);
    });
  };

  // the importer's Immich buttons open Preferences there; stable, as the
  // importer keeps it
  const openImmichPrefs = useCallback(() => setPrefsOpen("immich"), []);
  const openEditingMode = useCallback(() => setPrefsOpen("general"), []);
  // an import landed: its destination joins the library (or the listed
  // folder holding it opens down to it), so the new folders show
  const importDone = (r: ImportResult) => {
    if (r.root && r.summary.imported > 0) addPathToLibrary(r.root);
  };
  // "Show in Immage": back to the editor, on the first photo imported (the
  // oldest), in its folder; with nothing new copied, the folder most files
  // were found in
  const statsFolder = useStatsFolder();
  // People: its status and events, Find's People row's photo sets, and the open folder's photo count, which is
  // the scan line's "of M" when People covers one folder
  useEffect(() => startPeople(), []);
  // a People filter's paths arrive after the filter is set (the list is filtered again then), and are asked for
  // again after a change to the faces makes the kept ones stale
  const faceSetsVersion = useFaceSetsVersion();
  useEffect(() => { wantFaceSets(filter.people); }, [filter.people, faceSetsVersion]);
  const localCount = useMemo(() => images.filter((i) => !isRemote(i)).length, [images]);
  useEffect(() => { setScanFolderTotal(folder, reading ? 0 : localCount); }, [folder, localCount, reading]);
  // leaving the grid leaves People, so G comes back to the grid
  useEffect(() => { if (!grid && peopleState().on) setPeopleOn(false); }, [grid]);
  // whether the photo, not the grid, was showing when Statistics opened: closing it goes back there
  const statsFromPhoto = useRef(false);
  /** Statistics in the grid's place: a folder, the whole library (null), or as it was left */
  const openStats = (dir?: string | null) => {
    if (croppingRef.current) return;
    if (dir !== undefined) showStatsFolder(dir);
    if (statsOpenRef.current) return;
    statsFromPhoto.current = !gridRef.current;
    setPeopleOn(false);
    if (rightMode === "print" || rightMode === "map") setRightMode("adjust");
    cropRequestRef.current++;
    gridRef.current = true;
    statsOpenRef.current = true;
    showGrid(true);
    setStatsOpen(true);
  };
  const openStatsRef = useRef(openStats);
  openStatsRef.current = openStats;
  const clearStatsResult = () => {
    const prev = statsResultRef.current?.previousFolder ?? null;
    setStatsResult(null);
    if (prev) {
      void showFolder(prev);
    } else {
      shownGen.current++;
      loader.current?.clear();
      setSelection(new Set());
      updateImages([]);
    }
  };
  const closeStats = () => {
    if (statsResultRef.current) {
      clearStatsResult();
      setStatsOpen(false);
      return;
    }
    if (statsFromPhoto.current && session.current) setGrid(false);
    else setStatsOpen(false);
  };
  // Statistics' "Open in grid": the photos its filter matched, shown as search results are. The Rust side
  // turns the handles into entries (stats_grid_entries); a photo then opens by its handle as a search hit does
  const showStatsResult = async (ids: string[], title: string) => {
    if (!ids.length) return;
    const gen = ++shownGen.current;
    try {
      const { entries: list } = await gridEntries(ids, (h) => commands.statsGridEntries(h));
      if (gen !== shownGen.current) return;
      if (!list.length) { setStatus(t("app.status.statsEmpty")); return; }
      const previousFolder = folderRef.current ?? statsResultRef.current?.previousFolder ?? null;
      combined.current?.cancel();
      window.clearTimeout(immichTimer.current);
      setImmich(null);
      loader.current?.clear();
      setReading(null);
      setSelection(new Set());
      // not a folder's: nothing about one applies to them (its index note, its culling review, its place in the grid)
      folderRef.current = null;
      setFolder(null);
      setFolderSource(null);
      setStatsResult({ id: gen, title, count: list.length, previousFolder });
      setGrid(true);
      updateImages(list);
    } catch (e) {
      if (gen === shownGen.current) setStatus(t("app.status.error", { error: metadataErrorText(e) }));
    }
  };
  const showImported = (r: ImportResult) => {
    setImportOpen(false);
    const first = r.files[0];
    const target = first ? parentDir(first)
      : Object.entries(r.dirs).sort((a, b) => b[1] - a[1])[0]?.[0] ?? r.root;
    if (!target) return;
    if (r.root) addPathToLibrary(r.root);
    addPathToLibrary(target);
    void showFolder(target).then((list) => {
      const photo = list?.find((i) => i.path === first) ?? list?.[0];
      if (photo) void openFile(photo.path);
    });
  };

  // a photo handed over from outside (the command line, or macOS's open
  // and Finder): its folder is shown and kept in the list, and the photo
  // opens at once, beside the folder read: a large folder, or one on a
  // network share, can take minutes to reach it
  const openLaunched = async (path: string) => {
    const dir = parentDir(path);
    addPathToLibrary(dir);
    const reading = showFolder(dir);
    if (!(await openFile(path))) setStatus(t("app.status.notOpenable", { path }));
    await reading;
  };

  // files dragged onto the window from Finder or Explorer: folders join the
  // library and the first shows as a grid; otherwise the first photo opens,
  // as one handed over does. the import screen is left alone
  const [dropping, setDropping] = useState(false);
  const dropped = async (paths: string[]) => {
    const kinds = await Promise.all(paths.map((path) => commands.pathKind(path)));
    const dirs = paths.filter((_, i) => kinds[i] === "dir");
    if (dirs.length) {
      for (const d of dirs) addPathToLibrary(d);
      void showFolder(dirs[0]);
      setGrid(true);
      return;
    }
    const file = paths.find((_, i) => kinds[i] === "file");
    if (!file) return;
    setGrid(false);
    await openLaunched(file);
  };
  const droppedRef = useRef(dropped);
  droppedRef.current = dropped;
  useEffect(() => {
    const off = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (importOpenRef.current || statsOpenRef.current || booksOpenRef.current) { setDropping(false); return; }
      if (payload.type === "enter" || payload.type === "over") setDropping(true);
      else setDropping(false);
      if (payload.type === "drop" && draggingOut(payload.paths)) { setDropping(false); return; }
      if (payload.type === "drop" && payload.paths.length) void droppedRef.current(payload.paths);
    });
    const offOut = listen("drag-out-done", () => finishDragOut());
    return () => { void off.then((f) => f()); void offOut.then((f) => f()); };
  }, []);

  addFolderRef.current = addFolder;

  // the application menus: a drawn strip on Windows and Linux, the native
  // menu bar on macOS; both run the same actions as the keys
  const disabledMenuActionsRef = useRef<ReadonlySet<ActionId>>(new Set());
  const runMenuAction = useCallback((id: ActionId) => {
    // quitting waits for a batch by itself
    if (id !== "quit" && (pastingRef.current || disabledMenuActionsRef.current.has(id))) return;
    const el = document.activeElement as HTMLInputElement | null;
    if (fieldKeeps(el, "a")) {
      const editing = ["undo", "redo", "select-all", "cut", "copy", "paste"];
      if (editing.includes(id)) {
        if (id === "undo") document.execCommand("undo");
        else if (id === "redo") document.execCommand("redo");
        else if (id === "select-all") el?.select?.();
        else menuActionsRef.current[id]?.();
        return;
      }
    }
    if (document.querySelector(MODAL_OPEN) && id !== "quit" && id !== "about" && id !== "user-guide") return;
    if (importOpenRef.current && !["import", "preferences", "shortcuts", "quit", "about", "user-guide"].includes(id)) return;
    if (booksOpenRef.current && (id === "undo" || id === "redo")) {
      // the book editor's Undo, unless a text field has the keyboard (the WebView undoes its typing)
      const el = document.activeElement;
      if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) window.dispatchEvent(new CustomEvent("books-menu", { detail: id }));
      return;
    }
    if (booksOpenRef.current && !BOOKS_ACTIONS.has(id)) return;
    if (statsOpenRef.current && !STATS_ACTIONS.has(id)) return;
    const last = lastKeyActionRef.current;
    if (last && last.id === id && performance.now() - last.t < 150) return;
    menuActionsRef.current[id]?.();
  }, []);
  useEffect(() => {
    if (!IS_MAC) return;
    const off = listen<string>("menu", (e) => runMenuAction(e.payload as ActionId));
    return () => { void off.then((f) => f()); };
  }, [runMenuAction]);

  // the engine's supervision (Rust's engine-state): a wait past its deadline
  // offers Wait and Restart; a restart gives a new engine with an empty
  // library, so the page reads the folder, the soft proof, the open photo and
  // the Before view into it again, in that order. the undo history is lost
  const engine = useRef<EngineState>(ENGINE_START);
  // OpenCL device state is static for the lifetime of an engine process; cached
  // per engine epoch so photo switches do not contend on the engine lock
  const openclStatusRef = useRef<Awaited<ReturnType<typeof commands.openclStatus>> | null>(null);
  const knownKeywordsLoadedRef = useRef(false);
  const [engineNotice, setEngineNotice] = useState<EngineNotice>(null);
  // the last background save's failure, until a save works
  const [saveError, setSaveError] = useState<string | null>(null);
  // a failed save as the user reads it
  const saveReason = (e: unknown) => {
    const why = metadataErrorText(e).replace(/^error:\s*/i, "");
    return why.charAt(0).toUpperCase() + why.slice(1);
  };
  // the open photo cannot be saved and another is being opened: whether to
  // leave it all the same. the open waits for the answer
  const [unsavedPhoto, setUnsavedPhoto] = useState<UnsavedPhoto | null>(null);
  const leaveUnsaved = (name: string, e: unknown) => new Promise<boolean>((resolve) => {
    setUnsavedPhoto({ name, error: saveReason(e), answer: (leave) => { setUnsavedPhoto(null); resolve(leave); } });
  });
  // the "keeps stopping" message faded away; shown again by the next failure
  const [failedHidden, setFailedHidden] = useState(false);
  useEffect(() => { if (engineNotice?.kind !== "failed") setFailedHidden(false); }, [engineNotice?.kind]);
  // what the page had open when the engine went down, until a restore is done
  const lost = useRef<{ path: string | null; copy: number | null; before: boolean; proof: Proof;
                        rawOverexposed: RawOverexposedState; folder: string | null; search: ImmichSearch | null } | null>(null);
  const restoreGen = useRef(0);
  const engineEventRef = useRef<(e: EngineEvent) => void>(() => {});
  engineEventRef.current = (e) => {
    const now = Date.now();
    if (e.state === "down") {
      quietUntil.current = Infinity;
      const cur = currentRef.current;
      lost.current ??= {
        path: cur?.path ?? null,
        copy: cur && imagesRef.current.find((i) => isOpen(i, cur))?.copy ? imagesRef.current.find((i) => isOpen(i, cur))?.version ?? null : null,
        before: beforeRef.current, proof: proofRef.current, rawOverexposed: rawOverexposedRef.current,
        folder: folderRef.current, search: immichRef.current?.search ?? null,
      };
      // nothing more goes to an engine that is gone
      session.current?.abandon();
      gridPresetUndo.current = { past: [], future: [] };
      // the engine's hidden rows went with it, and the snapshots with them
      endSnapCompare();
      if (snapsRef.current.size) {
        setSnaps(() => new Map());
        snapsCleared.current = true;
      }
      restoreGen.current++;
      // A recovery from an older engine can never publish into this one.
      geotagRecoveryRef.current = null;
      setGeotagRecovering(false);
      userEdits.current++;
      openclStatusRef.current = null;
      knownKeywordsLoadedRef.current = false;
      setStatus(t("app.status.engineRestarting"));
    }
    if (e.state === "failed") {
      quietUntil.current = 0;
      // A failed engine can retain its old epoch. Revoke recovery ownership as
      // on down so an awaited read cannot continue into later targets.
      geotagRecoveryRef.current = null;
      setGeotagRecovering(false);
    }
    const r = engineStep(engine.current, e, now);
    engine.current = r.state;
    setEngineNotice(r.state.notice);
    if (r.restore) {
      const restored = restoreEngine();
      if (e.state === "ready") scheduleGeotagRecovery(e.epoch, restored);
      // said once the restore's own messages are done
      if (e.state === "ready" && e.gpu_off) {
        const epoch = e.epoch;
        // not when a newer death or restart took over meanwhile
        void restored.then(() => { if (engine.current.epoch === epoch && !engine.current.notice) setStatus(t("app.status.gpuCrashCpu")); });
      }
    }
  };
  const restoreEngine = async () => {
    const gen = ++restoreGen.current;
    userEdits.current++;
    const l = lost.current;
    // a newer death or restart took over
    const stale = () => gen !== restoreGen.current;
    const saySnapshotsCleared = () => {
      if (!snapsCleared.current) return;
      snapsCleared.current = false;
      setStatus(t("app.snapshots.cleared"));
    };
    if (!l) { saySnapshotsCleared(); quietUntil.current = performance.now() + 3000; return; }
    setStatus(t("app.status.engineRestarting"));
    // every image id the page holds is of the old library
    setSelection(new Set());
    setCompare(null);
    aidenoiseQueue.reset();
    try {
      if (l.search) {
        showSkip(reach(l.search, !!immichBaseRef.current).skipped);
        await searchImmich(l.search);
      }
      else if (l.folder) {
        await showFolder(l.folder);
      }
      if (stale()) return;
      if (l.proof.mode !== "off") {
        await applyProof(l.proof);
        if (stale()) return;
        setProofApplied(`${l.proof.mode}|${l.proof.profile}|${l.proof.intent}`);
      }
      if (l.rawOverexposed.enabled) {
        await commands.rawoverexposed(true, l.rawOverexposed.mode, l.rawOverexposed.colorscheme, l.rawOverexposed.threshold);
        if (stale()) return;
      }
      const plan = reopenPlan(engine.current, l.path);
      let reopened = false;
      if (plan.reopen) {
        engine.current = reopening(engine.current, plan.reopen, Date.now());
        const copy = l.copy, path = plan.reopen;
        const id = copy === null ? null
          : imagesRef.current.find((i) => i.path === path && i.version === copy)?.imgid ?? null;
        const asked = ++openGen.current;
        reopened = await engineTurn(async () => {
          if (stale()) return false;
          // the photo is not open in this engine, though the page still shows it
          if (asked === openGen.current) {
            currentRef.current = null;
            if (await openFileNow(path, id)) return true;
          }
          if (!stale() && session.current?.abandoned) await closePhotoNow();
          return false;
        });
        if (stale()) return;
        if (reopened && l.before) setBefore(true);
      } else if (plan.refused) {
        await closePhoto();
        setStatus(t("app.status.engineStoppedAgain", { name: baseName(plan.refused) }));
      }
      if (plan.reopen) {
        if (reopened) setStatus(t("app.status.engineRestartedReopened"));
      } else if (!plan.refused) setStatus(t("app.status.engineRestarted"));
      saySnapshotsCleared();
    } catch (e) {
      if (stale()) return;
      setStatus(t("app.status.engineRestartLibraryError", { error: e }));
    }
    lost.current = null;
    quietUntil.current = performance.now() + 3000;
  };
  useEffect(() => {
    const off = listen<EngineEvent>("engine-state", (e) => engineEventRef.current(e.payload));
    return () => { void off.then((f) => f()); };
  }, []);
  const hideEngineNotice = () => {
    engine.current = engineWait(engine.current);
    setEngineNotice(engine.current.notice);
  };

  // at start, a photo or folder handed over, or else the folder and image
  // open when the app last closed; later, one handed to the running app.
  // both go the way a drop does: a folder shows as a grid
  // the computer is short of memory (memory_budget.rs): let go of the views
  // already shown and the thumbnails off screen, keeping what is on show
  useEffect(() => {
    const off = listen("memory-pressure", () => {
      session.current?.trimFrames();
      loader.current?.release();
    });
    return () => { void off.then((f) => f()); };
  }, []);

  const [restoringLibrary, setRestoringLibrary] = useState(false);
  const [restoreSavedGrid, setRestoreSavedGrid] = useState(false);
  const findVisible = findLocked && rightPanelOpen && findPanelExpanded;
  // Find's own open state, apart from the grid: returning to the grid from
  // the editor shows Find again but is not reopening it, and must keep the
  // folder chosen before editing. The scope is restored when Find first shows
  // after it opens (a start, or expanding it again), not on every return.
  const findOpen = layout.find && findPanelExpanded;
  const findOpenSeen = useRef(findOpen);
  const findShownSinceOpen = useRef(false);
  useEffect(() => {
    if (findOpenSeen.current !== findOpen) {
      findOpenSeen.current = findOpen;
      findShownSinceOpen.current = findOpen && findReopenQuiet.current;
      if (findOpen) findReopenQuiet.current = false;
    }
    if (restoringLibrary || !findVisible) return;
    // an Immich scope waits for the server: this showing still counts as the first
    if ((preferredSearchIn === "immich" || preferredSearchIn === "both") && !immichBase) return;
    const again = findShownSinceOpen.current;
    findShownSinceOpen.current = true;
    if (again || !restoreSearchScope.current || preferredSearchIn === "folder") return;
    changeFind({ search: withSearchIn(immichFormRef.current, preferredSearchIn), filter: filterRef.current }, true);
  }, [findVisible, findOpen, restoringLibrary, preferredSearchIn, immichBase]);

  const started = useRef(false);
  useEffect(() => {
    const off = listen("launch-file", async () => {
      const path = await commands.launchFile();
      if (path) void droppedRef.current([path]);
    });
    // once: React's development mode runs effects twice, which listed the
    // folder twice while the engine was still starting
    if (started.current) return () => { void off.then((f) => f()); };
    started.current = true;
    void commands.launchFile().then((path) => {
      if (path) { void droppedRef.current([path]); return; }
      const lib = loadLibrary();
      // the very first start: a sample photo, so there is something to edit
      // and the quick start has something to point at. once only, so a
      // removed sample stays removed
      if (!lib.folders.length && !lib.sampled) {
        saveLibrary({ sampled: true });
        void commands.sampleFolder().then((dir) => {
          addPathToLibrary(dir);
          return showFolder(dir);
        }).then((list) => { if (list?.[0]) void openFile(list[0].path); })
          .catch((e) => setStatus(t("app.status.samplePhotoError", { error: e })));
        return;
      }
      setRestoringLibrary(true);
      setRestoreSavedGrid(true);
      // The preferred scope belongs to Find. Always relaunch into the last
      // browsed folder (with its saved scroll position) rather than re-running
      // a previous search at startup.
      findShownSinceOpen.current = true;
      void restoreLast(lib).finally(() => setRestoringLibrary(false));
    });
    return () => { void off.then((f) => f()); };
  }, []);
  // the folder and photo open when the app last closed, as they were left:
  // in the grid, or the photo in the editor, opened once its folder lists
  // it rather than after the whole folder. a photo that does not open
  // leaves its folder's grid, and a folder that cannot be read the grid of
  // the last one read that can, rather than an empty viewer
  // once the window has something of the user's to show (the last folder's
  // grid from the cached listing, before the engine has darktable's ids for
  // its photos): the splash hands over without waiting
  // for the engine to start (Splash.tsx), and the photos fill in from there
  const mainReady = useRef(false);
  const signalReady = () => {
    if (mainReady.current) return;
    mainReady.current = true;
    // a moment for React to commit the grid; not an animation frame, which
    // a hidden window (the main one is, until the handover) never runs
    setTimeout(() => { void emitTo("splash", "main-ready").catch(() => {}); }, 50);
  };
  // the grid or the editor, for the next start; not the grid a photo that
  // did not open there left, so the next start tries it again
  const autoGrid = useRef(false);
  const lastGrid = useRef(grid);
  const setAutoGrid = (next: boolean) => {
    if (lastGrid.current === next) return;
    autoGrid.current = true;
    setGrid(next);
  };
  useEffect(() => {
    if (lastGrid.current === grid) return;
    lastGrid.current = grid;
    if (autoGrid.current) autoGrid.current = false;
    else saveLibrary({ grid });
  }, [grid]);

  // the startup restore's turn at the cached listing (restoreLast)
  const onKnown = useRef<((known: Known[]) => void) | null>(null);
  const restoreLast = async (lib: Library) => {
    // Browse immediately; only a rendered photo can replace this startup
    // grid. An open can fail after setting current, or before its first frame.
    setAutoGrid(true);
    const dirs = [...new Set([lib.current, ...(lib.recent ?? []), ...lib.folders])].filter((d): d is string => !!d);
    for (const dir of dirs) {
      const want = dir === lib.current && !lib.grid ? lib.image : null;
      const pick = (list: ImageEntry[]) => list.find((i) => i.path === want && (i.version ?? 0) === (lib.version ?? 0))
        ?? list.find((i) => i.path === want && !i.copy);
      const opened: { p: Promise<boolean> | null } = { p: null };
      // the editor as soon as the photo's opening picture shows, from the
      // cached listing, rather than after darktable's first frame: the
      // engine opens it by its file, and takes its id from there
      let early = false;
      let left = false;
      const leaveGrid = () => {
        if (left || shownGen.current !== gen || !currentRef.current || currentRef.current.path !== want) return;
        left = true;
        setAutoGrid(false);
      };
      onKnown.current = (known) => {
        onKnown.current = null;
        // the listing of a folder picked meanwhile is not this restore's
        if (shownGen.current !== gen) return;
        if (!want || (lib.version ?? 0) !== 0 || opened.p || currentRef.current) return;
        if (!known.some((k) => k.path === want && !k.copy && (k.version ?? 0) === 0)) return;
        early = true;
        openingDrawn.current = () => { openingDrawn.current = null; leaveGrid(); };
        // by the id the listing will give it, so the open photo is its cell
        opened.p = commands.photoId(want, 0).catch(() => null)
          .then((id) => openFile(want, id, false, leaveGrid));
      };
      const tryOpen = (list: ImageEntry[]) => {
        if (list.length) signalReady();
        // not over a photo picked while the folder is read
        const last = want && !opened.p && !currentRef.current ? pick(list) : undefined;
        if (last) opened.p = openFile(last.path, last.imgid, false, () => {
          if (shownGen.current !== gen || !isOpen(last, currentRef.current)) return;
          setAutoGrid(false);
        });
      };
      // `gen` is read by the callbacks above only once this has set it
      // eslint-disable-next-line prefer-const
      let gen: number;
      const shown = showFolder(dir, false, tryOpen, lib.current ?? undefined);
      gen = shownGen.current;
      const list = await shown;
      onKnown.current = null;
      // another folder or photo was opened meanwhile, and stays
      if (shownGen.current !== gen) return;
      if (!list) continue;
      tryOpen(list);
      if (opened.p && await opened.p) return;
      // an early open that failed left the grid: back to it
      if (early && shownGen.current === gen) { openingDrawn.current = null; setAutoGrid(true); }
      if (lib.current && dir !== lib.current) setStatus(t("app.status.couldNotReadFolder", { old: lib.current, current: dir }));
      return;
    }
  };

  // rating, labels, rejection and text fields: the engine writes the sidecar
  // a rating, reject or label for the photos selected in the filmstrip when
  // `from` is one of them, else for `from` alone. a label is a bit, put on
  // all of them or, when all of them have it, taken off all of them
  const rateTargets = (targets: ImageEntry[], fields: Partial<ImageEntry>) => {
    const marked = targets.filter(canMark);
    for (const i of marked) {
      if (fields.labels !== undefined) {
        const bit = fields.labels, on = !marked.every((photo) => photo.labels & bit);
        void setMeta(i.imgid, { labels: on ? i.labels | bit : i.labels & ~bit });
      } else void setMeta(i.imgid, fields);
    }
  };
  const rateSelection = (from: ImageEntry, fields: Partial<ImageEntry>, explicitTargets?: ImageEntry[]) => {
    // an Immich result keeps Immich's rating until it is opened
    if (!canMark(from)) return;
    // A menu's targets are an explicit snapshot. Never re-intersect that
    // snapshot with a later filter or selection at callback time.
    const targets = explicitTargets ?? withPartners(ordinarySelectedPhotos({ from, selection: selectionRef.current }));
    rateTargets(targets, fields);
  };
  const togglePickRef = useRef<(photo: ImageEntry) => void>(() => {});
  const rateSelectionRef = useRef(rateSelection);
  rateSelectionRef.current = rateSelection;
  // a click in the filmstrip: plain opens the photo and selects it alone,
  // ⌘ adds it to the selection or takes it out, ⇧ selects the run from the
  // last clicked (else the open) photo to it; neither opens anything
  // the last cell clicked is the run's start, since the open photo only
  // follows once its open finishes and a quick second click would find it stale
  const pickAnchor = useRef<number | null>(null);
  // The large map's strip has its own order and anchor; the grid may be hidden
  // or filtered differently while the strip is being used.
  const stripPickAnchor = useRef<number | null>(null);
  const pickPhoto = (i: ImageEntry, e: React.MouseEvent, order?: readonly ImageEntry[], anchorRef?: { current: number | null }) => {
    // Secondary-button clicks belong to the context menu and must not change
    // selection before showFileMenu captures its targets.
    if (e.button !== 0) return;
    keyboardFocus.current = null;
    const list = order ?? shownRef.current;
    const anchor = anchorRef ?? pickAnchor;
    const baseAnchor = order
      ? (gridActivePhoto(list, selectionRef.current, anchor.current)?.imgid ?? listedEntry?.imgid ?? null)
      : gridRef.current
        ? (gridActivePhoto(list, selectionRef.current, anchor.current)?.imgid ?? listedEntry?.imgid ?? null)
        : (listedEntry?.imgid ?? null);
    const from = e.shiftKey && !cmd(e) ? (anchor.current ?? baseAnchor) : null;
    if (!(from !== null && list.some((x) => x.imgid === from))) anchor.current = i.imgid;
    if (cmd(e)) {
      setSelection((old) => {
        const seed = old.size ? old
          : order ? []
          : gridRef.current ? ordinarySelectedPhotos({
            selection: new Set<number>(),
            fallback: inspectedRef.current ? [inspectedRef.current] : [],
          }).map((photo) => photo.imgid)
          : listedEntry ? [listedEntry.imgid] : [];
        const next = new Set(seed);
        if (next.has(i.imgid)) next.delete(i.imgid); else next.add(i.imgid);
        return next;
      });
      return;
    }
    if (from !== null) {
      const range = gridSelectionRange(list, from, i.imgid);
      if (range) { setSelection(range); return; }
    }
    // comparing, a click picks the candidate; the open photo stays
    if (compareRef.current !== null) {
      if (!isOpen(i) && localPhoto(i)) setCompare(i.imgid);
      return;
    }
    setSelection(new Set([i.imgid]));
    // A strip click selects a target; it does not open the editor behind the
    // large map. The ordinary grid/filmstrip keeps its existing behavior.
    if (!isVideo(i) && shouldOpenOnPick(order ? true : gridRef.current)) void openEntry(i);
  };
  // a photo opened from the map, as from the grid
  const openFromMap = (i: ImageEntry) => {
    if (isVideo(i)) { setTrip({ large: false }); openCulling(i.imgid); return; }
    setCompare(null); void openEntry(i); setGrid(false);
  };
  // a large map covers a photo opened from the grid under it: it makes room, and comes back with the grid
  const largeMapWaits = useRef(false), gridBefore = useRef(grid);
  useLayoutEffect(() => {
    const left = gridBefore.current && !grid;
    gridBefore.current = grid;
    if (!mapOpen) largeMapWaits.current = false;
    else if (left && tripState().large) { largeMapWaits.current = true; setTrip({ large: false }); }
    else if (grid && largeMapWaits.current) { largeMapWaits.current = false; setTrip({ large: true }); }
  }, [grid, mapOpen]);
  const setMeta = async (imgid: number, fields: Partial<ImageEntry> & Record<string, unknown>, patch: Partial<ImageEntry> | null = fields) => {
    if (patch) patchImage(imgid, patch);
    try {
      const entry = entryOf(imgid);
      const saved = entry && isVideo(entry) ? commands.videoMetadataSet(...videoIdentity(entry), {
        rating: fields.rating, rejected: fields.rejected, labels: fields.labels,
      }) : commands.metaSet(imgid, fields as { [key in string]: Value });
      pendingSearchMetadata.current.add(saved);
      try { await saved; } finally { pendingSearchMetadata.current.delete(saved); }
      const cleared = clearedMetadataFields(entryOf(imgid) ?? {}, Object.keys(fields));
      if (Object.keys(cleared).length) patchImage(imgid, cleared);
    } catch (e) {
      setStatus(t("app.status.error", { error: metadataErrorText(e) }));
    }
  };
  // Apply a text field to the Library selection captured by the panel render.
  // Each command owns its own sidecar write; successes update the visible list
  // together, while failures leave those photos' cached values untouched.
  const setMetadataForSelection = async (targets: ImageEntry[], field: keyof TextFields, value: string) => {
    const snapshot = targets.filter(localPhoto);
    if (!snapshot.length) return;
    const saved = Promise.allSettled(snapshot.map((photo) =>
      Promise.resolve().then(() => commands.metaSet(photo.imgid, { [field]: value }))));
    pendingSearchMetadata.current.add(saved);
    const results = await saved;
    pendingSearchMetadata.current.delete(saved);
    const succeeded = new Set(results.flatMap((result, index) => result.status === "fulfilled" ? [snapshot[index].imgid] : []));
    if (succeeded.size) {
      const patches = new Map<number, Partial<ImageEntry>>();
      for (const photo of snapshot) if (succeeded.has(photo.imgid)) {
        const current = entryOf(photo.imgid) ?? photo;
        const metadata = current.metadata ?? photo.metadata;
        patches.set(photo.imgid, {
          metadata: { ...metadata, [field]: value },
          ...clearedMetadataFields(current, [field]),
        });
      }
      patchImages(patches);
      if (inspectedIdRef.current !== undefined && succeeded.has(inspectedIdRef.current))
        setMetaText((current) => current ? { ...current, [field]: value } : current);
    }
    const failed = snapshot.length - succeeded.size;
    const failure = results.find((result) => result.status === "rejected");
    if (failed) setStatus(t("app.status.metadataBatchPartial", {
      n: failed, failed: formatNumber(failed), total: formatNumber(snapshot.length),
      error: failure ? metadataErrorText(failure.reason) : "",
    }));
  };

  // Location for several photos (the older Metadata card in the grid): one
  // write per photo, failures counted as for the text fields. This immediate
  // single-editor path is intentionally separate from the Map's reviewed,
  // concurrency-1 bulk coordinator below; do not reuse its fan-out for drafts.
  const setLocationForSelection = async (targets: ImageEntry[], location: ImageEntry["location"]) => {
    const snapshot = targets.filter(localPhoto);
    if (!snapshot.length) return;
    const saved = Promise.allSettled(snapshot.map((photo) =>
      Promise.resolve().then(() => commands.metaSet(photo.imgid, { location: location ?? null }))));
    pendingSearchMetadata.current.add(saved);
    const results = await saved;
    pendingSearchMetadata.current.delete(saved);
    const patches = new Map<number, Partial<ImageEntry>>();
    results.forEach((result, index) => {
      if (result.status !== "fulfilled") return;
      const current = entryOf(snapshot[index].imgid) ?? snapshot[index];
      patches.set(snapshot[index].imgid, {
        location: location ?? null,
        ...clearedMetadataFields(current, ["location"]),
      });
    });
    if (patches.size) patchImages(patches);
    const failed = snapshot.length - patches.size;
    const failure = results.find((result) => result.status === "rejected");
    if (failed) setStatus(t("app.status.metadataBatchPartial", {
      n: failed, failed: formatNumber(failed), total: formatNumber(snapshot.length),
      error: failure ? metadataErrorText(failure.reason) : "",
    }));
  };

  // Bulk geotagging shares the Map's draft store with the form, pin clicks and
  // photo drops. Cached coordinates are a conflict baseline only; the engine's
  // applied reply supplies the full before-value (including elevation) for Undo.
  const geotagExpected = (photo: ImageEntry): EngineGeolocation => ({
    known: true,
    value: photo.location ? { ...photo.location, elevation: photo.location.elevation ?? null } : null,
  });
  const stageGeotagTargets = (proposed: GeoCoordinates, targets: ImageEntry[], options: { approximate?: boolean; label?: string } = {}) => {
    if (geotagOperationActive() || geotagRecoveryRef.current) return;
    if (!targets.length) { setStatus(t("geotag.noSelection")); return; }
    const assignment = assignGeotagDraft({
      proposed, photos: targets, epoch: engine.current.epoch, expected: geotagExpected, ...options,
    });
    // An Apply/Retry/Undo attempt owns the draft until its in-flight reply
    // settles. Do not stage over it or look up a label for a rejected assignment.
    if (!assignment) return;
    const moved = assignment.moved.reduce((sum, group) => sum + group.count, 0);
    setStatus(t(moved ? "geotag.stagedMoved" : "geotag.staged", {
      n: targets.length, count: formatNumber(targets.length), moved: formatNumber(moved),
    }));
    // The draft is usable immediately; the existing offline lookup only adds
    // its optional label when it answers, and cannot rename a newer group.
    void commands.placeNames([[proposed.latitude, proposed.longitude]]).then(([place]) => {
      const name = ownPlaceName([proposed.longitude, proposed.latitude]) ?? place?.name;
      if (name) labelGeotagGroup(assignment.groupId, proposed, name);
    }).catch(() => {});
  };
  const stageGeotagPoint = (point: MapGeotagPoint, from: ImageEntry | null = null) => {
    stageGeotagTargets(point.coordinates, geotagTargets(from, imagesRef.current, selectionRef.current), point);
  };
  // Map clicks can wait for cluster pages. Capture their exact targets now;
  // selection changes alone must not retarget the eventual commit.
  const captureGeotagPoint = () => {
    const targets = geotagTargets(null, imagesRef.current, selectionRef.current);
    return (point: MapGeotagPoint) => {
      if (mapModeRef.current === "geotag") stageGeotagTargets(point.coordinates, targets, point);
    };
  };

  // Queue identity and authoritative values, not numeric ids resolved at write
  // time. At flush, resolve path+version again and drop a reply from an older
  // engine generation. Missing fields never become a real null location.
  const geotagPublication = () => {
    const patches = new Map<string, {
      path: string; version: number; epoch: number; location: GeolocationValue | null;
    }>();
    let timer: number | null = null;
    const flush = () => {
      const pending = [...patches.values()];
      patches.clear();
      const byId = new Map<number, Partial<ImageEntry>>();
      for (const item of pending) {
        if (item.epoch !== engine.current.epoch) continue;
        const photo = imagesRef.current.find((candidate) =>
          candidate.path === item.path && (candidate.version ?? 0) === item.version);
        if (photo) byId.set(photo.imgid, { location: item.location });
      }
      if (byId.size) patchImages(byId);
    };
    const queue = (target: { path: string; version?: number; epoch: number }, location: GeolocationValue | null) => {
      patches.set(geotagTargetKey(target), {
        path: target.path, version: target.version ?? 0, epoch: target.epoch,
        location: location ? { ...location } : null,
      });
      if (timer === null) timer = window.setTimeout(() => { timer = null; flush(); }, 250);
    };
    const queueReply = (target: { path: string; version?: number; epoch: number }, reply: GeotagWireReply) => {
      const location = geotagPublicationValue(reply);
      if (location !== undefined) queue(target, location);
    };
    const finish = () => {
      if (timer !== null) { window.clearTimeout(timer); timer = null; }
      flush();
    };
    return { queue, queueReply, finish };
  };
  const geotagEligibility = (target: GeotagDraftTarget) => {
    if (isOffline(target.path, folderSourceRef.current)) return "index-only";
    const draft = geotagState().draft;
    if (!draft) return "index-only";
    const index = cachedGeotagPhotoIndex(imagesRef.current);
    return geotagIndexedTargetEligibility(index, target, geotagTargetProposal(draft, target), draft.replaceExisting);
  };
  const stopGeotag = () => {
    const id = geotagJobRef.current;
    const job = backgroundJobs.find((candidate) => candidate.id === id
      && candidate.cancel === "geotag" && candidate.summary === null);
    if (job) stopJob(job);
  };

  const applyGeotag = (mode: "apply" | "retry") => {
    const draft = geotagState().draft;
    if (!draft || geotagOperationActive() || geotagRecoveryRef.current) return;
    const planned = planGeotagApply(mode, geotagEligibility, engine.current.epoch);
    if (!planned.length) return;
    const publication = geotagPublication();
    void runGeotagJob(t("geotag.jobApply"), planned.length, async (advance, stopping, jobId) => {
      geotagJobRef.current = jobId;
      try {
        return await runGeotagApply(mode, {
          candidates: planned,
          epoch: () => engine.current.epoch,
          eligibility: geotagEligibility,
          stopped: stopping,
          progress: (done) => advance(done),
          write: async (target, epoch, proposed) => {
            const expected = target.expected.known ? target.expected.value : null;
            if (!proposed) throw new Error(t("geotag.draftDisappeared"));
            const after = { ...proposed, elevation: null };
            const saved = commands.locationSet(target.path, target.version, epoch, expected, after, false, false);
            pendingSearchMetadata.current.add(saved);
            try {
              const reply = await saved;
              publication.queueReply(target, reply);
              return reply;
            } finally { pendingSearchMetadata.current.delete(saved); }
          },
        });
      } finally {
        publication.finish();
        if (geotagJobRef.current === jobId) geotagJobRef.current = null;
      }
    }, (id) => {
      if (id === null) return null;
      const run = geotagState().run;
      const incomplete = !!run && !!(run.counts.failed || run.counts.conflicted || run.counts.unknown || run.counts.notAttempted);
      return { text: t(incomplete ? "geotag.jobFailed" : "geotag.jobDone"), ok: !incomplete };
    });
  };

  const undoGeotag = (selection?: readonly string[]) => {
    const entry = geotagState().undo;
    if (!entry || geotagOperationActive() || geotagRecoveryRef.current) return;
    const planned = planGeotagUndo(selection, engine.current.epoch);
    if (!planned.length) return;
    const publication = geotagPublication();
    void runGeotagJob(t("geotag.jobUndo"), planned.length, async (advance, stopping, jobId) => {
      geotagJobRef.current = jobId;
      try {
        return await runGeotagUndo({
          epoch: () => engine.current.epoch,
          stopped: stopping,
          progress: (done) => advance(done),
          write: async (target: GeotagUndoTarget, epoch) => {
            const saved = commands.locationSet(target.path, target.version, epoch, target.after, target.before, true, false);
            pendingSearchMetadata.current.add(saved);
            try {
              const reply = await saved;
              // Only the outcome's authoritative value is published. The
              // coordinator separately verifies the complete restoring value.
              publication.queueReply(target, reply);
              return reply;
            } finally { pendingSearchMetadata.current.delete(saved); }
          },
        }, planned);
      } finally {
        publication.finish();
        if (geotagJobRef.current === jobId) geotagJobRef.current = null;
      }
    }, (id) => {
      if (id === null) return null;
      // An entry remains when any target was stopped, failed, conflicted or
      // became unknown. Never report that as a completely successful Undo.
      const complete = !geotagState().undo;
      return { text: t(complete ? "geotag.jobUndone" : "geotag.jobFailed"), ok: complete };
    });
  };

  const readGeotagLocation = async (target: { path: string; version: number }, epoch: number) => {
    const saved = commands.locationGet(target.path, target.version, epoch);
    pendingSearchMetadata.current.add(saved);
    try { return await saved; }
    finally { pendingSearchMetadata.current.delete(saved); }
  };
  const acceptGeotagRead = (target: GeotagDraftTarget | GeotagUndoTarget, read: GeotagAuthoritativeRead): boolean => {
    if ("expected" in target) {
      if (target.outcome.status === "unknown") return rereadGeotagTarget(target, read, target.runId);
      if (read.epoch > target.epoch) return recoverGeotagDraftTarget(target, read);
      // A conflict records a new observation but keeps its authorized baseline
      // until explicit review. Failed and pending rows never inherit one silently.
      if (target.outcome.status === "conflicted") return revalidateGeotagTarget(target, read);
      return false;
    }
    if (target.outcome.status === "unknown" || read.epoch > target.epoch)
      return rereadGeotagUndoTarget(target, read, target.runId);
    if (target.outcome.status === "conflicted") return revalidateGeotagTarget(target, read);
    return false;
  };
  const rereadGeotag = async (target: GeotagDraftTarget | GeotagUndoTarget) => {
    const publication = geotagPublication();
    const epoch = engine.current.epoch;
    try {
      const reply = await readGeotagLocation(target, epoch);
      if (reply.epoch !== epoch || engine.current.epoch !== epoch) return;
      const accepted = acceptGeotagRead(target, {
        path: reply.path, version: reply.version, imgid: reply.imgid, epoch: reply.epoch, current: reply.current,
      });
      if (accepted) publication.queue(reply, reply.current);
    } catch (error) { setStatus(t("geotag.rereadFailed", { error: String(error) })); }
    finally { publication.finish(); }
  };

  const geotagRecoverySkip = (target: GeotagDraftTarget | GeotagUndoTarget): boolean => {
    if ("expected" in target && target.outcome.status === "skipped") {
      const category = target.outcome.category;
      // Remote and mounted-video identities are permanent. An index-only
      // outcome is not: it can also mean an offline drive or a missing row.
      if (category === "remote" || category === "video") return true;
    }
    // Apply gives an offline drive precedence even over a missing listing row.
    if (isOffline(target.path, folderSourceRef.current)) return true;
    const photo = cachedGeotagPhotoIndex(imagesRef.current).get(geotagTargetKey(target));
    // An online missing row stays on the read/error path. A row that is
    // writable again must be re-read instead of inheriting its old skip.
    if (!photo) return false;
    return geotagIntrinsicSkip(photo) !== null;
  };
  // After the new engine has restored the folder, re-read every unknown or
  // epoch-stale writable snapshot sequentially by path+version. Intrinsic skips
  // need no engine read. A same-epoch per-photo failure leaves that row blocked
  // without preventing later rows; an epoch change still aborts the recovery.
  const recoverGeotagAfterRestore = async (epoch: number) => {
    if (geotagRecoveryRef.current?.epoch !== epoch) return;
    const publication = geotagPublication();
    const recoveryCurrent = () => geotagRecoveryRef.current?.epoch === epoch && engine.current.epoch === epoch;
    let failure: { error: unknown } | null = null;
    const recoverOne = async (target: GeotagDraftTarget | GeotagUndoTarget): Promise<boolean> => {
      if (!recoveryCurrent()) return false;
      if (geotagRecoverySkip(target)) return true;
      let reply: Awaited<ReturnType<typeof readGeotagLocation>>;
      try { reply = await readGeotagLocation(target, epoch); }
      catch (error) {
        if (!recoveryCurrent()) return false;
        failure ??= { error };
        return true;
      }
      if (reply.epoch !== epoch || !recoveryCurrent()) return false;
      const accepted = acceptGeotagRead(target, {
        path: reply.path, version: reply.version, imgid: reply.imgid, epoch: reply.epoch, current: reply.current,
      });
      if (accepted) publication.queue(reply, reply.current);
      return true;
    };
    try {
      for (const snapshot of geotagState().draft?.targets ?? []) {
        if (!recoveryCurrent()) return;
        const target = geotagState().draft?.targets.find((candidate) => candidate.revision === snapshot.revision);
        if (!target || (target.outcome.status !== "unknown" && target.epoch === epoch)) continue;
        if (!await recoverOne(target)) return;
      }
      for (const snapshot of geotagState().undo?.targets ?? []) {
        if (!recoveryCurrent()) return;
        const target = geotagState().undo?.targets.find((candidate) => candidate.revision === snapshot.revision);
        if (!target || (target.outcome.status !== "unknown" && target.epoch === epoch)) continue;
        if (!await recoverOne(target)) return;
      }
    } catch (error) { failure ??= { error }; }
    finally {
      if (failure && recoveryCurrent()) setStatus(t("geotag.rereadFailed", { error: String(failure.error) }));
      publication.finish();
    }
  };
  const scheduleGeotagRecovery = (epoch: number, restored: Promise<void>) => {
    if (geotagRecoveryRef.current?.epoch === epoch) return;
    setGeotagRecovering(true);
    const entry: { epoch: number; promise: Promise<void> } = { epoch, promise: Promise.resolve() };
    entry.promise = restored.then(() => recoverGeotagAfterRestore(epoch)).finally(() => {
      if (geotagRecoveryRef.current !== entry) return;
      geotagRecoveryRef.current = null;
      setGeotagRecovering(false);
    });
    geotagRecoveryRef.current = entry;
  };

  // The grid keeps its folder drag everywhere except Geotag mode. There the
  // same pointer gesture reads the map, with no file paths and no OS handoff.
  const pressPhotoForMap = (photo: ImageEntry, event: React.PointerEvent<HTMLElement>) => {
    if (mapModeRef.current !== "geotag" || !mapOpen) {
      pressPhoto(event, {
        // By set, a set's header or tiles, the singles or a set's rejects take the drop
        zone: bySet ? (value) => {
          const sel = selectionRef.current;
          void dropOn(value, sel.size > 1 && sel.has(photo.imgid) ? [...sel] : [photo.imgid]);
        } : undefined,
        count: () => dragSet(photo).filter(photoOnly).length,
        from: () => [...new Set(dragSet(photo).filter(localPhoto).map((p) => parentDir(p.path)))],
        paths: () => dragSet(photo).filter(localPhoto).map((p) => p.path),
        drop: (to, copy) => void askMove(dragSet(photo), to, copy),
      });
      return;
    }
    // Capture the exact targets at pointer-down. A selection or folder change
    // while the pointer is travelling must not change what this drag means.
    const targets = geotagTargets(photo, imagesRef.current, selectionRef.current);
    pressPhoto(event, {
      count: () => targets.length,
      from: () => [],
      drop: () => {},
      map: {
        over: (x, y) => mapModeRef.current === "geotag" && !!mapDropReader.current?.over(x, y),
        drop: (x, y) => {
          if (mapModeRef.current !== "geotag") return;
          void mapDropReader.current?.drop(x, y).then((point) => {
            // Cluster leaves are read asynchronously. Mode may have changed
            // meanwhile; the exact pointer-down targets never change.
            if (point && mapModeRef.current === "geotag") stageGeotagTargets(point.coordinates, targets, point);
          }).catch(() => {});
        },
      },
    });
  };

  // Hide confirmed deletions immediately while the Trash job runs. The
  // open photo moves on to the next one first, so the engine is not left
  // writing a sidecar beside a file in the Trash
  // the open photo, about to go from its folder: the next one that stays
  // opens instead, or none
  const leavePhoto = (gone: (i: ImageEntry) => boolean) => {
    // as it is now: the photos that go are hidden from it meanwhile
    const shownNow = shownRef.current;
    return engineTurn(async () => {
      const cur = currentRef.current;
      if (!cur) return;
      const at = shownNow.findIndex((i) => isOpen(i));
      if (!gone(shownNow[at] ?? imagesRef.current.find((i) => isOpen(i)) ?? cur as ImageEntry)) return;
      const next = [...shownNow.slice(at + 1), ...shownNow.slice(0, Math.max(0, at)).reverse()]
        .find((i) => !gone(i) && localPhoto(i));
      if (next) {
        if (!await openFileNow(next.path, next.imgid)) throw new Error("could not leave the open photo");
      } else await closePhotoNow();
    });
  };
  // photos dropped on a folder of the Folders panel (photoDrag.ts): asks
  // what moving them there would do, for the confirmation
  // a stack's JPEG or HEIF goes with its raw unless the file-type filter
  // leaves it out; the confirmation can change that
  const askMove = async (all: ImageEntry[], dest: string, copy: boolean) => {
    all = all.filter(photoOnly);
    if (!all.length || moveDialog || folderMoveDialog) return;
    const kinds = filterRef.current.kinds;
    const { companions, include } = movedCompanions(all, partnersRef.current,
      (c) => kindsInclude(kinds, c.filename), (c) => isCompanion(c.filename));
    // Immich's path map is read once here, so a plan made again from the
    // open confirmation has nothing to wait for and no old plan to confirm
    const map = all.some(isRemote) ? await pathMap() : null;
    planMove({ all, companions, withCompanions: include, dest, copy, pattern: loadMoveSubfolders(), map });
  };
  const planMove = async (ask: MoveAsk) => {
    const left = new Set(ask.withCompanions ? [] : ask.companions.map((c) => c.imgid));
    const list = ask.all.filter((i) => !left.has(i.imgid));
    const req: MoveRequest = {
      sources: list.map((i) => ((ask.denoiseSource || isRemote(i)) && i.remote
        ? { imgid: ask.denoiseSource?.imgid ?? null, asset: i.remote.assetId, assetPath: i.remote.originalPath }
        : { imgid: i.imgid, asset: null, assetPath: null }))
        .map((src, n) => ({ ...src, subdir: ask.pattern === null ? null : folderPath(ask.pattern, list[n]) || null })),
      dest: ask.dest, map: ask.map,
    };
    setMoveDialog({ ...ask, list, req, plan: null, error: null });
    try {
      if (ask.denoiseSource) {
        const source = ask.denoiseSource;
        await engineTurn(async () => {
          if (session.current !== source || source.abandoned) throw t("app.denoise.copyFailed");
          if (beforeRef.current) setBefore(false);
          endDragRef.current();
          source.flushEdits();
          await source.flush();
        });
      }
      const plan = await commands.movePlan(req);
      setMoveDialog((d) => (d?.req === req ? { ...d, plan } : d));
    } catch (e) {
      setMoveDialog((d) => (d?.req === req ? { ...d, error: String(e) } : d));
    }
  };
  // Photo > Move to Folder… and Copy to Folder…, and the photo menu's: the
  // photos (a selection, or the open one) go to a folder chosen in the
  // system picker, which can also make a new one; the same confirmation
  // follows as for a drop
  const LAST_MOVE_FOLDER = "immage.moveFolder";
  const moveToFolder = async (copy: boolean, list?: ImageEntry[]) => {
    if (moveDialog || folderMoveDialog) return;
    const sel = selectionRef.current;
    // An explicit menu list is already a scoped snapshot. Only construct a
    // new base list for the global Move/Copy command.
    const base = list ?? ordinarySelectedPhotos({
      selection: sel, fallback: imagesRef.current.filter((i) => isOpen(i)),
    });
    const picked = (list ? base : withPartners(base)).filter(photoOnly);
    if (!picked.length) { setStatus(t("app.status.moveNothing")); return; }
    let start = folderRef.current ?? "";
    try { start = settings.get(LAST_MOVE_FOLDER) || start; } catch { /* the current folder */ }
    const dest = await commands.pickFolder(start).catch(() => null);
    if (!dest) return;
    try { settings.set(LAST_MOVE_FOLDER, dest); } catch { /* not kept */ }
    await askMove(picked, dest, copy);
  };
  const saveImmichForDenoise = async (photo: ImageEntry) => {
    const source = session.current;
    if (!source?.raw || source.imgid !== photo.imgid || !photo.remote
        || photo.remote.localPath || moveDialog || folderMoveDialog) return;
    const generation = openGen.current;
    const dest = await commands.pickFolder(folderRef.current ?? "").catch(() => null);
    if (!dest || source !== session.current || generation !== openGen.current || gridRef.current) return;
    await planMove({ all: [photo], companions: [], withCompanions: false, dest,
      copy: true, pattern: null, map: null, denoiseSource: source });
  };
  const moveToFolderRef = useRef(moveToFolder);
  moveToFolderRef.current = moveToFolder;
  // the confirmed move or copy, as a background job. a move hides the
  // photos at once, leaving the open one first so the engine writes no
  // sidecar beside a file that is going; the folder is read again for any
  // that stayed
  const confirmMove = async (copy: boolean, keepBoth: string[]) => {
    const d = moveDialog;
    setMoveDialog(null);
    if (!d?.plan) return;
    const { list, req, plan } = d;
    const dest = req.dest, name = baseName(dest) || dest;
    if (d.denoiseSource) {
      const source = d.denoiseSource;
      const photo = list[0];
      const generation = openGen.current;
      const folder = folderRef.current;
      const search = immichRef.current;
      const currentSource = () => source === session.current && !source.abandoned
        && generation === openGen.current && folder === folderRef.current
        && search === immichRef.current && !gridRef.current;
      if (!currentSource()) return;
      const named = { name: photo.filename };
      const result = await runMove(t("dialogs.folderMove.copying", named), 1,
        (job) => commands.moveFiles(job, req, true, keepBoth), (r) => {
        const error = r.failed[0]?.error;
        const path = r.placed.find((item) => item.imgids.includes(source.imgid))?.path;
        return {
          text: error ? t("dialogs.folderMove.failed", { ...named, error })
            : r.cancelled ? t("app.denoise.copyStopped")
            : path ? t("dialogs.folderMove.copied", { name: baseName(path) })
            : t("app.denoise.copySkipped"),
          ok: !!path && !error && !r.cancelled,
          action: path ? { label: t("dialogs.folderMove.show"),
            run: () => { void showFolder(parentDir(path)); setGrid(true); } } : undefined,
        };
      }, t("app.denoise.copyFailed"));
      const path = result?.placed.find((item) => item.imgids.includes(source.imgid))?.path;
      if (!path || result?.cancelled || !currentSource()) return;
      try {
        const destFolder = parentDir(path);
        const openSaved = (photos: ImageEntry[]) => {
          if (generation !== openGen.current || folderRef.current !== destFolder
              || session.current !== source || gridRef.current) return;
          const saved = photos.find((entry) => entry.path === path && (entry.version ?? 0) === (photo.version ?? 0));
          if (!saved) return;
          void openFile(path, saved.imgid).then((opened) => {
            if (opened && openGen.current === generation + 1 && folderRef.current === destFolder
                && currentRef.current?.path === path && session.current?.imgid === saved.imgid && !gridRef.current) {
              setDenoising({ path, imgid: saved.imgid, recipe: null, inPlace: denoiseModeStore.loadDenoiseMode() === "inplace" });
            }
          }).catch((error) => setStatus(t("app.status.immichError", { error })));
        };
        const photos = await showFolder(destFolder, false, openSaved);
        if (photos && openGen.current === generation && folderRef.current === destFolder
            && session.current === source && !gridRef.current) {
          openSaved(photos);
          if (openGen.current === generation) setStatus(t("app.status.notOpenable", { path }));
        }
      } catch (error) {
        setStatus(t("app.status.immichError", { error }));
      }
      return;
    }
    const files = new Set(list.filter((i) => !isRemote(i)).map((i) => i.path));
    const gone = (i: ImageEntry) => !isRemote(i) && files.has(i.path);
    const dir = folderRef.current;
    const moving = !copy && files.size > 0;
    if (moving) {
      pendingDeletes.current.add(gone);
      updateImages(imagesRef.current);
      try {
        await leavePhoto(gone);
      } catch (e) {
        pendingDeletes.current.delete(gone);
        if (dir && folderRef.current === dir && !immichRef.current) await showFolder(dir, true);
        setStatus(t("app.status.moveError", { error: e }));
        return;
      }
    }
    const units = plan.units.filter((u) => u.clash !== "here").length;
    const summarize = (r: MoveSummary) => {
      const n = r.done.length;
      const parts = [`${moving ? "Moved" : "Copied"} ${n === 1 ? r.done[0] : `${n} photos`} to ${name}`];
      if (r.skipped.length) parts.push(`${r.skipped.length} skipped`);
      if (r.cancelled) parts.push("stopped");
      if (r.failed.length) parts.push(`${r.failed.length} failed (${r.failed[0].name}: ${r.failed[0].error})`);
      if (r.warnings.length) parts.push(r.warnings[0]);
      return { text: parts.join(", "), ok: !r.failed.length && !r.warnings.length,
               action: { label: "Show", run: () => { void showFolder(dest); setGrid(true); } } };
    };
    const r = await runMove(moving ? `Moving to ${name}` : `Copying to ${name}`, units,
                            (job) => commands.moveFiles(job, req, !moving, keepBoth), summarize,
                            moving ? "Move failed" : "Copy failed");
    pendingDeletes.current.delete(gone);
    // what the filmstrip shows again: photos that stayed, or the new ones
    const now = folderRef.current;
    if (!now || immichRef.current) return;
    const stayed = moving && now === dir && (!r || r.removed.length < list.filter((i) => !isRemote(i)).length);
    // sorted into subfolders, they may arrive in a folder under the destination
    const sorted = req.sources.some((s) => s.subdir);
    const arrived = now === dest || (includeSubRef.current && within(dest, now)) || (sorted && within(now, dest));
    // the Folders card shows the subfolders made
    if (sorted) setFolderRefresh((n) => n + 1);
    if (stayed || arrived) await showFolder(now, true);
  };
  const askFolderMove = (source: string, dest: string, copy: boolean) => {
    if (folderMoveBusy.current) return;
    folderMoveBusy.current = true;
    const req = { source, dest };
    const job = nextJobId();
    setFolderMoveDialog({ job, req, copy, plan: null, error: null });
    void commands.folderMovePlan(job, req).then(
      (plan) => setFolderMoveDialog((d) => d?.job === job ? { ...d, plan } : d),
      (error) => setFolderMoveDialog((d) => d?.job === job ? { ...d, error: String(error) } : d),
    );
  };
  const closeFolderMove = () => {
    if (folderMoveDialog && !folderMoveDialog.plan) void commands.moveCancel(folderMoveDialog.job);
    folderMoveBusy.current = false;
    setFolderMoveDialog(null);
  };
  const confirmFolderMove = async (copy: boolean, overwrite: FolderConflict[]) => {
    const d = folderMoveDialog;
    if (!d?.plan || folderTransfer) return;
    const { req, plan } = d;
    const gone = (i: ImageEntry) => !isRemote(i) && within(i.path, req.source);
    setFolderMoveDialog(null);
    setFolderTransfer({ source: req.source, target: plan.target });
    if (!copy) {
      pendingDeletes.current.add(gone);
      updateImages(imagesRef.current);
      try {
        await leavePhoto(gone);
      } catch (error) {
        pendingDeletes.current.delete(gone);
        folderMoveBusy.current = false;
        setFolderTransfer(null);
        if (folderRef.current && !immichRef.current) void showFolder(folderRef.current, true);
        setStatus(t("app.status.moveError", { error }));
        return;
      }
    }
    const named = { name: baseName(req.source) };
    const retry = { label: t("dialogs.common.retry"), run: () => askFolderMove(req.source, req.dest, copy) };
    const outcome = await runMove(
      t(copy ? "dialogs.folderMove.copying" : "dialogs.folderMove.moving", named), plan.files,
      async (job) => {
        try {
          return { result: await commands.folderMove(job, req, copy, overwrite), error: null };
        } catch (error) {
          return { result: null, error: String(error) };
        }
      },
      ({ result, error }) => {
        if (!result) return {
          text: error === "cancelled" ? t("dialogs.folderMove.stopped", named)
            : t("dialogs.folderMove.failed", { ...named, error }),
          ok: false, action: retry,
        };
        if (result.skipped || (!copy && !result.sourceRemoved)) return {
          text: result.skipped ? t("dialogs.folderMove.partial", {
            ...named, n: result.skipped, number: formatNumber(result.skipped),
          }) : t("dialogs.folderMove.sourceRemains", named),
          ok: false, action: retry,
        };
        return { text: t(copy ? "dialogs.folderMove.copied" : "dialogs.folderMove.moved", named), ok: true,
          action: { label: t("dialogs.folderMove.show"), run: () => { void showFolder(result.target); setGrid(true); } } };
      }, t("app.status.moveError", { error: named.name }),
    );
    pendingDeletes.current.delete(gone);
    folderMoveBusy.current = false;
    setFolderTransfer(null);
    const result = outcome?.result;
    const now = folderRef.current;
    if (result?.sourceRemoved) {
      const target = result.target;
      const rebase = (path: string) => within(path, req.source) ? target + path.slice(req.source.length) : path;
      const mapped = [...new Set(foldersRef.current.map(rebase))];
      const roots = mapped.filter((path) => !within(path, target)
        || !mapped.some((other) => path !== other && within(path, other)));
      foldersRef.current = roots;
      setFolders(roots);
      const last = loadLibrary().image;
      saveLibrary({ folders: roots, ...(last ? { image: rebase(last) } : {}) });
      const open = new Set([...expandedRef.current].map(rebase));
      expandedRef.current = open;
      setExpandedTo(open);
      const concealed = new Set([...hiddenRef.current].map(rebase));
      hiddenRef.current = concealed;
      setHidden(concealed);
      saveLibrary({ hidden: [...concealed] });
      addPathToLibrary(target);
      if (now && !immichRef.current && within(now, req.source)) {
        await showFolder(rebase(now));
        return;
      }
    } else setFolderRefresh((n) => n + 1);
    if (now && !immichRef.current && (within(now, req.source) || within(now, plan.target)
      || (includeSubRef.current && (within(req.source, now) || within(plan.target, now))))) {
      await showFolder(now, true);
    }
  };
  const startRename = (targets: ImageEntry[]) => {
    const stacks = new Map<string, ImageEntry[]>();
    const byId = new Map(imagesRef.current.map((photo) => [photo.imgid, photo]));
    for (const [id, companions] of partnersRef.current) {
      const cover = byId.get(id);
      if (!cover) continue;
      // the original leads: its name and details fill in the pattern
      const original = originalOf(cover);
      if (isRemote(original)) continue;
      const group = [original, ...[cover, ...companions].filter((i) => i !== original && !isRemote(i))];
      for (const photo of group) stacks.set(photo.path, group);
    }
    const order = new Map(oldestFirstRef.current.map((photo, n) => [photo.imgid, n]));
    const sorted = [...targets].sort((a, b) => (order.get(a.imgid) ?? Infinity) - (order.get(b.imgid) ?? Infinity));
    const seen = new Set<string>();
    const groups: ImageEntry[][] = [];
    for (const photo of sorted) {
      if (seen.has(photo.path)) continue;
      const stack = stacks.get(photo.path);
      const group = stack?.map((member) => member.path === photo.path ? photo : member) ?? [photo];
      groups.push(group);
      for (const member of group) seen.add(member.path);
    }
    if (groups.length) setRenameGroups(groups);
  };

  const applyRename = async (items: RenameItem[]) => {
    const folder = folderRef.current;
    const search = combined.current?.getState();
    const query = search?.query as SearchQuery | null | undefined;
    const selected = imagesRef.current.filter((photo) => selectionRef.current.has(photo.imgid));
    const anchor = imagesRef.current.find((photo) => photo.imgid === pickAnchor.current);
    const { result, active, asked } = await engineTurn(async () => {
      const asked = openGen.current;
      const open = imagesRef.current.find((photo) => isOpen(photo))
        ?? (openCellRef.current && isOpen(openCellRef.current) ? openCellRef.current : null);
      // the open photo, when it is renamed
      const active = open && items.some((item) => item.path === open.path) ? open : null;
      if (active) {
        if (croppingRef.current) leaveCrop(true);
        await closePhotoNow(true);
      }
      const result = await commands.renameFiles(items).catch(async (error) => {
        if (active) await openFileNow(active.path, active.imgid);
        throw error;
      });
      return { result, active, asked };
    });

    const moved = new Map(result.rows
      .filter((row) => !row.error && row.oldPath !== row.newPath)
      .map((row) => [row.oldPath, row.newPath]));
    const refresh = moved.size > 0 || result.rows.some((row) => row.error);
    if (refresh) {
      followed.current = followRename(followed.current, selected, anchor, moved, Date.now() + 30000);
      loader.current!.clear();
      updateImages(imagesRef.current.filter((photo) => !moved.has(photo.path)));
      if (search && query && search.generation === combined.current?.getState().generation) {
        const enabled = (["local", "immich"] as const).filter(source => search.sources[source].status !== "idle");
        await combined.current!.search(query, enabled);
      } else if (folder && folder === folderRef.current && !immichRef.current) {
        await showFolder(folder, true);
      }
    }

    const identity = (path: string, version?: number) => JSON.stringify([path, version ?? 0]);
    const refreshed = new Map(imagesRef.current.map((photo) => [identity(photo.path, photo.version), photo]));
    const matching = (photo: ImageEntry) => refreshed.get(identity(moved.get(photo.path) ?? photo.path, photo.version));
    if (active) {
      const path = moved.get(active.path) ?? active.path;
      let restored = matching(active);
      if (!restored && active.copy) {
        // A name-based Find query may no longer include the renamed copy.
        const photos = await openFolder(parentDir(path)).catch(() => []);
        restored = photos.find((photo) => photo.path === path && photo.version === active.version);
      }
      if (restored || !active.copy) await engineTurn(async () => {
        // not over a photo the user opened meanwhile
        if (asked !== openGen.current && session.current) return;
        await openFileNow(restored?.path ?? path, restored?.imgid);
      });
    }
    if (refresh) {
      setSelection(new Set(selected.flatMap((photo) => {
        const match = matching(photo);
        return match ? [match.imgid] : [];
      })));
      pickAnchor.current = anchor ? matching(anchor)?.imgid ?? null : null;
    }
    if (moved.size) setStatus(t("dialogs.rename.success", { n: moved.size, count: formatNumber(moved.size) }));
    return result.rows;
  };
  const deleteRejected = async (requested: ImageEntry[], trashOnly = false) => {
    // a rejected original stays while a virtual copy of it is not rejected
    const { go: list, kept } = splitKept(requested, imagesRef.current);
    const keptNote = (files: KeptFile[]) => {
      const names = files.slice(0, 8).map((f) => t("app.deleteRejected.keptFile",
        { name: f.filename, n: f.versions.length, versions: f.versions.join(", ") })).join("; ")
        + (files.length > 8 ? "; " + t("app.deleteRejected.more", { n: files.length - 8 }) : "");
      return t("app.deleteRejected.kept", { n: files.length, count: formatNumber(files.length), names });
    };
    if (!list.length) { if (kept.length) setStatus(keptNote(kept)); return; }
    const n = list.length;
    // a network share has no Trash: those photos are deleted outright, so say so first
    const flags = await commands.onNetworkShare(list.map((i) => i.path)).catch(() => []);
    if (trashOnly && (flags.length !== n || flags.some(Boolean))) throw t("app.enhance.trashUnavailable");
    const network = list.filter((_, k) => flags[k]).length;
    // named, so a wrong selection shows before anything moves
    const names = list.slice(0, 8).map((i) => i.filename).join("\n") + (n > 8 ? "\n" + t("app.deleteRejected.more", { n: n - 8 }) : "");
    const kind = network === 0 ? "trash" : network === n ? "allNetwork" : "someNetwork";
    const ok = await ask(trashOnly ? t("app.enhance.lastStep", { name: list[0].filename, trash: TRASH })
                                  : t(`app.deleteRejected.${kind}`, { n, name: list[0].filename, network, trash: TRASH, names })
                                    + (kept.length ? "\n\n" + keptNote(kept) : ""),
                         { title: t(trashOnly ? "app.enhance.undo" : "app.deleteRejected.title"), kind: "warning",
                           okLabel: network === 0 ? t("app.deleteRejected.moveLabel", { trash: TRASH }) : t("app.deleteRejected.deleteLabel") });
    if (!ok) return;
    // an original takes its virtual copies with it; a copy goes alone
    const ids = new Set(list.map((i) => i.imgid)), files = new Set(list.filter((i) => !i.copy).map((i) => i.path));
    const gone = (i: ImageEntry) => ids.has(i.imgid) || files.has(i.path);
    const dir = folderRef.current;
    pendingDeletes.current.add(gone);
    updateImages(imagesRef.current);
    try {
      await leavePhoto(gone);
      const reply = await commands.trashFiles(list.map((i) => i.imgid), trashOnly ? true : null);
      // a copy the list did not show kept its file: read the folder again
      if (reply.kept.length) {
        pendingDeletes.current.delete(gone);
        if (dir && folderRef.current === dir && !immichRef.current) await showFolder(dir, true);
      }
      const items = (count: number) => (n === 1 ? list[0].filename : t("app.status.photoCount", { count }));
      const done = n - reply.kept.length, away = Math.min(network, done);
      const deleted = !done ? "" : away === 0 ? t("app.status.movedToTrash", { items: items(done), trash: TRASH })
        : away === done ? t("app.status.deletedFromNetwork", { items: items(done) })
        : t("app.status.deletedMixed", { moved: items(done - away), deleted: items(away), trash: TRASH });
      const left = [...kept, ...reply.kept];
      setStatus([deleted, left.length ? keptNote(left) : ""].filter(Boolean).join(". "));
    } catch (e) {
      // Re-read disk: a failed batch may already have moved some files.
      pendingDeletes.current.delete(gone);
      if (dir && folderRef.current === dir && !immichRef.current) await showFolder(dir, true);
      setStatus(t("app.status.deleteError", { error: trashOnly ? enhanceError(e) : e }));
    } finally {
      pendingDeletes.current.delete(gone);
    }
  };
  // Lightroom's Create Virtual Copy: another version of each photo, starting
  // from its edit as it stands, listed after the original and its copies.
  // the last one made opens, as in Lightroom
  const createCopies = async (list: ImageEntry[]) => {
    let made: ImageEntry | null = null;
    for (const src of list.filter(localPhoto)) {
      try {
        // the engine saves the open photo's edit first, which its thumbnail then shows
        const copy = await commands.createVirtualCopy(src.imgid);
        if (session.current?.imgid === src.imgid) loader.current!.invalidate(src.imgid);
        const all = imagesRef.current;
        const last = all.reduce((at, i, k) => (i.path === src.path ? k : at), -1);
        updateImages([...all.slice(0, last + 1), copy, ...all.slice(last + 1)]);
        made = copy;
      } catch (e) {
        setStatus(t("app.status.virtualCopyError", { error: e }));
        break;
      }
    }
    if (!made) return;
    setSelection(new Set([made.imgid]));
    await openFile(made.path, made.imgid);
    setStatus(t("app.status.virtualCopyMade", { version: made.version, filename: made.filename }));
  };
  const createCopiesRef = useRef(createCopies);
  createCopiesRef.current = createCopies;
  // the copies out of the library, their sidecars to the Trash; the file
  // stays with its original. the open one gives way to its original first
  const removeCopies = async (list: ImageEntry[]) => {
    const copies = list.filter((i) => i.copy);
    const gone = new Set<number>();
    let problem: string | null = null;
    const left = await engineTurn(async () => {
      const cur = currentRef.current;
      if (cur && copies.some((i) => i.imgid === cur.imgid)) {
        // a search can list a copy without its original: no photo is open then
        const original = imagesRef.current.find((i) => i.path === cur.path && !i.copy);
        if (!original) {
          if (croppingRef.current) leaveCrop(true);
          await closePhotoNow();
        } else if (!await openFileNow(cur.path, original.imgid)) return false;
      }
      for (const c of copies) {
        try {
          const trashed = await commands.removeVirtualCopy(c.imgid);
          gone.add(c.imgid);
          if (trashed) problem = t("app.status.sidecarTrashError", { filename: c.filename, version: c.version, trash: TRASH, error: trashed });
        } catch (e) {
          problem = t("app.status.virtualCopyRemoveError", { error: e });
          break;
        }
      }
      return true;
    }).catch((e) => { setStatus(t("app.status.error", { error: metadataErrorText(e) })); return false; });
    if (!left) return;
    updateImages(imagesRef.current.filter((i) => !gone.has(i.imgid)));
    setStatus(problem ?? (gone.size === 1
      ? t("app.status.virtualCopyRemoved", { version: copies[0].version, filename: copies[0].filename })
      : t("app.status.virtualCopiesRemoved", { count: gone.size })));
  };

  // no photo open: the last one was deleted
  const closePhoto = () => engineTurn(() => closePhotoNow());
  // the open photo saved and closed for good: Immage is quitting or starting
  // again. throws when it cannot be saved, with the photo still in use
  const saveForLeaving = async (sending = () => {}) => {
    if (croppingRef.current) leaveCrop(true);
    await Promise.allSettled([...pendingEdits.current]);
    await settings.flush().catch(() => {});
    const s = session.current;
    if (!s || s.abandoned) return;
    autoPending.current.drop();
    dropAutoTone();
    s.stopMatch();
    // its failure is close()'s to report
    await s.settled().catch(() => {});
    sending();
    await s.close();
  };
  const [quitView, setQuitView] = useState<QuitView | null>(null);
  const saveForLeavingRef = useRef(saveForLeaving);
  saveForLeavingRef.current = saveForLeaving;
  const unsavedRef = useRef(false);
  unsavedRef.current = !!unsavedPhoto;
  const [quitting] = useState(() => new Quitting({
    step: (step) => { void commands.quitStep(step); },
    busy: () => pastingRef.current || unsavedRef.current,
    turn: (run) => engineTurns.current.run(run),
    save: (sending) => saveForLeavingRef.current(sending),
    show: setQuitView,
  }));
  useEffect(() => {
    const off = listen<"camera" | "save" | "still">("quit-asked", (e) => quitting.asked(e.payload));
    void off.then(() => commands.quitReady());
    return () => { void off.then((f) => f()); };
  }, [quitting]);
  // a batch ended, or a question about the photo being left came up
  useEffect(() => { quitting.waits(); }, [quitting, pasting, unsavedPhoto]);
  // before the installer replaces the engine's files, or Immage starts again:
  // the edit saved, then the engine stopped
  // `givenUp`: nobody waits for it any more, so the engine must stay
  const stopEngine = (givenUp = () => false) => engineTurn(async () => {
    if (givenUp()) throw new Error("given up");
    await saveForLeaving();
    if (activeUsbCamera) await commands.cameraRelease(activeUsbCamera).catch(() => {});
    if (givenUp()) {
      await closePhotoNow();
      throw new Error("given up");
    }
    await commands.engineQuit();
  });
  // an export, a merge, a denoise or a cull ends with the engine: the user says
  // whether it may be cut off. work the user already gave up is not asked about twice
  const [stopWork, setStopWork] = useState<StopWork | null>(null);
  const givenUpWork = useRef<number[]>([]);
  const mayStopWork = async () => {
    const work = runningWork();
    if (work.every((j) => givenUpWork.current.includes(j.id))) return true;
    const go = await new Promise<boolean>((answer) => setStopWork({ work: work.map((j) => j.what), answer }));
    setStopWork(null);
    givenUpWork.current = go ? work.map((j) => j.id) : [];
    return go;
  };
  // a relaunch cannot wait for a shot once it began
  const saveAndRelaunch = async () => {
    givenUpWork.current = [];
    if (!await mayStopWork()) {
      const kept = t("app.stopWork.kept");
      setStatus(kept);
      throw kept;
    }
    try {
      await commands.cameraFinish();
      await stopEngine();
      await relaunch();
    } catch (e) {
      void commands.cameraResume();
      setStatus(t("app.status.error", { error: metadataErrorText(e) }));
      throw e;
    }
  };
  // the update's limit starts once a batch and a shot are over
  const beforeUpdate = async () => {
    await engineTurn(async () => {});
    await commands.cameraFinish();
  };
  const closePhotoNow = async (confirmSave = false) => {
    const s = session.current;
    if (!s) return;
    wbTarget.current = null;
    autoPending.current.drop();
    dropAutoTone();
    await s.close(confirmSave);
    await commands.closeImage().catch(() => {});
    endPadOpening();
    session.current = null;
    currentRef.current = null;
    setCurrent(null);
    setOpenCell(null);
    setValues({});
    resetCanvases();
    for (const c of [canvas.current, baseCanvas.current, navThumb.current, clipBase.current, clipSharp.current]) if (c) c.width = 0;
  };

  // Edit In: photos handed to another application (plugins.ts), which is
  // then watched for the files it saves (plugins.rs). each comes back beside
  // its photo, and the first of a hand-off opens
  const refreshPluginFiles = async (paths: string[], original?: string) => {
    const open = currentRef.current;
    const editing = session.current;
    let fresh: Awaited<ReturnType<typeof commands.meta>>["image"] | undefined;
    if (open && editing && paths.includes(open.path) &&
        await openFile(open.path, editing.imgid, editing).catch(() => false)) {
      fresh = (await commands.meta(editing.imgid).catch(() => null))?.image;
    }
    const folder = folderRef.current;
    const visible = folder && !immichRef.current && (
      paths.some(path => parentDir(path) === folder || (includeSubRef.current && within(path, folder))) ||
      imagesRef.current.some(image => image.path === original || paths.includes(image.path))
    );
    const reload = visible ? showFolder(folder, true) : null;
    if (fresh && isOpen(fresh)) {
      patchImage(fresh.imgid, fresh);
      setOpenCell(fresh);
      if (inspectedIdRef.current === fresh.imgid) {
        setMetaText(fresh.metadata);
        setKeywordsFor(fresh.imgid, fresh.keywords);
      }
    }
    for (const image of imagesRef.current) {
      if (!paths.includes(image.path)) continue;
      loader.current!.invalidate(image.imgid);
      pasteRevisions.current.set(image.imgid, (pasteRevisions.current.get(image.imgid) ?? 0) + 1);
    }
    await reload;
  };
  const pluginFilesChanged = useRef(refreshPluginFiles);
  pluginFilesChanged.current = refreshPluginFiles;
  const [plugins, setPluginsState] = useState<PluginConfig[]>([]);
  const [addingPlugin, setAddingPlugin] = useState(false);
  const [pluginsReady, setPluginsReady] = useState(false);
  const currentPlugins = useRef<PluginConfig[]>([]);
  const savedPlugins = useRef<PluginConfig[]>([]);
  const pendingAdd = useRef<Promise<PluginConfig[] | null>>(undefined);
  const publishPlugins = (list: PluginConfig[]) => {
    currentPlugins.current = list;
    setPluginsState(list);
  };
  useEffect(() => {
    void loadPlugins().then(list => { savedPlugins.current = list; publishPlugins(list); setPluginsReady(true); });
  }, []);
  const addProgram = async (plugin: PluginConfig) => {
    setAddingPlugin(true);
    const pending = addPlugin(plugin);
    pendingAdd.current = pending;
    try {
      const saved = await pending;
      if (saved) { savedPlugins.current = saved; publishPlugins(saved); }
      return !!saved;
    } finally {
      pendingAdd.current = undefined;
      setAddingPlugin(false);
    }
  };
  const setPlugins = (edit: (list: PluginConfig[]) => PluginConfig[], saved = false) => {
    if (pendingAdd.current) {
      void pendingAdd.current.then(() => setPlugins(edit, saved));
      return;
    }
    const list = edit(currentPlugins.current);
    publishPlugins(list);
    if (saved) savedPlugins.current = list;
    else void storePlugins(list).then(stored => {
      if (stored) savedPlugins.current = stored;
      else if (currentPlugins.current === list) {
        publishPlugins(savedPlugins.current);
        setStatus(t("plugins.save.failed"));
      }
    });
  };
  const returns = useRef(new Map<string, PluginReturn>());
  useEffect(() => { void loadReturns().then((l) => { for (const r of l) returns.current.set(r.result, r); }); }, []);
  // the hand-offs still waiting, by token
  type Waiting = { token: number; name: string; back: number; total: number; opened: boolean };
  const [waiting, setWaiting] = useState<Waiting[]>([]);
  const waitingRef = useRef(waiting);
  const updateWaiting = (update: (current: Waiting[]) => Waiting[]) => {
    waitingRef.current = update(waitingRef.current);
    setWaiting(waitingRef.current);
  };
  const [photoCraftBusy, setPhotoCraftBusy] = useState<{ choice: PhotoCraftEdit | null; file: string } | null>(null);
  const photoCraftPreflighting = useRef(false);
  type PhotoCraftChoiceContext = {
    selection: ChoicePhoto; focusId: number; volumes: (string | undefined)[]; psbEstimate: number | "tiff-rejected" | null; editorTooLarge?: boolean;
  };
  const photoCraftPreflight = (targets: ImageEntry[], editor?: PluginConfig) => commands.pluginPhotoCraftPreflight(
    targets.map(photo => photo.imgid),
    targets.map(({ exif, width, height }) => [width || exif.file_width || 0, height || exif.file_height || 0]),
    editor ?? null,
  );
  const [photoCraftChoice, setPhotoCraftChoice] = useState<{
    action: EditInAction; spec: ChooserSpec; targets: ImageEntry[];
  } & PhotoCraftChoiceContext | null>(null);
  const closePhotoCraftChoice = (focusId: number) => {
    setPhotoCraftChoice(null);
    focusEditInSource(focusId);
  };
  const focusEditInSource = (focusId: number) => {
    requestAnimationFrame(() => {
      const thumb = document.querySelector<HTMLElement>(`.thumb[data-imgid="${focusId}"]`)
        ?? document.querySelector<HTMLElement>(".filmstrip .thumb.active, .filmstrip .thumb.selected, .filmstrip .thumb[data-imgid]");
      if (!thumb) return;
      if (!thumb.hasAttribute("tabindex")) {
        thumb.tabIndex = -1;
        thumb.addEventListener("blur", () => thumb.removeAttribute("tabindex"), { once: true });
      }
      thumb.focus({ preventScroll: true });
    });
  };
  const pureRawSources = (targets: ImageEntry[]) =>
    // PureRAW denoises the camera original itself, not a DNG made from it
    [...new Map(targets.map(originalOf).map(photo => [photo.remote?.localPath ?? photo.path, photo])).values()];
  const editInTargets = (targets: ImageEntry[]) => {
    const behindRaw = new Set([...partnersRef.current.values()].flat().map(photo => photo.imgid));
    return targets.filter(photo => localPhoto(photo) && !behindRaw.has(photo.imgid));
  };

  const [editInMenuOpened, setEditInMenuOpened] = useState<typeof fileMenu>(null);
  const [editInMenu, setEditInMenu] = useState<{
    menu: typeof fileMenu; programs: PluginConfig[]; hints: Map<string, string | null | false>;
  }>();
  const needsMenuPreflight = (cfg: PluginConfig, targets: ImageEntry[], selectedCount: number) => {
    const handoff = pluginHandoff(cfg);
    if (handoff === "photocraft") {
      const kind = photoCraftChoiceKind(handoff, selectedCount, targets);
      return kind && (cfg.kind === "photocraft" && kind === "RASTER" || cfg.defaultAction && cfg.defaultAction !== "ask");
    }
    return cfg.defaultAction ? cfg.defaultAction !== "ask" : handoff === "macrostudio" || cfg.kind === "dxo-pureraw";
  };
  useEffect(() => {
    if (!fileMenu?.imgid || editInMenuOpened !== fileMenu) return;
    const sources = editInTargets(fileMenu.targets);
    const count = fileMenu.selected.length;
    setEditInMenu({ menu: fileMenu, programs: plugins, hints: new Map() });
    // Paint first. Check only submenu rows that could launch without asking.
    requestAnimationFrame(() => {
      for (const cfg of plugins) {
        if (unfit({ cfg }, sources) || !needsMenuPreflight(cfg, sources, count)) continue;
        void readMenuHint(cfg, sources, count).catch(() => false as const).then(hint => {
          setEditInMenu(current => current?.menu === fileMenu && current.programs === plugins
            ? { ...current, hints: new Map(current.hints).set(cfg.id, hint) } : current);
        });
      }
    });
  }, [fileMenu, editInMenuOpened, plugins]);

  const chooseEditIn = async (action: EditInAction, targets: ImageEntry[], selectedCount: number,
    focusId: number | null, optionHeld: boolean) => {
    const handoff = pluginHandoff(action.cfg);
    if (handoff === "pureraw") return choosePureRaw(action, pureRawSources(targets), focusId ?? targets[0].imgid, optionHeld);
    if (handoff === "helicon" || handoff === "macrostudio") return chooseHelicon(action, targets, focusId ?? targets[0].imgid, optionHeld);
    const kind = photoCraftChoiceKind(handoff, selectedCount, targets);
    if (!kind) return editIn(action, targets);
    if (photoCraftBusy || photoCraftChoice || photoCraftPreflighting.current) return;
    const [target] = targets;
    const custom = action.cfg.kind === "custom" ? action.cfg : undefined;
    let choice: PhotoCraftEdit;
    let context: PhotoCraftChoiceContext;
    const preparing = t("dialogs.common.preparing");
    photoCraftPreflighting.current = true;
    setStatus(preparing);
    try {
      const folders = targets.map(photo => parentDir(photo.path));
      const unique = [...new Set(folders)];
      const [preflight, mounts] = await Promise.all([
        photoCraftPreflight(targets, custom),
        unique.every(folder => volumesRef.current.has(folder))
          ? unique.map(folder => volumesRef.current.get(folder))
          : commands.folderVolumes(unique).catch(() => []),
      ]);
      const [photos, psbEstimate, editorTooLarge] = preflight;
      const volumes = folders.map(folder => mounts[unique.indexOf(folder)]?.name || undefined);
      const selection: ChoicePhoto = kind === "MULTI" ? { kind, photos } : { kind, photo: photos[0] };
      context = { selection, focusId: focusId ?? target.imgid, volumes, psbEstimate, editorTooLarge };
      const plan = planPhotoCraftEdit(selection, action.cfg.name, action.cfg.defaultAction, optionHeld, { ...context, hiddenModes: action.cfg.hiddenModes, custom });
      setStatus(current => current === preparing ? "" : current);
      if ("spec" in plan) {
        setPhotoCraftChoice({ action, spec: plan.spec, targets, ...context });
        return;
      }
      choice = plan.launch;
    } catch (error) {
      setStatus(t("app.status.pluginFailedName", { name: action.cfg.name, message: photoCraftErrorText(error, custom?.name) }));
      return;
    } finally {
      photoCraftPreflighting.current = false;
    }
    return editIn(action, targets, choice, context);
  };
  const pureRawPending = useRef(false);
  const [pureRawBusy, setPureRawBusy] = useState(false);
  const [pureRawChoice, setPureRawChoice] = useState<{
    action: EditInAction; targets: ImageEntry[]; focusId: number; spec: ChooserSpec<PureRawMode>;
  } | null>(null);
  const closePureRaw = (focusId: number) => {
    setPureRawChoice(null);
    focusEditInSource(focusId);
  };
  const pureRawPreflight = async (cfg: PluginConfig, targets: ImageEntry[]) => {
    const imgids = targets.map(photo => photo.imgid);
    const folders = targets.map(photo => parentDir(photo.remote?.localPath ?? photo.path));
    const unique = [...new Set(folders)];
    const [facts, mounts] = await Promise.all([
      commands.pluginPureRawPreflight(cfg.id, imgids),
      unique.every(folder => volumesRef.current.has(folder))
        ? unique.map(folder => volumesRef.current.get(folder)) : commands.folderVolumes(unique).catch(() => []),
    ]);
    return facts.map(([sourceWritable, resultsWritable, volumeReadOnly, copyName], i) => ({
      file: targets[i].filename, copyName, sourceWritable, resultsWritable, volumeReadOnly,
      volume: mounts[unique.indexOf(folders[i])]?.name,
    }));
  };
  const choosePureRaw = async (action: EditInAction, targets: ImageEntry[], focusId: number,
    optionHeld: boolean, mode?: PureRawMode) => {
    if (pureRawPending.current || (!mode && pureRawChoice)) return;
    const { cfg } = action;
    const custom = cfg.kind === "custom";
    const describeError = (error: unknown) => {
      const code = String(error);
      if (code === "pureraw-overlap" && custom) return t("dialogs.editIn.customRaw.overlap");
      if (["pureraw-overlap", "pureraw-ambiguous", "pureraw-copy-off", "pureraw-copy-kept", "pureraw-reservations-full"].includes(code)) {
        return t(`dialogs.editIn.${code}`);
      }
      return custom ? t("dialogs.editIn.customRaw.launchFailed") : photoCraftErrorText(error);
    };
    const preparing = t("dialogs.common.preparing");
    pureRawPending.current = true;
    setPureRawBusy(true);
    setStatus(preparing);
    try {
      await pendingPluginWrite();
      if (custom && !currentPlugins.current.includes(cfg)) return;
      const facts = mode ? [] : await pureRawPreflight(cfg, targets);
      const initial = mode ? { launch: mode } : planPureRawEdit(facts, cfg, optionHeld);
      if ("spec" in initial) {
        setPureRawChoice({ action, targets, focusId, spec: initial.spec });
        return;
      }
      const { launch } = initial;
      const token = nextJobId();
      updateWaiting(all => [...all, { token, name: cfg.name, back: 0, total: 0, opened: false }]);
      try {
        const count = await commands.pluginPureRaw(cfg.id, token, targets.map(photo => photo.imgid), launch === "rawcopy");
        updateWaiting(all => all.map(wait => wait.token === token ? { ...wait, total: count } : wait));
        if (mode) closePureRaw(focusId);
        setStatus(t("app.status.pluginSentItems", {
          items: t("dialogs.editIn.photoCount", { n: count, count: formatNumber(count) }), name: cfg.name,
        }));
      } catch (error) {
        updateWaiting(all => all.filter(wait => wait.token !== token));
        const code = String(error);
        const folder = code === "pureraw-folder";
        if (custom || code === "pureraw-copy-kept") {
          const refreshed = await pureRawPreflight(cfg, targets).catch(() => undefined);
          const available = refreshed ?? facts;
          const next = available.length && planPureRawEdit(available, { ...cfg, defaultAction: "ask" },
            false, folder && refreshed ? launch : undefined);
          const spec = next && "spec" in next ? next.spec : pureRawChoice?.spec;
          if (!spec) throw error;
          const banners = folder && refreshed && available.length ? spec.banners : [
            { kind: "refusal" as const, text: describeError(error) }, ...spec.banners.filter(banner => banner.kind !== "refusal"),
          ];
          setPureRawChoice({ action, targets, focusId, spec: { ...spec, banners } });
        } else if (folder) {
          const next = planPureRawEdit(await pureRawPreflight(cfg, targets), cfg, false, launch);
          if ("spec" in next) setPureRawChoice({ action, targets, focusId, spec: next.spec });
        } else throw error;
      }
    } catch (error) {
      setStatus(t("app.status.pluginFailedName", { name: cfg.name, message: describeError(error) }));
    } finally {
      pureRawPending.current = false;
      setPureRawBusy(false);
      setStatus(current => current === preparing ? "" : current);
    }
  };
  const [heliconBusy, setHeliconBusy] = useState(false);
  const [heliconChoice, setHeliconChoice] = useState<{
    action: EditInAction; targets: ImageEntry[]; focusId: number; spec: ChooserSpec<HeliconMode>;
  } | null>(null);
  const closeHelicon = (focusId: number) => {
    setHeliconChoice(null);
    focusEditInSource(focusId);
  };
  const heliconPreflight = async (cfg: PluginConfig, targets: ImageEntry[], macro: boolean) => {
    const folders = targets.map(photo => parentDir(photo.remote?.localPath ?? photo.path));
    const unique = [...new Set(folders)];
    const [[writable, raw, volumeReadOnly], mounts] = await Promise.all([
      commands.pluginHeliconPreflight(targets.map(photo => photo.imgid), macro || cfg.tiffWhere === "beside"),
      unique.every(folder => volumesRef.current.has(folder))
        ? unique.map(folder => volumesRef.current.get(folder)) : commands.folderVolumes(unique).catch(() => []),
    ]);
    return targets.map((photo, i) => ({ file: photo.filename, path: photo.remote?.localPath ?? photo.path, raw: raw[i],
      writable: writable[i], volumeReadOnly: volumeReadOnly[i], copy: photo.copy,
      volume: mounts[unique.indexOf(folders[i])]?.name,
    }));
  };
  const readMenuHint = async (cfg: PluginConfig, sources: ImageEntry[], count: number): Promise<string | null> => {
    const handoff = pluginHandoff(cfg);
    const custom = cfg.kind === "custom" ? cfg : undefined;
    if (handoff === "pureraw") {
      await pendingPluginWrite();
      const facts = await pureRawPreflight(cfg, pureRawSources(sources));
      const plan = planPureRawEdit(facts, cfg, false);
      return "launch" in plan ? t(`dialogs.editIn.pureraw.${plan.launch}`) : null;
    }
    if (handoff === "helicon" || handoff === "macrostudio") {
      const macro = handoff === "macrostudio";
      const facts = await heliconPreflight(cfg, sources, macro);
      const plan = planHeliconEdit(facts, cfg, false, undefined, {
        macro, stacker: custom && { name: cfg.name, renderedOnly: isZereneStacker(cfg.app) },
      });
      return "launch" in plan ? t(`plugins.helicon.mode.${plan.launch}`) : null;
    }
    const kind = photoCraftChoiceKind(handoff, count, sources);
    if (!kind) return t("plugins.menu.open");
    const [photos, psbEstimate, editorTooLarge] = await photoCraftPreflight(sources, custom);
    const selection: ChoicePhoto = kind === "MULTI" ? { kind, photos } : { kind, photo: photos[0] };
    const plan = planPhotoCraftEdit(selection, cfg.name, cfg.defaultAction, false, {
      psbEstimate, editorTooLarge, custom, hiddenModes: cfg.hiddenModes,
    });
    if ("spec" in plan) return null;
    const layers = custom ? custom.strategy === "raster" && custom.editMulti === "layers" && kind === "MULTI" : kind === "RAW" || kind === "MULTI";
    const label = plan.launch === "copy-with-adjustments" && layers ? "dialogs.editIn.layers"
      : photoCraftModes.find(mode => mode.value === plan.launch)!.label;
    return t(label);
  };
  const chooseHelicon = async (action: EditInAction, targets: ImageEntry[], focusId: number,
    optionHeld: boolean, mode?: HeliconMode) => {
    if (heliconBusy || (!mode && heliconChoice)) return;
    const preparing = t("dialogs.common.preparing");
    setHeliconBusy(true);
    setStatus(preparing);
    const macro = pluginHandoff(action.cfg) === "macrostudio";
    let stacker = action.cfg.kind === "custom"
      ? { name: action.cfg.name, renderedOnly: isZereneStacker(action.cfg.app) } : undefined;
    try {
      if (stacker) {
        await pendingPluginWrite();
        const cfg = currentPlugins.current.find(row => row.id === action.cfg.id);
        if (!cfg || pluginHandoff(cfg) !== "helicon") {
          if (mode) closeHelicon(focusId);
          setStatus(t("plugins.save.changed"));
          return;
        }
        if (cfg !== action.cfg) {
          action = { cfg };
          stacker = { name: cfg.name, renderedOnly: isZereneStacker(cfg.app) };
          mode = undefined;
          optionHeld = true;
        }
      }
      const facts = await heliconPreflight(action.cfg, targets, macro);
      const plan = planHeliconEdit(facts, action.cfg, optionHeld, mode, { macro, stacker });
      if ("spec" in plan) {
        setHeliconChoice({ action, targets, focusId, spec: plan.spec });
        return;
      }
      if (stacker) {
        const failure = await editIn({ ...action, mode: plan.launch }, targets);
        if (failure?.refusal) {
          const { refusal, settingsChanged } = failure;
          await pendingPluginWrite();
          if (settingsChanged) {
            const before = currentPlugins.current;
            const saved = await loadPlugins(before);
            if (currentPlugins.current === before) {
              savedPlugins.current = saved;
              publishPlugins(saved);
            }
          }
          const cfg = currentPlugins.current.find(row => row.id === action.cfg.id);
          if (!cfg || pluginHandoff(cfg) !== "helicon") {
            if (mode) closeHelicon(focusId);
            setStatus(refusal);
            return;
          }
          const triedMode = cfg === action.cfg ? plan.launch : undefined;
          action = { cfg };
          stacker = { name: cfg.name, renderedOnly: isZereneStacker(cfg.app) };
          const next = planHeliconEdit(await heliconPreflight(action.cfg, targets, macro).catch(() => facts), cfg, false, triedMode, { stacker, refusal });
          if ("spec" in next) setHeliconChoice({ action, targets, focusId, spec: next.spec });
        } else if (mode) closeHelicon(focusId);
        return;
      }
      if (macro) {
        try {
          await editIn({ ...action, mode: plan.launch }, targets);
          if (mode) closeHelicon(focusId);
        } catch (error) {
          setStatus(preparing);
          const message = error instanceof Error ? error.message : photoCraftErrorText(error);
          const reason = message.startsWith("macro-")
            ? t(`dialogs.editIn.macro.launch.${message.slice(6)}`)
            : t("app.status.pluginFailedName", { name: action.cfg.name, message });
          const next = planHeliconEdit(await heliconPreflight(action.cfg, targets, macro), action.cfg, false, plan.launch, { macro, refusal: reason });
          if ("spec" in next) setHeliconChoice({ action, targets, focusId, spec: next.spec });
        }
        return;
      }
      if (mode) closeHelicon(focusId);
      mode = plan.launch;
    } catch (error) {
      setStatus(t("app.status.pluginFailedName", { name: action.cfg.name, message: photoCraftErrorText(error) }));
      return;
    } finally {
      setHeliconBusy(false);
      setStatus(current => current === preparing ? "" : current);
    }
    return editIn({ ...action, mode }, targets);
  };

  const editIn = async (action: EditInAction, targets: ImageEntry[], choice: PhotoCraftEdit | null = null,
    context?: PhotoCraftChoiceContext, allowPsb = false) => {
    const { cfg, mode } = action;
    const kind = kindOf(cfg.kind);
    if (!kind) return;
    const settleSelectedEdit = async () => {
      const s = session.current;
      if (s && targets.some((photo) => photo.imgid === s.imgid)) {
        s.flushEdits();
        await s.settled();
      }
    };
    try {
      if (pluginHandoff(cfg) === "photocraft") {
        if (photoCraftBusy || photoCraftPreflighting.current) return;
        const file = targets[0]?.filename ?? "";
        setPhotoCraftBusy({ choice, file });
        try {
          const custom = cfg.kind === "custom" ? cfg : undefined;
          const run = async (job: number): Promise<string[] | { refusal: PhotoCraftRefusal; file?: string } | { psbEstimate: number | null } | { message: string; sent?: string[] }> => {
            try {
              if (custom) await pendingPluginWrite();
              if (choice !== "copy" && choice !== "original") await settleSelectedEdit();
              return await commands.pluginPhotoCraft(cfg.id, job, targets.map((photo) => photo.imgid), choice, allowPsb, custom ?? null);
            } catch (error) {
              if (context && error && typeof error === "object" && "kind" in error) {
                if (error.kind === "shared" || error.kind === "folder-read-only" || custom && (error.kind === "read-only" || error.kind === "missing" || error.kind === "editor-size")) {
                  return { refusal: error.kind, file: "file" in error && typeof error.file === "string" ? error.file : undefined };
                }
                if (choice === "original" && error.kind === "message"
                  && "message" in error && error.message === "editor-mode-unavailable") {
                  return { refusal: "original-path" };
                }
                if (custom && error.kind === "partial" && "sent" in error && Array.isArray(error.sent)) {
                  return { message: photoCraftErrorText(error, custom.name), sent: error.sent };
                }
                if (error.kind === "psb-required" && "estimate" in error && (error.estimate === null || typeof error.estimate === "number")) {
                  return { psbEstimate: error.estimate };
                }
              }
              const message = photoCraftErrorText(error, custom?.name);
              if (photoCraftChoice || custom && context) return { message };
              throw message;
            }
          };
          const summarize = (result: Awaited<ReturnType<typeof run>>) =>
            Array.isArray(result) ? summarizePhotoCraft(result[0], cfg.name, choice, generatedAction, result)
              : "message" in result ? { text: result.message, ok: false } : null;
          const result = choice === "copy" || choice === "original"
            ? await runInBackground(t(choice === "copy" ? "app.status.pluginCopying" : "app.status.pluginOpening",
              { name: cfg.name, file }), () => run(nextJobId()), summarize, cfg.name)
            : await runRenderedEditIn(t("app.status.pluginRendering", { name: cfg.name }), targets.length,
              t(custom && custom.editMulti !== "layers" ? "app.status.pluginRendering" : "app.status.pluginPreparingLayers",
                { name: cfg.name }), run, summarize, cfg.name);
          if (result && !Array.isArray(result)) {
            if ("message" in result && result.sent) {
              if (photoCraftChoice) closePhotoCraftChoice(photoCraftChoice.focusId);
              if (choice !== "original") await refreshPluginFiles(result.sent.filter(path => !/\.psd$/i.test(path)));
              return;
            }
            if ("message" in result && context) {
              const plan = photoCraftChoice ?? planPhotoCraftEdit(context.selection, cfg.name, "ask", true, {
                ...context, custom, hiddenModes: cfg.hiddenModes,
              });
              if ("spec" in plan) setPhotoCraftChoice({ ...context, action, targets, spec: {
                ...plan.spec, banners: [{ kind: "refusal", text: result.message }, ...plan.spec.banners.filter(banner => banner.kind !== "refusal")],
              } });
              return;
            }
            if (context && ("refusal" in result || "psbEstimate" in result)) {
              let { selection, psbEstimate } = context;
              const refusal = "refusal" in result ? result.refusal : undefined;
              if ("psbEstimate" in result) psbEstimate = result.psbEstimate ?? "tiff-rejected";
              if (refusal && (custom || selection.kind === "TIFF")) {
                const previous = selection.kind === "MULTI" ? selection.photos : [selection.photo];
                const [photos] = await photoCraftPreflight(targets, custom)
                  .catch(() => [previous.map(photo => ({ ...photo, otherVersions: null }))] as const);
                selection = selection.kind === "MULTI" ? { kind: "MULTI", photos } : { kind: selection.kind, photo: photos[0] };
              }
              const saved = photoCraftChoice ? undefined : cfg.defaultAction;
              const next = { ...context, selection, psbEstimate };
              const plan = planPhotoCraftEdit(selection, cfg.name, saved, false, {
                ...next, refusal, refusalFile: "file" in result ? result.file : undefined, custom, hiddenModes: cfg.hiddenModes,
              });
              if ("spec" in plan) setPhotoCraftChoice({ ...next, action, targets, spec: plan.spec });
              return;
            }
          }
          if (result && Array.isArray(result)) {
            if (photoCraftChoice) closePhotoCraftChoice(photoCraftChoice.focusId);
            const files = choice === "original" ? [] : result.filter(path => !/\.ps[db]$/i.test(path));
            if (files.length) await refreshPluginFiles(files);
          }
        } finally {
          setPhotoCraftBusy(null);
        }
        return;
      }
      if (pluginHandoff(cfg) === "helicon") {
        if (!mode || heliconBusy) return;
        setHeliconBusy(true);
        try {
          const rendered = mode === "tiff";
          const manual = mode !== "auto-dng";
          const stacking = manual && cfg.kind !== "custom" ? t("app.status.pluginFinishInHelicon") : t("app.status.pluginStacking", { name: cfg.name });
          const run = async (job: number) => {
            if (rendered) await settleSelectedEdit();
            const result = await commands.pluginHeliconFocus(cfg.id, job, targets.map((photo) => photo.imgid), mode, cfg.kind === "custom" ? cfg : null).catch(error => {
              const message = String(error);
              if (message === "helicon-no-dng") throw t("plugins.custom.noDng", { name: cfg.name });
              if (message === "helicon-app-unavailable") throw t("plugins.custom.appUnavailable", { name: cfg.name });
              if (message === "helicon-temp-unavailable") throw t("plugins.custom.tempUnavailable");
              if (message.startsWith("helicon-stack-kept:")) throw t("plugins.custom.stackKept", { path: message.slice(19) });
              if (message === "helicon-raw-off") throw t("plugins.custom.rawOff");
              if (message === "helicon-auto-dng-off") throw t("dialogs.editIn.helicon.autoDngOff");
              if (message.startsWith("helicon-folder:")) {
                const affected = targets.find(photo => message.replace(/[/\\]+$/, "") === `helicon-folder:${parentDir(photo.path)}`);
                throw t("dialogs.editIn.folderReadOnlyAfterConfirm", { file: (affected ?? targets[0]).filename });
              }
              throw error;
            });
            if (result) {
              returns.current.set(result.result, result);
              await refreshPluginFiles([result.result], result.original);
            }
            return { result, refusal: undefined, settingsChanged: false };
          };
          const runStack = async (job: number) => run(job).catch(error => {
            if (cfg.kind !== "custom") throw error;
            const settingsChanged = error === "helicon-settings-changed";
            const refusal = settingsChanged ? t("plugins.save.changed") : typeof error === "string" ? error : photoCraftErrorText(error);
            return { result: null, refusal, settingsChanged };
          });
          const summarize = ({ result, refusal }: Awaited<ReturnType<typeof runStack>>) => refusal
            ? { text: refusal, ok: false } : result && ({
            text: t("app.status.pluginStackSaved", { name: cfg.name, file: baseName(result.result) }),
            ok: true,
            action: generatedAction(result.result),
          });
          const finished = rendered
            ? await runRenderedEditIn(t("app.status.pluginRendering", { name: cfg.name }), targets.length, stacking, runStack, summarize, cfg.name)
            : await runInBackground(stacking, () => runStack(nextJobId()), summarize, cfg.name);
          return finished;
        } finally {
          setHeliconBusy(false);
        }
        return;
      }
      // a virtual copy sends its file, once
      const photos = [...new Map(targets.map((t) => [t.remote?.localPath ?? t.path, t])).entries()];
      const originals = photos.map(([path]) => path);
      let send = originals;
      // TIFFs with the edit, beside each photo as Lightroom's "-Edit" files;
      // a result named from one is still named from its photo
      if (mode === "tiff") {
        setStatus(t("app.status.pluginWritingTiffs", { name: cfg.name }));
        await settleSelectedEdit();
        send = [];
        for (const [path, frame] of photos) {
          const r = await track(commands.exportImages(Date.now(),
            [{ imgid: frame.imgid, source_path: path, stem: `${baseName(path).replace(/\.[^.]+$/, "")}-Edit` }],
            { dir: parentDir(path), format: "tiff", bpp: 16, colorSpace: "prophoto",
              conflict: "unique", macroPlugin: cfg.id }));
          if (r.failed.length) throw new Error(r.failed[0].error);
          if (r.written.length !== 1) throw new Error(t("plugins.macro.renderIncomplete", { file: frame.filename }));
          send.push(r.written[0]);
        }
      }
      const token = nextJobId();
      if (kind.handoff === "macrostudio") {
        // a TIFF names its photo, so the stack is named and placed from it
        const tiffs = send !== originals;
        await commands.pluginJob({
          token, plugin: cfg.id, mode: tiffs ? "rendered" : "original-raw",
          files: send.map((path, i) => ({ path, origin_path: tiffs ? originals[i] : null })),
          look: cfg.look || null,
        });
        updateWaiting((w) => [...w, { token, name: cfg.name, back: 0, total: 1, opened: false }]);
        setStatus(t("app.status.pluginSentPhotos", { count: send.length, name: cfg.name }));
        return;
      }
    } catch (e) {
      if (kind.handoff === "macrostudio") throw e;
      if (cfg.kind === "custom" && pluginHandoff(cfg) === "helicon") {
        return { refusal: photoCraftErrorText(e), settingsChanged: false };
      }
      setStatus(t("app.status.pluginFailedName", { name: cfg.name, message: e instanceof Error ? e.message : e }));
    }
  };
  // a file is back: shown beside its photo (open_folder puts it there), and
  // the hand-off's first opened
  const pluginReturned = useRef<(r: PluginReturn & { token: number }) => void>(() => {});
  pluginReturned.current = async (r) => {
    returns.current.set(r.result, { original: r.original, result: r.result, plugin: r.plugin, applied: r.applied ?? false });
    const w = waitingRef.current.find((x) => x.token === r.token);
    // Claim the first result before awaiting the folder refresh or another return.
    updateWaiting(all => all.map(x =>
      x.token === r.token ? { ...x, back: x.back + 1, opened: true } : x));
    await refreshPluginFiles([r.result], r.original);
    const name = w?.name ?? plugins.find((cfg) => cfg.id === r.plugin)?.name ?? t("app.status.pluginFallbackName");
    void runInBackground(t("app.status.pluginResult", { name }), async () => r, () => ({
      text: t("app.status.pluginResultBack", { name, file: baseName(r.result) }), ok: true,
      action: generatedAction(r.result, undefined, !!w && !w.opened),
    }), t("app.status.pluginResultFailed"));
  };
  useEffect(() => {
    const offs = [
      listen<string[]>("plugin-files-changed", (e) => {
        void pluginFilesChanged.current(e.payload).catch(error => setStatus(t("app.status.error", { error: metadataErrorText(error) })));
      }),
      listen<PluginReturn & { token: number }>("plugin-returned", (e) => pluginReturned.current(e.payload)),
      listen<{ token: number; reason: string; message?: string }>("plugin-watch-end", (e) => {
        const w = waitingRef.current.find((x) => x.token === e.payload.token);
        updateWaiting((all) => all.filter((x) => x.token !== e.payload.token));
        if (!w) return;
        const { reason, message } = e.payload;
        if (reason === "timeout")
          setStatus(t("app.status.pluginTimeout", { name: w.name, back: w.back, total: w.total }));
        else if (reason === "startup") setStatus(t("app.status.pluginStartup", { name: w.name }));
        else if (reason === "stalled") setStatus(t("app.status.pluginStoppedResponding", { name: w.name }));
        else if (reason === "stopped") setStatus(t("app.status.pluginFailedName", { name: w.name, message: message || t("app.status.stopped") }));
        else if (reason === "error" || reason === "protocol") setStatus(t("app.status.pluginFailedName", { name: w.name, message: message || t("app.status.failed") }));
        else if (reason === "done" && !w.back) setStatus(t("app.status.pluginNothingSaved", { name: w.name }));
      }),
    ];
    return () => { for (const off of offs) void off.then((f) => f()); };
  }, []);

  // the photos the arrow keys would open next, their raws decoded ahead by
  // the engine once this one is up (main.c, _prefetch): a compressed raw's
  // decode, some 300 ms, is then gone from opening them. Preferences' Read
  // ahead says how many, in the direction last stepped and then behind
  const stepDir = useRef<1 | -1>(1);
  // per open: a closed photo's neighbors are not kept decoded
  const prefetched = useRef(new WeakMap<Session, string>());
  const prefetchNext = (s: Session) => {
    const list = shownRef.current, at = list.findIndex((i) => i.imgid === s.imgid);
    if (at < 0) return;
    const { count, both } = loadReadAhead();
    const ids: number[] = [];
    for (const dir of both ? [stepDir.current, -stepDir.current] : [stepDir.current]) {
      for (let k = 1; k <= count; k++) {
        const e = list[at + dir * k];
        if (e && localPhoto(e)) ids.push(e.imgid);
      }
    }
    if (ids.join() === prefetched.current.get(s)) return;
    prefetched.current.set(s, ids.join());
    commands.prefetch(ids).catch(() => {});
  };

  // the open whose frames may paint: a closing photo's late frames are dropped
  const frameOwner = useRef<object | null>(null);
  // the new photo's grid or filmstrip thumbnail, fitted, in place of the last
  // photo until its first frame arrives; blank when it has none
  const showOpening = (id: number | null, path?: string) => {
    resetCanvases();
    showHover(null, () => null, false);
    for (const layer of [baseCanvas, clipBase, copyCanvas, clipSharp, beforeCanvas, hoverCanvas]) {
      if (layer.current) layer.current.width = 0;
    }
    beforeMeta.current = null;
    setLoupeShown(false);
    if (loupeCanvas.current) loupeCanvas.current.style.display = "none";
    const sc = canvas.current;
    if (!sc) return;
    sc.width = 0;
    // the navigator goes with the viewer: never the photo before
    const nav = navThumb.current;
    nav?.getContext("2d")?.clearRect(0, 0, nav.width, nav.height);
    const entry: Known | undefined = (id !== null ? imagesRef.current.find((i) => i.imgid === id) : undefined)
      ?? (path ? imagesRef.current.find((i) => i.path === path && !i.copy) ?? knownRef.current.find((k) => k.path === path && !k.copy) : undefined);
    // the filmstrip's thumbnail at once, by id or, before darktable has
    // one (Immage starting), by the cached listing's key
    const thumb = id !== null ? loader.current?.get(id) : entry ? loader.current?.get(knownKey(entry)) : undefined;
    if (thumb?.width) drawOpening(thumb);
    openingSharp.current = null;
    if (!path) return;
    // then a sharper one, without the engine (seconds from a first frame,
    // more while darktable starts): an unedited RAW's embedded camera
    // preview, or an edited photo's own picture as its edits were last
    // saved (keepOpeningPreview); else the filmstrip's thumbnail from disk
    const version = entry?.version ?? 0, owner = frameOwner.current;
    const still = () => frameOwner.current === owner && firstPainted.current !== owner;
    void (async () => {
      const jpeg = await commands.openingPreview(path, version, !!entry?.edited).catch(() => new ArrayBuffer(0));
      let b = jpeg.byteLength ? await createImageBitmap(new Blob([jpeg], { type: "image/jpeg" })).catch(() => null) : null;
      if (!b && !thumb?.width) b = await fetchCachedThumb({ path, version } as ImageEntry, OPENING_THUMB).catch(() => null);
      // last, the thumbnail last made of it, which may be of an earlier edit
      if (!b && !thumb?.width) b = await fetchKnownThumb(`${version}:${path}`, OPENING_THUMB, false).catch(() => null);
      if (!b) return;
      if (!still()) { b.close(); return; }
      // the startup restore shows the editor for it first: the grid's
      // viewer has no size to draw into. a moment for the layout, by timer
      // (the window may still be hidden, where animation frames never run)
      const leave = openingDrawn.current;
      if (leave) {
        leave();
        for (let i = 0; i < 20 && still() && !drawOpening(b); i++) await new Promise((r) => setTimeout(r, 25));
      } else drawOpening(b);
      // large enough to look at while the pads fill in (Session.padFirst)
      if (Math.max(b.width, b.height) > 2 * OPENING_THUMB) openingSharp.current = owner;
      b.close();
    })();
  };
  // the filmstrip's thumbnail size (library.ts, THUMB_SIZE), which names
  // its entries in the disk cache
  const OPENING_THUMB = 240;
  // the open whose first frame has painted (an opening picture arriving
  // after it is dropped), the last folder read's photos from its cache, and
  // what to do once an opening picture shows (the startup restore leaves
  // the grid for it)
  const firstPainted = useRef<object | null>(null);
  // the open whose own sharp picture shows, not only a small thumbnail
  const openingSharp = useRef<object | null>(null);
  const knownRef = useRef<Known[]>([]);
  const openingDrawn = useRef<(() => void) | null>(null);
  // false when the viewer has no room yet
  const drawOpening = (thumb: ImageBitmap) => {
    showPadOpening(thumb);
    const sc = canvas.current;
    const dpr = window.devicePixelRatio || 1, { w, h } = viewport(), m = 2 * MARGIN * dpr;
    if (!sc || !thumb.width || w <= m || h <= m) return false;
    const z = Math.min((w - m) / thumb.width, (h - m) / thumb.height);
    sc.width = thumb.width;
    sc.height = thumb.height;
    sc.getContext("2d")!.drawImage(thumb, 0, 0);
    drawNavigator(thumb);
    placeCanvas(sc, thumb.width, thumb.height,
      { x: (w - z * thumb.width) / 2, y: (h - z * thumb.height) / 2, k: z }, dpr);
    return true;
  };
  // `imgid` picks one of the file's versions (a virtual copy); without it,
  // the original. false when it did not open
  // opens run one at a time: a newer request replaces any still waiting, so
  // only the latest click wins and two never interleave in the engine
  const openGen = useRef(0);
  const engineTurns = useRef(new EngineTurns());
  // opens asked for and not over yet, and whether the last one that ran succeeded
  const opensAsked = useRef(0);
  const lastOpened = useRef(true);
  const engineTurn = <T,>(turn: () => Promise<T>) => engineTurns.current.run(turn);
  type RemoteOpen = { previewId: number; resolvePath: () => Promise<string> };
  // `refresh`: the session to read its file again, unless another replaced it
  const openFile = (path: string, imgid: number | null = null, refresh: false | Session = false,
                    onFirstFrame?: () => void, remote?: RemoteOpen, keepTethering = false): Promise<boolean> => {
    if (fileKind(path) === "VIDEO") return Promise.resolve(false);
    // a batch reopens its own photo at the end
    if (!refresh && pastingRef.current) return Promise.resolve(false);
    const gen = refresh ? openGen.current : ++openGen.current;
    opensAsked.current++;
    return engineTurn(async () => {
      if (gen !== openGen.current) return false;
      if (refresh) {
        if (refresh !== session.current) return false;
        if (croppingRef.current) leaveCrop(true);
      }
      lastOpened.current = false;
      return lastOpened.current = await openFileNow(path, imgid, !!refresh, onFirstFrame, remote, keepTethering);
    }).then((ok) => {
      // an open that failed or was replaced leaves no first frame to wait for
      if (!ok || gen !== openGen.current) loader.current?.undefer(path);
      return ok;
    }).finally(() => { opensAsked.current--; });
  };
  const openFileNow = async (path: string, imgid: number | null = null, reload = false,
                             onFirstFrame?: () => void, remote?: RemoteOpen, keepTethering = false): Promise<boolean> => {
    const originalId = (path: string) => imgid ?? imagesRef.current.find((i) => i.path === path && !i.copy)?.imgid ?? null;
    const cur = currentRef.current;
    const alreadyOpen = (path: string, id: number | null) =>
      !!session.current && cur?.path === path && (id === null || cur.imgid === id);
    if (!remote && !reload && alreadyOpen(path, originalId(path))) return true;
    // A refinement belongs to the photo and gesture that started it. It must
    // not continue into another open, even when that open later fails.
    wbTarget.current = null;
    autoPending.current.drop();
    dropAutoTone();
    // a crop in progress is kept on the photo being left
    if (!reload && croppingRef.current) leaveCrop(true);
    // the old photo's pixels go before the first await, and its late frames
    // are dropped: only the frames of this open may paint from here on
    const token = {}, previousOwner = frameOwner.current;
    frameOwner.current = token;
    if (!reload) {
      lookShow(null, true);
      beginPadOpening(session.current);
      showOpening(remote?.previewId ?? originalId(path), remote ? undefined : path);
    }
    if (!reload) loader.current?.deferEngine(path);
    // an edit made from here on was meant for the photo being opened
    session.current?.hold();
    if (!reload) session.current?.stopSharp();
    const restoreViewer = () => {
      endPadOpening();
      const kept = session.current;
      if (kept && !kept.abandoned) {
        kept.release();
        // what the panels showed of a refused edit
        setValues({ ...kept.values });
        setLookState(kept.look);
        setLookAmount(kept.lookAmount);
        setCustomHsl([...kept.customHsl]);
        syncMasks();
        syncSpots();
      }
      // the photo that was open still is: its frames paint again, and the
      // layers cleared above are drawn afresh
      frameOwner.current = previousOwner;
      if (reload) {
        // a frame that came meanwhile was dropped
        if (kept && !kept.abandoned) kept.requestRender();
        return;
      }
      if (session.current && !session.current.abandoned) {
        baseStale.current = true;
        overviewHash.current = null;
        session.current.requestRender();
      } else if (canvas.current) canvas.current.width = 0;
    };
    let exists: boolean;
    try {
      if (remote) path = await remote.resolvePath();
      if (remote && alreadyOpen(path, originalId(path))) {
        restoreViewer();
        setStatus("");
        return true;
      }
      exists = await commands.pathExists(path);
    } catch (e) {
      restoreViewer();
      throw e;
    }
    const id = originalId(path);
    if (!exists) {
      restoreViewer();
      setStatus(t("app.status.fileNotFound", { path: baseName(path) }));
      if (folderRef.current && !immichRef.current) void showFolder(folderRef.current, true);
      return false;
    }
    if (id !== null) editedPreviews.cancel(id);
    // render-ahead waits for this photo's first frame
    editedPreviews.hold();
    const old = session.current;
    let closed = false;
    // the new session once opened, until session.current adopts it
    let fresh: Session | undefined;
    try {
      if (session.current) {
        const o = session.current;
        await Promise.allSettled([...pendingEdits.current]);
        if (!o.abandoned) {
          // cancel any in-flight base render of the outgoing photo before reading
          // its state so Paste Previous capture never waits on a 3072 px base frame
          // nor on a fit to the camera's JPEG
          o.stopBase();
          o.stopMatch();
          // module settings only when Copy Settings ticks a group with any and
          // the outgoing photo is not still at its unedited opening baseline
          const advanced = !o.isBaseline && copiesModules(loadCopyGroups())
            ? await o.copyAdvanced().catch(() => undefined) : undefined;
          const agx = !o.isBaseline ? await o.copyAgx().catch(() => undefined) : undefined;
          if (o.masks.length) await o.refreshMaskStates().catch(() => undefined);
          await o.refreshFilmPackIdentity().catch(() => undefined);
          previous.current = { values: o.copyValues(), look: { name: o.look, path: o.lookPath, amount: o.lookAmount },
                               masks: structuredClone(o.masks), customHsl: structuredClone(o.customHsl), advanced, agx };
          try {
            await o.close();
          } catch (e) {
            // the engine went meanwhile: its restart reads the photo again
            if (o.abandoned) throw e;
            const leave = await leaveUnsaved(baseName(cur?.path ?? path), e);
            if (o.abandoned) throw e;
            if (!leave) {
              // nor to a photo asked for meanwhile
              openGen.current++;
              restoreViewer();
              editedPreviews.release();
              return false;
            }
            o.abandon();
            setSaveError(null);
          }
          closed = true;
          // the save is on disk: render its culling preview ahead, behind everything else
          const left = imagesRef.current.find((i) => i.imgid === o.imgid);
          if (left) editedPreviews.schedule(left);
        } else {
          closed = true;
        }
      }
      setStatus(t("app.status.opening"));
      const opening = { path, imgid: id };
      setCurrent(opening);
      currentRef.current = opening;
      // a photo opened (not a reload, paste or undo) starts on Adjust with only
      // Basic open; presets stay across reloads, and negative/tether stay
      // across roll calibration and batch undo
      if (reload) setRightMode((m) => (m === "presets" || m === "negative" || m === "tether" ? m : "adjust"));
      else if (!keepTethering) { setRightMode("adjust"); setOpenPanels(new Set(["basic"])); }
      // a new image opens fitted, as in Lightroom, with both layers cleared
      const zoomAnimation = anim.current;
      if (zoomAnimation.raf !== null) cancelAnimationFrame(zoomAnimation.raf);
      zoomAnimation.raf = null;
      zoomAnimation.end = zoomAnimation.asked = null;
      zoomRef.current = "fit";
      setZoomState("fit");
      center.current = { x: 0.5, y: 0.5 };
      placementRef.current = null;
      full.current = null;
      viewZ.current = 0;
      baseMeta.current = null;
      sharpMeta.current = null;
      copyMeta.current = null;
      copyGen.current++;
      setCopyOn(false);
      overviewHash.current = null;
      baseStale.current = true;
      if (reload) showOpening(id, path);
      const s = await timeTunerWork("Photo open", () => track(Session.open(path, id, currentView, (f) => {
        if (frameOwner.current !== token) return;
        drawFrame(f);
        const first = firstPainted.current !== token;
        firstPainted.current = token;
        if (first && fresh && session.current === fresh) zoomAskedEarly(fresh);
        loader.current?.deferEngine(null);
        editedPreviews.release();
        const ready = onFirstFrame;
        onFirstFrame = undefined;
        ready?.();
      }, (e) => setStatus(t("app.status.error", { error: metadataErrorText(e) })), false, null, true,
        // the Look pad's pictures go before the first sharp frame: while it is on
        // show (a pad that is not asks for nothing, and the frame would wait for
        // it), and not for a new photo whose edit is about to be worked out,
        // which would render them again
        (edited) => openingSharp.current === token && zoomRef.current === "fit" && !gridRef.current && layout.right
          && loadEditMode() === "simple" && loadBasicView() === "look" && !loadClosedSections().has("basic/Look")
          && (edited || (!loadAutoToneNew() && loadNewPhotosProfile() !== PROFILE_MATCH)))));
      fresh = s;
      // the engine's id, for a photo opened by its file alone
      const opened = { path, imgid: s.imgid };
      setCurrent(opened);
      currentRef.current = opened;
      const listedEntry = imagesRef.current.find((i) => isOpen(i, opened)) ?? null;
      const entry = listedEntry ?? (await commands.meta(s.imgid)).image;
      setOpenCell(entry);
      saveLibrary({ image: path, version: imagesRef.current.find((i) => i.imgid === s.imgid)?.version ?? 0 });
      // the sharp fitted frame after a quick one is in: show it (no render)
      s.onFitKept = () => { if (session.current === s && !dragging.current) s.requestRender(); };
      s.onThumb = (f) => {
        if (frameOwner.current !== token) return;
        perf.drawStart(f.trace);
        try { showOverview(f); } finally { perf.drawEnd(); }
        baseLowRes.current = false;
        prefetchNext(s);
      };
      s.onWbAreaPick = () => {
        moduleAreaPick.current = null;
        setWbPicking(true);
        setStatus(t("fields.module.wb.pickAreaHint"));
      };
      s.onModuleAreaPick = (apply, point = false) => {
        if (session.current !== s) return;
        wbDrag.current = null;
        setWbBox(null);
        moduleAreaPick.current = apply;
        modulePointPick.current = point;
        setPicking(false);
        setWbPicking(true);
        setStatus(t(point ? "app.loupe.pickHelp" : "fields.module.pickAreaHint"));
      };
      s.onCopy = (f) => {
        if (frameOwner.current !== token) return;
        const cc = copyCanvas.current, gen = ++copyGen.current;
        if (!f) {
          copyMeta.current = null;
          if (cc) cc.width = 0;
          setCopyOn(false);
          return;
        }
        // off the main thread where the browser can: a copy is 80 MB or more
        const bitmapWork = perf.begin("copy.bitmap", { ...f.trace?.diagnostic });
        void createImageBitmap(new ImageData(f.pixels, f.width, f.height)).then((bmp) => {
          perf.finish(bitmapWork);
          if (frameOwner.current !== token || session.current !== s || gen !== copyGen.current || !cc) {
            bmp.close(); perf.discard(f.trace, "copy-bitmap-obsolete"); return;
          }
          perf.drawStart(f.trace);
          try {
            cc.width = f.width;
            cc.height = f.height;
            cc.getContext("2d")!.drawImage(bmp, 0, 0);
            copyMeta.current = placed(f);
            placeLayers();
            setCopyOn(true);
          } finally { bmp.close(); perf.drawEnd(); }
        }).catch(() => {
          perf.finish(bitmapWork, "failed"); perf.discard(f.trace, "copy-bitmap-failed");
        });
      };
      s.thumbSize = baseSize;
      s.previewMode = loadPreview;
      // at fit, the settled frame's own size: detail modules are scale
      // dependent, and a viewer-sized draft looks softer than the 3072-pixel
      // frame that replaces it
      s.exactView = () => {
        const a = anim.current;
        const zoom = a.raf && a.end ? a.zoom : zoomRef.current;
        // a detail drag at fit on the CPU is not drawn at full detail: the
        // sharp 3072 px frame took 9.5 s for each move of Dehaze on an
        // i7-9750H
        if (zoom !== "fit" && full.current) return viewAt(fullDraftK(), true);
        // null: the drag uses ordinary drafts. on the CPU even the window's
        // size took 2.4 s a frame for Texture; its release draws the quick fit
        return editsOnCpu() ? null : settledFit();
      };
      s.detailView = () => {
        if (gridRef.current || !loupeEnabledRef.current || beforeRef.current || baModeRef.current !== "off" || !full.current) return null;
        const f = full.current;
        const side = 160;
        const width = Math.min(side, f.w), height = Math.min(side, f.h);
        const pos = loupePositionRef.current;
        return { width, height, scale: 1,
          x: Math.round(Math.max(0, Math.min(f.w - width, pos.x * f.w - width / 2))),
          y: Math.round(Math.max(0, Math.min(f.h - height, pos.y * f.h - height / 2))) };
      };
      s.frameBudget = () => loadFrameCacheMb() * 1048576;
      s.onCpu = editsOnCpu;
      s.draftSize = () => ({ ...viewAt(draftK(), true), draft: true });
      // editing on the CPU a drag starts at the smallest draft the profile
      // allows (the step is clamped to it): Exposure took about 0.55 s a
      // frame at the middle size on an i7-9750H, 0.3 s at the smallest. a
      // slider found faster draws larger from its next drag on
      s.draftLimits = () => ({ target: loadDraftTarget(), smallest: loadBalancedPreviewSize() === 1 ? 1 : loadDraftSmallest(),
                               start: editsOnCpu() && loadBalancedPreviewSize() !== 1 ? 2 : 0 });
      // whether edits run on the CPU, for Balanced's smallest draft; a GPU
      // crash moves them there for the rest of the run
      // as Preferences' GPU status reads it: the GPU only with Edit on the
      // GPU on, no crash since, and OpenCL running with a device not disabled
      void Promise.all([
        commands.gpuEdits(),
        openclStatusRef.current
          ? Promise.resolve(openclStatusRef.current)
          : commands.openclStatus().then((cl) => (openclStatusRef.current = cl)),
      ])
        .then(([g, cl]) => setCpuEdits(!g.running || g.cpu_fallback || cl.stopped || !cl.running
                                       || !cl.devices.some((d) => !d.disabled)))
        .catch(() => {});
      // a saved edit makes the filmstrip's thumbnail stale; undone back to
      // where it started, the photo reads unedited again
      s.onSaved = (edited) => {
        setSaveError(null);
        // the editor's frame stands in for the thumbnail meanwhile. without
        // one (the next photo opened first) the old thumbnail is on show,
        // so the engine's comes at its usual time, unless it is under way
        // or its folder has gone
        loader.current!.invalidate(s.imgid, undefined, ENGINE_THUMB_AFTER_MS);
        void standInThumb(s, edited).then(async (stood) => {
          if (stood) return;
          const waiting = () => !!loader.current?.refreshWaiting(s.imgid);
          // still open (the raw overexposure marks are on, say): the render
          // would compete with the next edit, so it keeps its later time
          while (session.current === s && waiting()) await new Promise((r) => setTimeout(r, 500));
          if (session.current !== s && waiting()) loader.current!.invalidate(s.imgid);
        });
        patchImage(s.imgid, { edited });
        void syncEditedKeywords(s.imgid, edited);
        if (edited) void fillEditedMeta(s.imgid);
      };
      // shown for a while (it fades after 15 seconds) or until a save works
      s.onSaveError = (e) => {
        if (session.current !== s) return;
        setSaveError(saveReason(e));
      };
      s.onShapes = (spotMembershipChanged) => {
        if (spotMembershipChanged) setSpotSel(null);
        syncMasks();
        syncSpots();
      };
      // a module the History panel changed: its sliders, if it has any
      s.onModules = () => {
        if (session.current !== s) return;
        setValues({ ...s.values });
        setHistoryRev((n) => n + 1);
      };
      s.onRemoval = () => {
        // the plane of the removals it had is not this photo's any more
        aidenoiseQueue.renew(s.imgid);
        if (session.current === s) setRemovalRevision((n) => n + 1);
      };
      if (reload && pasteUndoSession.current) s.inheritUndo(pasteUndoSession.current);
      const prevSession = session.current;
      wbTarget.current = null;
      session.current = s;
      zoomAskedEarly(s);
      setRemovalRevision((n) => n + 1);
      if (moduleAreaPick.current) {
        setWbPicking(false);
        wbDrag.current = null;
        setWbBox(null);
      }
      s.readoutEpoch = () => session.current === s && !lost.current ? engine.current.epoch : null;
      s.lookPath = looksRef.current.find((l) => l.name === s.look)?.path ?? null;
      setMasks(s.masks.filter((m) => !isMoodMask(m.name)));
      setCustomHsl(s.customHsl);
      setCustomHslIndex(0);
      setMaskHslIndices({});
      setHslPick(null);
      setSpots(s.spots);
      setSpotSel(null);
      setMaskSel(s.masks.find((m) => !isMoodMask(m.name))?.name ?? null);
      setShapeSel(0);
      setMaskTool(null);
      setLookState(s.look);
      setLookAmount(s.lookAmount);
      setAmount(null);
      setHoverShown(false);
      previews.current!.clear();
      if (!reload) {
        discardPastes([...undo.current.past, ...undo.current.future]);
        undo.current = { past: [], future: [], key: "", at: 0 };
        // the undo steps are gone: the previous photo's unreferenced pixel masks can go
        if (prevSession && prevSession !== s && prevSession.imgid > 0) void commands.dtdataSweep(prevSession.imgid).catch(() => {});
      }
      setHistoryRev((n) => n + 1);
      beforeRef.current = false;
      baModeRef.current = "off";
      setBaModeState("off");
      setHolding(false);
      forgetSnapCompare();
      beforeMeta.current = null;
      setBeforeState(false);
      // a photo never edited starts from the new-photos preset, as with
      // Lightroom's import presets; it is the starting point, not an undo step
      const preset = s.wasEdited ? null
        : [...BUILTIN_PRESETS, ...presetsRef.current].find((p) => p.id === newPhotosRef.current);
      // the History panel's stack: darktable's, then what Immage starts a
      // new photo with. AgX in place of darktable's sigmoid
      const base: HistoryItem[] = [...s.history];
      // a file back from Edit In, AI Denoise or Panorama Merge
      const back = returns.current.get(path);
      // a panorama's DNG takes a raw's defaults, as its frames would: to
      // darktable it is a demosaiced raw (sraw), which the engine does not
      // call raw, as it has no mosaic for capture sharpening or hot pixels
      const pano = back?.plugin === "panorama" && !back.applied && !s.wasEdited;
      // and so does a focus stack made from raws
      const backKind = back && kindOf(back.plugin.split(":")[0]);
      const stacked = !!back && !back.applied && !s.wasEdited && /\.dng$/i.test(path)
        && !!backKind?.linearDng;
      const raw = s.raw || pano || stacked;
      const toneMappable = s.toneMappable || pano || stacked;
      if (!s.wasEdited && toneMappable && s.values.tm_mode !== TM_AGX) {
        s.setMany([["tm_mode", TM_AGX]]);
        base.push({ op: "tonemapper", name: "agx", label: "tone mapper", enabled: true });
      }
      // darktable undoes the exposure bias dialed in on the camera; a new raw
      // keeps it unless Preferences says otherwise (exp_bias)
      const keptBias = !s.wasEdited && !!s.values.exp_bias && !loadUndoCameraBias();
      if (keptBias) s.setMany([["exp_bias", 0]]);
      // and a raw with Preferences' exposure compensation, on an instance of
      // its own (exp_comp), so Exposure still reads 0 and adds to it
      const comp = loadExposureCompNew();
      if (!s.wasEdited && raw && comp) {
        s.setMany([["exp_comp", comp]]);
        base.push({ op: "exposure", name: "exposure",
                    label: `compensation ${comp > 0 ? "+" : ""}${comp.toFixed(2)} EV`, enabled: true });
      }
      // a raw starts without capture sharpening or noise reduction, which
      // the AgX workflow adds only where a photo needs it; the preset below
      // may set them
      // a file back from Edit In starts without what its application did
      // already (Lens Corrections after PureRAW), over the preset's values
      // so they are never turned on to be turned off; a panorama, without
      // the lens corrections its frames had
      // a DNG from AI Denoise has the raw's edit, so it is edited already
      const denoised = back?.plugin === "ai-denoise" && !back.applied;
      const plugin = pano ? { values: { lens_profile: 0, lens_ca: 0 }, labels: [] }
        : !denoised && !s.wasEdited && back && !back.applied
        ? returnValues(back.plugin.split(":")[0], plugins.find((p) => p.id === back.plugin)) : null;
      const presetNew = preset && (raw || !preset.rawOnly)
        ? newPhotoPresetValues(presetValues(preset), raw, loadNewPhotosNonRaw(), toneMappable) : null;
      const presetVals = presetNew && withModuleChoices(presetNew, s.values);
      if (preset && presetVals) {
        s.setMany(Object.entries({ ...presetVals, ...plugin?.values }));
        if (preset.customHsl?.length) {
          s.setCustomHsl(structuredClone(preset.customHsl), null);
          setCustomHsl([...s.customHsl]);
        }
        setStatus(t("app.status.newPhotoPreset", { name: preset.name }));
        base.push({ op: "preset", name: preset.name, label: "new photos preset", enabled: true });
      } else if (plugin && Object.keys(plugin.values).length) {
        s.setMany(Object.entries(plugin.values));
      }
      // and a raw with the profile chosen in Preferences, over the preset's
      // AgX Default (0) included: it puts back a profile the preset set
      const chosenProfile = loadNewPhotosProfile();
      // Match Camera is AgX Default until the photo is fitted (matchNewPhoto)
      const matchNew = !s.wasEdited && s.toneMappable && chosenProfile === PROFILE_MATCH;
      const profile = chosenProfile === PROFILE_MATCH ? 0 : chosenProfile;
      if (!s.wasEdited && toneMappable && s.values.profile !== profile) {
        s.setMany(Object.entries(profileSelection(profile, toneMappable)));
        base.push({ op: "profile", name: profileLabel(profile, toneMappable).toLowerCase(),
                    label: "profile", enabled: true });
      }
      // and its lens correction method, once the preset has set the corrections
      const lensMethod = !s.wasEdited && raw ? newPhotoLensMethod(s, loadNewPhotosLensMethod()) : null;
      if (lensMethod !== null) {
        s.setMany([["lens_method", lensMethod]]);
        base.push({ op: "lens", name: lensMethod ? "lensfun" : "embedded", label: "lens method", enabled: true });
      }
      // Let the first full render include these synchronous defaults. Paired
      // JPEG sizing and photo metadata may wait on the filesystem, so release
      // before either request.
      s.releaseInitialRender();
      // and the crop of its camera JPEG (shot at XPAN, 16:9, 1:1), when the
      // raw has one beside it; the crop tool changes it like any other
      // the folder's listing has its size; a raw opened before the listing
      // arrives (from a file argument, or clicked early) reads it from disk
      let crop: Values | null = null;
      if (!s.wasEdited && s.raw && !("remote" in entry && entry.remote) && loadNewPhotosJpegCrop()) {
        const listed = imagesRef.current.some((i) => i.imgid === s.imgid);
        const jpeg = imagesRef.current.find((i) =>
          i.imgid !== s.imgid && !i.copy && fileKind(i.filename) === "JPEG" && pairKey(i.path) === pairKey(path));
        crop = jpegCropValues(s, jpeg ? [jpeg.exif.file_width ?? 0, jpeg.exif.file_height ?? 0]
          : listed ? null : await commands.pairedJpegSize(path).catch(() => null));
      }
      if (crop) {
        s.setMany(Object.entries(crop));
        const { crop_rd: long, crop_rn: short } = crop;
        // shown as the crop tool's aspects are: 16 × 9, or 1 × 2.71 when finer
        const ratio = long <= 100 ? `${formatNumber(short)} × ${formatNumber(long)}`
          : `1 × ${formatNumber(long / short, { maximumFractionDigits: 2 })}`;
        base.push({ op: "crop", name: t("app.history.jpegCrop"), label: ratio, enabled: true });
      }
      if (back && plugin) {
        back.applied = true;
        void commands.pluginReturnApplied(path);
        if (Object.keys(plugin.values).length) s.commitBaseline();
        if (plugin.labels.length) {
          const name = kindOf(back.plugin.split(":")[0])?.label ?? "plugin";
          base.push({ op: "plugin", name, label: `${name}: ${plugin.labels.join(", ")} off`, enabled: true });
        }
      }
      // and Auto, when Preferences asks for it, once the photo has rendered
      const captureKey = captureEditsKey(parentDir(path), baseName(path));
      const captureEdits = !s.wasEdited && s.raw && !entry.version && settings.get(captureKey);
      const autoNew = !captureEdits && !s.wasEdited && raw && loadAutoToneNew();
      // Auto evens the exposure out either way: nothing to tell then
      setBiasPhoto(keptBias && !autoNew && cameraBiasNoticePending() ? s.imgid : null);
      if (autoNew) base.push({ op: "autotone", name: "auto tone", label: "auto tone", enabled: true });
      setHistoryBase(base);
      setValues({ ...s.values });
      if (captureEdits) await applyCaptureEdits(s, captureKey, captureEdits);
      // it takes a second or two: the photo shows and can be edited or left
      // meanwhile, and Auto measures what it set
      if (matchNew) void matchNewPhoto(s, autoNew);
      else if (!captureEdits && autoNew) void runAutoTone(true);
      // and without the noise reduction its model did, the first time it
      // opens, as an undo step
      if (back && denoised && session.current === s) {
        back.applied = true;
        void commands.pluginReturnApplied(path);
        changeMany([["nr_luminance", 0], ["nr_color", 0]], "AI Denoise: noise reduction off");
      }
      return true;
    } catch (e) {
      // opened but never adopted (a throw before session.current = s): drop
      // it, stopping its save timer and render loop. not close(): that asks
      // for one more render of the photo that failed, and nothing was edited
      if (fresh && session.current === fresh) fresh.releaseInitialRender();
      else fresh?.abandon();
      endPadOpening();
      editedPreviews.release();
      // still open: its frames paint again
      if (!closed && old && session.current === old) restoreViewer();
      // the engine closes the old photo before it opens the next, so a failed
      // open leaves none: drop the old session rather than send it edits
      if (closed && old && session.current === old) {
        old.abandon();
        session.current = null;
        currentRef.current = null;
        setCurrent(null);
        setOpenCell(null);
        setValues({});
        resetCanvases();
        for (const c of [canvas.current, baseCanvas.current, navThumb.current, clipBase.current, clipSharp.current]) if (c) c.width = 0;
      }
      // named the same whether or not an older photo was open
      setStatus(t("app.status.openFailed", { filename: baseName(path), error: e }));
      return false;
    }
  };

  // undo and redo: the edit before each change, sliders, masks and look
  // alike. a run of changes to the same thing (a slider drag, a curve or
  // shape drag, the white balance picker settling) is one step
  // `label` names the change that follows the state, for the History panel
  type Snap = { values: Values; masks: Mask[]; customHsl: CustomHslColor[]; spots: Spot[]; spotsRevision: symbol; spotPresence: ReadonlyMap<number, boolean>; layers: FillSettings[]; look: { name: string | null; path: string | null };
                lookAmount: number; label: string;
                // the History panel's switched instances, and those deleted
                modules: Map<string, ModuleState>; deleted: Set<string>; batch?: { token: number; recovery: boolean };
                // Advanced cards' instances, as their fields stood, and the
                // user's instances (null before Advanced mode listed them)
                advanced: Map<string, AdvancedState>; liquify: Map<number, LiquifyState>; customAgx: boolean; colorBalance: ReturnType<Session["historyColorBalance"]>; instances: InstanceEntry[] | null };
  const snapshot = (s: Session, label = ""): Snap => ({
    values: { ...s.values }, masks: structuredClone(s.masks), customHsl: structuredClone(s.customHsl), spots: structuredClone(s.spots),
    spotsRevision: s.spotsRevision, spotPresence: s.spotPresence, layers: structuredClone(s.layers), look: { name: s.look, path: s.lookPath }, lookAmount: s.lookAmount, label,
    modules: new Map(s.moduleStates), deleted: new Set(s.deleted), advanced: s.historyAdvanced(), liquify: s.historyLiquify(),
    customAgx: s.hasUnmappedAgxProfile(), colorBalance: s.historyColorBalance(), instances: s.instanceLayout(),
  });
  const undo = useRef<{ past: Snap[]; future: Snap[]; key: string; at: number }>(
    { past: [], future: [], key: "", at: 0 });
  const gridPresetUndo = useRef<{ past: GridPresetStep[]; future: GridPresetStep[] }>({ past: [], future: [] });
  type GridPresetStep = { token: number; recovery: boolean; label: string };
  // set while one step makes several changes (Reset all), so they record once
  const discardPastes = (steps: Snap[]) => {
    for (const token of new Set(steps.flatMap(s => s.batch ? [s.batch.token] : [])))
      void commands.pasteBatch("release", token, null).catch(() => {});
  };
  const holdRecord = useRef(false);
  // the History step an assistant call in the window has open, with the redo
  // list it holds aside (undoStack.ts, pushAside)
  const assistantStep = useRef<(AsideStep<Snap> & { s: Session }) | null>(null);
  // the masks as the assistant's call last left them, to follow a selection
  const assistantMasks = useRef<Mask[]>([]);
  // the History panel follows the stack, which is kept outside React
  const [historyRev, setHistoryRev] = useState(0);
  const [historyBase, setHistoryBase] = useState<HistoryItem[]>([]);
  // Both the header and Simple's group badges follow the effective module edits.
  const [advancedSummary, setAdvancedSummary] = useState<{
    session: Session; photo: Opened; edits: ReturnType<typeof advancedEdits<Instance>>; instances: Instance[];
  } | null>(null);
  useEffect(() => {
    const s = session.current;
    if (!s || !current || current.imgid !== s.imgid) return;
    let live = true;
    const active = () => live && session.current === s && currentRef.current === current;
    void s.settled().then(async () => {
      if (!active()) return;
      const list = await commands.instances();
      if (active()) setAdvancedSummary({ session: s, photo: current, edits: advancedEdits(list), instances: list });
    }).catch(() => { if (active()) setAdvancedSummary(null); });
    return () => { live = false; };
  }, [current, historyRev]);
  const photoAdvancedEdits = advancedSummary?.photo === current && advancedSummary.session === session.current
    ? advancedSummary.edits : null;
  const photoInstances = advancedSummary?.photo === current && advancedSummary.session === session.current
    ? advancedSummary.instances : (session.current?.instances ?? []);
  const modeLabel = t(editMode === "advanced" ? "app.mode.advancedOn" : "app.mode.switchAdvanced");
  const record = (ids: string[], label?: string, gesture?: number) => {
    // refused by the session too: no undo step for it
    if (session.current?.closing) return;
    userEdits.current++;
    // A newer edit wins: invalidate the earlier pick's remaining rounds before
    // this edit changes values or Undo grouping, including quiet automatic rounds.
    if (wbTarget.current && !wbRefinementWrite.current) wbTarget.current = null;
    const s = session.current;
    if (!s || holdRecord.current) return;
    // what Immage gave a new photo stays its unedited state; this is the
    // user's own first change (auto tone's are made quietly)
    s.endBaseline();
    const key = editGroup(ids, gesture), now = performance.now(), u = undo.current;
    const step = startsEditStep(u, key, now, gesture);
    if (step) {
      u.past.push(snapshot(s, label ?? stepName(ids)));
      if (u.past.length > 200) discardPastes(u.past.splice(0, 1));
    }
    if (step || u.future.length) setHistoryRev((n) => n + 1);
    u.key = key;
    u.at = now;
    discardPastes(u.future);
    u.future = [];
  };
  // jump to a recorded state: only what differs is sent
  const restore = (target: Snap) => {
    if (session.current?.closing) return;
    userEdits.current++;
    profilePick.current++;
    // Undo/redo replaces the values a refinement would refine from.
    wbTarget.current = null;
    const s = session.current;
    if (!s) return;
    const entries = Object.entries(target.values).filter(([id, v]) => s.values[id] !== v);
    baseStale.current = true;
    setValues({ ...s.values, ...target.values });
    const rewritten = new Set<string>();
    const restoreColorBalance = target.customAgx || s.hasUnmappedAgxProfile();
    if (entries.length) s.setMany(entries, false, rewritten);
    if (target.look.name !== s.look) {
      s.setLook(target.look.path, target.look.name);
      setLookState(target.look.name);
    }
    if (target.lookAmount !== s.lookAmount) s.setLookAmount(target.lookAmount);
    setLookAmount(target.lookAmount);
    setMasksTo(target.masks);
    if (JSON.stringify(target.customHsl) !== JSON.stringify(s.customHsl)) {
      s.setCustomHsl(structuredClone(target.customHsl), null);
    }
    setCustomHsl([...s.customHsl]);
    setCustomHslIndex((idx) => (s.customHsl.length ? Math.min(idx, s.customHsl.length - 1) : 0));
    setHslPick(null);
    // the instances themselves, which the pump makes or deletes before it
    // sends any state for them
    s.restoreInstances(target.instances);
    // after the values, which Session.pump sends first. an instance whose
    // reply is still to come is restored whatever it holds
    for (const key of s.touched) {
      const want = target.modules.get(key), now = s.moduleStates.get(key);
      if (now && JSON.stringify(want ?? null) === JSON.stringify(now)) continue;
      // an Advanced card's instance may be missing from the history read at
      // open; any other key is restored only from that history, as before
      // a removal made in place in this session has neither
      const h = s.history.find((x) => instanceKey(x) === key) ?? s.advanced.get(key)
        ?? (key === `${REMOVAL_OP}#0` ? { op: REMOVAL_OP, priority: 0 } : undefined);
      if (h) s.setModuleState(h, { restore: want ?? "opened" });
    }
    s.restoreAdvanced(target.advanced, rewritten, target.customAgx, restoreColorBalance ? target.colorBalance : undefined, target.liquify);
    s.restoreLiquify(target.liquify);
    s.deleted = new Set(target.deleted);
    if (target.spotsRevision !== s.spotsRevision) {
      s.setSpots(target.spots, { revision: target.spotsRevision, presence: target.spotPresence });
      syncSpots();
      setSpotSel(null);
    }
    if (JSON.stringify(target.layers) !== JSON.stringify(s.layers)) {
      s.setLayers(target.layers);
      syncSpots();
    }
  };
  // an undo or redo in the crop tool, whose guide stays its own until
  // Done: a turn undone turns the guide back, keeping how it was dragged;
  // a crop undone puts back the guide and aspect it had
  const followCrop = (was: Values, now: Values) => {
    const rectOf = (v: Values) => ({ l: v.crop_l ?? 0, t: v.crop_t ?? 0, r: v.crop_r ?? 1, b: v.crop_b ?? 1 });
    const path = turnPath(was.orient ?? 0, now.orient ?? 0);
    const carried = path.reduce(turnRect, rectOf(was)), to = rectOf(now);
    const quarter = path.filter((h) => h === "cw" || h === "ccw").length % 2 === 1;
    if ((["l", "t", "r", "b"] as const).every((e) => Math.abs(carried[e] - to[e]) < 1e-6)
        && (was.crop_rd ?? 0) === (now.crop_rd ?? 0) && (was.crop_rn ?? 0) === (now.crop_rn ?? 0)) {
      if (!path.length) return;
      setCropRect((r) => path.reduce(turnRect, r));
      if (quarter) setCropPortrait((p) => !p);
      return;
    }
    loadCrop(now);
    const f = frameSize();
    setCropPortrait((to.b - to.t) * f.h > (to.r - to.l) * f.w);
  };
  // the image's masks made these: only what differs is sent
  const setMasksTo = (target: Mask[]) => {
    const s = session.current;
    if (!s) return;
    replaceMasks(s, target);
    syncMasks();
    setMaskHslIndices((prev) => {
      const next: Record<string, number> = {};
      for (const m of s.masks) {
        const len = m.customHsl?.length ?? 0;
        if (len > 0 && prev[m.name] !== undefined) next[m.name] = Math.min(prev[m.name], len - 1);
      }
      return next;
    });
    if (!target.some((t) => t.name === maskSel)) setMaskSel(target.find((m) => !isMoodMask(m.name))?.name ?? null);
  };
  const copySource = () =>
    !gridRef.current ? null : copyFromMenu.current ?? gridActivePhoto(shownRef.current, selectionRef.current, pickAnchor.current);
  // the Advanced modules of the photo Copy Settings would copy, and the masks
  // it can match on each photo (maskScene.ts, matchable), for its dialog. a
  // grid photo is opened in the background, as copying it does
  const readCopyModules = async (wanted: () => boolean): Promise<CopySource> => {
    const none = { modules: [], masks: [] };
    const gridSource = copySource();
    if (gridSource && isVideo(gridSource)) return none;
    return engineTurn(async () => {
      if (!wanted()) return none;
      if (gridSource && !isRemote(gridSource) && (!session.current || !isOpen(gridSource))) {
        let s: Session | null = null;
        try {
          await closePhotoNow();
          s = await Session.open(gridSource.path, gridSource.imgid, () => ({ width: 1, height: 1 }), () => {}, () => {}, true);
          return { modules: copyModules(await commands.instances()), masks: matchable(s) };
        } finally { s?.abandon(); }
      }
      const s = session.current;
      if (!s) return none;
      await s.settled();
      return isLive(s) ? { modules: copyModules(await commands.instances()), masks: matchable(s) } : none;
    });
  };
  // what the source photo's masks set to match cover, for the dialog's Masks
  // group (maskScene.ts); opened in the background as readCopyModules does
  const readCopyMasks = async (names: string[], wanted: () => boolean): Promise<MaskReadings | null> => {
    const gridSource = copySource();
    if (gridSource && isVideo(gridSource)) return null;
    return engineTurn(async () => {
      if (!wanted()) return null;
      if (gridSource && !isRemote(gridSource) && (!session.current || !isOpen(gridSource))) {
        let s: Session | null = null;
        try {
          await closePhotoNow();
          s = await Session.open(gridSource.path, gridSource.imgid, () => ({ width: 1, height: 1 }), () => {}, () => {}, true);
          return await readMaskMeanings(s, names, wanted);
        } finally { s?.abandon(); }
      }
      const s = session.current;
      if (!s) return null;
      await s.settled();
      return isLive(s) ? readMaskMeanings(s, names, () => wanted() && isLive(s)) : null;
    });
  };
  const copySettings = async (on: Set<string>, byMeaning?: ByMeaning) => {
    const gridSource = copySource();
    if (gridSource && isVideo(gridSource)) return;
    await engineTurn(() => copySettingsNow(on, gridSource, byMeaning));
  };
  const copySettingsNow = async (on: Set<string>, gridSource: ImageEntry | null | undefined,
                                 byMeaning?: ByMeaning) => {
    if (gridSource && !isRemote(gridSource) && (!session.current || !isOpen(gridSource))) {
      // Read the selected grid photo's settings in a background session without
      // rendering it into the hidden viewer or writing any sidecar.
      let s: Session | null = null;
      try {
        await closePhotoNow();
        s = await Session.open(gridSource.path, gridSource.imgid, () => ({ width: 1, height: 1 }), () => {}, () => {}, true);
        const advanced = copiesModules(on) ? await s.copyAdvanced() : undefined;
        const agx = await s.copyAgx();
        if (on.has("masks") && s.masks.length) await s.refreshMaskStates();
        clip.current = makeClip(on, s.copyValues(), { name: s.look, path: s.lookPath, amount: s.lookAmount }, s.masks, advanced, s.customHsl, agx, byMeaning);
        setHasClip(true);
        setStatus(t("app.status.settingsCopied"));
      } catch (e) {
        setStatus(t("app.status.copyError", { error: e }));
      } finally {
        s?.abandon();
      }
      return;
    }
    const s = session.current;
    if (!s) return;
    let advanced, agx;
    try {
      advanced = copiesModules(on) ? await s.copyAdvanced() : undefined;
      agx = await s.copyAgx();
      if (on.has("masks") && s.masks.length) await s.refreshMaskStates();
      if (on.has("film")) await s.refreshFilmPackIdentity();
    }
    catch (e) { setStatus(t("app.status.copyError", { error: e })); return; }
    if (!isLive(s)) return;
    clip.current = makeClip(on, s.copyValues(), { name: s.look, path: s.lookPath, amount: s.lookAmount }, s.masks, advanced, s.customHsl, agx, byMeaning);
    setHasClip(true);
    setStatus(t("app.status.settingsCopied"));
  };
  // a photo a paste, reset, undo or redo saved: its thumbnail is rendered
  // again, culling forgets the preview it holds, and an edited one has its
  // culling preview rendered ahead (editedPreviews.ts)
  const pasteSaved = (i: PasteUpdate) => {
    let metadataReady = Promise.resolve(true);
    if (!i.error && i.metadata_changed) {
      const refresh = ({ metadata, keywords, location, exif, rating, rejected, labels,
        metadata_incomplete, metadata_incomplete_fields }: MetaImage) => {
        const entry = currentEntryOf(i.imgid);
        if (!entry) return false;
        patchImage(i.imgid, {
          metadata, keywords, location, exif, rating, rejected, labels,
          metadata_incomplete, metadata_incomplete_fields,
        });
        if (entry.exif.datetime !== exif.datetime) updateImages(byCaptureTime(imagesRef.current));
        if (inspectedIdRef.current === i.imgid) {
          setMetaText(metadata);
          setKeywordsFor(i.imgid, keywords);
        }
        return true;
      };
      metadataReady = i.metadataImage ? Promise.resolve(refresh(i.metadataImage))
        : commands.meta(i.imgid).then(({ image }) => refresh(image)).catch((error) => {
          setStatus(t("app.status.error", { error: metadataErrorText(error) }));
          return false;
        });
    }
    if (!i.error && typeof i.lens_override === "string") {
      const lens_override = i.lens_override;
      const entry = currentEntryOf(i.imgid);
      if (entry) patchImage(i.imgid, {
        metadata: { ...entry.metadata, lens_override },
        ...clearedMetadataFields(entry, ["lens_override"]),
      });
      if (inspectedIdRef.current === i.imgid)
        setMetaText((text) => text ? { ...text, lens_override } : text);
    }
    loader.current?.invalidate(i.imgid);
    pasteRevisions.current.set(i.imgid, (pasteRevisions.current.get(i.imgid) ?? 0) + 1);
    patchImage(i.imgid, { edited: i.edited });
    // a reset, its undo and its redo settle the metadata Preferences adds in the
    // engine, and name the keywords. If the reply changed metadata, wait for its
    // fresh flags rather than letting a same-render save use the previous ones.
    if (i.keywords) {
      patchImage(i.imgid, { keywords: i.keywords });
      if (inspectedIdRef.current === i.imgid) setKeywordsFor(i.imgid, i.keywords);
    } else {
      void metadataReady.then((ready) => {
        if (!ready) return;
        void syncEditedKeywords(i.imgid, i.edited);
        if (!i.error && i.edited) void fillEditedMeta(i.imgid);
      });
    }
    const entry = imagesRef.current.find((e) => e.imgid === i.imgid);
    if (entry) editedPreviews.schedule(entry);
  };
  const pauseForPaste = async () => {
    window.clearTimeout(baseTimer.current);
    window.clearTimeout(copyTimer.current);
    leaveBefore();
    setBaMode("off");
    setAmount(null);
    autoPending.current.drop();
    dropAutoTone();
    await session.current?.close();
    // before the engine is asked: a closed session takes no edits, so if that
    // fails the caller opens the photo again
    pasteUndoSession.current = session.current;
    session.current = null;
    await commands.closeImage();
  };
  // an operation that takes the engine's photo from the viewer, after the opens
  // asked for before it. the page takes no other photo or edit meanwhile. while
  // it waits, for a download say, Stop drops it. undefined: it did not run
  const batchTurn = async <T,>(shown: { label: string; done: number; total: number; onStop?: () => void }, run: () => Promise<T>): Promise<T | undefined> => {
    let dropped = false;
    const { epoch } = engine.current;
    const free = () => {
      pastingRef.current = false;
      setPasting(null);
    };
    pastingRef.current = true;
    setPasting({ ...shown, onStop: () => { dropped = true; free(); } });
    return engineTurn(async () => {
      if (dropped) return undefined;
      try {
        // a new engine has a new library: the photos' ids are of the old one
        if (engine.current.epoch !== epoch) return undefined;
        setPasting(shown);
        return await run();
      } finally { free(); }
    });
  };
  // the photo a batch took from the viewer, back in it
  const reopenAfterBatch = (photo: { path: string; imgid: number | null }) => openFileNow(photo.path, photo.imgid, true);
  // whether `photo`, open when something was asked for, still is
  const stillOpen = (photo: { path: string; imgid: number | null }) =>
    isLive(session.current) && currentRef.current?.path === photo.path && currentRef.current.imgid === photo.imgid;
  // what Preferences gives a new photo, for a photo set up without the viewer
  const newPhotoDefaults = () => ({
    ...newPhotoDefaultsFor([...BUILTIN_PRESETS, ...presetsRef.current].find(p => p.id === newPhotosRef.current)),
    jpegCrop: loadNewPhotosJpegCrop(),
  });
  // `chosen`: the photos to paste on, as a grid photo's right-click menu names
  // them, in place of the selection or the open photo
  const pasteSettings = async (previousClip?: Clip | (() => Clip | undefined), editingPreset?: {
    name: string; targets: ImageEntry[]; grid: boolean; options: PasteOptions;
  }, chosen?: ImageEntry[]) => {
    if (!(previousClip ?? clip.current) || croppingRef.current || pastingRef.current || aiBusy) return;
    const clicked = currentRef.current, onNext = !gridRef.current && !editingPreset && opensAsked.current > 0;
    await batchTurn({ label: t("app.status.pastePreparing"), done: 0, total: 0 }, async () => {
      // a photo still opening when this was asked for is the one it is for,
      // not the one left open when that fails
      if (onNext && !lastOpened.current) return;
      // a preset's photo is the one it was chosen on
      if (editingPreset && !editingPreset.grid && !(clicked && stillOpen(clicked))) return;
      const c = typeof previousClip === "function" ? previousClip() : previousClip ?? clip.current, active = currentRef.current;
      if (!c) return;
      const cell = openCellRef.current && isOpen(openCellRef.current, active) ? openCellRef.current : null;
      const entry = gridRef.current
        ? (inspectedRef.current ?? (active ? imagesRef.current.find(i => isOpen(i, active)) : null) ?? cell)
        : (imagesRef.current.find(i => isOpen(i, active)) ?? cell);
      const fallback = ordinarySelectedPhotos({
        selection: new Set<number>(), fallback: entry ? [entry] : [],
      })[0] ?? null;
      const { targets, skipped } = editingPreset ? { targets: editingPreset.targets, skipped: 0 }
        : chosen ? pasteTargets(chosen, new Set(chosen.map((i) => i.imgid)), null, (i) => !localPhoto(i))
        : pasteTargets(ordinaryPhotoScope(), previousClip ? new Set<number>() : selectionRef.current, fallback, (i) => !localPhoto(i));
      if (!targets.length) { setStatus(t("app.status.pasteNoLocalPhotos")); return; }
      let frozen = structuredClone(c), options = editingPreset?.options;
      // AI Denoise in place is put on photos only once the user allowed it
      if (denoiseModeStore.turnsOnInPlace(frozen, options?.modules) && !(await denoiseModeStore.allowInPlace("paste"))) {
        frozen = denoiseModeStore.withoutInPlace(frozen);
        if (options?.modules) options = { ...options, modules: denoiseModeStore.modulesWithoutInPlace(options.modules) };
      }
      const defaults = newPhotoDefaults();
      const hadSession = !!session.current && !!active;
      const label = editingPreset?.name ?? `Paste settings on ${targets.length} photo${targets.length === 1 ? "" : "s"}`;
      const before = hadSession && !editingPreset?.grid ? snapshot(session.current!, label) : null;
      let message = "";
      try {
        if (hadSession) await pauseForPaste();
        const result = await runPaste(targets, frozen,
          (done, total) => setPasting({ label: t("app.status.pasteProgress", { done, total }), done, total }), pasteSaved, (s, path) => preparePastePhoto(s, defaults, path), options);
        if (result.token !== null) {
          if (editingPreset?.grid) {
            const gridUndo = gridPresetUndo.current;
            passKeywordUndo();
            for (const step of gridUndo.future) void commands.pasteBatch("release", step.token, null).catch(() => {});
            gridUndo.future = [];
            gridUndo.past.push({ token: result.token, recovery: result.recovery, label });
            if (gridUndo.past.length > 200)
              void commands.pasteBatch("release", gridUndo.past.shift()!.token, null).catch(() => {});
          } else if (before) {
            discardPastes(undo.current.future);
            undo.current.future = [];
            undo.current.key = "";
            before.batch = { token: result.token, recovery: result.recovery };
            undo.current.past.push(before);
            if (undo.current.past.length > 200) discardPastes(undo.current.past.splice(0, 1));
          } else {
            void commands.pasteBatch("release", result.token, null).catch(() => {});
          }
        }
        const unbalanced = "unbalanced" in result ? result.unbalanced : 0;
        const unmatched = "unmatched" in result ? result.unmatched : 0;
        const matchSkipped = unmatched ? t("app.status.pasteCameraMatchSkipped", { count: unmatched }) : "";
        message = result.error ? t("app.status.pasteError", { error: metadataErrorText(result.error) })
          : editingPreset ? t("editingPresets.applied", { name: editingPreset.name }) + matchSkipped
          : t("app.status.pasteSuccess", { count: targets.length, plural: targets.length === 1 ? "" : "s", skipped: skipped ? t("app.status.pasteSkipped", { count: skipped }) : "" })
            + (unbalanced ? t("app.status.pasteNegWbSkipped", { count: unbalanced }) : "") + matchSkipped
            + masksSkippedText("maskSkips" in result ? result.maskSkips : [])
            // Mood's light needs a subject, which is each photo's own
            + ((frozen.values.mood_light ?? 0) > 0 ? ` ${t("fields.mood.subjectNotPasted")}` : "");
      } catch (e) { message = t("app.status.pasteError", { error: metadataErrorText(e) }); }
      finally {
        // No normal navigation: preserve selection and both undo stacks.
        if (hadSession && !session.current && !await reopenAfterBatch(active))
          message += t("app.status.pasteReopenError");
        setHistoryRev(n => n + 1);
        setStatus(message);
      }
    });
  };
  const stepGridPreset = async (back: boolean) => {
    const history = gridPresetUndo.current;
    const from = back ? history.past : history.future;
    const step = from.at(-1);
    if (!step || pastingRef.current) return;
    await batchTurn({ label: t(back ? "app.status.undoing" : "app.status.redoing", { label: step.label }), done: 0, total: 0 }, async () => {
      const active = currentRef.current;
      const hadSession = !!session.current && !!active;
      let message = t(back ? "app.status.undoHistory" : "app.status.redoHistory", { label: step.label });
      try {
        if (hadSession) await pauseForPaste();
        const updates = await restorePaste(step.token, step.recovery ? "abort" : back ? "undo" : "redo");
        updates.forEach(pasteSaved);
        const failures = updates.filter((update) => update.error);
        if (failures.length) throw Error(t("app.status.historyRestoreFailed", { count: failures.length }));
        from.pop();
        if (step.recovery) void commands.pasteBatch("release", step.token, null).catch(() => {});
        else (back ? history.future : history.past).push(step);
      } catch (error) {
        message = t("app.status.pasteError", { error });
      } finally {
        if (hadSession && !session.current && !await reopenAfterBatch(active))
          message += t("app.status.pasteReopenError");
        setStatus(message);
      }
    });
  };
  // Auto-calibrate the selected photos as one roll (rollAuto.ts): one negadoctor
  // set and one balance for all: the open photo's film base and hand-set
  // fields, the rest from each frame's photo area. A batch like a paste, with
  // a Stop that restores every photo
  const calibrateRoll = async () => {
    const active = currentRef.current;
    if (!isLive(session.current) || !active || croppingRef.current || pastingRef.current || aiBusy) return;
    rollCancelRef.current = false;
    const stop = () => {
      rollCancelRef.current = true;
      setPasting(p => p && { ...p, label: t("library.activity.stopping"), onStop: undefined });
    };
    await batchTurn({ label: t("app.status.rollPreparing"), done: 0, total: 0, onStop: stop }, async () => {
      if (!stillOpen(active)) return;
      const open = session.current!;
      if (open.values.neg_on !== 1) { setStatus(t("app.status.rollNeedsBorder")); return; }
      const entry = imagesRef.current.find(i => isOpen(i, active)) ?? openCellRef.current;
      const picked = pasteTargets(imagesRef.current, selectionRef.current, entry, (i) => !localPhoto(i)).targets;
      // the open photo is always one of them
      const targets = picked.some(i => i.imgid === active.imgid) ? picked
        : [...picked, ...imagesRef.current.filter(i => isOpen(i, active) && localPhoto(i))];
      if (targets.length < 2) { setStatus(t("app.status.pasteNoLocalPhotos")); return; }
      // the box is in the uncropped frame; a crop on the open photo is the
      // photo area, as it is for the panel's own conversion
      const v = open.values, film = v.neg_film === FILM_BW ? FILM_BW : FILM_COLOR;
      const area: [number, number, number, number] = !open.uncropped()
        ? [v.crop_l, v.crop_t, v.crop_r, v.crop_b] : negAreaRef.current ?? NEG_AREA;
      // every frame takes the open photo's profiles, whatever it had: the roll
      // is one conversion, measured as the photo it was set up on
      const profiles = (["neg_input_profile", "neg_working_profile"] as const)
        .map((id): [string, number] => [id, v[id]]);
      const defaults = newPhotoDefaults();
      const before = snapshot(open, `Calibrate roll on ${targets.length} photos`);
      let message = "";
      try {
        await pauseForPaste();
        const result = await runRollCalibration(targets, {
          reference: fromValues(v), area,
          convert: async (s) => {
            s.setMany(negConversionEntries(s, profiles.filter(([id, p]) => s.values[id] !== p),
                                           toValues(PRESETS[film]), [], film === FILM_BW ? 1 : null));
            offUnmapped(s, NEG_OFF, NEG_OFF_UNMAPPED);
          },
          prepare: (s, path) => preparePastePhoto(s, defaults, path),
          progress: (phase, done, total) => {
            if (rollCancelRef.current) return;
            const key = phase === "measure" ? "app.status.rollMeasuring" : phase === "balance" ? "app.status.rollBalancing" : "app.status.rollApplying";
            setPasting({ label: t(key, { done: Math.min(done + 1, total), total }), done, total, onStop: stop });
          },
          saved: pasteSaved, canceled: () => rollCancelRef.current,
        });
        if (result.token !== null) {
          discardPastes(undo.current.future);
          undo.current.future = [];
          undo.current.key = "";
          before.batch = { token: result.token, recovery: result.recovery };
          undo.current.past.push(before);
          if (undo.current.past.length > 200) discardPastes(undo.current.past.splice(0, 1));
        }
        message = result.canceled && !result.error ? t("app.status.rollCanceled")
          : result.tooFew && !result.error ? t("app.status.rollTooFew")
          : result.error ? t("app.status.rollError", { error: metadataErrorText(result.error) })
          : t("app.status.rollDone", { n: targets.length })
            + (result.dropped ? t("app.status.rollLeftOut", { n: result.dropped }) : "");
      } catch (e) { message = t("app.status.rollError", { error: metadataErrorText(e) }); }
      finally {
        if (!session.current && !await reopenAfterBatch(active))
          message += t("app.status.pasteReopenError");
        setHistoryRev(n => n + 1);
        keepStatusUntil.current = performance.now() + 10000;
        setStatus(message);
      }
    });
  };
  // Lightroom's Previous: the last photo's settings, the parts Copy Settings
  // has ticked
  const pastePrevious = () => {
    // read in its turn: the photo being left while the next one opens is the previous one
    if (previous.current) void pasteSettings(() => {
      const p = previous.current;
      return p ? makeClip(loadCopyGroups(), p.values, p.look, p.masks ?? [], p.advanced, p.customHsl, p.agx) : undefined;
    });
  };
  // darktable's reset of its history module: the photo's whole history goes
  // and it starts again as a new photo, with Preferences' defaults. one undo
  // step, kept as a paste's is: a snapshot of the photo before and after
  const startOver = async () => {
    const active = currentRef.current;
    if (!active || !isLive(session.current) || croppingRef.current || pastingRef.current || aiBusy) return;
    const entry = imagesRef.current.find(i => isOpen(i, active)) ?? openCell;
    const [target] = pasteTargets(imagesRef.current, new Set<number>(), entry, (i) => !localPhoto(i)).targets;
    if (!target) { setStatus(t("app.status.discardRemoteHistory")); return; }
    const defaults = newPhotoDefaults();
    await batchTurn({ label: t("app.status.discardHistoryProgress"), done: 0, total: 0 }, async () => {
      if (!stillOpen(active)) return;
      const before = snapshot(session.current!, "Discard history");
      let message = "";
      try {
        await pauseForPaste();
        const { token } = await commands.pasteBatch("begin-reset", null, [target.imgid]);
        if (token == null) throw Error(t("app.status.historyEngineNoToken"));
        try {
          const { sidecar_kept: _, ...r } = await commands.historyDiscard(target.imgid, token, await resetOptions(target.imgid, false));
          pasteSaved({ imgid: target.imgid, error: null, ...r });
          const s = await Session.open(target.path, target.imgid, () => ({ width: 1, height: 1 }), () => {}, () => {}, true);
          try { await preparePastePhoto(s, defaults, target.path); }
          finally { await s.close(); }
          await commands.pasteBatch("commit", token, null);
        } catch (e) {
          const updates = await restorePaste(token, "abort").catch(() => []);
          updates.forEach(pasteSaved);
          await commands.pasteBatch("release", token, null).catch(() => {});
          throw e;
        }
        const r = await commands.meta(target.imgid);
        pasteSaved({ imgid: target.imgid, edited: r.image.edited, error: null });
        discardPastes(pushBatchStep(undo.current, before, { token, recovery: false }));
        message = t("app.status.historyDiscarded");
      } catch (e) { message = t("app.status.historyDiscardError", { error: metadataErrorText(e) }); }
      finally {
        if (!session.current && !await reopenAfterBatch(active))
          message += t("app.status.pasteReopenPhotoError");
        setHistoryRev(n => n + 1);
        setStatus(message);
      }
    });
  };
  const requestResetPhotos = (targets: ImageEntry[]) => {
    if (!targets.length || croppingRef.current || pastingRef.current || aiBusy) return;
    // a file with virtual copies needs all its sidecars
    const versions = new Map<string, number>();
    for (const image of imagesRef.current) versions.set(image.path, (versions.get(image.path) ?? 0) + 1);
    requestReset((deleteSidecar) => void resetPhotos(targets, deleteSidecar), targets.length,
      targets.some((image) => !image.copy && (versions.get(image.path) ?? 0) < 2));
  };
  // what a reset tells the engine of the metadata Preferences added, so that
  // alone does not keep the sidecar
  const resetOptions = async (imgid: number, deleteSidecar: boolean): Promise<ResetOptions> => {
    let datetime = currentEntryOf(imgid)?.exif?.datetime;
    if (!datetime && loadEditedMeta().rights) datetime = (await commands.meta(imgid)).image.exif?.datetime;
    return { automatic: { ...editedMetaFor(datetime), keywords: loadEditedKeywords() }, drop_metadata: deleteSidecar };
  };
  const resetPhotos = async (targets: ImageEntry[], deleteSidecar: boolean) => {
    if (!targets.length || croppingRef.current || pastingRef.current || aiBusy) return;
    await batchTurn({ label: t("app.status.resetProgress", { done: 0, total: targets.length }), done: 0, total: targets.length }, async () => {
      const active = currentRef.current;
      const hadSession = !!session.current && !!active;
      const before = hadSession ? snapshot(session.current!, targets.length === 1 ? "Reset photo" : `Reset ${targets.length} photos`) : null;
      let message = "";
      try {
        if (hadSession) await pauseForPaste();
        else await commands.closeImage();
        const result = await runReset(targets, (done, total) => setPasting({ label: t("app.status.resetProgress", { done, total }), done, total }), pasteSaved,
          (target) => resetOptions(target.imgid, deleteSidecar));
        if (result.token !== null) {
          if (before) discardPastes(pushBatchStep(undo.current, before, { token: result.token, recovery: result.recovery }));
          else void commands.pasteBatch("release", result.token, null).catch(() => {});
        }
        message = result.error ? t("app.status.resetError", { error: metadataErrorText(result.error) })
          : t("app.status.resetSuccess", { n: targets.length, count: formatNumber(targets.length) })
            + (result.kept ? t("app.status.resetSidecarsKept", { n: result.kept, count: formatNumber(result.kept) }) : "");
      } catch (e) { message = t("app.status.resetError", { error: metadataErrorText(e) }); }
      finally {
        if (hadSession && !session.current && !await reopenAfterBatch(active))
          message += t("app.status.pasteReopenPhotoError");
        setHistoryRev(n => n + 1);
        setStatus(message);
      }
    });
  };
  const transformPhotos = async (targets: ImageEntry[], how: Turn) => {
    if (!targets.length || croppingRef.current || pastingRef.current || aiBusy) return;
    await batchTurn({ label: t("app.status.transformProgress", { done: 0, total: targets.length }), done: 0, total: targets.length }, async () => {
      const active = currentRef.current;
      const hadSession = !!session.current && !!active;
      const defaults = newPhotoDefaults();
      const actionName = how === "cw" ? "Rotate clockwise" : how === "ccw" ? "Rotate counter-clockwise" : how === "h" ? "Flip horizontal" : "Flip vertical";
      const before = hadSession ? snapshot(session.current!, targets.length === 1 ? actionName : `${actionName} (${targets.length} photos)`) : null;
      let message = "";
      try {
        if (hadSession) await pauseForPaste();
        else await commands.closeImage();
        const result = await runTransform(targets, how, (done, total) => setPasting({ label: t("app.status.transformProgress", { done, total }), done, total }), pasteSaved, (s, path) => preparePastePhoto(s, defaults, path));
        if (result.token !== null) {
          if (before) discardPastes(pushBatchStep(undo.current, before, { token: result.token, recovery: result.recovery }));
          else void commands.pasteBatch("release", result.token, null).catch(() => {});
        }
        message = result.error ? t("app.status.transformError", { error: metadataErrorText(result.error) })
          : t("app.status.transformSuccess", { n: targets.length, count: formatNumber(targets.length) });
      } catch (e) { message = t("app.status.transformError", { error: metadataErrorText(e) }); }
      finally {
        if (hadSession && !session.current && !await reopenAfterBatch(active))
          message += t("app.status.pasteReopenPhotoError");
        setHistoryRev(n => n + 1);
        setStatus(message);
      }
    });
  };
  const retouchScaleChanged = (a: Snap, b: Snap) => [...a.advanced].some(([key, card]) => {
    const next = b.advanced.get(key);
    return card.op === "retouch" && next && Object.entries(card.params).some(([field, value]) =>
      field.startsWith("shape_scale:") && field in next.params && value !== next.params[field]);
  });
  // `steps` at once, as a click in the History panel: only the state
  // arrived at is sent
  const stepHistory = async (back: boolean, steps = 1) => {
    if (!isLive(session.current) || pastingRef.current) return;
    const u = undo.current, from = back ? u.past : u.future, to = back ? u.future : u.past;
    if (!from.length) return;
    // a pasted step is undone by reopening the photo, without restore
    userEdits.current++;
    profilePick.current++;
    wbTarget.current = null;
    leaveBefore();
    for (let k = 0; k < steps && from.length; k++) {
      const s: Session | null = session.current;
      if (!s) break;
      const target = from[from.length - 1];
      // a paste is undone by reopening the photo, which would end the crop
      if (target.batch && croppingRef.current) {
        setStatus(t("app.status.finishCropHistory", { action: t(back ? "app.status.statusUndo" : "app.status.statusRedo"), label: target.label }));
        break;
      }
      if (target.batch) {
        const active = currentRef.current!, batch = target.batch;
        const ok = await batchTurn({ label: t(back ? "app.status.undoing" : "app.status.redoing", { label: target.label }), done: 0, total: 0 }, async () => {
          if (!stillOpen(active) || undo.current !== u || from.at(-1) !== target) return false;
          const at = snapshot(session.current!, target.label);
          let message = t(back ? "app.status.undoHistory" : "app.status.redoHistory", { label: target.label });
          let ok = false;
          try {
            await pauseForPaste();
            const updates = await restorePaste(batch.token, batch.recovery ? "abort" : back ? "undo" : "redo");
            updates.forEach(pasteSaved);
            const failures = updates.filter(i => i.error);
            if (failures.length) throw Error(t("app.status.historyRestoreFailed", { count: failures.length }));
            from.pop();
            if (batch.recovery) discardPastes([target]);
            else { at.batch = batch; to.push(at); }
            ok = true;
          } catch (e) { message = t("app.status.pasteError", { error: metadataErrorText(e) }); }
          finally {
            if (!session.current && !await reopenAfterBatch(active)) message += t("app.status.pasteReopenError");
            setStatus(message);
          }
          return ok;
        });
        if (!ok) break;
      } else {
        const at = snapshot(s, target.label);
        from.pop();
        to.push(at);
        let next = target;
        // Ordinary spans still jump straight to their final state. Native
        // batch edges must be crossed separately, after pending edits settle.
        while (k + 1 < steps && from.length && !from[from.length - 1].batch &&
               !retouchScaleChanged(at, next) && !retouchScaleChanged(next, from[from.length - 1])) {
          const following = from.pop()!;
          to.push({ ...next, label: following.label });
          next = following;
          k++;
        }
        const was = { ...s.values };
        restore(next);
        if (croppingRef.current) followCrop(was, { ...was, ...next.values });
        setStatus(t(back ? "app.status.statusUndo" : "app.status.statusRedo"));
        // Replay crossings in order. An intermediate snapshot can expose a
        // Basic spot that is absent at both ends of the jump.
        if (k + 1 < steps && from.length > 0 &&
            (retouchScaleChanged(at, next) || retouchScaleChanged(next, from[from.length - 1]))) {
          pastingRef.current = true;
          try { await s.settled(); }
          catch { break; } // Session already reported the error.
          finally { pastingRef.current = false; }
          if (!isLive(s)) return;
        }
      }
    }
    u.key = "";
    setHistoryRev(n => n + 1);
  };
  // darktable's compress history stack: one entry per module in the photo's
  // history, which the session's steps fold into. those undone go, as in
  // darktable, and nothing is left to undo
  const compressHistory = async () => {
    const s = session.current;
    if (!isLive(s) || croppingRef.current) return;
    leaveBefore();
    userEdits.current++;
    try {
      const base = await engineTurn(async () => (isLive(s) ? s.compressHistory() : null));
      if (!base || session.current !== s) return;
      discardPastes([...undo.current.past, ...undo.current.future]);
      undo.current = { past: [], future: [], key: "", at: 0 };
      void commands.dtdataSweep(s.imgid).catch(() => {});
      setHistoryBase(base);
      setHistoryRev((n) => n + 1);
      setStatus(t("app.status.historyCompressed"));
    } catch (e) {
      setStatus(t("app.status.error", { error: metadataErrorText(e) }));
    }
  };

  // darktable's truncate (ctrl+click compress): the steps above the current
  // one go, and those below can still be undone
  const truncateHistory = () => {
    const u = undo.current;
    // the redo list an assistant call holds aside goes too
    if (assistantStep.current) discardPastes(assistantStep.current.future.splice(0));
    if (!u.future.length) return;
    discardPastes(truncateRedo(u));
    setHistoryRev((n) => n + 1);
      setStatus(t("app.status.stepsDropped"));
  };

  // the History panel's actions on a row of the opened stack. a module with
  // Immage's sliders is reset through them, so the next slider move cannot
  // switch it back; one darktable set beyond what they show, in the engine
  const historyAction = (h: HistoryItem): "toggle" | "reset" | null => {
    if (h.priority == null || h.fixed || h.masked) return null;
    return mapsFor(mapOpOf(h)).length ? "reset" : "toggle";
  };
  const historyChange = (h: HistoryItem, how: "toggle" | "delete" | "reset") => {
    const s = session.current;
    if (!s || croppingRef.current) return;
    const key = instanceKey(h), op = mapOpOf(h);
    if (how === "reset" && !s.isForeign(op)) {
      const ids = [...new Set(mapsFor(op).flatMap((m) => m.controls))].filter((id) => !isExposureStart(id));
      changeMany(ids.map((id) => [id, s.neutral[id]]), `Reset ${h.name}`);
      return;
    }
    const on = s.moduleStates.get(key)?.enabled ?? h.enabled;
    if (how === "toggle" && !on && TONE_MAPPER_ALL_OPS.has(h.op)) {
      if (!s.toneMappable) { setStatus(t("fields.advanced.toneMapperNonRaw")); return; }
      const others = s.activeToneMappers({ op: h.op, priority: h.priority! });
      if (others.length) {
        setTmWarning({
          current: others.map((x) => fieldText(x.title)).join(", "),
          next: fieldText(h.name),
          onSwitch: () => {
            leaveBefore();
            editLeavesBefore();
            record([`history:${key}:switch`], `Switch tone mapper: ${h.name}`);
            baseStale.current = true;
            s.disableOtherToneMappers({ op: h.op, priority: h.priority! });
            s.setModuleState(h, { enabled: true });
            setHistoryRev((n) => n + 1);
          },
          onEnableAnyway: () => {
            leaveBefore();
            editLeavesBefore();
            record([`history:${key}`], `Switch on ${h.name}`);
            baseStale.current = true;
            s.setModuleState(h, { enabled: true });
            setHistoryRev((n) => n + 1);
          },
        });
        return;
      }
    }
    leaveBefore();
    editLeavesBefore();
    record([`history:${key}`], how === "toggle" ? `${on ? "Switch off" : "Switch on"} ${h.name}`
      : how === "reset" ? `Reset ${h.name}` : `Delete ${h.name}`);
    baseStale.current = true;
    if (how === "toggle") s.setModuleState(h, { enabled: !on });
    // one darktable starts on would come back on: it goes back to its defaults
    else if (how === "reset" || h.default_enabled) s.setModuleState(h, { reset: true });
    else {
      s.deleted.add(key);
      s.setModuleState(h, { enabled: false });
    }
    setHistoryRev((n) => n + 1);
  };

  // the Negative panel (NegativePanel.tsx): the box being picked on the
  // photo, the photo area the auto values are read from, and the warning
  // ahead of a first conversion
  const [negPick, setNegPick] = useState<NegPick | null>(null);
  const negPickRef = useRef<NegPick | null>(null);
  negPickRef.current = negPick;
  const [negArea, setNegAreaState] = useState<[number, number, number, number] | null>(null);
  const negAreaRef = useRef<[number, number, number, number] | null>(null);
  const setNegArea = (box: [number, number, number, number] | null) => {
    negAreaRef.current = box; setNegAreaState(box);
  };
  // the film border last picked on the open photo, for a reference frame
  const [negBorder, setNegBorder] = useState<[number, number, number, number] | null>(null);
  const [negBusy, setNegBusy] = useState(false);
  const [negNote, setNegNote] = useState<string | null>(null);
  const [rollFrame, setRollFrame] = useState<{ photo: Opened; sessionId: string } | null>(null);
  const sameFolder = (a: string, b: string) =>
    a.replaceAll("\\", "/").replace(/\/+$/, "") === b.replaceAll("\\", "/").replace(/\/+$/, "");
  const rollSession = shootingSessions.active && current && (
    (rollFrame?.photo === current && shootingSessions.active.id === rollFrame.sessionId)
    || sameFolder(parentDir(current.path), shootingSessions.active.destination)
  ) ? shootingSessions.active : undefined;
  const negFrame: ReferenceFrame = {
    border: negBorder, area: negArea,
    crop: values.crop_l === undefined ? null
      : { l: values.crop_l, t: values.crop_t ?? 0, r: values.crop_r ?? 1, b: values.crop_b ?? 1 },
  };
  const showReferenceSetup = shootingSessions.filmScanning && (tetherPanel || values.neg_on === 1);
  const currentCalibration = showReferenceSetup && rollSession && current
    ? buildRollCalibration(values, current.path, negFrame) : null;
  const referenceNeeds = showReferenceSetup && rollSession ? referenceMissing(values, negFrame) : [];
  const [negWarning, setNegWarning] = useState(false);
  const [negNoWarn, setNegNoWarn] = useState(false);
  const filmCard = tetherPanel && shootingSessions.filmScanning && !!current;
  const negInTether = filmCard && tetheringOpen.has("film");
  const negWarnStay = useRef(false);
  const negView = !!current && layout.right && (rightMode === "negative" || negInTether);
  // Reopening the session's reference frame restores its saved border and
  // photo-area boxes so tweaking sliders and clicking Save reference works.
  useEffect(() => {
    const saved = rollSession?.calibration && current && rollSession.calibration.reference === current.path
      ? rollSession.calibration : null;
    setNegPick(null);
    setNegArea(saved?.area ?? null);
    setNegBorder(saved?.border ?? null);
    setNegNote(null);
  }, [current, rollSession?.id]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!negView) setNegPick(null); }, [negView]);
  // a negative's own picker takes over from the white balance picker
  useEffect(() => { if (negPick) setPicking(false); }, [negPick]);   // eslint-disable-line react-hooks/exhaustive-deps
  // its layer may come without the others, which place it otherwise
  useEffect(() => { if (negView) placeLayers(); }, [negView, negPick, negArea]);   // eslint-disable-line react-hooks/exhaustive-deps
  // the whole frame while a box is picked and read, as the crop tool shows
  // it, so the film border can be reached; the crop otherwise. the crop
  // tool, opened over it, does the same and puts the crop back itself
  const negWhole = negView && (negPick !== null || negBusy);
  useEffect(() => {
    const s = session.current;
    if (!s || !negWhole || cropping) return;
    s.bypass("crop", true);
    return () => { if (!croppingRef.current) s.bypass("crop", false); };
  }, [negWhole, cropping, current]);   // eslint-disable-line react-hooks/exhaustive-deps
  const openNegative = (forceOpen = false) => {
    cropRequestRef.current++;
    const shown = rightOpen && rightMode === "negative" && !croppingRef.current;
    if ((forceOpen || !shown) && session.current && session.current.values.neg_on !== 1 && loadNegWarn()) {
      setNegNoWarn(false);
      negWarnStay.current = false;
      setNegWarning(true);
      return;
    }
    showRight("negative", forceOpen);
  };
  const openTetheredCapture = async (photo: ImageEntry, negative: boolean) => {
    const inTether = tetherPanelRef.current;
    const sessionId = shootingSessions.active?.id;
    // a scan stays in Tethering, where its Film scan card converts it
    const opening = negative && inTether && !isRemote(photo)
      ? openFile(photo.path, photo.imgid, false, undefined, undefined, true) : openEntry(photo);
    const generation = openGen.current;
    if (await opening && negative && openGen.current === generation
        && currentRef.current?.path === photo.path) {
      setRollFrame(sessionId ? { photo: currentRef.current, sessionId } : null);
      if (inTether) {
        showTetheringCard("film");
        if (session.current && session.current.values.neg_on !== 1 && loadNegWarn()) {
          setNegNoWarn(false);
          negWarnStay.current = true;
          setNegWarning(true);
        }
      } else openNegative(true);
    } else if (!negative && currentRef.current?.path === photo.path) showRight("adjust", true);
  };
  // what a box holds at negadoctor's input, once the edits ahead of it are in
  const negSample = async (box: [number, number, number, number], stage = "negadoctor"): Promise<Stats> => {
    const s = session.current!;
    let stopped = false;
    while (!s.idle && session.current === s) {
      stopped = s.stopBase() || stopped;
      await new Promise((r) => setTimeout(r, 30));
    }
    try {
      return (await commands.sample((box[0] + box[2]) / 2, (box[1] + box[3]) / 2, box, stage, null, null)).picker!;
    } finally {
      if (stopped) resumeBase();
    }
  };
  // temperature.c, color_picker_apply: the coefficients that make the area neutral
  const pickWbArea = async (box: [number, number, number, number]) => {
    const s = session.current;
    if (!s) return;
    try {
      const { mean, fourth } = await negSample(box, "temperature") as Stats & { fourth?: number | null };
      if (!isLive(s)) return;
      record(["adv:temperature#0:wb_pick"], "White balance");
      s.setFields("temperature", 0, pickedCoefficients([...mean, fourth ?? 0]));
    } catch (e) {
      setStatus(t("app.status.sampleError", { error: e }));
    }
  };
  // tone mappers from darktable that no slider covers, and modules a
  // conversion turns off (NEG_OFF, SF_OFF) that darktable set beyond their
  // sliders, which the session cannot switch through them
  const offUnmapped = (s: Session, off: Set<string>, unmapped: Set<string>) => {
    const done = new Set<string>();
    const disabled: HistoryItem[] = [];
    for (const h of s.history) {
      const key = instanceKey(h), op = mapOpOf(h);
      if (done.has(key) || h.priority == null || h.masked) continue;
      if (!unmapped.has(h.op) && !(off.has(op) && s.isForeign(op))) continue;
      done.add(key);
      if (s.moduleStates.get(key)?.enabled ?? h.enabled) {
        s.setModuleState(h, { enabled: false });
        disabled.push(h);
      }
    }
    setHistoryRev((n) => n + 1);
    return disabled;
  };
  // the profiles last chosen in the panel, for a conversion: each only where
  // the photo is still on its default and the profile is still installed
  const negRemembered = async (s: Session): Promise<[string, number][]> => {
    const last = loadNegProfiles();
    const available = await colorProfiles().catch(() => null);
    if (!available) return [];
    return (["input", "working"] as const).flatMap((role): [string, number][] => {
      // a rendered scan already says its color space; only raw input defaults
      const id = `neg_${role}_profile`, v = last[role] ?? (role === "working" || s.raw ? NEG_DEFAULT_PROFILE : 0);
      return v !== 0 && s.values[id] === s.neutral[id] && s.values[id] !== v
        && negativeProfiles(role, available[role], s.raw).some(([, p]) => p === v) ? [[id, v]] : [];
    });
  };
  // what converting a photo as a negative sets: the Negative panel's own
  // conversion and the roll calibration's (rollAuto.ts) share it. the caller
  // then switches off the modules no slider covers (offUnmapped)
  const negConversionEntries = (s: Session, profiles: [string, number][], negEntries: [string, number][],
                                adjustEntries: [string, number][], bw: number | null): [string, number][] => [
    ...(s.values.sf_on === 1 ? sfOffEntries(s) : []), ...profiles,
    ["neg_on", 1], ...negEntries, ...Object.entries(NEG_CHOICES), ...NEG_CONVERT_RESETS,
    ...adjustEntries, ...(bw === null ? [] : [["bw_mode", bw] as [string, number]])];
  // a box picked for the panel. the first film border converts the photo:
  // the modules a negative turns off go off first, as negadoctor's input is
  // read without them, then the border and the photo area set its params,
  // all one undo step
  const negPicked = async (kind: NegPick, box: [number, number, number, number], swap = false,
                           calibration?: RollCalibration, captureArea?: [number, number, number, number]) => {
    const s = session.current;
    setNegPick(null);
    if (!s) return;
    if (kind === "area") { setNegArea(box); setNegNote(null); }
    const converting = kind === "border" && (s.values.neg_on !== 1 || !!calibration || !!captureArea);
    if (calibration && !converting) return;
    // before the conversion the photo area is only kept, for it
    if (!converting && s.values.neg_on !== 1) return;
    // a photo is a film simulation or a converted negative, not both
    if (converting && s.values.sf_on === 1 && !swap) {
      setExclusive({ title: t("app.negative.convertTitle"),
                     body: t("app.negative.convertBody"),
                     go: () => { if (session.current === s) void negPicked(kind, box, true, calibration); } });
      return;
    }
    setNegBusy(true);
    setNegNote(null);
    try {
      let fullCalibration = false;
      if (converting) {
        const film = calibration?.film ?? (s.values.neg_film === FILM_BW ? FILM_BW : FILM_COLOR);
        let profiles: [string, number][];
        if (calibration) {
          const available = await colorProfiles().catch(() => null);
          if (!available || !(["input", "working"] as const).every(role => calibration[role] === 0
            || negativeProfiles(role, available[role], s.raw).some(([, id]) => id === calibration[role]))) {
            if (session.current === s) setNegNote(t("app.shooting.calibrationProfileMissing"));
            return;
          }
          profiles = [["neg_input_profile", calibration.input], ["neg_working_profile", calibration.working]];
        } else profiles = await negRemembered(s);
        if (!isLive(s)) return;
        const plan = calibration ? calibrationApplyPlan(calibration) : null;
        fullCalibration = plan?.hasFullParams ?? false;
        const negEntries = plan ? plan.negEntries : toValues(PRESETS[film]);
        const adjustEntries = plan ? plan.adjustEntries : [];
        changeMany(negConversionEntries(s, profiles, negEntries, adjustEntries,
                                        film === FILM_BW || calibration ? Number(film === FILM_BW) : null), "Negative conversion");
        offUnmapped(s, NEG_OFF, NEG_OFF_UNMAPPED);
      }
      if (fullCalibration) return;
      let p = fromValues(s.values);
      if (kind === "border") {
        p = calibration ? { ...p, dmin: calibration.dmin } : autoDmin(p, await robustBorder((b) => negSample(b), box));
        if (!isLive(s)) return;
        // a border picked by hand, not a calibration's, can make a reference frame
        if (!calibration) setNegBorder(box);
        p = autoArea(p, await negSample(captureArea ?? negAreaRef.current ?? NEG_AREA));
      } else if (kind === "area") p = autoArea(p, await negSample(box));
      else p = NEG_AUTO[kind as keyof typeof NEG_AUTO](p, await negSample(box));
      if (!isLive(s)) return;
      const entries = toValues(p).filter(([id, v]) => s.values[id] !== v);
      if (converting) {
        quietly(() => changeMany(entries));
        // the conversion reads the default area, sprocket holes included, until
        // the photo is cropped or its area picked
        if (!captureArea && !negAreaRef.current) setNegNote(t("app.negative.cropOrAreaFirst"));
      } else if (entries.length) changeMany(entries, NEG_PICK_LABELS[kind]);
    } catch (e) {
      setNegNote(`${e}`);
    } finally {
      setNegBusy(false);
    }
  };
  // Preferences' Match Camera on a new photo, once it shows. its starting
  // point while nothing was edited, else a step of its own
  const matchNewPhoto = async (s: Session, thenAuto: boolean) => {
    const pick = ++profilePick.current, edits = userEdits.current;
    // a look picked by hand counts before it lands: Auto would not know it yet
    let edited = false;
    try {
      const look = await s.matchCamera(() => profilePick.current === pick);
      if (!isLive(s)) return;
      edited = userEdits.current !== edits || profilePick.current !== pick;
      if (profilePick.current !== pick) { /* another look was picked meanwhile */ }
      else if (s.isBaseline) {
        s.setMany(Object.entries(look));
        setValues({ ...s.values });
        setHistoryBase((base) => [...base, { op: "profile", name: profileLabel(PROFILE_MATCH).toLowerCase(), label: "profile", enabled: true }]);
      } else change(controlById.get("profile")!, PROFILE_MATCH, undefined, look);
    } catch (e) {
      if (!isLive(s)) return;
      edited = userEdits.current !== edits || profilePick.current !== pick;
      if (profilePick.current === pick && !matchCanceled(e)) setStatus(cameraMatchError(e));
    }
    if (!thenAuto) return;
    // Auto writes over the sliders without a step to undo: never the user's own edits
    if (edited) setHistoryBase((base) => base.filter((i) => i.op !== "autotone"));
    else void runAutoTone(true);
  };
  const applyCaptureEdits = async (s: Session, key: string, serialized: string) => {
    try {
      const { crop, calibration } = JSON.parse(serialized) as { crop: CropRect | null; calibration?: RollCalibration };
      if (calibration) {
        const area: [number, number, number, number] = calibration.area
          ?? (crop ? [crop.l, crop.t, crop.r, crop.b] : NEG_AREA);
        s.bypass("crop", true);
        try {
          await negPicked("border", calibration.border ?? area, true, calibration, area);
        } finally {
          s.bypass("crop", false);
        }
      }
      // left meanwhile: kept for the next time it opens
      if (!isLive(s)) return;
      if (crop) changeMany([
        ["crop_l", crop.l], ["crop_t", crop.t], ["crop_r", crop.r], ["crop_b", crop.b],
        ["crop_rd", 0], ["crop_rn", 0],
      ], "Crop");
      await s.saveForPreview();
      settings.remove(key);
      await settings.flush();
      if (calibration && s.values.neg_on !== 1) setStatus(t("app.shooting.calibrationProfileMissing"));
    } catch (error) {
      setStatus(t("app.status.error", { error: metadataErrorText(error) }));
    }
  };
  // black and white film is shown in black and white, as Treatment does it
  const negFilm = (v: number) => {
    const s = session.current;
    if (!s || v === s.values.neg_film) return;
    changeMany([["neg_film", v], ["bw_mode", v === FILM_BW ? 1 : 0]], "Film Type");
    if (s.values.neg_on === 1) setNegNote(t("app.negative.pickBorderForFilm"));
  };
  const negTurnOff = () => {
    const s = session.current;
    if (!s) return;
    changeMany(negOffEntries(s), "Turn off negative conversion");
  };

  // the Film Simulation panel (FilmPanel.tsx): the data pack's films and
  // papers, read when the panel opens, and its download, followed while it
  // runs. a photo is a film simulation or a converted negative, not both;
  // switching asks first
  const sfPackKey = SF_PACK_FIELDS.map((field) => values[sfId(field)] ?? 0).join("/");
  const [sfStockList, setSfStockList] = useState<{ photo: Opened; packKey: string; stocks: Stocks } | null>(null);
  const sfStocks = sfStockList?.photo === current && sfStockList.packKey === sfPackKey ? sfStockList.stocks : null;
  sfStocksRef.current = sfStocks;
  const [sfFetch, setSfFetch] = useState<FetchStatus | null>(null);
  const [sfChecking, setSfChecking] = useState(false);
  // counts the changes of the pack new edits use, for the stocks to be read again
  const [sfPackTurn, setSfPackTurn] = useState(0);
  const [exclusive, setExclusive] = useState<{ title: string; body: string; go: () => void } | null>(null);
  const [tmWarning, setTmWarning] = useState<ToneMapperGuardRequest | null>(null);
  // Advanced mode's Module order dialog, closed with the photo it was opened on
  const [orderOpen, setOrderOpen] = useState(false);
  useEffect(() => { setOrderOpen(false); }, [current]);
  const filmView = !!current && layout.right && rightMode === "film";
  const sfDownloadDone = sfFetch?.state === "done";
  const sfEnabled = values.sf_on === 1;
  useEffect(() => {
    if (!filmView || !current) return;
    const s = session.current;
    if (!s) return;
    let active = true;
    void s.settled().then(async () => {
      if (!active || session.current !== s) return;
      const stocks = await commands.spektraStocks();
      if (active && session.current === s) setSfStockList({ photo: current, packKey: sfPackKey, stocks });
    }).catch((e) => {
      if (active) setStatus(t("app.status.filmDataError", { error: e }));
    });
    return () => { active = false; };
  }, [current, filmView, sfDownloadDone, sfEnabled, sfPackKey, sfPackTurn, t]);
  const sfPackDir = sfStocks?.pack?.dir;
  useEffect(() => {
    if (!filmView || !sfPackDir) return;
    previews.current!.invalidate();
    requestTiles();
  }, [filmView, sfPackDir]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (sfFetch?.state !== "running") return;
    const t = window.setTimeout(() => {
      void commands.spektraFetch("status").then((f) => {
        setSfFetch(f);
        if (f.state === "done") {
          // the module renders with the pack from its next frame
          session.current?.requestRender();
        }
      }).catch((e) => setSfFetch({ state: "failed", message: `${e}`, progress: -1 }));
    }, 400);
    return () => window.clearTimeout(t);
  }, [sfFetch]);
  const sfFetchAction = (action: "check" | "start" | "update") => {
    setSfChecking(action === "check");
    setSfFetch({ state: "running", message: "", progress: -1 });
    void commands.spektraFetch(action).then((f) =>
      setSfFetch(f.started === false && f.state !== "running"
        ? { ...f, state: "failed", message: t("fields.film.dataRequestUnavailable") } : f))
      .catch((e) => setSfFetch({ state: "failed", message: `${e}`, progress: -1 }));
  };
  const sfCancel = () => void commands.spektraFetch("cancel").then(setSfFetch)
    .catch((e) => setStatus(t("app.status.filmDataError", { error: e })));
  // turning a film simulation off: its tools back on the modules
  // Preferences picks
  const sfOffEntries = (s: Session): [string, number][] =>
    [["sf_on", 0], ...Object.keys(SF_CHOICES).map((id): [string, number] => [id, s.neutral[id]])];
  const negOffEntries = (s: Session): [string, number][] =>
    [["neg_on", 0], ...Object.keys(NEG_CHOICES).map((id): [string, number] => [id, s.neutral[id]])];
  // on, with the module's defaults or a preset's settings, as one undo step
  const sfTurnOn = async (preset?: string, swap = false) => {
    const s = session.current;
    if (!s) return;
    if (s.values.neg_on === 1 && !swap) {
      setExclusive({ title: "Film Simulation",
                     body: "Film simulation turns off this photo's negative conversion: the film is exposed from "
                       + "the photo as a positive.",
                     go: () => { if (session.current === s) void sfTurnOn(preset, true); } });
      return;
    }
    // without a preset, the settings it had when last turned off
    const p = SF_PRESETS.find((x) => x.name === preset);
    if (p) {
      try { await s.refreshFilmPackIdentity(); }
      catch (e) { if (session.current === s) setStatus(t("app.status.filmDataError", { error: e })); return; }
      if (!isLive(s)) return;
    }
    const settings = p ? sfPresetValues(p, sfStocksRef.current?.default_pack) : [];
    changeMany([...(s.values.neg_on === 1 ? negOffEntries(s) : []), ["sf_on", 1], ...settings,
                ...Object.entries(SF_CHOICES)], p ? `Film Simulation: ${p.name.split("|").pop()}` : "Film Simulation",
                undefined, !!p);
    offUnmapped(s, SF_OFF, SF_OFF_UNMAPPED);
  };
  // the open photo moved to the pack new edits use, as an undo step
  const sfUsePack = async (pack: FilmPackIdentity) => {
    const s = session.current;
    if (!s) return;
    try { await s.refreshFilmPackIdentity(); }
    catch (e) { if (session.current === s) setStatus(t("app.status.filmDataError", { error: e })); return; }
    if (isLive(s)) changeMany(packIdentityValues(pack), t("fields.filmPacks.useInPhoto"), undefined, true);
  };
  const sfFilm = (hash: number) => {
    const s = session.current, stock = sfStocks?.stocks.find((x) => !x.printing && x.hash === hash);
    if (!s || !stock || !sfStocks) return;
    changeMany(filmChanges(sfStocks.stocks, s.values, stock), "Film Stock");
  };
  const sfPaper = (pick: number) => {
    const s = session.current;
    if (!s || !sfStocks) return;
    changeMany(paperChanges(sfStocks.stocks, s.values, pick), "Print Paper");
  };
  const sfTurnOff = () => {
    const s = session.current;
    if (s) changeMany(sfOffEntries(s), "Turn off film simulation");
  };

  // what the Before view keeps of the edit: the crop, the modules chosen,
  // the orientation, and how a raw's exposure started, which
  // corrects the camera rather than adjusting the photo
  const keptBefore = (id: string) => id.startsWith("crop_") || isModuleSetting(id) || id === "orient"
    || isExposureStart(id);
  // the before/after views (Y cycles them): the before is a render with the
  // Before view's settings, kept on a layer of its own beside the edit,
  // clipped at a divider that can be dragged, or shown while the photo is
  // held; the edit stays live
  const [baMode, setBaModeState] = useState<BaMode>("off");
  const baModeRef = useRef<BaMode>("off");
  const [spotRangeMap, setSpotRangeMap] = useState<{ photo: Opened; map: RangeMap; size: string } | null>(null);
  const spotRangeShown = healMode && rightOpen && !cropping && !preview && baMode === "off" && spotRangeAvailable && spotRangePreview;
  const spotRangeWidth = placement?.fullWidth ?? 0, spotRangeHeight = placement?.fullHeight ?? 0;
  const spotRangeSize = `${spotRangeWidth}x${spotRangeHeight}`;
  const spotRanges = spotFill.ranges;
  useEffect(() => {
    const s = session.current;
    if (!s || !current || !spotRangeShown || !spotRanges.length || !spotRangeWidth || !spotRangeHeight) {
      setSpotRangeMap(null);
      return;
    }
    let stale = false;
    // Let the current edit render first. Wait for a pause in the range controls
    // before asking the preview pipe to sample retouch's input.
    let timer = window.setTimeout(async function readRange() {
      if (stale || session.current !== s) return;
      if (!s.idle) {
        timer = window.setTimeout(readRange, 50);
        return;
      }
      const scale = Math.min(1, 480 / Math.max(spotRangeWidth, spotRangeHeight));
      const width = Math.max(1, Math.round(spotRangeWidth * scale));
      const height = Math.max(1, Math.round(spotRangeHeight * scale));
      try {
        const buf = await track(commands.rangeMap(spotRanges, width, height, true, activeLayer, null, null));
        if (!stale && session.current === s)
          setSpotRangeMap({ photo: current, size: spotRangeSize, map: { width, height, data: new Uint8Array(buf, 8) } });
      } catch (e) {
        if (!stale && session.current === s) {
          setSpotRangeMap(null);
          setStatus(t("app.status.rangeMapError", { error: e }));
        }
      }
    }, 80);
    return () => { stale = true; window.clearTimeout(timer); };
  }, [current, spotRangeShown, spotRangeSize, spotRangeWidth, spotRangeHeight, spotRanges, spots, values, look, lookAmount, masks, activeLayer]);

  const spotTint = spotRangeShown && spotRanges.length && spotRangeMap?.photo === current
    && spotRangeMap.size === spotRangeSize ? spotRangeMap.map : null;
  useEffect(() => {
    const c = spotRangeCanvas.current;
    if (!c || !spotTint) return;
    const { width, height, data } = spotTint;
    const img = new ImageData(width, height);
    for (let i = 0; i < data.length; i++) {
      img.data[4 * i] = 255;
      img.data[4 * i + 1] = 220;
      img.data[4 * i + 3] = Math.round(data[i] * 0.55);
    }
    c.width = width;
    c.height = height;
    c.getContext("2d")!.putImageData(img, 0, 0);
    placeLayers();
  }, [spotTint]); // eslint-disable-line react-hooks/exhaustive-deps

  const globalCustomHslActive = rightMode === "adjust" && rightOpen && !cropping && !preview && baMode === "off"
    && values.bw_mode !== 1 && openPanels.has("hsl") && hslCustomTabOpen;
  const maskCustomHslActive = rightMode === "masks" && rightOpen && !cropping && !preview && baMode === "off"
    && values.bw_mode !== 1 && maskHslCustomTabOpen && !!selMask;
  const activeHslScopeColors = maskCustomHslActive ? (selMask?.customHsl ?? []) : globalCustomHslActive ? customHsl : [];
  const rawHslIndex = maskCustomHslActive ? ((maskSel ? maskHslIndices[maskSel] : 0) ?? 0) : customHslIndex;
  const activeHslIndex = activeHslScopeColors.length ? Math.min(Math.max(0, rawHslIndex), activeHslScopeColors.length - 1) : 0;
  const activeHslColor = activeHslScopeColors[activeHslIndex] ?? null;
  const activeHslRange = activeHslColor?.range as Range | null | undefined;
  const activeHslMaskName = maskCustomHslActive ? (selMask?.name ?? null) : null;
  const hslRangeAvailable = !!activeHslRange && (activeHslRange.type !== "parametric" || Object.values(activeHslRange.channels).some(channelActive));
  useEffect(() => {
    setHslPick(null);
  }, [current, rightMode, rightOpen, cropping, values.bw_mode === 1, hslCustomTabOpen, maskHslCustomTabOpen, maskSel]);
  useEffect(() => {
    if (maskTool || picking || loupePicking || zoneBoxing || negPick || spotPick) setHslPick(null);
  }, [maskTool, picking, loupePicking, zoneBoxing, negPick, spotPick]);
  useEffect(() => {
    setHslRangePinned(false);
    setHslRangeMuted(false);
    setHslRangeHover(false);
  }, [current, globalCustomHslActive, maskCustomHslActive, activeHslMaskName]);
  useEffect(() => {
    if (!hslRangeAvailable) setHslRangePinned(false);
  }, [hslRangeAvailable]);
  hslRangeKeyRef.current = (toggle) => {
    if ((!globalCustomHslActive && !maskCustomHslActive) || !hslRangeAvailable) return false;
    if (toggle) toggleHslRange();
    return true;
  };
  const [hslRangeMap, setHslRangeMap] = useState<{ photo: Opened; map: RangeMap; size: string } | null>(null);
  const hslRangeShown = (globalCustomHslActive || maskCustomHslActive) && hslRangeAvailable && hslRangePreview;
  const hslRangeWidth = placement?.fullWidth ?? 0, hslRangeHeight = placement?.fullHeight ?? 0;
  const hslRangeSize = `${hslRangeWidth}x${hslRangeHeight}`;
  useEffect(() => {
    const s = session.current;
    if (!s || !current || !hslRangeShown || !activeHslRange || !hslRangeWidth || !hslRangeHeight) {
      setHslRangeMap(null);
      return;
    }
    let stale = false;
    let timer = window.setTimeout(async function readRange() {
      if (stale || session.current !== s) return;
      // `values` pause between catch-ups in a panel slider's drag: that is not
      // the end of the edit, and the engine is the drag's until then
      if (!s.idle || (panelDrag.current && dragging.current)) {
        timer = window.setTimeout(readRange, 50);
        return;
      }
      const scale = Math.min(1, 480 / Math.max(hslRangeWidth, hslRangeHeight));
      const width = Math.max(1, Math.round(hslRangeWidth * scale));
      const height = Math.max(1, Math.round(hslRangeHeight * scale));
      try {
        const buf = await track(commands.rangeMap([activeHslRange as unknown as Value], width, height, null, activeHslIndex, "hsl_in", activeHslMaskName));
        if (!stale && session.current === s)
          setHslRangeMap({ photo: current, size: hslRangeSize, map: { width, height, data: new Uint8Array(buf, 8) } });
      } catch (e) {
        if (!stale && session.current === s) {
          setHslRangeMap(null);
          setStatus(t("app.status.rangeMapError", { error: e }));
        }
      }
    }, 80);
    return () => { stale = true; window.clearTimeout(timer); };
  }, [current, hslRangeShown, hslRangeSize, hslRangeWidth, hslRangeHeight, activeHslRange, activeHslIndex, activeHslMaskName, values, look, lookAmount, masks, customHsl]);
  const hslTint = hslRangeShown && activeHslRange && hslRangeMap?.photo === current
    && hslRangeMap.size === hslRangeSize ? hslRangeMap.map : null;
  useEffect(() => {
    const c = hslRangeCanvas.current;
    if (!c || !hslTint) return;
    const { width, height, data } = hslTint;
    const img = new ImageData(width, height);
    for (let i = 0; i < data.length; i++) {
      img.data[4 * i] = 255;
      img.data[4 * i + 1] = 220;
      img.data[4 * i + 3] = Math.round(data[i] * 0.55);
    }
    c.width = width;
    c.height = height;
    c.getContext("2d")!.putImageData(img, 0, 0);
    placeLayers();
  }, [hslTint]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (hslPick || hslTint) placeLayers();
  }, [hslPick, hslTint]); // eslint-disable-line react-hooks/exhaustive-deps
  const [splitPos, setSplitPos] = useState(0.5);
  const [holding, setHolding] = useState(false);
  const [modeFlash, setModeFlash] = useState<string | null>(null);
  const flashTimer = useRef(0);
  const [holdHint, setHoldHint] = useState(false);
  const hintTimer = useRef(0);
  const beforeCanvas = useRef<HTMLCanvasElement>(null);
  const beforeMeta = useRef<{ x: number; y: number; scale: number; width: number; height: number;
                              fullWidth: number; fullHeight: number; edit: string } | null>(null);
  // the last edit frame's placement, which the before side is captured for
  const editKey = useRef("");
  // the History panel's snapshots (snapshots.ts), and the one the Before side shows in place of the original
  const [snaps, setSnapsState] = useState<Snapshots>(() => new Map());
  const snapsRef = useRef(snaps);
  const setSnaps = (change: (all: Snapshots) => Snapshots) => {
    snapsRef.current = change(snapsRef.current);
    setSnapsState(snapsRef.current);
  };
  type Compared = { imgid: number; id: number; snap: number };
  const [compared, setCompared] = useState<Compared | null>(null);
  const snapRef = useRef<Compared | null>(null);
  // whether the compared snapshot is wanted at full resolution (zoomed past what was loaded)
  const [snapFull, setSnapFull] = useState(false);
  const snapFullRef = useRef(false);
  const lastSplit = useRef<BaMode>("side");
  const takingRef = useRef(false);
  const [taking, setTaking] = useState<number | null>(null);
  const snapsCleared = useRef(false);
  const forgetSnapCompare = () => {
    if (!snapRef.current) return;
    snapRef.current = null;
    setCompared(null);
    beforeMeta.current = null;
    if (beforeCanvas.current) beforeCanvas.current.width = 0;
  };
  // the Print panel (PrintPanel.tsx) and the soft proof, which stays on in
  // the other panels until turned off (print.ts)
  const [printSettings, setPrintSettingsState] = useState<PrintSettings>(loadPrintSettings);
  const setPrintSettings = (next: PrintSettings) => {
    setPrintSettingsState(next);
    storePrintSettings(next);
  };
  const [printAvailable, setPrintAvailable] = useState<boolean | null>(null);
  const [printers, setPrinters] = useState<Printer[] | null>(null);
  const [printInfo, setPrintInfo] = useState<{ name: string; info: PrinterInfo | null; error: string | null } | null>(null);
  const [printProfiles, setPrintProfiles] = useState<Profile[]>([]);
  const [printBusy, setPrintBusy] = useState(false);
  const [printNote, setPrintNote] = useState<{ text: string; error: boolean } | null>(null);
  // the page of the Cells layout the viewer shows
  const [sheetPageNo, setSheetPageNo] = useState(0);
  const [proof, setProof] = useState<Proof>(NO_PROOF);
  const proofRef = useRef(proof);
  proofRef.current = proof;
  const proofInFlight = useRef(0);
  const printOpen = layout.right && !cropping && rightMode === "print";
  // choosing Cells leaves the grid, which covers the sheet; G brings it back to pick other photos
  const cellsChosen = printOpen && printSettings.layout === "cells";
  useEffect(() => { if (cellsChosen) setGrid(false); }, [cellsChosen]);
  // the proof the engine has taken up: the Cells sheet fetches its photos
  // once it has, not while the old proof is still in force
  const [proofApplied, setProofApplied] = useState("off");
  const changeProof = (next: Proof) => {
    const p = next.profile ? next : NO_PROOF;
    setProof(p);
    // the badge names the profile, though the panel may not have listed them yet
    if (p.mode !== "off" && !printProfiles.some((q) => q.file === p.profile))
      commands.printProfiles().then(setPrintProfiles).catch(() => {});
    proofInFlight.current++;
    applyProof(p).finally(() => { proofInFlight.current--; }).then((changed) => {
      if (proofRef.current === p) setProofApplied(p.mode === "off" ? "off" : `${p.mode}|${p.profile}|${p.intent}`);
      if (changed) baseStale.current = true;
      if (!changed || proofRef.current !== p) return;
      session.current?.redraw();
      if (baModeRef.current !== "off") captureBefore();
    }).catch((e) => setStatus(t("app.status.softProofError", { error: e })));
  };
  // the 3D LUT folder changed in Preferences, and the open photo uses a LUT
  useEffect(() => onLutFolder((changed) => {
    if (!changed) return;
    session.current?.redraw();
    if (baModeRef.current !== "off") captureBefore();
  }));
  const [rawOverexposed, setRawOverexposed] = useState<RawOverexposedState>(loadRawOverexposedSettings);
  const rawOverexposedRef = useRef(rawOverexposed);
  rawOverexposedRef.current = rawOverexposed;
  const rawOverexposedInFlight = useRef(false);
  const rawOverexposedPending = useRef(false);
  const syncRawOverexposed = (next: RawOverexposedState) => {
    rawOverexposedRef.current = next;
    setRawOverexposed(next);
    saveRawOverexposedSettings(next);
    if (rawOverexposedInFlight.current) {
      rawOverexposedPending.current = true;
      return;
    }
    const send = async () => {
      rawOverexposedInFlight.current = true;
      try {
        do {
          rawOverexposedPending.current = false;
          const target = rawOverexposedRef.current;
          const r = await commands.rawoverexposed(target.enabled, target.mode, target.colorscheme, target.threshold);
          if (r.changed && session.current) {
            baseStale.current = true;
            session.current.redraw();
            if (baModeRef.current !== "off") captureBefore();
          }
        } while (rawOverexposedPending.current);
      } catch (e) {
        setStatus(t("app.status.rawOverexposedError", { error: String(e) }));
      } finally {
        rawOverexposedInFlight.current = false;
      }
    };
    void send();
  };
  const toggleRawOverexposedRef = useRef(() => {});
  toggleRawOverexposedRef.current = () => {
    if (!session.current?.raw) return;
    syncRawOverexposed({ ...rawOverexposedRef.current, enabled: !rawOverexposedRef.current.enabled });
  };
  const changeRawOverexposed = (patch: Partial<Omit<RawOverexposedState, "enabled">>) => {
    if (!session.current?.raw) return;
    syncRawOverexposed({ ...rawOverexposedRef.current, ...patch, enabled: true });
  };
  const toggleProofRef = useRef(() => {});
  toggleProofRef.current = () => {
    if (proof.mode !== "off") { changeProof({ ...proof, mode: "off" }); return; }
    if (!printSettings.profile) {
      showRight("print");
      setStatus(t("app.status.softProofProfile"));
      return;
    }
    changeProof({ mode: "proof", profile: printSettings.profile, intent: printSettings.intent });
  };
  const showRightRef = useRef(showRight);
  showRightRef.current = showRight;
  // the proof follows the panel's profile and intent
  useEffect(() => {
    if (proof.mode === "off") return;
    if (proof.profile !== printSettings.profile || proof.intent !== printSettings.intent)
      changeProof({ ...proof, profile: printSettings.profile, intent: printSettings.intent });
  }, [printSettings.profile, printSettings.intent]);
  // printers and profiles, each time the panel opens
  useEffect(() => {
    if (!printOpen) return;
    let live = true;
    commands.printers().then((r) => {
      if (!live) return;
      setPrintAvailable(r.available);
      setPrinters(r.printers);
      setPrintSettingsState((s) => {
        const known = r.printers.some((p) => p.name === s.printer);
        // a printer gone, or the first visit with one to print on: the default
        const pick = (s.printer !== PDF && !known) || (s.printer === PDF && !hasPrintSettings());
        if (!pick) return s;
        const next = { ...s, printer: (r.printers.find((p) => p.default) ?? r.printers[0])?.name ?? PDF };
        storePrintSettings(next);
        return next;
      });
    }).catch((e) => { if (live) { setPrintAvailable(true); setPrinters([]); setStatus(t("app.status.printersError", { error: e })); } });
    commands.printProfiles().then((p) => { if (live) setPrintProfiles(p); })
      .catch((e) => setStatus(t("app.status.printerProfilesError", { error: e })));
    return () => { live = false; };
  }, [printOpen]);
  // the chosen printer's papers; a paper it lacks becomes its own
  useEffect(() => {
    if (!printOpen) return;
    const name = printSettings.printer;
    if (name === PDF) {
      if (!PDF_PAPERS.some((p) => p.name === printSettings.paper))
        setPrintSettings({ ...printSettings, paper: defaultPrintSettings().paper });
      return;
    }
    if (printInfo?.name === name && printInfo.info) return;
    let live = true;
    setPrintInfo({ name, info: null, error: null });
    printerInfo(name).then((info) => {
      if (!live) return;
      setPrintInfo({ name, info, error: null });
      setPrintSettingsState((s) => {
        if (s.printer !== name || info.papers.some((p) => p.name === s.paper)) return s;
        const paper = info.papers.find((p) => p.name === info.defaultPaper) ?? info.papers[0];
        if (!paper) return s;
        const next = { ...s, paper: paper.name };
        storePrintSettings(next);
        return next;
      });
    }).catch((e) => { if (live) setPrintInfo({ name, info: null, error: String(e) }); });
    return () => { live = false; };
  }, [printOpen, printSettings.printer]);
  const addPrintProfile = async () => {
    try {
      const added = await commands.printProfileAdd();
      if (!added) return;
      setPrintProfiles(await commands.printProfiles());
      setPrintSettings({ ...printSettings, profile: added.file });
    } catch (e) {
      setPrintNote({ text: outputErrorText(e), error: true });
    }
  };
  const printNow = async () => {
    const s = session.current;
    const settings = printSettings;
    const pdf = settings.printer === PDF;
    const papers = pdf ? PDF_PAPERS : printInfo?.info?.papers ?? [];
    const paper = papers.find((p) => p.name === settings.paper) ?? papers[0];
    if (settings.layout === "cells") return printSheetNow(s, settings, paper, pdf);
    if (!s || !current) return;
    if (!paper || !placement) return;
    const l = printLayout(paper, settings, placement.fullWidth / placement.fullHeight,
                          pdf ? undefined : printInfo?.info?.margins);
    if (!l.fits) return;
    const stem = baseName(current.path).replace(/\.[^.]+$/, "");
    setPrintBusy(true);
    setPrintNote(null);
    try {
      // the edits still on their way go in first: the print renders the photo as the library has it
      await s.settled();
      // Rust asks where the PDF goes; null is the dialog cancelled
      const done = await commands.printPhoto(s.imgid,
        printRequest(settings, paper, l, baseName(current.path), settings.medium, pdf) as { [key in string]: Value },
        pdf ? `${stem}.pdf` : null);
      if (!done) return;
      const where = printers?.find((p) => p.name === settings.printer)?.description ?? settings.printer;
      setPrintNote({ text: pdf ? `Saved ${done.pdf}` : `Sent to ${where}.`, error: false });
    } catch (e) {
      setPrintNote({ text: outputErrorText(e), error: true });
    } finally {
      setPrintBusy(false);
    }
  };
  // the Cells layout: the selected photos, each as its edit is now, on pages
  // of cells (print_sheet in engine/print.c); one that is open has its
  // pending edits saved first
  const printSheetNow = async (s: Session | null, settings: PrintSettings, paper: Paper | undefined, pdf: boolean) => {
    const photos = sheetPhotosRef.current;
    if (!photos.length || !paper) return;
    const l = cellsLayout(paper, settings, photos.length, pdf ? undefined : printInfo?.info?.margins);
    if (!l.fits) return;
    setPrintBusy(true);
    setPrintNote(null);
    try {
      await s?.settled();
      const where = printers?.find((p) => p.name === settings.printer)?.description ?? settings.printer;
      const pages = `${l.pages} ${l.pages === 1 ? "page" : "pages"}`;
      // the activity line under the photo counts the photos placed, and can stop the sheet
      // Rust asks where the PDF goes; null is the dialog cancelled, which leaves quietly
      const text = (r: PrintReply) => pdf ? `Saved ${r.pdf} (${pages})` : `Sent ${pages} to ${where}.`;
      const done = await runMerge("Printing contact sheet", photos.length, (job) => commands.printSheet(job,
        photos.map((p) => p.imgid),
        sheetRequest(settings, paper, l, photos, photos.length > 1 ? "Contact sheet" : photos[0].name,
                     settings.medium, pdf) as { [key in string]: Value },
        pdf ? `${photos.length > 1 ? "Contact sheet" : photos[0].name.replace(/\.[^.]+$/, "")}.pdf` : null),
        (r) => r ? { text: text(r), ok: true } : null, "Print failed");
      if (done) setPrintNote({ text: text(done), error: false });
    } catch (e) {
      setPrintNote({ text: outputErrorText(e), error: true });
    } finally {
      setPrintBusy(false);
    }
  };
  const captureTimer = useRef(0);
  const captureBefore = (delay = 0) => {
    window.clearTimeout(captureTimer.current);
    captureTimer.current = window.setTimeout(() => {
      // not over a snapshot, nor while one is being taken (its save needs the edit)
      if (baModeRef.current !== "off" && !snapRef.current && !takingRef.current) session.current?.showBefore(keptBefore);
    }, delay);
  };
  const setBaMode = (mode: BaMode) => {
    const was = baModeRef.current;
    if (!session.current || was === mode) return;
    if (mode !== "off") setCompare(null);
    setBefore(false);
    baModeRef.current = mode;
    setBaModeState(mode);
    setHolding(false);
    if (mode === "side" || mode === "vsplit" || mode === "hsplit") lastSplit.current = mode;
    window.clearTimeout(hintTimer.current);
    setHoldHint(false);
    if (mode === "off") {
      window.clearTimeout(captureTimer.current);
      beforeMeta.current = null;
      // a snapshot comparison never put the session in the Before view
      if (snapRef.current) forgetSnapCompare();
      else session.current.showBefore(null);
      return;
    }
    window.clearTimeout(flashTimer.current);
    setModeFlash(BA_NAMES[mode]);
    flashTimer.current = window.setTimeout(() => setModeFlash(null), 1200);
    if (mode === "overlay" && bumpHoldHint()) {
      setHoldHint(true);
      hintTimer.current = window.setTimeout(() => setHoldHint(false), 4000);
    }
    // a change of pane size renders the view anew, and that frame asks for
    // a fresh before; the views sharing the edit's size keep the one shown
    if (was === "off") { beforeMeta.current = null; captureBefore(); }
  };
  // Y cycles the comparison layouts; the toolbar button also includes the
  // hold-for-before mode. The backslash shortcut remains the direct Before toggle.
  const cycleBaMode = () => {
    const modes: BaMode[] = ["off", "side", "vsplit", "hsplit"];
    setBaMode(modes[(modes.indexOf(baModeRef.current) + 1) % modes.length]);
  };
  const cycleBaButtonMode = () => setBaMode(BA_MODES[(BA_MODES.indexOf(baModeRef.current) + 1) % BA_MODES.length]);

  // A/B compare (C), as Lightroom's Compare view: the open photo, live and
  // editable, on the left half; a candidate from the filmstrip on the right,
  // a preview (the full photo once zoomed) that follows the open one's zoom
  // and, locked, its panning (CandPane.tsx, compareAlign.ts)
  const [compare, setCompareState] = useState<number | null>(null);
  const compareRef = useRef<number | null>(null);
  // the grid covers the viewer, where the two show side by side
  const setCompare = (imgid: number | null) => {
    if (compareRef.current === imgid) return;
    if (imgid !== null) { setBaMode("off"); setGrid(false); }
    compareRef.current = imgid;
    setCompareState(imgid);
  };
  // the Print panel lays the page out in the viewer, the photo rendered into
  // its place on it: the edit's pane is sized to the photo's rectangle (plus
  // the fit margin), so the usual fitted render fills it, soft proof and all.
  // the page replaces the split views and compare, which turn off on entering
  const [viewerBox, setViewerBox] = useState({ w: 0, h: 0 });
  useEffect(() => {
    printViewRef.current = printOpen;
    if (!printOpen) return;
    if (baModeRef.current !== "off") setBaMode("off");
    if (compareRef.current !== null) setCompare(null);
    if (zoomRef.current !== "fit") animateTo("fit");
    const el = viewer.current!;
    const ro = new ResizeObserver(() => setViewerBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [printOpen]);
  const printPdf = printSettings.printer === PDF;
  const printPapers = printPdf ? PDF_PAPERS
    : (printInfo?.name === printSettings.printer ? printInfo.info?.papers : undefined) ?? [];
  const printPaper = printPapers.find((p) => p.name === printSettings.paper) ?? printPapers[0] ?? null;
  const printPage = printOpen && current && placement && printPaper && printAvailable !== false
                    && baMode === "off" && compare === null && printSettings.layout === "single"
    ? printLayout(printPaper, printSettings, placement.fullWidth / placement.fullHeight,
                  printPdf ? undefined : printInfo?.info?.margins)
    : null;
  const PAGE_PAD = 28; // CSS pixels between the page and the viewer's edge
  const sheet = (() => {
    if (!printPage || viewerBox.w <= 0) return null;
    const { width: W, height: H } = printPage.page;
    const k = Math.min((viewerBox.w - 2 * PAGE_PAD) / W, (viewerBox.h - 2 * PAGE_PAD) / H);
    if (!(k > 0)) return null;
    const x = (viewerBox.w - W * k) / 2, y = (viewerBox.h - H * k) / 2;
    const at = (r: { x: number; y: number; width: number; height: number }) =>
      ({ left: x + r.x * k, top: y + r.y * k, width: r.width * k, height: r.height * k });
    return { page: at({ x: 0, y: 0, width: W, height: H }), area: at(printPage.area), image: at(printPage.image),
             fits: printPage.fits };
  })();
  // the candidate on entering: a photo selected besides the open one, else
  // the next photo, else the one before. two selected (in the grid), neither
  // of them open: the first is opened, the second its candidate
  const toggleCompare = () => {
    if (compareRef.current !== null) { setCompare(null); return; }
    const list = shownRef.current;
    const sel = selectionRef.current;
    const local = localPhoto;
    const picked = list.filter((i) => sel.has(i.imgid) && local(i));
    if (picked.length >= 2 && !picked.some((i) => isOpen(i))) {
      setCompare(picked[1].imgid);
      void openEntry(picked[0]);
      return;
    }
    if (gridRef.current && picked.length === 1 && !isOpen(picked[0])) {
      const idx = list.findIndex((i) => i.imgid === picked[0].imgid);
      const pick = list.slice(idx + 1).find(local) ?? list.slice(0, idx).reverse().find(local);
      if (!pick) { setStatus(t("app.status.compareNeedsPhoto")); return; }
      setCompare(pick.imgid);
      void openEntry(picked[0]);
      return;
    }
    const at = list.findIndex((i) => isOpen(i));
    if (at < 0) {
      if (gridRef.current) setStatus(t("app.status.compareSelectPhoto"));
      return;
    }
    const pick = list.find((i, k) => k !== at && sel.has(i.imgid) && local(i))
      ?? list.slice(at + 1).find(local) ?? list.slice(0, at).reverse().find(local);
    if (!pick) { setStatus(t("app.status.compareNeedsPhoto")); return; }
    setCompare(pick.imgid);
  };
  // the candidate opened some other way leaves nothing to compare; a swap
  // (the candidate opened, the open photo the candidate) is under way
  const swapping = useRef(false);
  useEffect(() => {
    if (compare !== null && !swapping.current && images.find((i) => isOpen(i, current))?.imgid === compare) setCompare(null);
  }, [compare, current, images]);
  // another photo on either side starts the two lined up again
  useEffect(() => { alignOffset.current = NO_OFFSET; candPlace.current?.(); }, [compare, current]);
  // the candidate loads once the editor is idle, so it never delays the open photo's render
  const candGate = async (stale: () => boolean) => {
    while (!stale() && !session.current?.idle) await new Promise((r) => setTimeout(r, 60));
  };

  // Lightroom's Before view (\): the image at its own defaults, crop kept
  const [before, setBeforeState] = useState(false);
  const beforeRef = useRef(false);
  const setBefore = (on: boolean) => {
    if (!session.current || beforeRef.current === on || (on && session.current.closing)) return;
    beforeRef.current = on;
    setBeforeState(on);
    baseStale.current = true;
    session.current.showBefore(on ? keptBefore : null);
  };
  const leaveBefore = () => setBefore(false);
  // a panel's eye held (PanelView, PeekButton): its controls at their defaults
  const peekPanel = useCallback((ids: string[] | null) => {
    if (!session.current) return;
    baseStale.current = true;
    session.current.peek(ids && new Set(ids));
  }, []);
  const endSnapCompare = () => {
    if (!snapRef.current) return;
    if (session.current) setBaMode("off");
    else {
      forgetSnapCompare();
      baModeRef.current = "off";
      setBaModeState("off");
    }
  };
  // a change to the edit leaves the Before view, but not a snapshot comparison, where editing stays live
  const editLeavesBefore = () => {
    if (!snapRef.current) setBaMode("off");
  };
  const snapshotGone = (imgid: number, id: number) => {
    if (snapRef.current?.id === id) endSnapCompare();
    setSnaps((all) => removeSnapshot(all, imgid, id));
    setStatus(t("app.snapshots.gone"));
  };
  // the engine's words for a snapshot it no longer holds (session.c)
  const isGone = (e: unknown) => String(e).includes("the snapshot is no longer available");
  // the snapshot renders under way: a delete waits for them, as it removes the row they read
  const snapRender = useRef<Promise<unknown>>(Promise.resolve());
  const compareSnapshot = (item: PhotoSnapshot) => {
    const s = session.current;
    if (!s || croppingRef.current || gridRef.current || pastingRef.current || printOpen) return;
    if (snapRef.current?.id === item.id) { endSnapCompare(); return; }
    leaveBefore();
    s.peek(null);
    window.clearTimeout(captureTimer.current);
    const next = { imgid: s.imgid, id: item.id, snap: item.snap };
    snapRef.current = next;
    // the ordinary Before may be on screen or on its way: neither stays under the snapshot's name
    if (s.showingBefore) s.showBefore(null);
    beforeMeta.current = null;
    if (beforeCanvas.current) beforeCanvas.current.width = 0;
    snapFullRef.current = false;
    setSnapFull(false);
    setCompared(next);
    if (baModeRef.current === "off") setBaMode(lastSplit.current);
  };
  // the compared snapshot's picture, rendered from its hidden row once the editor is idle, and again only when
  // zoomed past it or the soft proof changes: edits leave it alone. no `entry`, so nothing of it is kept on disk
  useEffect(() => {
    const c = compared, s = session.current;
    if (!c || !s) return;
    let stale = false;
    const gone = () => stale || snapRef.current !== c || session.current !== s;
    void (async () => {
      try {
        await candGate(gone);
        const el = viewer.current;
        if (gone() || !el) return;
        const size = snapFull ? 0
          : Math.ceil(Math.max(el.clientWidth, el.clientHeight) * (window.devicePixelRatio || 1));
        const render = fetchThumb(c.snap, size, undefined, proofRef.current.mode !== "off", true);
        const done = render.then(() => {}, () => {});
        snapRender.current = Promise.all([snapRender.current, done]);
        const bitmap = await render;
        const canvas = beforeCanvas.current;
        if (gone() || !canvas) { bitmap.close(); return; }
        const { width, height } = bitmap;
        resizeCanvas(canvas, width, height);
        const context = canvas.getContext("2d")!;
        context.clearRect(0, 0, width, height);
        context.drawImage(bitmap, 0, 0);
        bitmap.close();
        // the whole image at whatever size: placeLayers fits it into the edit's
        beforeMeta.current = { x: 0, y: 0, scale: 1, width, height, fullWidth: width, fullHeight: height, edit: "" };
        placeLayers();
      } catch (e) {
        if (!gone()) setStatus(t("app.snapshots.loadError", { error: e }));
      }
    })();
    return () => { stale = true; };
  }, [compared, snapFull, proofApplied]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (snapRef.current && (grid || snapRef.current.imgid !== current?.imgid)) endSnapCompare();
  }, [grid, current]); // eslint-disable-line react-hooks/exhaustive-deps
  // the engine drops a photo's snapshots when it leaves the library (remove, move, rename)
  useEffect(() => {
    const imgid = current?.imgid;
    if (!imgid) return;
    const known = snapshotsOf(snapsRef.current, imgid).map((x) => x.id);
    if (!known.length) return;
    void commands.snapshot("list", imgid, null)
      .then((r) => setSnaps((all) => keepSnapshots(all, imgid, known, (r.snapshots ?? []).map((x) => x.id))))
      .catch(() => {});
  }, [current]); // eslint-disable-line react-hooks/exhaustive-deps
  const takeSnapshot = async () => {
    const s = session.current;
    if (!isLive(s) || croppingRef.current || pastingRef.current || aiBusy || takingRef.current) return;
    const imgid = s.imgid;
    if (snapshotsOf(snapsRef.current, imgid).length >= MAX_SNAPSHOTS) return;
    // named after the History step the photo is at
    const step = undo.current.past[undo.current.past.length - 1];
    const name = step ? fieldText(step.label) : t("fields.history.original");
    takingRef.current = true;
    setTaking(imgid);
    leaveBefore();
    s.peek(null);
    window.clearTimeout(captureTimer.current);
    if (s.showingBefore) s.showBefore(null);
    try {
      const r = await engineTurn(async () => {
        if (!isLive(s)) return null;
        await s.saveForSnapshot();
        return commands.snapshot("take", imgid, null);
      });
      if (!r) return;
      setSnaps((all) => addSnapshot(all, imgid, { id: r.id!, snap: r.snap!, name, time: Date.now() }));
    } catch (e) {
      setStatus(t("app.snapshots.takeError", { error: e }));
    } finally {
      takingRef.current = false;
      setTaking(null);
      // an ordinary Before view that waited for the save
      if (baModeRef.current !== "off" && !beforeMeta.current) captureBefore();
    }
  };
  // one History step, kept as Discard history's is: the photo's history before and after
  const restoreSnapshot = async (item: PhotoSnapshot) => {
    const active = currentRef.current;
    if (!active || !isLive(session.current) || croppingRef.current || pastingRef.current || aiBusy || takingRef.current) return;
    const imgid = session.current.imgid;
    endSnapCompare();
    leaveBefore();
    await batchTurn({ label: t("app.snapshots.restoring"), done: 0, total: 0 }, async () => {
      if (!stillOpen(active)) return;
      const before = snapshot(session.current!, t("app.snapshots.restoreStep"));
      let message = "", lost = false;
      try {
        await pauseForPaste();
        const { token } = await commands.pasteBatch("begin", null, [imgid]);
        if (token == null) throw Error(t("app.status.historyEngineNoToken"));
        try {
          const r = await commands.snapshot("restore", null, item.id);
          await commands.pasteBatch("commit", token, null);
          pasteSaved({ imgid, edited: !!r.edited, error: null });
        } catch (e) {
          const updates = await restorePaste(token, "abort").catch(() => []);
          updates.forEach(pasteSaved);
          await commands.pasteBatch("release", token, null).catch(() => {});
          throw e;
        }
        discardPastes(pushBatchStep(undo.current, before, { token, recovery: false }));
        message = t("app.snapshots.restored");
      } catch (e) {
        lost = isGone(e);
        message = t("app.snapshots.restoreError", { error: metadataErrorText(e) });
      } finally {
        if (!session.current && !await reopenAfterBatch(active))
          message += t("app.status.pasteReopenPhotoError");
        setHistoryRev(n => n + 1);
        setStatus(message);
        if (lost) snapshotGone(imgid, item.id);
      }
    });
  };
  const renameTaken = (item: PhotoSnapshot, name: string) => {
    const imgid = currentRef.current?.imgid;
    if (imgid) setSnaps((all) => renameSnapshot(all, imgid, item.id, name));
  };
  const deleteSnapshot = (item: PhotoSnapshot) => {
    const imgid = currentRef.current?.imgid;
    if (!imgid) return;
    if (snapRef.current?.id === item.id) endSnapCompare();
    setSnaps((all) => removeSnapshot(all, imgid, item.id));
    void snapRender.current.then(() => commands.snapshot("delete", null, item.id))
      .catch((e) => { if (!isGone(e)) setStatus(t("app.status.error", { error: metadataErrorText(e) })); });
  };
  const photoSnapshots = current?.imgid ? snapshotsOf(snaps, current.imgid) : [];
  const comparedId = compared && compared.imgid === current?.imgid ? compared.id : null;
  const beforeName = photoSnapshots.find((x) => x.id === comparedId)?.name;
  // the key handler is installed once; it reaches the latest of this
  const setBaModeRef = useRef<(mode: BaMode) => void>(() => {});
  const cycleBaModeRef = useRef(() => {});
  const setCompareRef = useRef<(imgid: number | null) => void>(() => {});
  const toggleCompareRef = useRef(() => {});
  const pasteSettingsRef = useRef(() => {});
  const pastePreviousRef = useRef(() => {});
  const startOverRef = useRef(() => {});
  const turnGridRef = useRef((_from: ImageEntry, _how: Turn) => {});
  setBaModeRef.current = setBaMode;
  cycleBaModeRef.current = cycleBaMode;
  setCompareRef.current = setCompare;
  toggleCompareRef.current = toggleCompare;
  pasteSettingsRef.current = () => pasteSettings();
  pastePreviousRef.current = () => pastePrevious();
  startOverRef.current = () => void startOver();
  turnGridRef.current = (from, how) => void transformPhotos(
    gridTurnTargetsFromBase(ordinarySelectedPhotos({ from, selection: selectionRef.current }),
      partnersRef.current, (i) => !localPhoto(i)), how);

  const changeMany = (entries: [string, number][], label?: string, gesture?: number, explicitFilmPack = false) => {
    const s = session.current;
    if (s?.closing) return;
    entries = [...new Map(entries)];
    if (entries.some(([id]) => id === "profile" || id === "tm_mode")) profilePick.current++;
    if (!entries.length || entries.every(([id, v]) => s?.values[id] === v)) return;
    leaveBefore();
    editLeavesBefore();
    if (entries.some(([id]) => id.startsWith("grain_"))) setGrainLast(true);
    else if (entries.some(([id]) => id.startsWith("vig_"))) {
      setGrainLast(false);
      if (entries.some(([id]) => id.startsWith("vig_") && id !== "vig_amount")) vigMoved();
    }
    if (label !== "Crop" && entries.some(([id]) => id.startsWith("tf_") && id !== "tf_constrain")) tfMoved();
    if (gesture !== undefined) setAmount(null);
    record(entries.map(([id]) => id), label, gesture);
    baseStale.current = true;
    setValues((old) => ({ ...old, ...Object.fromEntries(entries) }));
    session.current?.setMany(entries, dragging.current, undefined, explicitFilmPack);
  };

  // the new photo whose camera exposure bias was kept, while its notice is owed
  const answerBias = (goBack: boolean) => {
    cameraBiasNoticeDone();
    setBiasPhoto(null);
    if (!goBack) return;
    storeUndoCameraBias(true);
    const s = session.current;
    if (!isLive(s) || s.imgid !== biasPhoto) return;
    // on a photo still as it opened this is its starting point, not a step
    if (s.wasEdited || undo.current.past.length) changeMany([["exp_bias", 1]]);
    else {
      userEdits.current++;
      baseStale.current = true;
      s.setMany([["exp_bias", 1]]);
      setValues({ ...s.values });
    }
  };

  // the bridge to the window's assistant (assistantLive.ts). Renewed every
  // render, so the host reads this render's state; the host itself is started
  // once. An assistant step is pushed here, never through record: record
  // returns early under holdRecord, groups steps, and releases the redo list
  const assistantBridge = useRef<AssistantBridge<AsideStep<Snap> & { s: Session }>>(null!);
  assistantBridge.current = {
    session: () => (gridRef.current ? null : session.current),
    epoch: () => session.current?.readoutEpoch() ?? null,
    userEdits: () => userEdits.current,
    busy: (ignore) => {
      const s = gridRef.current ? null : session.current;
      const notice = engine.current.notice?.kind;
      const reasons: [BusyReason, () => boolean][] = [
        ["noPhoto", () => !s || (s.closed && !lost.current)],
        // the old session stays in place until the next photo is open
        ["switching", () => !!s?.closing],
        ["restarting", () => !!lost.current || notice === "restarting" || notice === "failed"],
        // the user's Auto, white-balance refinement rounds and preset apply run quietly
        ["userAuto", () => holdRecord.current || !!tonePending.current || autoPending.current.waiting || !!wbTarget.current],
        ["userDrag", () => dragging.current],
        ["paste", () => pastingRef.current],
        ["ai", () => aiBusyRef.current],
        ["crop", () => croppingRef.current],
        // the menus' own test for a modal (runMenuAction), Preferences included
        ["dialog", () => !!document.querySelector(MODAL_OPEN)],
      ];
      return reasons.find(([r, holds]) => !ignore?.has(r) && holds())?.[0] ?? null;
    },
    pushStep: (label) => {
      const s = session.current!;
      // the change is the edit, not the Before view
      leaveBefore();
      editLeavesBefore();
      const { step, dropped } = pushAside(undo.current, snapshot(s, label));
      discardPastes(dropped);
      assistantMasks.current = s.masks;
      // the baseline is left to the tool's first real change: a call that
      // changes nothing leaves a new photo unedited
      const own = Object.assign(step, { s });
      assistantStep.current = own;
      setHistoryRev((n) => n + 1);
      return own;
    },
    finishStep: (step, label, touched) => {
      const s = session.current;
      // another photo (or the same one opened again): the step went with the old stack
      const lost = s !== step.s;
      let changed = touched || lost;
      if (!changed && s) {
        const a = step.snap, b = snapshot(s);
        const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
        changed = !same(a.values, b.values) || !same(a.look, b.look) || a.lookAmount !== b.lookAmount
          || !same(a.masks, b.masks)
          || !same(a.customHsl, b.customHsl) || !same([...a.modules], [...b.modules])
          // a card the call read is listed now; only the ones listed before compare
          || [...a.advanced].some(([key, card]) => {
            const now = b.advanced.get(key);
            return !now || now.enabled !== card.enabled || !same(now.params, card.params);
          });
      }
      const { released, outcome } = finishAside(undo.current, step, changed, label);
      discardPastes(released);
      if (assistantStep.current === step) assistantStep.current = null;
      setHistoryRev((n) => n + 1);
      if (!lost && outcome !== "kept") return outcome;
      // a photo being left takes its History with it once the next one is
      // open; one whose engine died is opened again from its last save
      if (step.s.closing) return "photo";
      if (step.s.closed) return "engine";
      return lost ? "photo" : outcome;
    },
    // what changeMany does around setMany, from the ids that changed
    sync: (s, ids) => {
      if (session.current !== s) return;
      leaveBefore();
      editLeavesBefore();
      baseStale.current = true;
      setAmount(null);
      if (ids?.some((id) => id.startsWith("grain_"))) setGrainLast(true);
      else if (ids?.some((id) => id.startsWith("vig_"))) {
        setGrainLast(false);
        if (ids.some((id) => id.startsWith("vig_") && id !== "vig_amount")) vigMoved();
      }
      if (ids?.some((id) => id.startsWith("tf_") && id !== "tf_constrain")) tfMoved();
      setValues({ ...s.values });
      setLookState(s.look);
      setLookAmount(s.lookAmount);
      setCustomHsl([...s.customHsl]);
      setCustomHslIndex((idx) => (s.customHsl.length ? Math.min(idx, s.customHsl.length - 1) : 0));
      // masks the call added, renamed, reshaped or deleted: the selection
      // and the component with handles must still exist
      const before = assistantMasks.current, after = s.masks;
      assistantMasks.current = after;
      if (before !== after) {
        syncMasks();
        setMaskSel((sel) => followMaskSelection(before, after, sel));
        // a tool in hand was for a mask that is gone under that name, and a
        // component handle for one that may be
        if (!after.some((m) => m.name === maskSel)) setMaskTool(null);
        if (before.some((m, i) => (after[i]?.shapes.length ?? 0) < m.shapes.length)) setShapeSel(0);
      }
      setHistoryRev((n) => n + 1);
    },
  };
  useEffect(() => startAssistantLive(() => assistantBridge.current), []);

  // `fitted`: Match Camera's settings, once the engine has them
  const change = (c: Control, v: number, gesture?: number, fitted?: Values) => perf.time("slider.handler", () => {
    if (session.current?.closing) return;
    if (c.id === "profile") {
      const s = session.current;
      if (!s) return;
      if (!s.toneMappable) {
        const safe = isColorBalanceProfile(v) ? v : 0;
        if (s.values.profile !== safe) changeMany([["profile", safe]], "Profile");
        return;
      }
      const agxPick = v >= AGX_USER_FIRST || isAgxProfile(v) || (v === 0 && s.values.tm_mode !== TM_AGX);
      // a pick made while a match is under way replaces it
      const pick = ++profilePick.current;
      if (v === PROFILE_MATCH && !fitted) {
        setStatus(t("app.status.matchingCamera"));
        void s.matchCamera().then((look) => {
          if (profilePick.current !== pick || session.current !== s || !isLive(s)) return;
          change(c, v, undefined, look);
          setStatus(t(look.bw_mode ? "app.status.cameraMatchedGray" : "app.status.cameraMatched"));
        }, (e) => {
          if (profilePick.current === pick && isLive(s) && !matchCanceled(e)) setStatus(cameraMatchError(e));
        });
        return;
      }
      if (agxPick) {
        const sel = fitted ?? profileSelection(v, true);
        const entries: [string, number][] = Object.entries(s.values.tm_mode === TM_AGX ? sel : { ...sel, tm_mode: TM_AGX });
        leaveBefore();
        editLeavesBefore();
        setAmount(null);
        record(fitted ? Object.keys(fitted) : ["profile"], "Profile");
        baseStale.current = true;
        s.disableOtherToneMappers({ op: "agx", priority: 0 });
        setValues((old) => ({ ...old, ...Object.fromEntries(entries) }));
        s.setMany(entries, dragging.current);
        return;
      }
    }
    if (c.id === "tm_mode") profilePick.current++;
    if (session.current?.values[c.id] === v) return;
    leaveBefore();
    editLeavesBefore();
    if (c.id.startsWith("grain_")) setGrainLast(true);
    else if (c.id.startsWith("vig_")) { setGrainLast(false); if (c.id !== "vig_amount") vigMoved(); }
    if (c.id.startsWith("tf_") && c.id !== "tf_constrain") tfMoved();
    setAmount(null);
    record([c.id], undefined, gesture);
    baseStale.current = true;
    valueUpdates.current!.enqueue(old => old[c.id] === v ? old : ({ ...old, [c.id]: v }));
    perf.time("slider.sessionSet", () => session.current?.set(c.id, v, dragging.current));
  });
  // a panel's slider: while it is dragged, only the panels redraw each frame.
  // an ⌥-drag's preview over the photo is made from `values`, so it is not held back
  const panelChange = (c: Control, v: number, gesture?: number) => {
    panelDrag.current = dragging.current && !optPreview && !DRAWN_OVER.test(c.id);
    change(c, v, gesture);
  };

  // adjust mode (adjustMode.ts): letters pick a Simple slider, the wheel and
  // arrows step it through `change`
  type Adjust = { on: boolean; id: string | null; typed: string | null };
  const [adjust, setAdjustState] = useState<Adjust>({ on: false, id: null, typed: null });
  const adjustRef = useRef(adjust);
  const adjustNudgeTimer = useRef(0);
  const adjustWheelAcc = useRef(0);
  const setAdjust = (a: Adjust) => {
    // a part notch left from another slider or an earlier session must not step this one
    if (a.on !== adjustRef.current.on || a.id !== adjustRef.current.id) adjustWheelAcc.current = 0;
    adjustRef.current = a;
    setAdjustState(a);
  };
  const adjustBlocked = !current || editMode !== "simple" || grid || cropping || healMode || masksMode
    || rightMode === "zones" || compare !== null || preview || wbPicking;
  const adjustBlockedRef = useRef(true);
  adjustBlockedRef.current = adjustBlocked;
  useEffect(() => { if (adjustBlocked && adjustRef.current.on) setAdjust({ ...adjustRef.current, on: false, typed: null }); }, [adjustBlocked]);
  const adjustUsable = (id: string) => {
    const s = session.current, c = controlById.get(id);
    return !!s && !!c && controlUsable(c, s.values, s.raw);
  };
  // the control a letter edits: a converted negative's own Temp, Tint or Whites
  const adjustControl = (id: string | null) => {
    const s = session.current, c = id ? controlById.get(id) : undefined;
    return c && s ? routedControl(c, s.values) : c;
  };
  const adjustNudge = (dir: 1 | -1, mult: number) => {
    const id = adjustRef.current.id, s = session.current, c = adjustControl(id);
    if (!id || !s || !c || !adjustUsable(id)) return;
    dragging.current = true;
    window.clearTimeout(adjustNudgeTimer.current);
    adjustNudgeTimer.current = window.setTimeout(() => endDragRef.current(), 250);
    if (adjustRef.current.typed !== null) setAdjust({ ...adjustRef.current, typed: null });
    change(c, adjustStep(c, s.values[c.id] ?? c.neutral ?? 0, dir, mult));
  };
  const adjustKeyRef = useRef<(e: KeyboardEvent) => boolean>(() => false);
  adjustKeyRef.current = (e) => {
    const a = adjustRef.current;
    if (e.code === "Backquote" && !e.shiftKey) {
      // held, auto-repeat would flick the mode on and off
      if (e.repeat) return a.on || !adjustBlockedRef.current;
      if (!a.on && adjustBlockedRef.current) return false;
      setAdjust({ ...a, on: !a.on, typed: null });
      return true;
    }
    if (!a.on) return false;
    if (e.code === "Escape" || e.key === "Escape") {
      setAdjust(a.typed !== null ? { ...a, typed: null } : { ...a, on: false });
      return true;
    }
    const pick = !e.shiftKey ? adjustIdForCode(e.code) : null;
    if (pick) { setAdjust({ ...a, id: pick, typed: null }); return true; }
    const id = a.id, c = adjustControl(id);
    if (!id || !c) return false;
    const usable = adjustUsable(id);
    if (e.key === "ArrowUp" || e.key === "ArrowDown") { adjustNudge(e.key === "ArrowUp" ? 1 : -1, e.shiftKey ? FINE_FACTOR : 1); return true; }
    if (e.key === "PageUp" || e.key === "PageDown") { adjustNudge(e.key === "PageUp" ? 1 : -1, COARSE_FACTOR); return true; }
    if (!usable) return isTypedKey(e.key) || e.key === "Backspace";
    if (isTypedKey(e.key)) { setAdjust({ ...a, typed: typedAfter(a.typed, e.key) }); return true; }
    if (e.key === "Backspace") {
      if (a.typed !== null) setAdjust({ ...a, typed: typedAfter(a.typed, "Backspace") });
      else change(c, session.current?.neutral[c.id] ?? c.neutral ?? 0);
      return true;
    }
    if (e.key === "Enter" && a.typed !== null) {
      // the bar's value: the slider's own, and the Look pad's share
      const layer = shownLayer(c, session.current?.values ?? {});
      const v = parseTyped(shownControl(c, layer), a.typed);
      setAdjust({ ...a, typed: null });
      if (v !== null) change(c, ownValue(v, layer));
      return true;
    }
    return false;
  };
  const adjustWheelRef = useRef<(e: WheelEvent) => boolean>(() => false);
  adjustWheelRef.current = (e) => {
    const a = adjustRef.current;
    if (!a.on || !a.id || e.ctrlKey) return false;
    const delta = Math.max(-50, Math.min(50, e.deltaY || e.deltaX));
    // turning back starts a fresh notch rather than paying off the old one
    if (Math.sign(delta) !== Math.sign(adjustWheelAcc.current)) adjustWheelAcc.current = 0;
    adjustWheelAcc.current += delta;
    const n = Math.trunc(Math.abs(adjustWheelAcc.current) / 50);
    if (n > 0) {
      const dir = adjustWheelAcc.current < 0 ? 1 : -1;
      adjustWheelAcc.current -= (dir === 1 ? -1 : 1) * n * 50;
      for (let i = 0; i < n; i++) adjustNudge(dir, e.shiftKey ? FINE_FACTOR : 1);
    }
    return true;
  };
  // the picked slider shows in the panel, when the panel is open
  useEffect(() => {
    if (!adjust.on || !adjust.id) return;
    document.querySelector(`.panels [data-control-id="${adjustControl(adjust.id)?.id ?? adjust.id}"]`)?.scrollIntoView({ block: "nearest" });
  }, [adjust.on, adjust.id, values.neg_on]);   // eslint-disable-line react-hooks/exhaustive-deps

  const benchRunning = useRef(false);
  const benchCtx = (): BenchContext => ({ session, benchRunning, zoomRef, currentRef, dragging, draftShown,
    viewport, setPerfHud, setZoom, setStatus, change: panelChange, changeMany });
  const runGuiBenchmark = (): Promise<TunerRun> => runGuiBenchmarkDriver(benchCtx());
  const runGpuCheck = () => runGpuCheckDriver(benchCtx());

  // ⌥-click opens a panel alone, as Lightroom's solo mode (Preferences' focus
  // mode makes that the plain click)
  // in focus mode a plain click is the solo one, and ⌥ opens a panel
  // alongside the others; either way a click on an open panel closes it
  const loupeShownRef = useRef(loupeShown);
  loupeShownRef.current = loupeShown;
  const attachLoupeDisplay = useCallback((id: string, display: HTMLCanvasElement | null) => {
    if (!display) { loupeDisplays.current.delete(id); return; }
    loupeDisplays.current.set(id, display);
    const source = loupeCanvas.current;
    if (loupeShownRef.current && source) {
      resizeCanvas(display, source.width, source.height);
      display.getContext("2d")!.drawImage(source, 0, 0);
    }
  }, []);
  const detailLoupeCanvasRef = useCallback((el: HTMLCanvasElement | null) => attachLoupeDisplay("detail", el), [attachLoupeDisplay]);
  const presenceLoupeCanvasRef = useCallback((el: HTMLCanvasElement | null) => attachLoupeDisplay("presence", el), [attachLoupeDisplay]);
  const maskPresenceLoupeCanvasRef = useCallback((el: HTMLCanvasElement | null) => attachLoupeDisplay("mask-presence", el), [attachLoupeDisplay]);
  const loupeDisabled = !current || cropping || before || baMode !== "off";
  const makeLoupe = (id: string, canvasRef: (el: HTMLCanvasElement | null) => void) => loupeEnabled ? (
    <div className="detail-loupe" style={{ padding: "8px 12px" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
        <span>100%</span>
        <button className={`tool${loupePicking ? " on" : ""}`} disabled={loupeDisabled}
          aria-label={t("app.loupe.pick", { area: id })} aria-pressed={loupePicking} title={t("app.loupe.pickPoint")}
          onClick={() => setLoupePicking((v) => !v)}><Pipette size={16} /></button>
      </div>
      <div style={{ width: 160, height: 160, margin: "0 auto", display: "grid", placeItems: "center", background: "#121212", overflow: "hidden", position: "relative" }}>
        <canvas ref={canvasRef} style={{ display: loupeShown ? "block" : "none" }} />
        {!loupeShown && <span style={{ position: "absolute", padding: 8, textAlign: "center" }}>{current ? t("app.loupe.preparing") : t("app.loupe.openPhoto")}</span>}
      </div>
      {loupePicking && <div role="status">{t("app.loupe.pickHelp")}</div>}
    </div>
  ) : undefined;
  const detailLoupeEl = useMemo(() => makeLoupe("detail", detailLoupeCanvasRef),
    [loupeEnabled, loupePicking, loupeDisabled, loupeShown, !!current, detailLoupeCanvasRef]);
  const presenceLoupeEl = useMemo(() => makeLoupe("presence", presenceLoupeCanvasRef),
    [loupeEnabled, loupePicking, loupeDisabled, loupeShown, !!current, presenceLoupeCanvasRef]);
  const maskPresenceLoupeEl = useMemo(() => makeLoupe("mask-presence", maskPresenceLoupeCanvasRef),
    [loupeEnabled, loupePicking, loupeDisabled, loupeShown, !!current, maskPresenceLoupeCanvasRef]);

  const togglePanel = (id: string, alt = false) =>
    setOpenPanels((old) => {
      const solo = focusMode ? !alt && !old.has(id) : alt;
      if (solo) return new Set(old.has(id) && old.size === 1 ? [] : [id]);
      const next = new Set(old);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  // all of the right panel's panels (or preset groups) shut, or all open
  const [presetGroupsOpen, setPresetGroupsOpen] = useState(true);
  const [presetFold, setPresetFold] = useState<{ open: boolean; n: number }>({ open: true, n: 0 });
  // the module search's pick: its group opens as a click on its title would
  // (Focus mode closes the others), then the group acts on the pick
  const [pick, setPick] = useState<AdvancedPick | null>(null);
  const pickCount = useRef(0);
  const searchPick = (h: { op: string; group: string }) => {
    setOpenPanels((old) => focusMode ? new Set([h.group]) : new Set(old).add(h.group));
    setPick({ op: h.op, group: h.group, nonce: ++pickCount.current });
  };
  const searchPicked = (nonce: number) => setPick((p) => p?.nonce === nonce ? null : p);
  const jumpToAdvanced = (target: GlobalJumpTarget) => {
    chooseEditMode("advanced");
    setOpenPanels((old) => focusMode ? new Set([target.group]) : new Set(old).add(target.group));
    setPick({ op: target.op, group: target.group, priority: target.priority, addIfMissing: false, nonce: ++pickCount.current });
  };
  const [maskPick, setMaskPick] = useState<MaskAdvancedPick | null>(null);
  const jumpToMaskAdvanced = (target: MaskJumpTarget) => {
    chooseEditMode("advanced");
    setMaskPick({ ...target, nonce: ++pickCount.current });
  };
  const maskPicked = (nonce: number) => setMaskPick((p) => p?.nonce === nonce ? null : p);
  const [maskGroupsOpen, setMaskGroupsOpen] = useState(true);
  const [maskFold, setMaskFold] = useState({ open: true, n: 0 });
  const canFoldPanels = tetherPanel || (!cropping && ["adjust", "presets", "masks"].includes(rightMode));
  const anyOpen = tetherPanel ? tetheringOpen.size > 0 : rightMode === "presets" ? presetGroupsOpen
    : rightMode === "masks" ? maskGroupsOpen : rightMode === "adjust" && !cropping && openPanels.size > 0;
  const toggleAllPanels = () => {
    if (tetherPanel) setTetheringOpen(old => old.size ? new Set() : new Set(["session", "camera", "film"]));
    else if (rightMode === "masks") setMaskFold((f) => ({ open: !maskGroupsOpen, n: f.n + 1 }));
    else if (rightMode === "presets") setPresetFold((f) => ({ open: !presetGroupsOpen, n: f.n + 1 }));
    else setOpenPanels(openPanels.size ? new Set() : new Set([...panels.filter((p) => !p.hidden && (p.id !== "transform" || editMode === "advanced")).map((p) => p.id), ...(editMode === "advanced" ? [TECHNICAL_ID] : [])]));
  };

  // click zooms to 100% on the clicked point, or back to fit; a drag pans,
  // moving the layers, and the new part is rendered on release
  // capture phase, so a straighten line wins over the crop, mask and spot
  // editors above the image
  // Compare: whether a pointer event is over the candidate, B's centre as placed, and the anchor a zoom at a pointer
  // gives A (a point on B less the offset). Refs only: the wheel handler keeps its first render's copy
  const inCand = (e: { target: EventTarget | null }) => compareRef.current !== null && !!(e.target as Element | null)?.closest?.(".cand-pane");
  const candCenter = (): Pt => {
    const g = candGeom.current;
    return g ? { x: g.cx, y: g.cy } : followB(center.current, alignOffset.current);
  };
  const zoomAnchorAt = (e: { clientX: number; clientY: number }, onB: boolean): Anchor | null => {
    const g = candGeom.current, box = viewer.current?.querySelector(".cand-pane");
    if (!onB) {
      const { sx, sy } = paneXY(e.clientX, e.clientY);
      return { ...imageAt(sx, sy), sx, sy };
    }
    if (!g || !box) return null;
    const r = box.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    return mapAnchor({ ix: clamp01(g.cx + ((sx - g.width / 2) * dpr) / (g.w * g.scale)),
                       iy: clamp01(g.cy + ((sy - g.height / 2) * dpr) / (g.h * g.scale)), sx, sy }, alignOffset.current, "b");
  };
  const onStraightenDown = (e: React.PointerEvent<HTMLElement>) => {
    // in Compare, Shift + Space drags pan one pane
    if (compareRef.current !== null && spaceHeldRef.current) return;
    // the grid covers the photo: ⇧ there belongs to selecting a range
    // a right drag straightens as a ⇧ drag does (darktable's crop and rotate use the right button for it)
    const right = e.button === 2;
    if (!current || !viewZ.current || pickingRef.current || previewRef.current || gridRef.current || (e.button !== 0 && !right)) return;
    const armed = straighteningRef.current;
    if (guidingRef.current || (!armed && !((e.shiftKey || right) && !masksModeRef.current && !healModeRef.current))) return;
    e.stopPropagation();
    e.preventDefault();
    viewer.current!.setPointerCapture(e.pointerId);
    const v = viewer.current!.getBoundingClientRect();
    const x = e.clientX - v.left, y = e.clientY - v.top;
    lineRef.current = { x0: x, y0: y, x1: x, y1: y };
    setLine(lineRef.current);
  };
  const straightenTarget = (l: NonNullable<typeof line>, now: number) => {
    if (Math.hypot(l.x1 - l.x0, l.y1 - l.y0) < 10) return now;
    // Correct to the nearest axis. Screen y increases down, so a line
    // falling to the right calls for a negative (counterclockwise) turn.
    const a = Math.atan2(l.y1 - l.y0, l.x1 - l.x0) * 180 / Math.PI;
    const off = ((a + 225) % 90) - 45;
    const c = controlById.get("tf_rotate")!;
    return Math.round(Math.min(c.max, Math.max(c.min, now - off)) / c.step) * c.step;
  };
  const clearStraighten = () => {
    lineRef.current = null;
    setLine(null);
    setStraightening(false);
  };
  const finishStraighten = () => {
    const l = lineRef.current;
    clearStraighten();
    if (!l) return;
    const now = session.current?.values.tf_rotate ?? 0;
    const to = straightenTarget(l, now);
    if (to !== now) change(controlById.get("tf_rotate")!, to);
  };

  // the photo under the pointer, for the open Tone Curve, HSL or B&W Mix
  // card, a mask's HSL or the Zone System (probe.ts): read from the base
  // layer, whose pixels are taken once per redraw, and the zones' map. in
  // black and white the color comes from a small render with the treatment
  // off, made again a moment after an edit
  const [maskHslShown, setMaskHslShown] = useState(false);
  const bwMode = values.bw_mode === 1;
  const wantProbe = !!current && !cropping && !picking && !straightening
    && (zonesOpen || rightMode === "adjust" && (openPanels.has("tonecurve") || openPanels.has(bwMode ? "bw" : "hsl"))
        || masksMode && maskHslShown);
  const wantBwColor = wantProbe && bwMode && openPanels.has("bw");
  const probeAt = useRef<{ x: number; y: number } | null>(null);
  const probeRaf = useRef(0);
  const bwColor = useRef<{ frame: Frame | null; stale: boolean; busy: boolean; timer: number }>(
    { frame: null, stale: true, busy: false, timer: 0 });
  useEffect(() => { bwColor.current.stale = true; }, [values]);
  useEffect(() => { bwColor.current.frame = null; }, [current]);
  useEffect(() => { if (!wantProbe) { probeAt.current = null; setProbe(null); } }, [wantProbe]);
  const readProbe = (clientX: number, clientY: number) => {
    const img = baseImage();
    if (!img || !full.current || !viewZ.current) { setProbe(null); return; }
    const { sx, sy } = paneXY(clientX, clientY);
    const { ix, iy } = imageAt(sx, sy);
    const rgb = pixelAt(img.data, img.width, img.height, ix, iy);
    if (!rgb) { setProbe(null); return; }
    let orig: RGB | null = null;
    if (wantBwColor) {
      const c = bwColor.current;
      if (c.stale) refreshBwColor();
      if (c.frame) orig = pixelAt(c.frame.pixels, c.frame.width, c.frame.height, ix, iy);
    }
    setProbe({ rgb, orig, zone: zonesOpen && zoneData ? zoneAt(zoneData, ix, iy) : null });
  };
  const refreshBwColor = () => {
    const c = bwColor.current;
    if (c.busy) return;
    window.clearTimeout(c.timer);
    c.timer = window.setTimeout(async () => {
      const s = session.current;
      if (!s || c.busy) return;
      c.busy = true;
      c.stale = false;
      try {
        const f = await s.preview(512, { bw_mode: 0 });
        const fw = full.current;
        // the render must cover the same image as the view, crop and all
        const same = fw && Math.abs(f.width / f.height - fw.w / fw.h) < 0.02 * (fw.w / fw.h);
        if (session.current === s) c.frame = same ? f : null;
      } catch {
        c.stale = true;
      } finally {
        c.busy = false;
      }
      const a = probeAt.current;
      if (a) readProbe(a.x, a.y);
    }, c.frame ? 400 : 0);
  };
  const moveProbe = (e: React.PointerEvent<HTMLElement>) => {
    if (!wantProbe || drag.current?.moved || (e.target as Element).closest(".cand-pane")) {
      if (probeAt.current) { probeAt.current = null; setProbe(null); }
      return;
    }
    probeAt.current = { x: e.clientX, y: e.clientY };
    if (probeRaf.current) return;
    probeRaf.current = requestAnimationFrame(() => {
      probeRaf.current = 0;
      const a = probeAt.current;
      if (a) readProbe(a.x, a.y);
    });
  };
  const leaveProbe = () => { probeAt.current = null; setProbe(null); };
  // the zones are measured again after an edit, under a pointer at rest
  useEffect(() => {
    const a = probeAt.current;
    if (a && zonesOpen) readProbe(a.x, a.y);
  }, [zoneData]);   // eslint-disable-line react-hooks/exhaustive-deps

  const angleText = (v: number) => formatNumber(v, {
    minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: "exceptZero",
    style: "unit", unit: "degree", unitDisplay: "narrow",
  });
  // Rotate's own rule for being usable
  const rotateUsable = !!current && controlUsable(controlById.get("tf_rotate")!, values, session.current?.raw);
  const canRotatePreview = (s: Session) =>
    croppingRef.current && !!full.current && !!sharpMeta.current
    && zoomRef.current === "fit" && sharpMeta.current.view.scale === undefined
    && baModeRef.current === "off" && !rotatePreview.current?.settling
    && canFastRotate(s.values);
  const beginRotatePreview = (s: Session, start: number, gesture: number, fromSlider: boolean) => {
    const ctx = s.context;
    const constrain = (s.values.tf_constrain ?? 1) !== 0;
    const dim = constrain ? full.current! : displayed(ctx);
    rotatePreview.current = {
      session: s, start, value: start, baseR: s.values.tf_base_r ?? 0,
      mirrored: mirrored(ctx), constrain, w: dim.w, h: dim.h,
      gesture, settling: false, fromSlider,
    };
  };
  commitSliderRotateRef.current = () => {
    const rp = rotatePreview.current;
    if (!rp || !rp.fromSlider || rp.settling) return;
    const finalValue = rp.value;
    valueUpdates.current?.flush();
    dragging.current = false;
    panelDrag.current = false;
    catchUp.current();
    if (session.current === rp.session && finalValue !== rp.start) {
      rp.settling = true;
      change(controlById.get("tf_rotate")!, finalValue, rp.gesture);
    } else {
      rotatePreview.current = null;
      placeLayers();
    }
    window.clearTimeout(tfTimer.current);
    setTfSliding(false);
  };
  // a plain press on the dimmed outside of the frame, or the margin around
  // the photo. ⇧, the ruler and a right drag were taken by onStraightenDown
  const startRotate = (e: React.PointerEvent<HTMLElement>) => {
    const s = session.current;
    if (e.button !== 0 || e.shiftKey || spaceHeldRef.current || straighteningRef.current || guidingRef.current
        || pickingRef.current || wbPickingRef.current || !s || !rotateUsable) return;
    const el = e.target as Element;
    if (el !== viewer.current && !el.matches(".crop-overlay, .after-pane, canvas.layer")) return;
    const frame = cropOverlayBox.current?.querySelector(".crop-rect")?.getBoundingClientRect();
    if (!frame) return;
    e.preventDefault();
    // a field left focused would keep Escape from the drag
    (document.activeElement as HTMLElement | null)?.blur?.();
    viewer.current!.setPointerCapture(e.pointerId);
    rotateRef.current = {
      session: s, pointer: e.pointerId, press: { x: e.clientX, y: e.clientY },
      center: { x: frame.left + frame.width / 2, y: frame.top + frame.height / 2 },
      start: s.values.tf_rotate ?? 0, gesture: performance.now(), turning: null,
      fast: canRotatePreview(s),
    };
  };
  // whether the move belonged to a turning drag
  const moveRotate = (e: React.PointerEvent<HTMLElement>) => {
    const d = rotateRef.current;
    if (!d) return false;
    if (e.pointerId !== d.pointer) return true;
    // the release was lost, or the photo or tool changed under the drag
    if ((e.pointerType === "mouse" && e.buttons === 0) || session.current !== d.session || !croppingRef.current) {
      endRotate();
      return true;
    }
    const at = { x: e.clientX, y: e.clientY };
    const firstMove = !d.turning;
    if (firstMove) {
      if (Math.hypot(at.x - d.press.x, at.y - d.press.y) < 4) return true;
      d.turning = startTurning(d.center, d.press);
      dragging.current = true;
      if (d.fast) {
        panelDrag.current = true;
        beginRotatePreview(d.session, d.start, d.gesture, false);
        tfMoved();
      }
    }
    d.turning = turnTo(d.turning!, d.center, at, e.shiftKey);
    const c = controlById.get("tf_rotate")!;
    const value = rotateValue(d.start, d.turning.turned, c);
    const v = viewer.current!.getBoundingClientRect();
    const bx = at.x - v.left, by = at.y - v.top - 18;
    if (firstMove) {
      setRotateShown({ x: bx, y: by, value });
    } else if (rotateBadgeRef.current) {
      rotateBadgeRef.current.setAttribute("x", String(bx));
      rotateBadgeRef.current.setAttribute("y", String(by));
      rotateBadgeRef.current.textContent = angleText(value);
    }
    if (d.fast && rotatePreview.current) {
      rotatePreview.current.value = value;
      placeLayers();
      valueUpdates.current!.enqueue(old => old.tf_rotate === value ? old : ({ ...old, tf_rotate: value }));
    } else {
      change(c, value, d.gesture);
    }
    return true;
  };
  // `restore` (Escape) puts the angle back and takes the drag's Undo step away
  const endRotate = (restore = false) => {
    const d = rotateRef.current;
    if (!d) return;
    rotateRef.current = null;
    setRotateShown(null);
    if (!d.turning) return;
    if (d.fast && rotatePreview.current && !rotatePreview.current.fromSlider) {
      const finalValue = rotatePreview.current.value;
      if (restore || session.current !== d.session || finalValue === d.start) {
        rotatePreview.current = null;
        if (session.current === d.session) {
          valueUpdates.current!.immediate(old => old.tf_rotate === d.start ? old : ({ ...old, tf_rotate: d.start }));
        }
        dragging.current = false;
        panelDrag.current = false;
        catchUp.current();
        placeLayers();
      } else {
        rotatePreview.current.settling = true;
        dragging.current = false;
        panelDrag.current = false;
        catchUp.current();
        change(controlById.get("tf_rotate")!, finalValue, d.gesture);
      }
      window.clearTimeout(tfTimer.current);
      setTfSliding(false);
      return;
    }
    if (restore && session.current === d.session) {
      change(controlById.get("tf_rotate")!, d.start, d.gesture);
      const u = undo.current;
      if (u.key === editGroup(["tf_rotate"], d.gesture)) {
        u.past.pop();
        u.key = "";
        setHistoryRev((n) => n + 1);
      }
    }
    endDragRef.current();
    window.clearTimeout(tfTimer.current);
    setTfSliding(false);
  };
  endRotateRef.current = endRotate;
  useEffect(() => {
    endRotate();
    if (rotatePreview.current) { rotatePreview.current = null; placeLayers(); }
  }, [current?.imgid, cropping]);   // eslint-disable-line react-hooks/exhaustive-deps

  // in the capture phase, so a mask tool or handle under the pointer
  // (MaskOverlay stops propagation) cannot take the loupe's click
  const onLoupePickDown = (e: React.PointerEvent<HTMLElement>) => {
    if (!(loupePicking && loupeEnabled)) return false;
    e.stopPropagation();
    e.preventDefault();
    const { sx, sy } = paneXY(e.clientX, e.clientY);
    const { ix, iy } = imageAt(sx, sy);
    if (ix >= 0 && ix <= 1 && iy >= 0 && iy <= 1) {
      loupePositionRef.current = { x: ix, y: iy };
      setLoupePosition({ x: ix, y: iy });
      setLoupePicking(false);
      session.current?.requestLoupe();
    }
    return true;
  };
  // Space held (or middle mouse button) on a zoomed photo: pan, before any overlay or tool sees the press
  // a drag's part in Compare: the pane it is on, B's centre, and whether middle-drag or Shift + Space keeps it to that pane
  const compareDrag = (e: React.PointerEvent<HTMLElement>, onB: boolean) => {
    if (compareRef.current === null) return {};
    const b = candCenter();
    return { b: onB, bx: b.x, by: b.y, solo: e.button === 1 || (e.shiftKey && spaceHeldRef.current) };
  };
  const onSpacePanDown = (e: React.PointerEvent<HTMLElement>) => {
    const middle = e.button === 1;
    if ((!spaceHeldRef.current && !middle) || !current || centeredZoom(zoomRef.current) || !viewZ.current || (!middle && e.button !== 0)) return false;
    const onB = inCand(e);
    if (onB && !candGeom.current) return false;
    e.stopPropagation();
    e.preventDefault();
    if (pickingRef.current) clearWbPointer();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, cx: center.current.x, cy: center.current.y, moved: false, space: true,
                     ...compareDrag(e, onB) };
    setSpaceDragging(true);
    return true;
  };
  // A persistent WB picker ends on a press outside the photo. A press in the
  // viewer's gray margin only dismisses it, rather than also zooming or
  // straightening; a press on an outside panel keeps its normal action.
  useEffect(() => {
    if (!picking) return;
    const outside = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (target?.closest?.("[data-wb-picker]") || target?.closest?.(".cand-pane")) return;
      const v = viewer.current;
      if (!v || !v.contains(target)) { setPicking(false); return; }
      const dismiss = () => {
        e.preventDefault();
        e.stopPropagation();
        setPicking(false);
      };
      if (!full.current || !viewZ.current) { dismiss(); return; }
      const { sx, sy } = paneXY(e.clientX, e.clientY);
      const { ix, iy } = imageAt(sx, sy);
      if (ix < 0 || ix > 1 || iy < 0 || iy > 1) dismiss();
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [picking]);
  // Heal's eyedroppers are put away as White Balance's is: a right-click on
  // the photo, or a press anywhere off it. A press in the viewer beside the
  // photo only cancels; one on a panel or button also does its normal action.
  useEffect(() => {
    if (!spotPick) return;
    const cancel = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (target?.closest?.("[data-spot-picker]")) return;
      const v = viewer.current;
      if (!v || !v.contains(target)) { setSpotPick(null); return; }
      let on = false;
      if (full.current && viewZ.current) {
        const { sx, sy } = paneXY(e.clientX, e.clientY);
        const { ix, iy } = imageAt(sx, sy);
        on = ix >= 0 && ix <= 1 && iy >= 0 && iy <= 1;
      }
      // the middle button still pans
      if (on && e.button !== 2) return;
      e.preventDefault();
      e.stopPropagation();
      setSpotPick(null);
    };
    document.addEventListener("pointerdown", cancel, true);
    return () => document.removeEventListener("pointerdown", cancel, true);
  }, [spotPick]);
  const onPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (lineRef.current) return;
    if (!current || !viewZ.current) return;
    if (croppingRef.current) { startRotate(e); return; }
    // the candidate's name and swap button are not the photo
    if ((e.target as Element).closest(".split-label")) return;
    if ((wbPickingRef.current || pickingRef.current) && inCand(e)) return;
    if (wbPickingRef.current) {
      if (moduleAreaPick.current && e.button !== 0) {
        if (e.button === 2) {
          wbDrag.current = null;
          setWbBox(null);
          setWbPicking(false);
        }
        return;
      }
      const { sx, sy } = paneXY(e.clientX, e.clientY);
      const { ix, iy } = imageAt(sx, sy);
      if (ix >= 0 && ix <= 1 && iy >= 0 && iy <= 1) {
        if (modulePointPick.current) {
          const pick = moduleAreaPick.current;
          setWbPicking(false);
          pick?.([ix, iy, ix, iy], false, false);
          return;
        }
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        wbDrag.current = { ix, iy, x: e.clientX, y: e.clientY };
      }
      return;
    }
    if (pickingRef.current) {
      if (e.button === 2) { setPicking(false); return; }
      if (e.button !== 0) return;
      const { sx, sy } = paneXY(e.clientX, e.clientY);
      const { ix, iy } = imageAt(sx, sy);
      if (ix >= 0 && ix <= 1 && iy >= 0 && iy <= 1) void startWB({ ix, iy });
      return;
    }
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, cx: center.current.x, cy: center.current.y, moved: false,
                     ...compareDrag(e, inCand(e)) };
    if (baModeRef.current === "overlay" && e.button === 0) { setHolding(true); setHoldHint(false); }
  };
  const onPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    if (moveRotate(e)) return;
    moveProbe(e);
    moveWbPointer(e);
    if (wbDrag.current) {
      const v = viewer.current!.getBoundingClientRect(), d = wbDrag.current;
      setWbBox({ left: Math.min(d.x, e.clientX) - v.left, top: Math.min(d.y, e.clientY) - v.top,
                 width: Math.abs(e.clientX - d.x), height: Math.abs(e.clientY - d.y) });
      return;
    }
    if (lineRef.current) {
      const v = viewer.current!.getBoundingClientRect();
      lineRef.current = { ...lineRef.current, x1: e.clientX - v.left, y1: e.clientY - v.top };
      setLine(lineRef.current);
      return;
    }
    const d = drag.current, f = full.current;
    // no button is down, the drag's release lost (outside the window, or a middle button's): end it here, or a
    // later press would carry on this drag, Compare's pane and Shift included. Only `buttons` 0 counts: WebKitGTK
    // does not report every button in its own bit
    if (d && e.pointerType === "mouse" && e.buttons === 0) {
      drag.current = null; setSpaceDragging(false); setHolding(false);
      if (d.moved) { updatePlacement(); session.current?.requestRender(); }
      return;
    }
    if (!d || !f || centeredZoom(zoomRef.current)) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
    if (!d.moved) return;
    setHolding(false);
    const dpr = window.devicePixelRatio || 1;
    if (compareRef.current !== null) {
      // the dragged photo moves by that share of itself: the other follows (locked) or stays (solo)
      const g = candGeom.current;
      if (d.b && !g) return;
      const { w, h } = viewport();
      const fx = (dx * dpr) / (d.b ? g!.w * g!.scale : f.w * viewZ.current), fy = (dy * dpr) / (d.b ? g!.h * g!.scale : f.h * viewZ.current);
      const r = panCenters(
        { a: { x: d.cx, y: d.cy }, b: { x: d.bx ?? d.cx, y: d.by ?? d.cy } },
        d.b ? "b" : "a", { x: fx, y: fy }, !!d.solo, alignOffset.current,
        { a: { cw: f.w * viewZ.current, ch: f.h * viewZ.current, w, h },
          b: g ? { cw: g.w * g.scale, ch: g.h * g.scale, w: g.width * dpr, h: g.height * dpr } : undefined },
      );
      center.current = r.a;
      alignOffset.current = r.offset;
      placeLayers();
      return;
    }
    center.current = clampViewCenter({ x: d.cx - (dx * dpr) / (f.w * viewZ.current),
                                       y: d.cy - (dy * dpr) / (f.h * viewZ.current) });
    placeLayers();
  };
  const onPointerUp = (e: React.PointerEvent<HTMLElement>) => {
    if (rotateRef.current) {
      if (e.button === 0) endRotate();
      return;
    }
    if (wbDrag.current) {
      const d = wbDrag.current, { sx, sy } = paneXY(e.clientX, e.clientY), { ix, iy } = imageAt(sx, sy);
      const clamp = (v: number) => Math.min(1, Math.max(0, v));
      wbDrag.current = null;
      setWbBox(null);
      const pick = moduleAreaPick.current ?? pickWbArea;
      setWbPicking(false);
      // a click reads a few pixels round the point
      const clicked = Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4, r = clicked ? 0.004 : 0;
      void pick([clamp(Math.min(d.ix, ix) - r), clamp(Math.min(d.iy, iy) - r),
                       clamp(Math.max(d.ix, ix) + r), clamp(Math.max(d.iy, iy) + r)], e.ctrlKey || e.metaKey, e.shiftKey);
      return;
    }
    if (lineRef.current) { finishStraighten(); return; }
    const d = drag.current;
    drag.current = null;
    setHolding(false);
    setSpaceDragging(false);
    if (!d || !full.current) return;
    if (d.moved) {
      updatePlacement();
      session.current?.requestRender();
      return;
    }
    // a Space press that did not move is not a click
    if (d.space) return;
    // holding the photo shows the before in the overlay view, so a click
    // there does not zoom
    if (baModeRef.current === "overlay") return;
    if (zoomRef.current !== "fit") { animateTo("fit"); return; }
    const at = zoomAnchorAt(e, !!d.b);
    if (at) animateTo(1, at);
  };

  // the wheel (and a trackpad pinch, a wheel event with ctrl) zooms from fit
  // to 4:1 around the point under the cursor, eased; the sharp render comes
  // once the wheel has been still for a moment
  useEffect(() => {
    const el = viewer.current!;
    const MAX_SCALE = 4;
    const WHEEL_CAP = 50;
    const onWheel = (e: WheelEvent) => {
      if (!session.current || !full.current || !viewZ.current) return;
      e.preventDefault();
      if ((e.target as Element).closest(".om-viewer-overlay")) return;
      if (adjustWheelRef.current(e)) return;
      if (brushWheelRef.current(e)) return;
      if (liquifyWheelRef.current?.(e)) return;
      const a = anim.current;
      const from = a.raf ? a.target : viewZ.current;
      // about 4% per wheel notch; one event's delta is capped because macOS
      // wheel acceleration can report several notches at once
      const delta = Math.max(-WHEEL_CAP, Math.min(WHEEL_CAP, e.deltaY));
      let to = Math.min(MAX_SCALE, from * Math.exp(-delta * (e.ctrlKey ? 0.006 : 0.0008)));
      // a detent at 100%: crossing it stops there, the next notch moves on
      if ((from < 1 && to > 1) || (from > 1 && to < 1)) to = 1;
      // and at 50%, the navigator's 1:2
      if ((from < .5 && to > .5) || (from > .5 && to < .5)) to = .5;
      // the same at fit; below it the photo floats centered, down to half of fit
      const F = fitScale(), atFit = Math.abs(from - F) <= F * 0.001;
      if (to <= F * 0.5 * 1.001) { animateTo("half", null, 150, false); return; }
      if ((from > F * 1.001 && to <= F * 1.001) || (from < F / 1.001 && to >= F / 1.001)
          || (atFit && Math.abs(to - F) <= F * 0.001)) { animateTo("fit", null, 150, false); return; }
      if (to < F) { animateTo(to, null, 150, false); return; }
      const at = zoomAnchorAt(e, inCand(e));
      if (at) animateTo(to, at, 150, false);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const frameSize = () => {
    const p = placementRef.current;
    return p ? { w: p.fullWidth, h: p.fullHeight } : { w: 3, h: 2 };
  };

  const prepareCropView = () => {
    resetCanvases();
    cancelHistogram();
    pixelWorker.current?.cancelAll();
    // Crop bypass changes coordinates. Discard every old image surface before
    // asking for the replacement, including clipping.
    for (const layer of [canvas, baseCanvas, clipSharp, clipBase, loupeCanvas]) {
      const c = layer.current;
      if (c) c.getContext("2d")?.clearRect(0, 0, c.width, c.height);
    }
    for (const display of loupeDisplays.current.values())
      display.getContext("2d")?.clearRect(0, 0, display.width, display.height);
    sharpMeta.current = baseMeta.current = null;
    overviewHash.current = null;
    setCropReady(false);
    // The replacement must publish its placement even when bypassing crop
    // leaves the image dimensions unchanged, so the cleared guides return.
    placementRef.current = null;
    // Do not animate using the cropped frame's dimensions: the next fitted
    // frame must choose its scale from the uncropped dimensions immediately.
    const a = anim.current;
    if (a.raf !== null) cancelAnimationFrame(a.raf);
    a.raf = null;
    a.end = a.asked = null;
    zoomRef.current = "fit";
    setZoomState("fit");
    center.current = { x: 0.5, y: 0.5 };
  };

  const enterCrop = () => {
    if (croppingRef.current) return;
    const enterCropSession = (s: Session) => {
      ensureRightOpen();
      setBaMode("off");
      setCompare(null);
      // Preserve the displayed crop orientation before clearing its placement.
      const p = placementRef.current;
      prepareCropView();
      loadCrop(s.values);
      // the guide starts in the photo's orientation: the image shown until
      // crop is bypassed below is the crop as it stands, or the whole photo
      const portrait = p ? p.fullHeight > p.fullWidth : (() => {
        const ctx = s.context;
        if (!ctx) return false;
        const rotated = (ctx.orientation & 4) !== 0;
        const w = (rotated ? ctx.sensorHeight : ctx.sensorWidth) * ((s.values.crop_r ?? 1) - (s.values.crop_l ?? 0));
        const h = (rotated ? ctx.sensorWidth : ctx.sensorHeight) * ((s.values.crop_b ?? 1) - (s.values.crop_t ?? 0));
        return h > w;
      })();
      setCropPortrait(portrait);
      croppingRef.current = true;
      setCropping(true);
      s.bypass("crop", true);
    };
    if (gridRef.current) {
      if (inspectedRef.current && isVideo(inspectedRef.current)) return;
      const target = photoToOpenOnLeaveGrid(
        gridRef.current, shownRef.current, selectionRef.current, pickAnchor.current, (i) => isOpen(i),
      );
      if (target && !photoOnly(target)) return;
      if (!target && !session.current) return;
      const req = ++cropRequestRef.current;
      gridRef.current = false;
      setGrid(false);
      ensureRightOpen();
      if (!target) {
        const s = session.current;
        if (s) enterCropSession(s);
        return;
      }
      const opening = openEntry(target);
      const gen = openGen.current;
      void opening.then((ok) => {
        if (!ok || cropRequestRef.current !== req || openGen.current !== gen) return;
        if (gridRef.current || statsOpenRef.current || previewRef.current || croppingRef.current) return;
        const s = session.current;
        if (s) enterCropSession(s);
      });
      return;
    }
    const s = session.current;
    if (!s) return;
    ++cropRequestRef.current;
    enterCropSession(s);
  };

  // the crop tool's guide and aspect from the photo's crop settings
  const loadCrop = (v: Values) => {
    const rect = { l: v.crop_l ?? 0, t: v.crop_t ?? 0, r: v.crop_r ?? 1, b: v.crop_b ?? 1 };
    const rd = v.crop_rd ?? 0, rn = v.crop_rn ?? 0;
    // darktable's ratio_d:ratio_n back to a preset; 1:0 is the image's own.
    // a photo never cropped (whole, with no ratio) starts at Original, as in
    // Lightroom, rather than Free
    const whole = rect.l === 0 && rect.t === 0 && rect.r === 1 && rect.b === 1;
    // a ratio no preset has is a custom: one typed in before, or the photo's own
    const same = (a: Aspect) => Array.isArray(a.ratio) && rd > 0 && rn > 0
      && a.ratio[0] * Math.min(rd, rn) === a.ratio[1] * Math.max(rd, rn);
    const own = rd > 0 && rn > 0 && !ASPECTS.some(same) && !cropCustoms.some(same) ? customAspect(rd, rn) : null;
    const preset = rd === 0 && rn === 0 ? (whole ? "original" : "free") : rn === 0 ? "original"
      : (ASPECTS.find(same) ?? cropCustoms.find(same) ?? own)?.id ?? "free";
    setCropRect(rect);
    setCropOwn(own);
    setCropEntry(null);
    setCropAspect(preset);
  };

  const resetCrop = () => {
    const s = session.current;
    if (!s || uprightBusyRef.current) return;
    clearStraighten();
    setGuiding(false);
    setUprightNote(null);
    setAutoAngleNote(null);
    setCropRect(FULL);
    setCropAspect("original");
    setCropOwn(null);
    setCropEntry(null);
    const turned = s.turnedTo(s.context.camera);
    const orientationChanged = turned.some(([id]) => id === "orient");
    const { camera, sensorWidth, sensorHeight } = s.context;
    setCropPortrait((camera & 4) !== 0 ? sensorWidth > sensorHeight : sensorHeight > sensorWidth);
    const entries: [string, number][] = [
      ...turned, ["crop_l", 0], ["crop_t", 0], ["crop_r", 1], ["crop_b", 1],
      ["crop_rd", 0], ["crop_rn", 0],
      ...mapsFor("ashift").flatMap((m) => m.controls.map((id): [string, number] => [id, s.neutral[id] ?? 0])),
    ];
    setAmount(null);
    changeMany(entries, "Crop");
    if (orientationChanged) s.reloadShapes();
  };

  const leaveCrop = (apply: boolean) => {
    cropRequestRef.current++;
    const s = session.current;
    if (!s || !croppingRef.current) return;
    endRotate();
    let areaBox: [number, number, number, number] | null = null;
    prepareCropView();
    croppingRef.current = false;
    setCropping(false);
    clearStraighten();
    setGuiding(false);
    setAutoAngleNote(null);
    setUprightNote(null);
    if (apply) {
      const { rect, aspect, choices } = cropRef.current;
      const a = findAspect(aspect, choices);
      const v = s.values;
      // a photo left whole at Original keeps its "no ratio": entering the
      // tool reads that as Original anyway, and the change alone would be
      // a Crop step that changes nothing an undo can show
      const whole = rect.l === 0 && rect.t === 0 && rect.r === 1 && rect.b === 1;
      const unset = !(v.crop_rd ?? 0) && !(v.crop_rn ?? 0);
      const [rd, rn] = a.ratio === null || (a.ratio === "original" && whole && unset) ? [0, 0]
        : a.ratio === "original" ? [1, 0] : a.ratio;
      // one history step for the crop, not one per edge
      const entries = ([["crop_l", rect.l], ["crop_t", rect.t], ["crop_r", rect.r], ["crop_b", rect.b],
                        ["crop_rd", rd], ["crop_rn", rn]] as [string, number][]).filter(([id, x]) => v[id] !== x);
      if (entries.length) {
        setAmount(null);
        changeMany(entries, "Crop");
        // a crop on a converted negative whose photo area was never picked is
        // the picture: its frame is the area (crop_* and the pickers' boxes are
        // both in the uncropped frame the pickers show)
        // (the photo's own starting crop is no crop)
        if (s.values.neg_on === 1 && !negAreaRef.current && !s.uncropped(rect) && entries.some(([id]) => /^crop_[ltrb]$/.test(id)))
          areaBox = [rect.l, rect.t, rect.r, rect.b];
      }
    }
    s.bypass("crop", false);
    if (areaBox) void negAreaFromCrop(s, areaBox);
  };
  useLayoutEffect(() => {
    // Folder and search actions can show the Grid while the crop tool is open.
    // Finish Crop before the Grid can receive keyboard shortcuts.
    if (grid && croppingRef.current) leaveCrop(true);
  }, [grid]);
  // the cropped picture as the photo area: read uncropped, like a picked box,
  // and its auto values go into the crop's undo step
  const negAreaFromCrop = (s: Session, box: [number, number, number, number]) => pendingEdit(negAreaFromCropNow(s, box));
  const negAreaFromCropNow = async (s: Session, box: [number, number, number, number]) => {
    setNegBusy(true);
    s.bypass("crop", true);
    let balance = false;
    try {
      await s.settled();
      const stats = await negSample(box);
      if (session.current !== s || negAreaRef.current) return;
      const entries = toValues(autoArea(fromValues(s.values), stats)).filter(([id, v]) => s.values[id] !== v);
      s.finishEdit(() => quietly(() => changeMany(entries)));
      setNegArea(box);
      setNegNote(t("app.negative.areaFromCrop"));
      // Temp and Tint the user has not set are balanced once on the cropped
      // picture, whose frame the next lines wait for
      balance = !s.values.neg_temp && !s.values.neg_tint;
    } catch (e) {
      setNegNote(`${e}`);
    } finally {
      if (session.current === s && !croppingRef.current && negPickRef.current === null) s.bypass("crop", false);
      setNegBusy(false);
    }
    if (!balance) return;
    try {
      await s.settled();
      if (isLive(s) && s.values.neg_on === 1 && !croppingRef.current && !s.values.neg_temp && !s.values.neg_tint)
        await startWB(null, true);
    } catch (e) {
      setStatus(t("app.status.autoError", { error: e }));
    }
  };

  // Lightroom's Rotate Left and Right (⌘[ and ⌘]), Flip Horizontal and
  // Vertical: darktable's flip, with the crop carried along
  const turn = (how: Turn) => pendingEdit(turnNow(how));
  const turnNow = async (how: Turn) => {
    const s = session.current;
    if (!isLive(s)) return;
    endRotate();
    // a shape still on its way is sent in the frame it was drawn in
    // an error is reported where it happens (onError)
    try { await s.settled(); } catch { return; }
    if (session.current !== s) return;
    s.finishEdit(() => {
      changeMany(s.turned(how));
      s.reloadShapes();
    });
    if (croppingRef.current) {
      setCropRect((r) => turnRect(r, how));
      if (how === "cw" || how === "ccw") setCropPortrait((p) => !p);
    }
  };

  const cropTransformSlider = (id: string) => {
    const c = controlById.get(id)!;
    const s = session.current;
    const target = s && editMode === "simple" ? resolveGlobalJump({
      moduleOp: moduleOpFor(id, values, "global"),
      preferredGroup: "transform",
      instances: photoInstances,
      cardsShown: s.cardsShown,
      pinned: loadPinnedModules(),
      toneMappable: s.toneMappable,
    }) : null;
    return <Slider key={id} control={c} value={values[id] ?? 0} neutral={s?.neutral[id] ?? 0}
                   disabled={!current || !controlUsable(c, values, s?.raw)} values={values}
                   onChange={(v) => {
                     const cur = session.current;
                     if (id === "tf_rotate" && dragging.current && cur && !rotateRef.current
                         && (rotatePreview.current?.fromSlider && !rotatePreview.current.settling && rotatePreview.current.session === cur
                             || canRotatePreview(cur))) {
                       if (!rotatePreview.current || rotatePreview.current.settling || rotatePreview.current.session !== cur) {
                         beginRotatePreview(cur, cur.values.tf_rotate ?? 0, performance.now(), true);
                       }
                       panelDrag.current = true;
                       tfMoved();
                       rotatePreview.current!.value = v;
                       placeLayers();
                       valueUpdates.current!.enqueue(old => old.tf_rotate === v ? old : ({ ...old, tf_rotate: v }));
                       return;
                     }
                     change(c, v);
                   }} onJump={target ? () => {
                     leaveCrop(true);
                     setRightMode("adjust");
                     jumpToAdvanced(target);
                   } : undefined} />;
  };

  const chooseAspect = (id: string, portrait: boolean, choices = cropRef.current.choices) => {
    setCropAspect(id);
    setCropPortrait(portrait);
    const a = pixelAspect(findAspect(id, choices), portrait, frameSize());
    if (a !== null) setCropRect((r) => fitAspect(r, a, frameSize()));
  };
  // a custom aspect typed in: kept for later, laid as it was typed
  const setCustomAspect = () => {
    if (!cropEntry) return;
    const [w, h] = cropEntry.map(Number);
    const a = customAspect(w, h);
    if (!a) { setStatus(t("app.status.enterPositiveNumbers")); return; }
    setCropEntry(null);
    const preset = ASPECTS.find((x) => Array.isArray(x.ratio) && Array.isArray(a.ratio)
                                       && x.ratio[0] * a.ratio[1] === x.ratio[1] * a.ratio[0]);
    if (preset) { chooseAspect(preset.id, h > w); return; }
    const customs = rememberCustomAspect(a, cropCustoms);
    setCropCustoms(customs);
    if (cropOwn?.id === a.id) setCropOwn(null);
    chooseAspect(a.id, h > w, customs);
  };

  // the overlay sits over the whole uncropped image, following zoom and pan via placeLayers()
  useLayoutEffect(() => {
    const ready = cropping && !!sharpMeta.current && !!full.current;
    setCropReady(ready);
    if (ready) placeLayers();
  }, [cropping, placement]);
  useLayoutEffect(() => {
    if (cropReady) placeLayers();
  }, [cropReady, guiding, tfSliding, straightening]);

  // a floating panel comes in at its edge of the window (on the right, the
  // rail), and goes a moment after the pointer leaves it; never while a
  // drag is under way, a field in it is being typed in, or a dialog is up.
  // the filmstrip's edge is the window's, below the toolbar: the toolbar
  // only keeps it open, so reaching for its buttons does not bring it up.
  // the pointer has to rest at the edge a moment first: one passing over it
  // on the way somewhere else leaves the panel where it is
  useEffect(() => {
    if (!autoHide) return;
    const timers: Record<keyof Pins, number> = { left: 0, right: 0, strip: 0 };
    const opening: Record<keyof Pins, number> = { left: 0, right: 0, strip: 0 };
    const cancelOpening = (k: keyof Pins) => { clearTimeout(opening[k]); opening[k] = 0; };
    const show = (k: keyof Pins, on: boolean) => {
      if (revealedRef.current[k] === on) return;
      revealedRef.current = { ...revealedRef.current, [k]: on };
      setRevealed(revealedRef.current);
    };
    const typing = (el: Element | null) => el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
      || (el instanceof HTMLInputElement && !["range", "checkbox", "button"].includes(el.type));
    const onMove = (e: PointerEvent) => {
      for (const k of ["left", "right", "strip"] as const) {
        if (!floatingRef.current[k]) { clearTimeout(timers[k]); timers[k] = 0; cancelOpening(k); show(k, false); continue; }
        const aside = (k === "left" ? leftAside : k === "right" ? rightAside : stripSlot).current;
        const r = aside?.getBoundingClientRect();
        const tr = k === "strip" ? toolbar.current?.getBoundingClientRect() : undefined;
        const inside = !!r && revealedRef.current[k] && (e.clientX >= r.left - 8 && e.clientX <= r.right + 8
          && e.clientY >= r.top - 8 && e.clientY <= r.bottom
          || !!tr && e.clientY >= tr.top && e.clientY <= tr.bottom && e.clientX >= tr.left && e.clientX <= tr.right);
        const rr = rail.current?.getBoundingClientRect();
        const edge = k === "left" ? e.clientX <= 10
          : k === "right" ? e.clientX >= (rr ? rr.left - 4 : window.innerWidth - 10)
          : e.clientY >= window.innerHeight - 10;
        const busy = revealedRef.current[k] && (e.buttons !== 0 || !!document.querySelector(".modal-backdrop")
          || (!!aside && aside.contains(document.activeElement) && typing(document.activeElement)));
        if (inside || busy || edge && revealedRef.current[k]) {
          clearTimeout(timers[k]);
          timers[k] = 0;
          cancelOpening(k);
          show(k, true);
        } else if (edge) {
          if (!opening[k]) opening[k] = window.setTimeout(() => { opening[k] = 0; show(k, true); }, 250);
        } else {
          cancelOpening(k);
          if (revealedRef.current[k] && !timers[k])
            timers[k] = window.setTimeout(() => { timers[k] = 0; show(k, false); }, 600);
        }
      }
    };
    // leaving the window over an edge is passing it too
    const onOut = (e: PointerEvent) => {
      if (!e.relatedTarget) for (const k of ["left", "right", "strip"] as const) cancelOpening(k);
    };
    window.addEventListener("pointermove", onMove);
    document.addEventListener("pointerout", onOut);
    return () => {
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerout", onOut);
      for (const k of ["left", "right", "strip"] as const) { clearTimeout(timers[k]); cancelOpening(k); }
    };
  }, [autoHide]);

  // Lightroom's keys: Z toggles fit and the navigator's level, the arrows
  // step through the folder, 0-5 rate, 6-9 toggle the red, yellow, green and
  // blue labels, X rejects. typing in a field, a focused slider's arrows, or a switch's Space, are left alone
  useEffect(() => {
    // the open photo among those showing, for the keys and menu items that rate it
    const openPhoto = () => shownRef.current.find((i) => isOpen(i)) ?? null;
    // the photo a rating key acts from. in the grid a selection the open photo
    // is not part of takes the key (its last clicked photo, else its first):
    // a click there opens its photo only once the open finishes, and a range
    // picked meanwhile, or with a rejected open photo filtered out, was left out
    const keyPhoto = () => {
      if (!gridRef.current) {
        const current = inspectedRef.current;
        return current && isOpen(current) ? current : imagesRef.current.find((i) => isOpen(i)) ?? null;
      }
      const open = openPhoto(), sel = selectionRef.current;
      if (!sel.size || (open && sel.has(open.imgid))) return open;
      const list = shownRef.current;
      return list.find((i) => i.imgid === pickAnchor.current && sel.has(i.imgid)) ?? list.find((i) => sel.has(i.imgid)) ?? open;
    };
    const rate = (n: number) => () => { const cur = keyPhoto(); if (cur) rateSelection(cur, { rating: n, rejected: false }); };
    const label = (n: number) => () => { const cur = keyPhoto(); if (cur) rateSelection(cur, { labels: 1 << n }); };
    // in the grid the open photo is hidden: the selection turns, as for a rating
    const rotate = (how: Turn) => {
      if (!gridRef.current) { void turn(how); return; }
      const from = keyPhoto();
      if (from) turnGridRef.current(from, how);
    };
    const actions: Record<ActionId, () => void> = {
      "stats": () => openStatsRef.current(),
      // People in the grid's place; pressed again it goes back to the grid
      "people": () => {
        if (croppingRef.current) return;
        if (gridRef.current && peopleState().on && !statsOpenRef.current) { setPeopleOn(false); return; }
        setPeopleOn(true);
        setGrid(true);
      },
      // the face boxes over the open photo
      "faces": () => { if (facesAvailableRef.current && !gridRef.current) setShowFaces((v) => !v); },
      // a request is used once: Books unmounts when closed and would ask again on reopening
      "books": () => { booksOpenRef.current = !booksOpenRef.current; setBooksOpen(booksOpenRef.current); setBookRequest(null); setBookShow(null); },
      "new-book": () => {
        const sel = selectionRef.current;
        const list = imagesRef.current.filter((i) => sel.has(i.imgid) && !isVideo(i) && !i.indexOnly && !i.remote);
        if (!list.length) { setStatus(t("books.new.none")); return; }
        booksOpenRef.current = true;
        setBooksOpen(true);
        setBookShow(null);
        setBookRequest({ photos: bookPhotos(list), title: folderRef.current ? baseName(folderRef.current) : "", seq: Date.now() });
      },
      "perf-overlay": () => {
        setPerfHud(!perf.enabled);
        perf.enable(!perf.enabled);
      },
      "export": () => { if (!gridRef.current || !inspectedRef.current || photoOnly(inspectedRef.current)) setExporting(true); },
      "print": () => { if (!gridRef.current || !inspectedRef.current || photoOnly(inspectedRef.current)) showRightRef.current("print"); },
      "copy-settings": () => {
        if (gridRef.current && inspectedRef.current && isVideo(inspectedRef.current)) return;
        if (session.current || (gridRef.current && inspectedRef.current && localPhoto(inspectedRef.current))) setCopying(true);
      },
      "paste-settings": () => { pasteSettingsRef.current(); },
      "paste-previous": () => { pastePreviousRef.current(); },
      "start-over": () => { startOverRef.current(); },
      "shortcuts": () => { setShortcutsOpen(true); },
      "move-to-folder": () => { void moveToFolderRef.current(false); },
      "copy-to-folder": () => { void moveToFolderRef.current(true); },
      "virtual-copy": () => {
        const sel = selectionRef.current;
        const list = ordinarySelectedPhotos({
          selection: sel, fallback: imagesRef.current.filter((i) => isOpen(i)),
        });
        void createCopiesRef.current(list);
      },
      "hdr-merge": () => {
        const sel = selectionRef.current;
        // Original/RAW selection is intentional partner expansion after scope.
        const list = hdrBrackets(ordinarySelectedPhotos({ selection: sel }).map(originalOf));
        if (list.length > 1) setHdrMerging(list);
        else setStatus(t("app.status.hdrNeedsRaws"));
      },
      "pano-merge": () => {
        const sel = selectionRef.current;
        const list = panoFrames(ordinarySelectedPhotos({ selection: sel }));
        if (list.length > 1) setPanoMerging(list);
        else setStatus(t("app.status.panoramaNeedsRaws"));
      },
      "preferences": () => { setPrefsOpen(true); },
      "import": openImport,
      "undo": () => { if (gridRef.current && keywordUndoNext(cullState())) void undoKeywords(); else if (gridRef.current && gridPresetUndo.current.past.length) void stepGridPreset(true); else if (masksModeRef.current && pathActionsRef.current?.undoPoint()) return; else if (!undoRemovalStepRef.current()) void stepHistory(true); },
      "redo": () => { if (gridRef.current && gridPresetUndo.current.future.length) void stepGridPreset(false); else void stepHistory(false); },
      // in the grid, the thumbnails' size rather than the photo hidden under it
      "zoom-in": () => { if (gridRef.current) stepGridSize(1); else if (session.current) stepZoom(1); },
      "zoom-out": () => { if (gridRef.current) stepGridSize(-1); else if (session.current) stepZoom(-1); },
      "rotate-left": () => { rotate("ccw"); },
      "rotate-right": () => { rotate("cw"); },
      "select-all": () => { setSelection(new Set(shownRef.current.map((i) => i.imgid))); },
      "fullscreen-preview": () => {
        if (previewRef.current) setPreview(false);
        else if (session.current) setPreview(true);
      },
      "culling-preview": () => { if (gridRef.current) window.dispatchEvent(new CustomEvent("grid-culling-open", { detail: {} })); },
      "auto-cull": () => { window.dispatchEvent(new CustomEvent("auto-cull-open", { detail: { preset: "both" } })); },
      "info-overlay": () => { if (session.current) setInfoMode((m) => (m + 1) % 3); },
      "canvas": () => {
        if (!session.current) return;
        setCanvasColor((c) => {
          const next = CANVASES[(CANVASES.indexOf(c) + 1) % CANVASES.length];
          storeCanvas(next);
          return next;
        });
      },
      "hide-panels": () => { hidePanels(["left", rightPanelRef.current]); },
      "grid": () => {
        if (statsOpenRef.current) setStatsOpen(false);
        else if (gridRef.current && peopleState().on) setPeopleOn(false);
        else if (croppingRef.current) {
          leaveCrop(false);
          setGrid(true);
        } else if (gridRef.current) leaveGridRef.current();
        else setGrid(true);
      },
      "before-after": () => { if (!croppingRef.current) cycleBaModeRef.current(); },
      "compare": () => { if (!croppingRef.current) toggleCompareRef.current(); },
      "wb-picker": () => {
        if (session.current && !gridRef.current) setPicking(!pickingRef.current);
      },
      "next-scope": () => {
        if (!session.current) return;
        const n = SCOPE_MODES.length;
        setScope((s) => ({ mode: SCOPE_MODES[(SCOPE_MODES.findIndex(([m]) => m === s.mode) + 1) % n][0] }));
      },
      "soft-proof": () => { if (session.current) toggleProofRef.current(); },
      "raw-overexposed": () => { toggleRawOverexposedRef.current(); },
      "clipping": () => {
        setClipOn((o) => (o.low && o.high ? { low: false, high: false } : { low: true, high: true }));
      },
      "crop": () => { enterCrop(); },
      "heal": () => { if (session.current) showHealRef.current(); },
      "zoom-toggle": () => { setZoom(zoomRef.current === "fit" ? navZoom.current : "fit"); },
      "rate-0": rate(0), "rate-1": rate(1), "rate-2": rate(2), "rate-3": rate(3), "rate-4": rate(4), "rate-5": rate(5),
      "label-red": label(0), "label-yellow": label(1), "label-green": label(2), "label-blue": label(3),
      "reject": () => { const cur = keyPhoto(); if (cur) rateSelection(cur, { rejected: !cur.rejected }); },
      // menu-only items
      "add-folder": () => { void addFolderRef.current(); },
      "user-guide": () => { void openUrl("https://immage.photo/guide/"); },
      "support-bundle": () => { void openSupportBundleRef.current(); },
      "about": () => { setPrefsOpen("about"); },
      "quit": () => { void commands.quitApp(); },
      "cut": () => { document.execCommand("cut"); },
      "copy": () => { document.execCommand("copy"); },
      "paste": () => {
        if (document.execCommand("paste")) return;
        const el = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
        if (!el?.setRangeText) return;
        void navigator.clipboard.readText().then((text) => {
          el.setRangeText(text, el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length, "end");
          el.dispatchEvent(new Event("input", { bubbles: true }));
        }).catch(() => {});
      },
    };
    menuActionsRef.current = actions;
    // a key that runs an action is noted, so the native menu's echo of it is ignored
    const run = (id: ActionId) => {
      lastKeyActionRef.current = { id, t: performance.now() };
      actions[id]();
    };
    let backslashHeld = false;
    const releaseBefore = () => {
      if (!backslashHeld) return;
      backslashHeld = false;
      setBefore(false);
    };
    const onKeyUp = (e: KeyboardEvent) => { if (e.code === "Backslash") releaseBefore(); };
    const onKey = (e: KeyboardEvent) => {
      // from every view, and during a batch, which quitting waits for
      if (chordAction(e)?.id === "quit") { e.preventDefault(); run("quit"); return; }
      if (pastingRef.current) { e.preventDefault(); return; }
      const t = e.target;
      // a dialog owns the keyboard while it is open
      if (document.querySelector(".modal-backdrop, .reset-photos-dialog[open], .editing-presets-dialog[open]")) return;
      // Escape during a turn puts the angle back and leaves the crop tool open
      if (e.key === "Escape" && rotateRef.current) { e.preventDefault(); endRotateRef.current(true); return; }
      if (t instanceof HTMLElement && t.closest("[data-mark-controls]") && e.code === "Tab") return;
      if (e.code === "F6" && !e.altKey && !e.ctrlKey && !e.metaKey && !importOpenRef.current) {
        const active = gridActivePhoto(shownRef.current, selectionRef.current, pickAnchor.current);
        const tile = active
          ? `.filmstrip.grid .thumb[data-imgid="${active.imgid}"]`
          : ".filmstrip.grid .thumb";
        const target = (!e.shiftKey && gridRef.current ? document.querySelector(`${tile} .thumb-marks button`) : null)
          ?? document.querySelector(".mark-selection button:not(:disabled)");
        if (target instanceof HTMLButtonElement) { e.preventDefault(); target.focus(); }
        return;
      }
      if (fieldKeeps(t, e.key)) return;
      // the import screen has its own keys; Preferences still opens over it
      if (importOpenRef.current && !(cmd(e) && (e.key === "," || e.code === "Slash"))) return;
      // Books has its own keys (the editor's turn pages and undo), and the photos are hidden under it
      if (booksOpenRef.current && !(cmd(e) && (e.key === "," || e.code === "Slash"))) return;
      // Statistics has its own too: the grid's would rate and reject photos that are not in view
      if (statsOpenRef.current && !(cmd(e) && (e.key === "," || e.code === "Slash"))) {
        if (e.code === "KeyG" && !cmd(e) && !e.altKey && !e.shiftKey && !e.repeat) run("grid");
        else if (e.key === "Tab" && t === document.body) { e.preventDefault(); run("hide-panels"); }
        return;
      }
      // People has its own keys as well (PeopleView.tsx): these would act on the grid behind it
      if (gridRef.current && peopleState().on && !(cmd(e) && (e.key === "," || e.code === "Slash"))) {
        if (e.code === "KeyP" && e.shiftKey && !cmd(e) && !e.altKey && !e.repeat) { e.preventDefault(); run("people"); }
        else if (e.code === "KeyG" && !cmd(e) && !e.altKey && !e.shiftKey && !e.repeat) run("grid");
        else if (e.key === "Escape" && !e.defaultPrevented) setPeopleOn(false);
        else if (e.key === "Tab" && t === document.body) { e.preventDefault(); run("hide-panels"); }
        return;
      }
      // Alt+1 to Alt+9 open the saved Find filters, by code as Option types characters on macOS
      // (a text field or a dialog having the keyboard is handled above)
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.repeat) {
        const saved = savedForDigit(e.code);
        if (saved) { e.preventDefault(); applySavedRef.current(saved); return; }
      }
      const chord = chordAction(e);
      if (chord) {
        if (!chord.keep) e.preventDefault();
        run(chord.id);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (adjustKeyRef.current(e)) { e.preventDefault(); return; }
      const rating = /^(?:Digit|Numpad)([0-5])$/.exec(e.code);
      if (rating && !e.shiftKey && (!e.code.startsWith("Numpad") || e.key === rating[1])) {
        if (keyPhoto()) {
          e.preventDefault();
          if (!e.repeat) run(`rate-${rating[1]}` as ActionId);
        }
        return;
      }
      if (e.code === "KeyP") {
        if (e.shiftKey && !e.repeat && !croppingRef.current) { e.preventDefault(); run("people"); return; }
        const photo = !e.shiftKey && !e.repeat && !croppingRef.current ? keyPhoto() : null;
        if (photo && canMark(photo)) {
          e.preventDefault();
          togglePickRef.current(photo);
        }
        return;
      }
      // Shift+F shows or hides the face boxes over the open photo
      // (by the key's place, as Shift+P: the same key on every keyboard layout)
      if (e.shiftKey && e.code === "KeyF" && !cmd(e) && !e.altKey && !previewRef.current && !gridRef.current && facesAvailableRef.current) {
        e.preventDefault();
        run("faces");
        return;
      }
      // the preview is for looking: F or Escape leaves it, and only the keys
      // that look, rate or move to another photo work in it
      // the key is marked used: macOS beeps at one left unhandled while the
      // window changes style
      if (previewRef.current) {
        if (e.key === "f" || e.key === "F" || e.key === "Escape") { e.preventDefault(); e.key === "Escape" ? setPreview(false) : run("fullscreen-preview"); return; }
        if (!/^([zZyYxXiIlL\\0-9]|ArrowLeft|ArrowRight)$/.test(e.key)) return;
      } else if ((e.key === "f" || e.key === "F") && !gridRef.current && session.current) { e.preventDefault(); run("fullscreen-preview"); return; }
      // I cycles the info over the photo: file, exposure, none, as Lightroom's
      if ((e.key === "i" || e.key === "I") && session.current) { run("info-overlay"); return; }
      // L steps the canvas: dark, neutral gray, white. Lightroom sets it only
      // from the surround's context menu; its L (Lights Out) is the nearest key
      if ((e.key === "l" || e.key === "L") && session.current) {
        run("canvas");
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        if (e.shiftKey) hidePanels(["left", rightPanelRef.current, "strip"]); else run("hide-panels");
        return;
      }
      if (e.code === "KeyG") { run("grid"); return; }
      if (e.key === "Escape" && gridRef.current) { leaveGridRef.current(); return; }
      if (e.key === "Enter" && gridRef.current && !(t instanceof HTMLElement && t.closest("button, a, select, input, textarea, [role='button']"))) {
        e.preventDefault();
        leaveGridRef.current();
        return;
      }
      // hold to show the before; the keyup or a blur restores the after, so it cannot stick
      if (e.code === "Backslash" && !croppingRef.current) {
        e.preventDefault();
        if (e.repeat) return;
        setBaModeRef.current("off");
        backslashHeld = true;
        setBefore(true);
        return;
      }
      if ((e.key === "y" || e.key === "Y") && !croppingRef.current) { run("before-after"); return; }
      if ((e.key === "c" || e.key === "C") && !croppingRef.current) { run("compare"); return; }
      // a snapshot's menu takes its own Escape
      if (e.key === "Escape" && snapRef.current && !(t instanceof HTMLElement && t.closest("[role=menu]"))) {
        setBaModeRef.current("off");
        return;
      }
      if (e.key === "Escape" && compareRef.current !== null) { setCompareRef.current(null); return; }
      if ((straighteningRef.current || lineRef.current) && e.key === "Escape") { clearStraighten(); return; }
      if (guidingRef.current && e.key === "Escape") { setGuiding(false); return; }
      // the crop tool: R toggles it, Enter applies, Escape cancels, X swaps
      // the orientation of the aspect
      if (croppingRef.current) {
        if (e.key === "Enter" || e.key === "r" || e.key === "R") leaveCrop(true);
        else if (e.key === "Escape") leaveCrop(false);
        else if (e.key === "x" || e.key === "X") chooseAspect(cropRef.current.aspect, !cropRef.current.portrait);
        else if (e.code === "KeyO") {
          // also keeps a focused menu from picking a row by the letter
          e.preventDefault();
          if (!e.repeat) cropGuideKeyRef.current(e.shiftKey);
        }
        return;
      }
      if (wbPickingRef.current && e.key === "Escape") { wbDrag.current = null; setWbBox(null); setWbPicking(false); return; }
      if (pickingRef.current && e.key === "Escape") { setPicking(false); return; }
      if (hslPickRef.current && e.key === "Escape") { setHslPick(null); return; }
      // W picks white balance from the image, as in Lightroom. Match the
      // physical key so non-Latin layouts keep the shortcut.
      if (e.code === "KeyW" && session.current) {
        run("wb-picker");
        return;
      }
      if (healModeRef.current && healKeyRef.current(e)) return;
      // O shows or hides the pinned zones' overlay, as it does a mask's
      if (zoneBoxingRef.current && e.key === "Escape") { setZoneBoxing(false); return; }
      if (negPickRef.current && e.key === "Escape") { setNegPick(null); return; }
      if (e.code === "Escape" && liqOverlayRef.current) {
        const ui = getLiquifyUi();
        if (ui.drawingPathIndex !== null) { finishLiquifyPath(); return; }
        if (ui.tool !== "edit") { setLiquifyTool("edit"); return; }
      }
      if (zonesModeRef.current && (e.key === "o" || e.key === "O")) {
        setZoneOverlayState((o) => { const next = { ...o, show: !o.show }; saveZoneOverlay(next); return next; });
        return;
      }
      if (masksModeRef.current) {
        if (e.key === "Escape") {
          if (pathActionsRef.current?.cancel()) { e.preventDefault(); return; }
          setMaskTool(null);
          return;
        }
        if (e.key === "Enter" && pathActionsRef.current?.finish()) { e.preventDefault(); return; }
        if (e.key === "Backspace" && pathActionsRef.current?.undoPoint()) { e.preventDefault(); return; }
        if ((e.key === "Delete" || e.key === "Backspace") && pathActionsRef.current?.deleteSelectedPoint()) { e.preventDefault(); return; }
        if (e.code === "KeyO") {
          if (e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
            if (hslRangeKeyRef.current(!e.repeat)) return;
            if (!e.repeat && session.current?.raw && !gridRef.current && !croppingRef.current) run("raw-overexposed");
            return;
          }
          if (!e.repeat) maskToggleRef.current();
          return;
        }
        if (e.key === "[" || e.key === "]") {
          setBrush((b) => ({ ...b, size: Math.min(0.4, Math.max(0.005, b.size * (e.key === "]" ? 1.15 : 1 / 1.15))) }));
          return;
        }
      }
      if (e.code === "KeyO" && e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
        if (hslRangeKeyRef.current(!e.repeat)) return;
        if (!e.repeat && session.current?.raw && !gridRef.current && !croppingRef.current) run("raw-overexposed");
        return;
      }
      if (e.shiftKey && (e.key === "j" || e.key === "J")) { pickToolRef.current("color"); return; }
      // H steps the scope as its corner menu lists them, ⇧H back
      if ((e.key === "h" || e.key === "H") && !cmd(e) && !e.altKey && session.current) {
        if (e.shiftKey) {
          const n = SCOPE_MODES.length;
          setScope((s) => ({ mode: SCOPE_MODES[(SCOPE_MODES.findIndex(([m]) => m === s.mode) + n - 1) % n][0] }));
        } else run("next-scope");
        return;
      }
      // S turns the soft proof on or off, as in Lightroom
      if ((e.key === "s" || e.key === "S") && !cmd(e) && !e.altKey && !e.shiftKey && session.current) {
        run("soft-proof");
        return;
      }
      // J shows both clipping overlays, or hides them, as in Lightroom
      if (e.key === "j" && !cmd(e) && !e.altKey) {
        run("clipping");
        return;
      }
      if (e.shiftKey && (e.key === "q" || e.key === "Q")) { pickToolRef.current("luminance"); return; }
      if (e.code === "KeyK" || e.key === "k" || e.key === "K") { pickToolRef.current(e.shiftKey ? "path" : "brush"); return; }
      if (e.key === "m" || e.key === "M") { pickToolRef.current(e.shiftKey ? "ellipse" : "gradient"); return; }
      if (e.key === "r" || e.key === "R") { run("crop"); return; }
      if ((e.key === "q" || e.key === "Q") && session.current) { run("heal"); return; }
      const list = gridRef.current ? shownRef.current : shownRef.current.filter(photoOnly);
      const at = list.findIndex((i) => isOpen(i));
      const cur = at >= 0 ? list[at] : null;
      if (e.key === "z" || e.key === "Z") run("zoom-toggle");
      else if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && compareRef.current !== null) {
        // comparing, the arrows step the candidate, past the open photo
        e.preventDefault();
        const step = e.key === "ArrowRight" ? 1 : -1;
        let k = list.findIndex((i) => i.imgid === compareRef.current) + step;
        if (k === at) k += step;
        if (k >= 0 && k < list.length && localPhoto(list[k])) setCompareRef.current(list[k].imgid);
      }
      else if (gridRef.current && libraryNavigation.current && !cmd(e) && !e.altKey &&
          ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(e.code)) {
        e.preventDefault();
        const focused = keyboardFocus.current;
        const active = focused !== null && selectionRef.current.has(focused)
          ? focused : gridActivePhoto(list, selectionRef.current, pickAnchor.current)?.imgid ?? cur?.imgid ?? null;
        const next = libraryNavigation.current.move(active, e.code);
        if (next === null) return;
        keyboardFocus.current = next;
        if (e.shiftKey) {
          const from = pickAnchor.current ?? active ?? next;
          const a = list.findIndex((i) => i.imgid === from);
          const b = list.findIndex((i) => i.imgid === next);
          if (b >= 0 && a >= 0) {
            pickAnchor.current = from;
            setSelection(new Set(list.slice(Math.min(a, b), Math.max(a, b) + 1).map((i) => i.imgid)));
          } else {
            pickAnchor.current = next;
            setSelection(new Set([next]));
          }
        } else {
          pickAnchor.current = next;
          setSelection(new Set([next]));
        }
      }
      else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        stepDir.current = e.key === "ArrowRight" ? 1 : -1;
        if (gridRef.current) {
          const next = stepGridSelection(list, selectionRef.current, pickAnchor.current, currentRef.current?.imgid ?? null, stepDir.current);
          if (next) {
            e.preventDefault();
            pickAnchor.current = next.imgid;
            setSelection(new Set([next.imgid]));
          }
        } else {
          const current = keyPhoto();
          const cells = editorCellsRef.current;
          let index = cells.findIndex((i) => "imgid" in i ? isOpen(i)
            : current ? knownKey(i) === knownKey(current) : !i.copy && i.path === currentRef.current?.path);
          if (index < 0 && current) {
            const head = [...partnersRef.current].find(([, members]) => members.some((i) => i.imgid === current.imgid))?.[0];
            index = cells.findIndex((i) => "imgid" in i && i.imgid === head);
          }
          // A filter can remove the open photo while it is being edited.
          // Find its neighbors in capture order without reopening the folder.
          let ordered = cells;
          if (index < 0 && current) {
            const visible = new Set(cells.flatMap((i) => "imgid" in i ? [i.imgid] : []));
            ordered = withKnown(imagesRef.current.filter((i) => visible.has(i.imgid) || i.imgid === current.imgid),
              cells.filter((i): i is Known => !("imgid" in i)));
            if (newestRef.current) ordered = newestFirst(ordered);
            index = ordered.findIndex((i) => "imgid" in i && isOpen(i));
          }
          if (index < 0) return;
          e.preventDefault();
          let next = ordered[index + stepDir.current];
          while (next && !("imgid" in next) && next.copy) {
            index += stepDir.current;
            next = ordered[index + stepDir.current];
          }
          if (!next) return;
          if ("imgid" in next) void openEntry(next);
          else void openFile(next.path);
        }
      }
      else if (!keyPhoto()) return;
      else if (e.key >= "6" && e.key <= "9") run((["label-red", "label-yellow", "label-green", "label-blue"] as const)[Number(e.key) - 6]);
      else if (e.key === "x" || e.key === "X") run("reject");
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", releaseBefore);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", releaseBefore);
    };
  }, []);

  // Refit when the editor is revealed, even if the covered pane kept its size.
  useEffect(() => {
    // A cached frame may have the same pixels while its composited layer
    // needs a fresh upload after the Library grid uncovers the viewer.
    if (!grid) canvasFrames.clear();
    let t: number | undefined;
    const ro = new ResizeObserver(() => {
      if (full.current) {
        if (zoomRef.current === "fit" || zoomRef.current === "half") viewZ.current = scaleFor(zoomRef.current);
        placeLayers();
        updatePlacement();
      }
      window.clearTimeout(t);
      t = window.setTimeout(() => {
        baseStale.current = true;
        session.current?.requestRender();
      }, 150);
    });
    ro.observe(pane.current!);
    return () => {
      ro.disconnect();
      window.clearTimeout(t);
    };
  }, [grid]);

  // stacked pairs: a raw's JPEG or HEIF hides behind it, unless the
  // filters leave the raw out or the stack is expanded
  const versionGroups = useMemo(() => stackPairs ? stackGroups(images) : [], [stackPairs, images]);
  // results show through the filter their search used: an Immich-only search hides the folder lists
  const passingAlone = useMemo(() => {
    const searchFilter = immich ? effectiveFilter(find, !!immichBase) : null;
    return images.filter((i) => searchFilter ? passesSearch(i, searchFilter) : passes(i, filter));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [images, immich, find, immichBase, filter, faceSetsVersion]);
  // an Auto Cull under review: the chip's photos only, a set's together with its best first
  const cull = useCull();
  const reviewing = grid && cull.plan !== null;
  // a run measuring: its photos by capture time at once, as provisional scenes, until the plan arrives
  const fillHere = useMemo(() => runCovers(cull.fill?.ids, images), [cull.fill?.ids, images]);
  const filling = grid && cull.plan === null && cull.fill !== null && cull.fill.shown && fillHere;
  // a folder, filtered or not, is in date order (byCaptureTime); a search is in best-match
  // order, and an Auto Cull and Statistics' photos have orders of their own
  const inDateOrder = !immich && cull.plan === null && !filling && !statsResult;
  // with the timeline on, the grid, the filmstrip and the arrow keys go from the newest photo to the oldest
  const newest = timeline && inDateOrder;
  const newestRef = useRef(newest);
  newestRef.current = newest;
  // the cover is the finished DNG, but a cull works on the original: its review
  // drops a set's other files, which would take a whole stack under a DNG
  const originalHeaded = reviewing || filling;
  // stacks taken apart with the toolbar show the files the badge shows: one
  // file of a photo can match alone (a face, a rating). The file types and
  // rejects chosen in the filter still leave files out
  useEffect(() => { setSplitFiltered(false); }, [folder, filter, immich, statsResult]);
  const splitting = !stackPairs && splitFiltered && !originalHeaded;
  const filtered = useMemo(() => {
    if (!splitting) return passingAlone;
    const matching = new Set(passingAlone);
    const wanted = { ...NO_FILTER, kinds: filter.kinds, rejected: filter.rejected };
    return splitStacks(passingAlone, coverPartners(stackGroups(images), (i) => matching.has(i)), (i) => passes(i, wanted));
  }, [splitting, passingAlone, images, filter.kinds, filter.rejected]);
  // The large-map strip can show only photos that still need a location. Its
  // selection and Shift ranges use this same order, not the hidden grid's.
  const mapTargetPhotos = useMemo(() => geotagNeedsOnly
    ? filtered.filter((photo) => !photo.location)
    : filtered, [filtered, geotagNeedsOnly]);
  // The folder-source event supplies offline eligibility before a write is
  // attempted. Clones keep the original rows for target resolution and picks.
  const geotagImages = useMemo(() => images.map((photo) =>
    !photo.indexOnly && isOffline(photo.path, folderSource) ? { ...photo, indexOnly: true } : photo),
  [images, folderSource]);
  const geotagMapTargetPhotos = useMemo(() => mapTargetPhotos.map((photo) =>
    !photo.indexOnly && isOffline(photo.path, folderSource) ? { ...photo, indexOnly: true } : photo),
  [mapTargetPhotos, folderSource]);
  const allPartners = useMemo(() => {
    if (originalHeaded) return originalPartners(versionGroups);
    const shownFiles = new Set(filtered);
    return coverPartners(versionGroups, (i) => shownFiles.has(i));
  }, [versionGroups, filtered, originalHeaded]);
  // the Map's photos: the filtered ones, a stack as its cover alone, whatever place is picked on the map
  const mapImages = useMemo(() => {
    if (!mapOpen) return [];
    const behind = new Set([...allPartners.values()].flat().map((i) => i.imgid));
    return filtered.filter((i) => !behind.has(i.imgid));
  }, [mapOpen, filtered, allPartners]);
  // the place picked on it, and the files stacked under its photos. an Auto Cull shows its own choice of photos
  const mapPick = mapOpen && !originalHeaded ? trip.pick : null;
  const passing = useMemo(() => {
    if (!mapPick) return filtered;
    const ids = new Set(mapPick);
    for (const [head, companions] of allPartners) if (mapPick.has(head)) for (const i of companions) ids.add(i.imgid);
    return filtered.filter((i) => ids.has(i.imgid));
  }, [filtered, mapPick, allPartners]);
  useEffect(() => { if (tripState().pick) setTrip({ pick: null }); }, [folder]);
  // an area is a place of its own, whichever photos the filters leave in it: MapPanel picks them again
  useEffect(() => { if (tripState().pick && !tripState().area) setTrip({ pick: null }); }, [filter, immich, statsResult]);
  // the photos the folder's last read found that this one has not reached:
  // shown as they were, through the filters, until they are read. once the
  // folder is listed, those no longer in it go
  // kept while the read's progress stands: a folder's listing can be 140,000
  // files, and the page draws again far more often than the read moves on
  const readingSets = useMemo(() => {
    const knownPaths = reading?.known.length ? new Set(reading.known.map((k) => k.path)) : null;
    return {
      knownPaths,
      listedPaths: knownPaths && reading!.listed ? new Set(reading!.files) : null,
      behindNames: stackPairs && reading
        ? new Set([...behindCover(stackGroups(reading.files.map((p) => ({ path: p, filename: p }))), () => true)].map((i) => i.path))
        : null,
    };
  }, [reading, stackPairs]);
  const { knownPaths, listedPaths } = readingSets;
  // By set: compact set previews and an inline drawer, whatever the Library layout is
  const bySet = reviewing && viewFor(cull.view, cull.plan) === "set";
  const [cullSort, setCullSort] = useState<"quality" | "time">("quality");
  const { shown, oldestFirst, collapsedPartners: partners, badges: stackBadges, allCells, blocks, reviewList } = useMemo(() => {
    const readPaths = knownPaths && new Set(images.map((i) => i.path));
    const unread = !readPaths || mapPick ? []
      : reading!.known.filter((k) => !readPaths.has(k.path) && (!listedPaths || listedPaths.has(k.path)) && passes(k, filter));
    // what a stack's cover hides, over the photos read and unread together, so
    // tiles don't show up only to disappear when their DNG is read
    let behind: Set<ImageEntry | Known> | null = null;
    if (stackPairs && readPaths) {
      const later = reading!.known.filter((k) => !readPaths.has(k.path) && (!listedPaths || listedPaths.has(k.path)));
      const onShow = new Set<ImageEntry | Known>([...passing, ...unread]);
      if (later.length) behind = behindCover(stackGroups<ImageEntry | Known>([...images, ...later]), (i) => onShow.has(i), originalHeaded);
    }
    const view = buildStackView(passing, allPartners, expandedStacks, (i) => !!behind?.has(i));
    const provisional = behind ? unread.filter((k) => !behind.has(k)) : unread;
    if (filling) {
      const base = view.shown.filter((i) => cull.fill!.ids.has(i.imgid));
      const blocks = arrangeProvisional(base, (i) => exifSeconds(i.exif?.datetime));
      const byId = new Map(base.map((i) => [i.imgid, i]));
      const ordered = displayedIds(blocks).map((id) => byId.get(id)!);
      return { ...view, shown: ordered, oldestFirst: ordered, allCells: ordered as (ImageEntry | Known)[], blocks, reviewList: null as ImageEntry[] | null };
    }
    if (reviewing) {
      // A saved run's companions share its decision and occupy one review tile.
      const backing = new Set([...cull.decisions.values()].flatMap((d) =>
        d.backing.map((i) => decisionKey(i.path, i.version))));
      const base = view.shown.filter((i) => !backing.has(decisionKey(i.path, i.version)));
      if (bySet) {
        const blocks = arrangeCompact(base, cull.decisions, cull.chip, cull.collapsed, (i) => exifSeconds(i.exif?.datetime),
          { open: cull.open, sets: cull.sets, numbers: cull.numbers,
            sections: cull.plan!.session.state === "applied" ? undefined : { blurChecked: cull.blurChecked, eyesChecked: cull.eyesChecked } }, cullSort);
        const byId = new Map(base.map((i) => [i.imgid, i]));
        const ordered = displayedIds(blocks).map((id) => byId.get(id)!);
        return { ...view, shown: ordered, oldestFirst: ordered, allCells: ordered as (ImageEntry | Known)[], blocks, reviewList: base };
      }
      // Folder order keeps the grid as it was; a chip filters it and a set's best frame leads only then
      const ordered = cull.chip === "all" ? base : reviewOrder(base, cull.decisions, cull.chip);
      return { ...view, shown: ordered, oldestFirst: ordered, allCells: ordered as (ImageEntry | Known)[], blocks: null as Row[] | null, reviewList: base };
    }
    const allCells: (ImageEntry | Known)[] = provisional.length ? withKnown(view.shown, provisional) : view.shown;
    if (newest) {
      const stackOf = (i: ImageEntry | Known) => "imgid" in i ? view.badges.get(i.imgid)?.key : undefined;
      const turned = newestFirst(view.shown, stackOf);
      return { ...view, shown: turned, oldestFirst: view.shown, allCells: allCells === view.shown ? turned : newestFirst(allCells, stackOf),
        blocks: null as Row[] | null, reviewList: null as ImageEntry[] | null };
    }
    return { ...view, oldestFirst: view.shown, allCells, blocks: null as Row[] | null, reviewList: null as ImageEntry[] | null };
  }, [newest, knownPaths, listedPaths, images, reading, filter, stackPairs, passing, allPartners, expandedStacks, mapPick, reviewing, filling, cull.fill?.ids, bySet, cull.decisions, cull.chip, cull.collapsed, cull.open, cull.sets, cull.numbers, cull.plan?.session.state, cull.blurChecked, cull.eyesChecked, cullSort]);
  partnersRef.current = partners;
  // the folder's other thumbnails load from the newest too: they are asked for oldest first, which left those
  // the timeline puts at the top for last. turned back once when it goes off
  const thumbsTurned = useRef(false);
  useEffect(() => {
    if (!newest && !thumbsTurned.current) return;
    thumbsTurned.current = newest;
    loader.current?.reorder(allCells.map((i) => "imgid" in i ? i.imgid : knownKey(i)));
  }, [newest, allCells]);
  const toggleStack = (badge: StackBadge) => {
    // Collapsing a stack changes the grid's cover, not Geotag's exact target.
    // In particular, never replace a selected JPEG with its RAW cover here.
    if (badge.expanded && !(mapOpen && mapMode === "geotag")) {
      const next = selectionAfterCollapse(selectionRef.current, pickAnchor.current, badge.memberIds, badge.headId);
      pickAnchor.current = next.anchor;
      setSelection(next.selection);
    }
    setExpandedStacks((prev) => toggleStackKey(prev, badge.key));
  };
  const toggleStacking = () => {
    const nextEnabled = !stackPairs;
    if (nextEnabled) {
      if (!(mapOpen && mapMode === "geotag")) {
        const shownFiles = new Set(passingAlone);
        const heads = new Map<number, number>();
        for (const [head, companions] of coverPartners(stackGroups(images), (i) => shownFiles.has(i))) {
          for (const companion of companions) heads.set(companion.imgid, head);
        }
        const nextSelection = new Set<number>();
        for (const id of selectionRef.current) nextSelection.add(heads.get(id) ?? id);
        if (pickAnchor.current !== null) pickAnchor.current = heads.get(pickAnchor.current) ?? pickAnchor.current;
        if (keyboardFocus.current !== null) keyboardFocus.current = heads.get(keyboardFocus.current) ?? keyboardFocus.current;
        setSelection(nextSelection);
      }
      // The view still collapses in Geotag; only its exact target IDs and
      // anchors stay untouched.
      setExpandedStacks(new Set());
      setSplitFiltered(false);
    } else {
      setExpandedStacks(new Set());
      setSplitFiltered(true);
    }
    setStackPairs(nextEnabled);
    storeStackPairs(nextEnabled);
  };
  // Auto Cull reviewed by set: what the grid is given to draw it, and what the lightbox walks
  const [cullAnnounce, setCullAnnounce] = useState("");
  const reviewListRef = useRef<ImageEntry[] | null>(null);
  reviewListRef.current = reviewList;
  const blocksRef = useRef<Row[] | null>(null);
  blocksRef.current = blocks;
  // the lightbox walks the plan's sets in By set, and in Folder order too once the review bar started a walk (cull.walk)
  const walkSets = bySet || (reviewing && cull.walk);
  const lightboxScope = useMemo(() => (walkSets && reviewList ? lightboxScopes(reviewList, cull.decisions) : null), [walkSets, reviewList, cull.decisions]);
  // every photo of the arrangement, folded rejects included, so a set's lightbox can open them
  const lightboxList = useMemo(() => {
    if (!walkSets || !reviewList) return null;
    const byId = new Map(reviewList.map((i) => [i.imgid, i]));
    return displayedIds(arrange(reviewList, cull.decisions, cull.chip, new Set())).map((id) => byId.get(id)!).filter(Boolean);
  }, [walkSets, reviewList, cull.decisions, cull.chip]);
  // Auto Cull's review by set reaches the grid through one door (useCullReview.ts, cullEdits.ts): the selection and
  // the cursor, the photos of the arrangement, and the library entries an edit on an applied cull rewrote
  const shownRef = useRef<ImageEntry[]>([]);
  // the same photos for what numbers files (Rename, Export): the timeline must not turn their numbers round
  const oldestFirstRef = useRef<ImageEntry[]>([]);
  const editorCellsRef = useRef<(ImageEntry | Known)[]>([]);
  const cullChangesRef = useRef<(c: CullChange[]) => void>(() => {});
  useCullReview({
    bySet, reviewList, blocks, selection, setSelection: (s) => setSelection(s), selectionRef, keyboardFocus, pickAnchor, shownRef,
    onChanges: (c) => cullChangesRef.current(c),
  });
  // the user's call on photos from the grid's menu: the plan keeps it (Apply and Undo stay whole-plan), the
  // photo moves between its set's rows, and the selection goes to the next photo of its row
  const cullDecide = async (targets: ImageEntry[], status: "keep" | "reject" | "proposed", makeBest: boolean | null) => {
    const first = targets[0];
    const run = blocksRef.current?.find((r) => r.kind === "photos" && first && r.ids.includes(first.imgid));
    const near = run && run.kind === "photos" && first ? (() => {
      const left = new Set(targets.map((i) => i.imgid));
      const at = run.ids.indexOf(first.imgid);
      return [...run.ids.slice(at + 1), ...run.ids.slice(0, at).reverse()].find((id) => !left.has(id)) ?? null;
    })() : null;
    const ds = targets.flatMap((i) => { const d = cullState().decisions.get(decisionKey(i.path, i.version)); return d ? [d] : []; });
    if (!ds.length) return;
    // one review edit for the whole selection, so one Undo takes it back (a failure shows in the review's toast)
    const ids = ds.map((d) => d.id);
    if (status === "proposed") await revertEdits(ids);
    else if (makeBest === true && ds.length === 1 && ds[0].group !== null) await makeBestEdit(ids[0]);
    else await decideEdits(ids, status);
    if (status === "reject" && first) {
      const g = cullState().decisions.get(decisionKey(first.path, first.version))?.group;
      if (g !== null && g !== undefined) setCullAnnounce(t("cull.group.moved", { n: formatNumber(setNumberOf(g)) }));
      if (bySet && near !== null) { keyboardFocus.current = near; pickAnchor.current = near; setSelection(new Set([near])); }
    }
  };
  const arranged = useMemo<Arranged | null>(() => {
    if ((!bySet && !filling) || !blocks) return null;
    const groups = blocks.flatMap((r) => (r.kind === "header" && r.id === "set" ? [r.set!] : []));
    return {
      blocks, announce: cullAnnounce, compact: bySet, sort: cullSort, onSort: setCullSort,
      onToggle: (key, alt) => {
        if (bySet && key.startsWith("set:")) {
          const group = Number(key.slice(4));
          if (cullState().open === group) { openSet(null); return; }
          const card = blocks.flatMap((r) => r.kind === "cards" ? r.cards : []).find((c) => c.header.set === group);
          if (!card) return;
          openSet(group);
          keyboardFocus.current = card.image;
          pickAnchor.current = card.image;
          setSelection(new Set([card.image]));
          return;
        }
        const headers = blocks.flatMap((r) => r.kind === "cards" ? r.cards.map((c) => c.header) : r.kind === "header" ? [r] : []);
        const row = headers.find((r) => r.rejects?.key === key);
        if (row?.kind === "header" && row.rejects) setCullAnnounce(row.rejects.open ? t("cull.group.rejectsHidden", { set: formatNumber(row.set!) })
          : t("cull.group.rejectsShown", { set: formatNumber(row.set!), n: row.counts.rejected }));
        toggleFold(key, alt);
      },
      onFoldAll: (fold) => setFolds(setAll(cullState().collapsed, groups, fold)),
      onCompare: (g) => {
        const e = shownRef.current.find((i) => cullState().decisions.get(decisionKey(i.path, i.version))?.group === g
          && cullState().decisions.get(decisionKey(i.path, i.version))?.best)
          ?? shownRef.current.find((i) => cullState().decisions.get(decisionKey(i.path, i.version))?.group === g);
        if (e) openCulling(e.imgid, true);
      },
      onCompareOf: (id) => openCulling(id, true),
      onSelect: (ids, add) => { if (ids.length) pickAnchor.current = ids[0]; setSelection((old) => new Set(add ? [...old, ...ids] : ids)); },
      onFocusPhoto: (id) => { keyboardFocus.current = id; pickAnchor.current = id; setSelection(new Set([id])); },
      onShowAll: cull.chip === "all" ? undefined : () => setCull({ chip: "all" }),
    };
  }, [bySet, filling, blocks, cullAnnounce, cull.chip, cullSort]);
  const gridUnder = (bySet && blocks ? underGrid(blocks, barShown(cull) !== null) : undefined) as React.CSSProperties | undefined;
  const hasCullingPhotos = grid && shown.length > 0;
  // Auto Cull measures the photos on this computer, one cull at a time
  // (every photo of the review, not the ones on screen: folding its sections leaves none)
  const canCull = grid && (reviewList ?? shown).some((i) => !isRemote(i));
  // Auto Cull: the options in the Culling card over the selection, else the listed photos, then the
  // analysis as a background job and, when it is done, the review in the Culling card
  const [cullAsk, setCullAsk] = useState<CullAsk | null>(null);
  // a folder's menu pins the scope to that whole folder, ignoring the selection, while it is the one on show
  const cullFolderPin = useRef<string | null>(null);
  // the Culling card opens, where the run's options are
  const showCullRun = () => {
    revealRightPanel(); setCullingExpanded(true);
    if (focusMode) {
      if (findPanelExpanded) findReopenQuiet.current = true;
      setFindPanelExpanded(false);
    }
  };
  const showCullRunRef = useRef(showCullRun);
  showCullRunRef.current = showCullRun;
  // the photos a run would look at now, and the folder's last cull when it has changes of the user's to keep
  const cullScope = async (folder?: string): Promise<CullAsk | null> => {
    if (!folder && !gridRef.current) return null;
    const local = imagesRef.current.filter((i) => !i.remote);
    const { items, selected, pairs } = scopeFor(scopeSource(shownRef.current, reviewListRef.current), folder ? new Set() : selectionRef.current, cullStackPartners(local), undefined, local);
    if (!items.length || (folder && folderRef.current !== folder)) return null;
    const dir = folder ?? folderRef.current;
    const shownPlan = cullState().plan;
    const earlier = shownPlan && dir && planIsOf(shownPlan, dir) ? shownPlan.session
      : dir ? restorable(await commands.cullSessions().catch(() => []), dir) : null;
    const carryFrom = earlier && ((earlier.editCount ?? 0) > 0 || (earlier.reviewedCount ?? 0) > 0) ? earlier.id : null;
    return { items, selected, pairs, key: scopeKey(dir ?? null, selected, items), label: selected ? t("cull.scope.selection") : dir ? baseName(dir) : t("cull.scope.listed"), earlier: earlier?.id ?? null, carryFrom };
  };
  const pinnedFolder = () => {
    const pin = cullFolderPin.current;
    if (pin && !immichRef.current && folderRef.current === pin) return pin;
    cullFolderPin.current = null;
    return undefined;
  };
  const refreshCullScope = async () => {
    if (cullState().running) return null;
    const ask = await cullScope(pinnedFolder());
    setCullAsk(ask);
    return ask;
  };
  // `folder` (the folder tree's menu) scopes the cull to that whole folder: it is opened first when it is
  // not the one on show, as a click on it would
  const openCullDialog = async (folder?: string) => {
    if (cullState().running) { showCullRun(); return; }
    if (folder) {
      setGrid(true);
      if (immichRef.current || folderRef.current !== folder) {
        if (!(await showFolderRef.current(folder))) return;
        // the listing is on show and its RAW and JPEG partners are paired a render later
        await new Promise((r) => window.setTimeout(r, 100));
      }
    } else if (!gridRef.current) return;
    cullFolderPin.current = folder ?? null;
    showCullRun();
    void refreshCullScope();
  };
  const refreshCullScopeRef = useRef(refreshCullScope);
  refreshCullScopeRef.current = refreshCullScope;
  const [cullModels, setCullModels] = useState<{ subject: boolean; eyes: boolean } | null>(null);
  useEffect(() => {
    if (!cullingExpanded || prefsOpen) return;
    let request = 0;
    const refresh = () => {
      const id = ++request;
      void Promise.all([
        commands.aiModelStatus("mask-subject-birefnet-lite").then((m) => m.installed, () => false),
        commands.eyesModelStatus().catch(() => null),
      ]).then(([subject, eyes]) => {
        if (id === request) setCullModels({ subject: subject || !!eyes?.detector, eyes: !!(eyes?.detector && eyes.installed) });
      });
    };
    window.addEventListener("ai-models-changed", refresh);
    refresh();
    return () => { request++; window.removeEventListener("ai-models-changed", refresh); };
  }, [cullingExpanded, prefsOpen]);
  // how many of the scope's photos still need their own CLIP embedding (the time estimate of Very accurate)
  const [cullMissing, setCullMissing] = useState<number | null>(null);
  useEffect(() => {
    setCullMissing(null);
    if (!cullAsk || !clipReady) return;
    let live = true;
    commands.cullClipMissing(scopeOf(cullAsk.label, cullAsk.items, cullAsk.key).items).then((n) => { if (live) setCullMissing(n); }, () => {});
    return () => { live = false; };
  }, [cullAsk?.key, clipReady]);
  const openCullDialogRef = useRef(openCullDialog);
  openCullDialogRef.current = openCullDialog;
  useEffect(() => {
    const open = (e: Event) => {
      if (document.querySelector(".modal-backdrop, .reset-photos-dialog[open], .editing-presets-dialog[open]")) return;
      const d = (e as CustomEvent<{ folder?: string }>).detail;
      void openCullDialogRef.current(d?.folder);
    };
    window.addEventListener("auto-cull-open", open);
    return () => window.removeEventListener("auto-cull-open", open);
  }, []);
  // the finished run's Review button: starts the review on the first set not checked; a plan with no sets has nothing to step
  // through, so the bar's Apply is where the user goes next
  const showCullingRef = useRef(() => {});
  showCullingRef.current = () => {
    const plan = cullState().plan;
    const next = plan ? firstToReview(plan, cullState().blurChecked) : null;
    if (next !== null) openSetCompare(next);
    else document.querySelector<HTMLElement>(".cull-bar .btn.primary")?.focus();
  };
  const cullPlace = () => ({ folder: folderRef.current, immich: immichRef.current, stats: statsResultRef.current });
  const runCullFor = async (settings: CullSettings) => {
    const from = cullPlace();
    // the selection may have changed since the options were shown
    const ask = await cullScope(pinnedFolder());
    if (!ask) { setCullAsk(null); return; }
    setCullAsk(ask);
    showCullRun();
    // the timeline of the run's photos is drawn now, from the library's metadata; the events tick them in
    const scope = new Set(ask.items.map((i) => i.path));
    startFill(imagesRef.current.filter((i) => scope.has(i.path)));
    void runCull(t("cull.job.title"), scopeOf(ask.label, ask.items, ask.key), settings, t("cull.stage.grouping"),
      (plan) => {
        // the grid stays as the user arranged it and the review bar appears over it; the Culling card has done its work and folds
        // the user may have opened another folder meanwhile: its photos and its review stay on show
        const here = samePlace(from, cullPlace());
        if (here) showPlan(plan);
        // the user's changes to the folder's last cull, those made while this one ran included
        if (ask.earlier !== null) void carryOver(ask.earlier, plan.session.id);
        if (here) setCullingExpanded(false);
        return { text: t("cull.job.done", { total: formatNumber(plan.session.totalCount), reject: formatNumber(plan.session.rejectCount) }), ok: true };
      }, t("cull.job.failed"), t("cull.job.stopped"));
  };
  // photos a cull wrote to the library (Apply, Undo, an override after Apply)
  const applyCullChanges = (changes: CullChange[]) => {
    const addedKw = new Set<string>();
    for (const c of changes) {
      const hit = imagesRef.current.find((i) => i.path === c.target.path && (i.version ?? 0) === (c.target.version ?? 0));
      if (hit) {
        patchImage(hit.imgid, {
          rating: c.state.rating, rejected: c.state.rejected, labels: c.state.labels,
          ...(c.keywords != null ? { keywords: c.keywords } : {}),
        });
        // the Keywording card holds its own copy for the selected photo
        if (c.keywords != null && inspectedIdRef.current === hit.imgid) setKeywordsFor(hit.imgid, c.keywords);
      }
      if (c.keywords) for (const kw of c.keywords) addedKw.add(kw);
    }
    if (addedKw.size) setKnownKeywords((k) => [...new Set([...k, ...addedKw])].sort((a, b) => a.localeCompare(b)));
  };
  cullChangesRef.current = applyCullChanges;
  // the culls not applied yet: read at startup, and again when a review opens, changes or closes and when a run, an
  // Apply or an Undo ends. `cull.sets` is replaced by each review edit, so an open review's row keeps its progress
  const reloadUnfinished = () => loadUnfinished(commands.cullUnfinished);
  const cullBusy = cull.running || cull.applying !== null;
  useEffect(() => { if (!cullBusy) void reloadUnfinished(); }, [cull.plan?.session.id, cull.plan?.session.state, cull.sets, cullBusy]);
  // a folder being opened from that list: `id` the cull to show over it, null to show the folder alone
  const pendingResume = useRef<{ id: number | null; folder: string } | null>(null);
  const [resuming, setResuming] = useState<number | null>(null);
  // opens a folder in the grid, as a click in the folder tree does; false when it did not come up
  const openCullFolder = async (dir: string) => {
    if (statsOpenRef.current) { statsOpenRef.current = false; setStatsOpen(false); }
    setGrid(true);
    if (folderRef.current !== null && folderKeyPath(folderRef.current) === folderKeyPath(dir) && !immichRef.current && !statsResultRef.current) return true;
    return !!(await showFolderRef.current(dir));
  };
  const resumeCull = async (left: CullUnfinished) => {
    const dir = left.folder;
    if (dir === null || pendingResume.current || cullState().running || cullState().applying) return;
    // the folder on show is kept as it is spelled, so it is not read again
    const shown = folderRef.current !== null && folderKeyPath(folderRef.current) === folderKeyPath(dir) ? folderRef.current : dir;
    // its review is already over the grid: go on with it as it is
    if (cullState().plan?.session.id === left.id && folderRef.current === shown && gridRef.current
      && !immichRef.current && !statsOpenRef.current && !statsResultRef.current) {
      showCullingRef.current();
      return;
    }
    const pending = { id: left.id, folder: shown };
    pendingResume.current = pending;
    setResuming(left.id);
    try {
      const plan = await commands.cullSession(left.id);
      if (pendingResume.current !== pending) return;
      if (!plan) {
        setStatus(t("cull.left.gone"));
        void reloadUnfinished();
        return;
      }
      if (!(await openCullFolder(shown))) return;
      // the listing is on show and its RAW and JPEG partners are paired a render later
      await new Promise((r) => window.setTimeout(r, 100));
      // the user went elsewhere in the meantime: the plan is never shown over another folder
      if (pendingResume.current !== pending || folderRef.current !== shown || immichRef.current || statsOpenRef.current
        || statsResultRef.current || !gridRef.current || cullState().running || !planIsOf(plan, shown)) return;
      clearedSessions.delete(left.id);
      cullRestoreTried.current = shown;
      showPlan(plan);
      // the review's first set is opened once the grid has the plan
      await new Promise((r) => window.setTimeout(r, 100));
      if (cullState().plan?.session.id === left.id) showCullingRef.current();
    } catch (e) {
      setStatus(errorText(e));
    } finally {
      if (pendingResume.current === pending) pendingResume.current = null;
      setResuming(null);
    }
  };
  const showCullFolder = async (dir: string) => {
    if (folderRef.current !== null && folderKeyPath(folderRef.current) === folderKeyPath(dir) && !immichRef.current && !statsResultRef.current) {
      setGrid(true);
      return;
    }
    const pending = { id: null, folder: dir };
    pendingResume.current = pending;
    try { await openCullFolder(dir); }
    finally { if (pendingResume.current === pending) pendingResume.current = null; }
  };
  const discardUnfinished = async (id: number) => {
    // the review on show closes with its cull, as the review bar's Discard does
    if (cullState().plan?.session.id === id) {
      closeReview(true);
      return;
    }
    try {
      await commands.cullDeleteSession(id);
      clearedSessions.add(id);
      void refreshCullScopeRef.current();
    } catch (e) {
      setStatus(errorText(e));
    }
    void reloadUnfinished();
  };
  // another folder is another shoot: the review ends with the folder it was of
  const cullRestoreTried = useRef<string | null>(null);
  useEffect(() => {
    cullRestoreTried.current = null;
    if (pendingResume.current && pendingResume.current.folder !== folder) pendingResume.current = null;
    if (cullState().plan) showPlan(null);
  }, [folder]);
  // into editing: the review is put away, so the grid comes back without it
  useEffect(() => { if (!grid) parkReview(); }, [grid]);
  // a folder that was culled before gets its latest cull back, once, when the grid shows it with
  // the Culling card open (closing the review does not bring it back)
  useEffect(() => {
    const dir = folder;
    if (!dir || !grid || !cullingExpanded || immichRef.current || cullRestoreTried.current === dir) return;
    cullRestoreTried.current = dir;
    // opened from the list of unfinished culls, which says what is shown over it
    if (pendingResume.current?.folder === dir) return;
    void (async () => {
      try {
        const earlier = restorable(await commands.cullSessions(), dir);
        const plan = earlier && !clearedSessions.has(earlier.id) && await commands.cullSession(earlier.id);
        if (folderRef.current === dir && !pendingResume.current && plan && !cullState().plan && !cullState().running && planIsOf(plan, dir)) showPlan(plan);
      } catch { /* no earlier cull to show */ }
    })();
  }, [folder, grid, cullingExpanded]);
  // the folder's latest cull, applied and not on show: the Culling card offers it back, as its Undo is reached there
  // (one not applied is in the list of unfinished culls)
  const [savedReview, setSavedReview] = useState<{ plan: CullPlan; done: number; total: number } | null>(null);
  useEffect(() => {
    const dir = folder;
    setSavedReview(null);
    if (!dir || !grid || !cullingExpanded || cull.plan || cull.running || immichRef.current) return;
    let live = true;
    void (async () => {
      try {
        const earlier = restorable(await commands.cullSessions(), dir);
        const plan = earlier?.state === "applied" && !clearedSessions.has(earlier.id) && await commands.cullSession(earlier.id);
        if (live && plan && planIsOf(plan, dir)) setSavedReview({ plan, ...reviewProgress(plan.sets, blurStopState(plan.decisions, blurCheckedFor(plan.session.id))) });
      } catch { /* no earlier cull to resume */ }
    })();
    return () => { live = false; };
  }, [folder, grid, cullingExpanded, cull.plan !== null, cull.running]);
  // the bar's Close: kept for the Culling card's Resume review, or forgotten (never undoing an applied cull's flags)
  const closeReview = (discard: boolean) => {
    const session = cullState().plan?.session;
    // back to the grid: the lightbox, when it is open over the review, closes with it
    setLightboxClose((n) => n + 1);
    cullRestoreTried.current = folderRef.current;
    if (discard && session) discardReview(session, (id) => commands.cullDeleteSession(id).finally(() => void reloadUnfinished()));
    else showPlan(null);
    if (focusMode || !findPanelExpanded) findReopenQuiet.current = true;
    showCullRun();
  };
  // a folder that is only browsed has a line over its grid saying so, until the line is closed
  const cells = useMemo(() => grid ? allCells : allCells.filter(i => !isVideo(i)), [grid, allCells]);
  const title = statsOpen ? { main: t("stats.title"), sub: statsFolder === null ? t("stats.scope.library") : baseName(statsFolder), isPath: false, path: statsFolder }
    : titleParts({ grid, folder, photo: current?.path ?? null, immich: !!immich, count: cells.length },
      { photos: (n) => t("app.title.photos", { n, count: formatNumber(n) }), immich: t("app.title.immich") });
  const nativeTitle = windowTitle(title);
  useEffect(() => { void getCurrentWindow().setTitle(nativeTitle).catch(() => {}); }, [nativeTitle]);
  // the files still to be read and not known, as empty cells after the
  // photos: unless the filters ask for what only reading tells (ratings,
  // labels, rejects)
  const { behindNames } = readingSets;
  const pending = useMemo(() => !reading || needsRead(filter) ? []
    : reading.files.slice(reading.done).filter((p) => grid || fileKind(p) !== "VIDEO").filter((p) => kindsInclude(filter.kinds, p))
        .filter((p) => !knownPaths?.has(p))
        // stacked behind another file
        .filter((p) => !behindNames?.has(p)), [reading, filter, grid, knownPaths, behindNames]);
  shownRef.current = shown;
  oldestFirstRef.current = oldestFirst;
  editorCellsRef.current = cells;
  // the open photo's cell in the filmstrip, if the filmstrip shows it, and
  // its entry whichever folder is shown
  const listedEntry = images.find((i) => isOpen(i, current)) ?? null;
  const currentEntry = listedEntry ?? (openCell && isOpen(openCell, current) ? openCell : null);
  // The editor keeps its open-photo identity even when a filter hides it. That
  // hidden fallback is not an ordinary target in Geotag's filtered grid. Stable
  // inputs keep progress-only store renders from rebuilding the visible-ID set.
  const ordinaryCurrentEntry = useMemo(() => ordinarySelectedPhotos({
    selection: new Set<number>(), fallback: currentEntry ? [currentEntry] : [],
  })[0] ?? null, [mapOpen, mapMode, grid, shown, currentEntry]);
  // in Grid view, clicking selects a photo without opening it in the darkroom;
  // Metadata, Keywording, Export and the grid highlight follow this selection
  const gridEntry = grid ? gridActivePhoto(shown, selection, pickAnchor.current) : null;
  const inspectedEntry = gridEntry ?? ordinaryCurrentEntry;
  inspectedRef.current = inspectedEntry;
  // The photos the Metadata panel edits together, as shown selected in this render.
  const metadataSelection = grid && inspectedEntry && selection.has(inspectedEntry.imgid)
    ? shown.filter((photo) => selection.has(photo.imgid))
    : selection.size <= 1 && inspectedEntry ? [inspectedEntry] : [];
  const metadataBatchTargets = metadataSelection.every(localPhoto) ? metadataSelection : [];
  const editingPresetTargets = grid
    ? shown.filter((photo) => selection.has(photo.imgid) && localPhoto(photo))
    : currentEntry && localPhoto(currentEntry) && session.current?.imgid === currentEntry.imgid ? [currentEntry] : [];
  const moduleChoices = useMemo<(ModulePresetChoice & { builtin: boolean })[]>(() => {
    const titles = new Map(LAYOUTS.map((layout) => [layout.op, fieldText(layout.title)]));
    return modulePresets.flatMap((preset) => preset.op && preset.applicable ? [{
      ref: { op: preset.op, name: preset.name, version: preset.version },
      moduleLabel: titles.get(preset.op) ?? moduleName(preset.op),
      presetLabel: preset.builtin ? presetLabel(preset.name) : preset.name, builtin: preset.builtin,
    }] : []);
  }, [modulePresets]);
  const editingEntries = useMemo<EditingPresetEntry[]>(() => [
    ...[...BUILTIN_PRESETS, ...presets].map((preset): EditingPresetEntry => ({
      id: preset.id, name: preset.name, source: "editing", builtin: preset.builtin,
      lensName: getPresetMetadata(preset).lens_override,
      metadata: presetMetadataDetails(getPresetMetadata(preset)),
      details: [...presetPartLabels({ ...preset, lensName: undefined }),
        ...(preset.modulePresets ?? []).map((ref) => {
          const match = moduleChoices.find((choice) => choice.ref.op === ref.op
            && choice.ref.name === ref.name && choice.ref.version === ref.version);
          return `${match?.moduleLabel ?? moduleName(ref.op)} · ${match?.presetLabel ?? ref.name}`;
        })].join(" · "),
    })),
    ...moduleChoices.map(({ ref, moduleLabel, presetLabel: name, builtin }): EditingPresetEntry => ({
      id: JSON.stringify([ref.op, ref.name, ref.version]), name, source: "module", details: moduleLabel, builtin,
    })),
  ], [presets, moduleChoices]);
  const applyEditingPreset = (chosen: EditingPresetEntry, includeLens: boolean, replaceLens: boolean, includeMetadata: boolean) => {
    if (!editingPresetTargets.length || pastingRef.current || croppingRef.current || aiBusy) return;
    if (chosen.source === "module") {
      const module = modulePresets.find(({ op, name, version }) => JSON.stringify([op, name, version]) === chosen.id);
      if (!module?.op) return;
      void pasteSettings({ values: {} }, { name: chosen.name, targets: editingPresetTargets, grid,
        options: { modules: [{ op: module.op, name: module.name, version: module.version }] } });
      return;
    }
    const preset = [...BUILTIN_PRESETS, ...presets].find(({ id }) => id === chosen.id);
    if (!preset) return;
    const { lens_override, ...fields } = getPresetMetadata(preset);
    const lens = includeLens && lens_override ? { name: lens_override, replace: replaceLens } : undefined;
    const metadata = includeMetadata && Object.keys(fields).length ? fields : undefined;
    if (!grid && !lens && !metadata && !preset.modulePresets?.length) {
      if (Object.keys(preset.values).length || presetHasHsl(preset)) applyPreset(preset);
      return;
    }
    const values = presetValues(preset);
    void pasteSettings({ values, ...(presetHasHsl(preset) ? { customHsl: preset.customHsl ?? [] } : {}) }, {
      name: chosen.name, targets: editingPresetTargets, grid, options: { lens, metadata, modules: preset.modulePresets, rawOnly: preset.rawOnly },
    });
  };
  const videoSelected = !!gridEntry && isVideo(gridEntry);
  const hasPhoto = current !== null;
  const isRaw = !!current && (session.current?.raw ?? false);
  // an Immich photo not saved locally is denoised neither way
  const aidnRemote = !!currentEntry?.remote && !currentEntry.remote.localPath;
  // the edit's controls: always shown in in-place mode on a local photo so the
  // switch stays put when turned off, and in DNG mode while a photo still has
  // the edit. Denoise... opens the same dialog in both modes; a denoised DNG
  // is changed or undone in it too
  const aidnDenoised = sharedRecipe?.denoise != null;
  const aidnDng = denoiseMode === "dng" || aidnDenoised;
  const aidnEdit = hasPhoto && !aidnRemote && (!aidnDng || values.aidn_on === 1);
  const openDenoise = () => {
    if (current && session.current) setDenoising({ path: current.path, imgid: session.current.imgid,
                                                   recipe: aidnDng ? sharedRecipe : null, inPlace: !aidnDng });
  };
  // the photo's Sharpening, to set with the denoise. the sliders of the module
  // the photo sharpens with, as Detail shows them
  const denoiseSharpening = (s: Session): DenoiseSharpening => ({
    controls: SHARPENING.filter((c) => choiceShows(c.id, s.values) && (s.raw || !c.rawOnly)),
    values: s.values, neutral: s.neutral,
    edits: (changed) => session.current === s ? s.trialEdits({ mod_sharpening: s.values.mod_sharpening, ...changed }) : [],
    maskOp: (id) => (mapsWith(id).find((m) => choiceOn(m, s.values)) ?? mapOf.get(id)!).op,
  });
  const denoiseColor = (s: Session): DenoiseColor => ({
    value: s.values.cn_amount ?? 0,
    edits: (cn_amount) => session.current === s ? s.trialEdits({ cn_amount }) : [],
  });
  const canCrop = !videoSelected && (hasPhoto || !!gridEntry);
  const disabledMenuActions = useMemo(
    () => booksOpen ? new Set(ACTION_IDS.filter((id) => !BOOKS_ACTIONS.has(id) && !TEXT_ACTIONS.has(id)))
      : statsOpen ? new Set(ACTION_IDS.filter((id) => !STATS_ACTIONS.has(id) && !TEXT_ACTIONS.has(id)))
      : disabledViewActions(grid, hasPhoto, hasCullingPhotos, cropping, preview, { photos: canCull, running: cull.running }, canCrop, isRaw),
    [booksOpen, statsOpen, grid, hasPhoto, hasCullingPhotos, canCull, cropping, preview, cull.running, canCrop, isRaw],
  );
  disabledMenuActionsRef.current = disabledMenuActions;
  // View > Hide Panels says Show Panels while Tab has both side panels away:
  // the same key brings them back
  const panelsHidden = !layout.left && !layout[rightPanel];
  const menus = useMemo(() => withLabels(MENUS, panelsHidden ? { "hide-panels": t("menu.show-panels") } : {}), [panelsHidden]);
  const otherMenus = useMemo(() => forPlatform(menus, false), [menus]);
  useEffect(() => {
    if (IS_MAC) void commands.menuSet(nativeSpec(menus, disabledMenuActions)).catch(() => {});
  }, [menus, disabledMenuActions]);
  leaveGridRef.current = () => {
    const target = photoToOpenOnLeaveGrid(gridRef.current, shownRef.current, selectionRef.current, pickAnchor.current, (i) => isOpen(i));
    setGrid(false);
    if (target && photoOnly(target)) void openEntry(target);
  };
  // the Print panel's Cells layout prints the photos selected, in the filmstrip's order, else the open one
  const sheetPhotos: SheetPhoto[] = (() => {
    if (!printOpen || printSettings.layout !== "cells") return [];
    const picked = shown.filter((i) => selection.has(i.imgid) && localPhoto(i));
    const list: ImageEntry[] = picked.length ? picked
      : currentEntry && "imgid" in currentEntry && !isRemote(currentEntry as ImageEntry) ? [currentEntry as ImageEntry] : [];
    return list.map((i) => ({ imgid: i.imgid, name: `${i.filename}${copyName(i)}` }));
  })();
  const sheetPhotosRef = useRef<SheetPhoto[]>([]);
  sheetPhotosRef.current = sheetPhotos;
  const sheetKey = sheetPhotos.map((p) => p.imgid).join(",");
  const cellsPage = printOpen && printSettings.layout === "cells" && printPaper && printAvailable !== false
    ? cellsLayout(printPaper, printSettings, sheetPhotos.length, printPdf ? undefined : printInfo?.info?.margins) : null;
  const cellPageNo = cellsPage ? Math.min(sheetPageNo, cellsPage.pages - 1) : 0;
  // their thumbnails, asked for as the sheet shows them
  useEffect(() => {
    if (cellsPage && sheetKey) loader.current?.request(sheetKey.split(",").map(Number));
  }, [!!cellsPage, sheetKey]);
  const cellsSheet = (() => {
    if (!cellsPage || viewerBox.w <= 0) return null;
    const { width: W, height: H } = cellsPage.page;
    const k = Math.min((viewerBox.w - 2 * PAGE_PAD) / W, (viewerBox.h - 2 * PAGE_PAD - 28) / H);
    if (!(k > 0)) return null;
    const x = (viewerBox.w - W * k) / 2, y = (viewerBox.h - 28 - H * k) / 2 + 0;
    const cells = sheetPages(cellsPage, sheetPhotos)[cellPageNo] ?? [];
    const filled = new Set(cells.map((c) => cellsPage.slots.indexOf(c.slot)));
    return { page: { left: x, top: y, width: W * k, height: H * k }, k, cells, filled };
  })();
  // zoomed in, the part of the image the sharp render shows, for the overlays
  const shownRegion: Region | null = shownView && !shownView.fit && full.current
    ? [shownView.x / (shownView.scale * full.current.w), shownView.y / (shownView.scale * full.current.h),
       (shownView.x + shownView.width) / (shownView.scale * full.current.w),
       (shownView.y + shownView.height) / (shownView.scale * full.current.h)]
    : null;

  // the inspected image's text fields come from the engine, which read them from
  // the sidecar on import (lightweight metadata read, no RAW decode)
  const inspectedId = inspectedEntry && canMark(inspectedEntry) ? inspectedEntry.imgid : undefined;
  const inspectedIdRef = useRef(inspectedId);
  inspectedIdRef.current = inspectedId;
  const keywords = inspectedId === undefined ? null
    : keywordsState?.imgid === inspectedId ? keywordsState.list
    : inspectedEntry?.keywords ?? null;
  useEffect(() => {
    setMetaText(null);
    if (inspectedId === undefined) {
      setKeywordsState(null);
      return;
    }
    let stale = false;
    const entry = entryOf(inspectedId);
    const read = entry && isVideo(entry) ? commands.videoMetadata(...videoIdentity(entry)).then((metadata) => ({
      metadata: null, keywords: metadata.keywords,
    })) : commands.meta(inspectedId).then((r) => r.image);
    read.then((metadata) => {
      if (stale) return;
      setMetaText(metadata.metadata);
      setKeywordsFor(inspectedId, metadata.keywords);
      if ("imgid" in metadata) patchImage(inspectedId, {
        metadata_incomplete: metadata.metadata_incomplete,
        metadata_incomplete_fields: metadata.metadata_incomplete_fields,
      });
    }).catch((e) => setStatus(t("app.status.error", { error: metadataErrorText(e) })));
    if (!knownKeywordsLoadedRef.current) {
      commands.keywords().then((k) => {
        knownKeywordsLoadedRef.current = true;
        if (!stale) setKnownKeywords(k);
      }).catch(() => {});
    }
    return () => { stale = true; };
  }, [inspectedId]);
  // keywords added by something other than the Keywording card: an export
  // that adds its keywords to the originals
  const reloadKeywords = () => {
    // the photo inspected now: an export that ends may have begun on another
    const id = inspectedIdRef.current, entry = id === undefined || id === null ? null : currentEntryOf(id);
    if (id && entry && localPhoto(entry))
      commands.meta(id).then((r) => {
        if (inspectedIdRef.current !== id) return;
        setKeywordsFor(id, r.image.keywords);
        patchImage(id, {
          metadata_incomplete: r.image.metadata_incomplete,
          metadata_incomplete_fields: r.image.metadata_incomplete_fields,
        });
      }).catch(() => {});
    commands.keywords().then(setKnownKeywords).catch(() => {});
  };
  // into the filmstrip's entry too, which the Filters popup reads
  useEffect(() => {
    if (!keywordsState) return;
    const { imgid, list } = keywordsState;
    const e = imagesRef.current.find((i) => i.imgid === imgid);
    if (e && e.keywords?.join("\n") !== list.join("\n")) patchImage(imgid, { keywords: list });
  }, [keywordsState]);
  // Preferences' keywords for edited photos: on once a save finds the photo
  // edited, off again once one finds it unedited
  const syncEditedKeywords = async (imgid: number, edited: boolean) => {
    const wanted = loadEditedKeywords();
    if (!wanted.length) return;
    try {
      // Folder and server rows can be stale or omit unreadable markers. Only a
      // fresh engine reply can authorize an automatic keyword change.
      const image = (await commands.meta(imgid)).image;
      patchImage(imgid, {
        keywords: image.keywords,
        metadata_incomplete: image.metadata_incomplete,
        metadata_incomplete_fields: image.metadata_incomplete_fields,
      });
      if (metadataFieldIncomplete(image, "keywords")) return;
      const add = edited ? wanted.filter((k) => !image.keywords.includes(k)) : [];
      const remove = edited ? [] : wanted.filter((k) => image.keywords.includes(k));
      if (!add.length && !remove.length) return;
      const now = await commands.keywordsSet(imgid, add, remove);
      if (session.current?.imgid === imgid) setKeywordsFor(imgid, now);
      patchImage(imgid, { keywords: now });
      if (add.length) setKnownKeywords((k) => [...new Set([...k, ...add])].sort((a, b) => a.localeCompare(b)));
    } catch (e) {
      setStatus(t("app.status.error", { error: metadataErrorText(e) }));
    }
  };
  // Preferences' copyright and creator, into an edited photo's empty fields
  // only, so the camera's own copyright stays; a reset takes them away again when
  // the sidecar holds nothing else (resetOptions)
  const fillEditedMeta = async (imgid: number) => {
    const wanted = loadEditedMeta();
    if (!wanted.rights.trim() && !wanted.creator.trim()) return;
    try {
      // Text and markers from a folder or server row can be stale. Decide from
      // one fresh engine reply, as explicit metadata presets already do.
      const image = (await commands.meta(imgid)).image;
      const text = image.metadata;
      patchImage(imgid, {
        metadata: text,
        keywords: image.keywords,
        metadata_incomplete: image.metadata_incomplete,
        metadata_incomplete_fields: image.metadata_incomplete_fields,
      });
      if (!text) return;
      const filled = editedMetaFor(image.exif?.datetime);
      const fields: Partial<TextFields> = {};
      for (const k of ["rights", "creator"] as const)
        if (filled[k] && !text[k].trim() && !metadataFieldIncomplete(image, `metadata.${k}`))
          fields[k] = filled[k];
      if (!Object.keys(fields).length) return;
      await commands.metaSet(imgid, fields);
      patchImage(imgid, { metadata: { ...text, ...fields } });
      if (session.current?.imgid === imgid) setMetaText((t) => (t ? { ...t, ...fields } : t));
    } catch (e) {
      setStatus(t("app.status.error", { error: metadataErrorText(e) }));
    }
  };
  const setPhotoKeywords = (add: string[], remove: string[]) => {
    if (inspectedId === undefined || (!add.length && !remove.length)) return;
    const selected = selectionRef.current;
    // Keep the original targets even as the keyword filter drops updated photos.
    const targets = ordinaryTargetIds(remove.length && selected.has(inspectedId)
      ? [...selected].filter((id) => { const entry = entryOf(id); return !!entry && canMark(entry); }) : [inspectedId]);
    return writeKeywords(targets, add, remove);
  };
  // each photo's own additions and removals: Keyword keepers writes through this too
  const writeKeywordChanges = async (changes: KeywordChange[]) => {
    const saved = Promise.allSettled(changes.map(async ({ id, add, remove }) => {
      const entry = entryOf(id);
      const list = entry && isVideo(entry)
        ? (await commands.videoMetadataSet(...videoIdentity(entry), { add_keywords: add, remove_keywords: remove })).keywords
        : await commands.keywordsSet(id, add, remove);
      return [id, list] as const;
    }));
    pendingSearchMetadata.current.add(saved);
    const results = await saved;
    pendingSearchMetadata.current.delete(saved);
    const updated = new Map(results.flatMap(r => r.status === "fulfilled" ? [r.value] : []));
    if (updated.size) {
      for (const [id, list] of updated) {
        const cleared = clearedMetadataFields(entryOf(id) ?? {}, ["keywords"]);
        for (const edits of folderEdits.current) edits.patch(id, { keywords: list, ...cleared });
      }
      const withKeywords = (image: ImageEntry) => {
        const list = updated.get(image.imgid);
        return list ? {
          ...image,
          keywords: list,
          ...clearedMetadataFields(image, ["keywords"]),
        } : image;
      };
      updateImages(imagesRef.current.map(withKeywords));
      setOpenCell((image) => image ? withKeywords(image) : image);
      const inspected = inspectedIdRef.current;
      const list = inspected === undefined ? undefined : updated.get(inspected);
      if (list && inspected !== undefined) setKeywordsFor(inspected, list);
      const added = changes.flatMap((change) => change.add);
      if (added.length) setKnownKeywords((k) => [...new Set([...k, ...added])].sort((a, b) => a.localeCompare(b)));
    }
    const failure = results.find(r => r.status === "rejected");
    if (failure) setStatus(t("app.status.error", { error: metadataErrorText(failure.reason) }));
    return results;
  };
  const writeKeywordChangesRef = useRef(writeKeywordChanges);
  writeKeywordChangesRef.current = writeKeywordChanges;
  const writeKeywords = async (targets: number[], add: string[], remove: string[]) => {
    await writeKeywordChanges(targets.map((id) => ({ id, add, remove })));
  };

  const pendingPicks = useRef(new Set<number>());
  const togglePick = async (photos: ImageEntry[]) => {
    const local = photos.filter(canMark);
    const pending = pendingPicks.current;
    if (!local.length || local.some((photo) => pending.has(photo.imgid))) return;
    const picked = local.every(isPicked);
    const ids = local.filter((photo) => isPicked(photo) === picked).map((photo) => photo.imgid);
    for (const id of ids) pending.add(id);
    try {
      await writeKeywords(ids, picked ? [] : [PICK_KEYWORD], picked ? [PICK_KEYWORD] : []);
    } finally {
      for (const id of ids) pending.delete(id);
    }
  };
  togglePickRef.current = (photo) => void togglePick(dragSet(photo));
  const applyMark = (targets: ImageEntry[], mark: PhotoMark) => {
    if (!targets.length) return;
    if (mark.type === "pick") { void togglePick(targets); return; }
    const edits = markEdits(targets, mark);
    patchImages(new Map(edits.map(({ imgid, fields }) => [imgid, fields])));
    for (const { imgid, fields } of edits) void setMeta(imgid, fields, null);
  };
  // the bottom bar's photos: the grid's selection, and in the editor those the
  // rating keys take, so the open photo counts even when a filter or a stack hides it
  const barMarkTargets = markTargets(!grid && currentEntry ? markScope(currentEntry, images, selection)
    : shown.filter((photo) => selection.has(photo.imgid)), partners);

  // which side panels float (auto-hide) and which take their space
  const floating: Pins = {
    left: autoHide && !touring && !preview && layout.left && !pins.left,
    right: autoHide && !touring && !preview && rightPanelOpen && !pins[rightPanel],
    strip: autoHide && !touring && !preview && layout.strip && !pins.strip && !grid,
  };
  floatingRef.current = floating;
  const folderTotal = useMemo(() => {
    if (immich || reading) return null;
    if (!versionGroups.length) return images.length;
    // the whole folder's stacks, whatever the filters show
    return buildStackView(images, originalPartners(versionGroups), expandedStacks).shown.length;
  }, [immich, reading, versionGroups, expandedStacks, images]);
  const renderFind = () => <>
    <div className="panel-head">
      <h1>{t("app.library.title")}</h1>
      <div className="head-tools">
        <LibraryLayoutToggle value={libraryLayout} onChange={(mode) => {
          changeLibraryLayout(mode);
          setLibraryLayout(mode);
        }} />
        <button type="button" className={`tool library-timeline${newest ? " on" : ""}`} disabled={!inDateOrder}
                aria-label={t("library.timeline.name")} aria-pressed={newest}
                title={t(!inDateOrder ? "library.timeline.unavailable" : timeline ? "library.timeline.hide" : "library.timeline.show")}
                onClick={() => { changeTimeline(!timeline); setGridTimeline(!timeline); }}><TimelineIcon /></button>
        <button type="button" className="tool library-stats"
                aria-label={t("stats.open.library")} title={t("stats.open.library")}
                onClick={() => openStats(null)}><StatsIcon /></button>
        {pinButton("find")}
      </div>
    </div>
    <div className="library-right-panels">
      <CullingPanel disabled={!hasCullingPhotos}
        onPreview={() => window.dispatchEvent(new CustomEvent("grid-culling-open", { detail: {} }))}
        expanded={cullingExpanded} onToggle={(alt) => toggleLibraryPanel("culling", alt)}
        autoCull={{
          enabled: canCull, onReview: () => showCullingRef.current(),
          saved: savedReview ? { done: savedReview.done, total: savedReview.total } : null,
          onResume: () => { if (savedReview) { showPlan(savedReview.plan); setSavedReview(null); } },
          left: {
            folder: immich || statsResult || statsOpen ? null : folder, includeSub, roots: indexUi.roots, resuming,
            busy: cullBusy || resuming !== null,
            onResume: (c) => { void resumeCull(c); }, onShowFolder: (d) => { void showCullFolder(d); },
            onDiscard: (id) => { void discardUnfinished(id); },
          },
          ask: cullAsk, refresh: () => { void refreshCullScopeRef.current(); },
          watch: `${folder ?? ""}|${selection.size}|${shown.length}`,
          clipReady, clipMissing: cullMissing, onSetUpClip: () => { setPrefsCard("local-search"); setPrefsOpen("general"); },
          subjectReady: cullModels?.subject ?? null, eyesReady: cullModels?.eyes ?? null,
          onSetUpModels: () => { setPrefsCard("ai-models"); setPrefsOpen("general"); },
          onRun: (st) => { void runCullFor(st); },
        }} />
      <FindPanel state={find} onChange={changeFindFromPanel} images={images} immichAvailable={!!immichBase}
                smart={smartAvailable(clipReady, !!immichBase, remoteClip)}
                clipTip={clipTipVisible(clipKnown, clipReady, clipTipGone, allRemoteClip) ? {
                  onSetUp: () => { setPrefsCard("local-search"); setPrefsOpen("general"); },
                  onDismiss: () => { setClipTipGone(true); try { settings.set("immage.findClipTipDismissed", "1"); } catch { /* kept for this session */ } },
                } : undefined}
                count={immich?.busy ? null : cells.length} total={folderTotal} busy={!!immich?.busy}
                notes={[skipShown ? skippedNote(reach(immichForm, !!immichBase)) : null].filter((k): k is string => !!k).map((k) => t(k))}
                saved={<SavedMenu current={checkedSavedId} onApply={applySaved}
                                  button={<>{t("library.find.saved.load")}<ChevronDown size={12} strokeWidth={1.8} /></>}
                                  onManage={() => setManageSaved(true)} />}
                savedLine={savedNow ? <SavedLine saved={savedNow} state={find}
                                                 onUpdate={() => updateSaved(savedNow.id, find)}
                                                 onSaveNew={() => setSaveDialog(true)} onDetach={() => setSavedId(null)} /> : undefined}
                onSaveNew={() => setSaveDialog(true)}
                panelExpanded={findPanelExpanded} onPanelToggle={(alt) => toggleLibraryPanel("find", alt)} />
    </div>
  </>;
  const docked = { left: layout.left && !floating.left, right: rightPanelOpen && !floating.right };

  // the selection follows the open photo when it moves outside it (the
  // arrow keys), and keeps to the photos still listed
  const currentImgid = currentEntry?.imgid;
  useEffect(() => {
    if (currentImgid === undefined || gridRef.current) return;
    setSelection((old) => (old.has(currentImgid) ? old : new Set([currentImgid])));
  }, [currentImgid]);
  // a photo whose id changes (a refresh, a rename) stays selected, found by
  // its path and version; photos no longer listed leave the selection. Geotag
  // deliberately selects exact versions outside the filtered/stacked grid.
  useEffect(() => {
    const reconciliation = mapOpen && mapMode === "geotag" ? images : shown;
    const r = followSelection(reconciliation, selectionRef.current, pickAnchor.current, followed.current, Date.now());
    followed.current = r.followed;
    if (!r.changed) return;
    pickAnchor.current = r.anchor;
    setSelection(r.selection);
  }, [shown, images, mapOpen, mapMode, selection]);

  const [infoMode, setInfoMode] = useState(loadInfoMode);
  useEffect(() => { try { settings.set(INFO_MODE_KEY, String(infoMode)); } catch { /* not kept */ } }, [infoMode]);
  const fileName = current ? baseName(current.path) : null;
  const fileDir = current ? current.path.slice(0, current.path.length - (fileName?.length ?? 0) - 1) : null;
  // the folder tree opens down to the open photo's folder, once for each
  // folder it comes from, so one the user closes again stays closed
  const photoDir = current && !immich ? parentDir(current.path) : null;
  const openDownTo = (dir: string, root: string | undefined) => {
    if (!root) return;
    const want: string[] = [];
    for (let d = parentDir(dir); within(d, root); d = parentDir(d)) {
      want.push(d);
      if (d === root || parentDir(d) === d) break;
    }
    const open = expandedRef.current;
    if (want.every((d) => open.has(d))) return;
    setExpandedTo(new Set([...open, ...want]));
  };
  useEffect(() => {
    if (photoDir) openDownTo(photoDir, foldersRef.current.find((r) => within(photoDir, r)));
  }, [photoDir]);   // eslint-disable-line react-hooks/exhaustive-deps
  // the folder the tree marks as shown. unfolding the card opens the tree down to
  // it, and FolderTree scrolls to it; at launch the tree stays as it was left
  const treeFolder = statsOpen ? statsFolder : immich ? null : folder;
  const foldersWereOpen = useRef(foldersOpen);
  useEffect(() => {
    const unfolded = foldersOpen && !foldersWereOpen.current;
    foldersWereOpen.current = foldersOpen;
    const dir = unfolded ? unfoldTarget(treeFolder, photoDir) : null;
    if (!dir) return;
    const root = listedRoots.find((r) => within(dir, r));
    unfoldDrive(root);
    openDownTo(dir, root);
  }, [foldersOpen]);   // eslint-disable-line react-hooks/exhaustive-deps

  const tetheringCard = (id: TetheringSection) => ({
    open: tetheringOpen.has(id),
    onToggle: (alt: boolean) => setTetheringOpen(old => {
      const solo = focusMode ? !alt && !old.has(id) : alt;
      if (solo) return new Set<TetheringSection>(old.has(id) && old.size === 1 ? [] : [id]);
      const next = new Set(old);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    }),
  });
  const negativePanelEl = (
        <NegativePanel rollCount={selection.size} onCalibrateRoll={() => void calibrateRoll()} embedded={rightMode !== "negative"} raw={session.current?.raw ?? true} wbPicking={picking} onWbAuto={() => { setPicking(false); void startWB(null); }}
                       onWbPick={() => { setNegPick(null); setPicking(!pickingRef.current); }} cropping={cropping} onCrop={() => (cropping ? leaveCrop(true) : enterCrop())} fineColorChanged={advancedEdited(negAdvancedIds(values), values, session.current?.neutral ?? {})}
                       rollControls={rollSession && (rollSession.calibration || showReferenceSetup) && <>
                         <div role="status">{rollSession.calibration && <p className="note-plain">{t(isReference(rollSession.calibration)
                           ? "app.shooting.referenceFrame" : "app.shooting.calibrationReference", {
                           name: baseName(rollSession.calibration.reference),
                         })}</p>}</div>
                         {referenceNeeds.length > 0 && <div className="note-plain" data-reference-needs>
                           {t("app.shooting.referenceNeeds", { save: t("app.shooting.saveReference") })}
                           <ol>{referenceNeeds.map((need) => <li key={need}>{need === "border"
                             ? t("app.shooting.referenceNeedsBorder", {
                                 section: t("fields.negative.borderArea"), pick: t("fields.negative.pickFilmBorder"),
                               })
                             : need === "area"
                               ? t("app.shooting.referenceNeedsArea", {
                                   section: t("fields.negative.borderArea"), pick: t("fields.negative.pickPhotoArea"),
                                 })
                               : t("app.shooting.referenceNeedsCrop", { crop: t("fields.negative.cropStraighten") })}
                           </li>)}</ol>
                         </div>}
                         <div className="neg-step">
                           {rollSession.calibration && <button className="btn small"
                             disabled={negBusy || !!negPick} onClick={() => {
                               const cal = rollSession.calibration;
                               if (cal) void negPicked("border", cal.border ?? NEG_AREA, false, cal, cal.area);
                             }}>{t("app.shooting.applyCalibration")}</button>}
                           {showReferenceSetup && <button className="btn small primary"
                             disabled={negBusy || !!negPick || !currentCalibration || referenceNeeds.length > 0}
                             onClick={() => { if (currentCalibration) shootingSessions.calibrate(rollSession.id, currentCalibration); }}>
                             {t("app.shooting.saveReference")}
                           </button>}
                         </div>
                       </>}
                       footer={<PositiveFooter format={positiveFormat} exporting={positiveExporting} disabled={negBusy || !!negPick}
                                 onFormat={(f) => { setPositiveFormat(f); storeNegativeExportFormat(f); }}
                                 onExport={() => exportPositive("negative")} onTurnOff={negTurnOff}
                                 turnOffLabel="Turn Off Conversion"
                                 turnOffTitle="the photo back as a negative, with Basic's tools as they were" />} photo={session.current} values={values} disabled={!current} converted={values.neg_on === 1} picking={negPick}
                       busy={negBusy} hasArea={!!negArea} note={negNote} onPick={setNegPick}
                       onResetColor={() => changeMany(["wbl", "wbh"].flatMap((k) => ["r", "g", "b"]
                         .map((c): [string, number] => [`neg_${k}_${c}`, 1])), "Reset Color")}
                       renderControl={(id, options) => {
                         const c = { ...controlById.get(id)!, ...(options ? { options } : {}) };
                         const profile = id === "neg_input_profile" || id === "neg_working_profile";
                         const props = { control: c, value: values[id] ?? c.neutral ?? 0,
                                         neutral: session.current?.neutral[id] ?? c.neutral ?? 0,
                                         disabled: !current || negBusy || (profile ? !options?.length : id !== "neg_film" && values.neg_on !== 1),
                                         values, onChange: (v: number) => {
                                           if (id === "neg_film") negFilm(v);
                                           else {
                                             change(c, v);
                                             if (profile) {
                                               storeNegProfile(id === "neg_input_profile" ? "input" : "working", v);
                                               setNegPick(null); setNegArea(null); setNegBorder(null);
                                               setNegNote(t("app.negative.profileChanged"));
                                             }
                                           }
                                         } };
                         return c.kind === "choice" ? <Choice key={id} {...props} /> : <Slider key={id} {...props} />;
                       }} />
  );
  const matchingDestination = !shootingSessions.active || shootingSessions.active.destination === folder;
  const tetherCaptureReady = rightOpen && !!folder && captureAvailable && captureFolder === folder
    && captureReady && matchingDestination && !!cameraRef;
  const captureWatchRow = folder && captureAvailable && matchingDestination
    ? <div className="capture-watch">
        <span className={`capture-watch-dot${captureFolder && captureReady ? " on" : ""}`} aria-hidden="true" />
        <div className="capture-watch-text">
          <div className="capture-watch-title" role="status">{t(captureFolder
            ? captureReady ? "app.tethering.watchOn" : "app.tethering.watchStarting"
            : "app.tethering.watchOff")}</div>
          <div className="tethering-destination">{t(captureFolder ? "app.tethering.watchOnHint" : "app.tethering.watchOffHint")}</div>
        </div>
        <button className="btn" data-capture-watch
          aria-label={t(captureFolder ? "app.tethering.watchTurnOffLabel" : "app.tethering.watchTurnOnLabel")}
          disabled={omShooting || resumingShooting}
          onClick={() => {
            setCaptureReady(false);
            setCaptureFolder(captureFolder ? null : folder);
          }}>
          {t(captureFolder ? "app.tethering.watchTurnOff" : "app.tethering.watchTurnOn")}
        </button>
      </div>
    : <div>{t(matchingDestination ? "app.library.tetheringFolder" : "app.tethering.resumeDestination")}</div>;
  // the Session card's reference frame line: every later shot is converted
  // with it; without one, how to set it
  const sessionReference = shootingSessions.active?.calibration;
  const referenceEntry = isReference(sessionReference)
    ? images.find((i) => i.path === sessionReference.reference && !i.version) : undefined;
  const filmReferenceRow = shootingSessions.active && (isReference(sessionReference)
    ? <div className="tethering-reference" data-film-reference>
        <div className="tethering-destination" title={sessionReference.reference}>
          {t("app.shooting.referenceFrame", { name: baseName(sessionReference.reference) })}
        </div>
        <div className="neg-step">
          <button className="btn small" disabled={!referenceEntry || omShooting}
            onClick={() => { if (referenceEntry) void openTetheredCapture(referenceEntry, true); }}>
            {t("app.shooting.openReference")}
          </button>
          <button className="btn small" disabled={omShooting} onClick={() => {
            const id = shootingSessions.active?.id;
            if (!id) return;
            setExclusive({ title: t("app.shooting.clearReferenceTitle"), body: t("app.shooting.clearReferenceBody"),
                           go: () => shootingSessions.clearCalibration(id) });
          }}>{t("app.shooting.clearReference")}</button>
        </div>
      </div>
    : <p className="note-plain" data-film-reference>
        {t(sessionReference ? "app.shooting.referenceOutdated" : "app.shooting.referenceHint")}
      </p>);
  const renderTetheringCards = (camera: React.ReactNode) => <>
    <TetheringCard title={t("app.library.omCamera")} {...tetheringCard("camera")}>
      {otherCamerasSupported && <SegmentedControl
        wrap
        label={t("app.tethering.cameraSource")}
        value={cameraSource}
        disabled={omShooting}
        onChange={setCameraSource}
        options={[
          { value: "om", label: t("app.tethering.omSource") },
          { value: "gphoto", label: t("app.tethering.gphotoSource") },
        ]}
      />}
      {gphotoActive && <>
        {gphotoDevices.length > 0 && <select className="select" aria-label={t("app.library.omCamera")}
          value={gphotoDevice ? gphotoSelection : ""} disabled={omShooting || gphotoStatus === "scanning"}
          onChange={event => setGphotoSelection(event.target.value)}>
          <option value="" disabled>{t("app.tethering.gphotoChoose")}</option>
          {gphotoDevices.map(device => <option key={gphotoDeviceKey(device)} value={gphotoDeviceKey(device)}>
            {gphotoDevices.some(other => other.model === device.model && other.port !== device.port)
              ? t("app.tethering.gphotoDevice", device) : device.model}
          </option>)}
        </select>}
        <button type="button" className="btn small" disabled={omShooting || gphotoStatus === "scanning"}
          onClick={() => {
            setGphotoStatus("scanning");
            setGphotoScan(scan => scan + 1);
          }}>{t("app.tethering.gphotoRefresh")}</button>
        {gphotoStatus === "scanning" && <div role="status">{t("app.tethering.gphotoScanning")}</div>}
        {gphotoStatus === "ready" && gphotoDevices.length === 0 && <div role="status">{t("app.tethering.gphotoAbsent")}</div>}
        {gphotoStatus === "error" && <div role="status">{t("app.tethering.gphotoFailed")}</div>}
      </>}
      {!gphotoActive && omTransport === "wifi" && (!omCamera.ready ? <div role="status">{t("prefs.tethering.loading")}</div>
        : !omCamera.pairing && <div>{t("app.tethering.pairingNeeded")}</div>)}
      {cameraRef && !tetherCaptureReady && <div>{t("app.tethering.captureUnavailable")}</div>}
      {camera}
    </TetheringCard>
    {filmCard && <TetheringCard title={t("app.tethering.film")} {...tetheringCard("film")}>
      {negativePanelEl}
    </TetheringCard>}
  </>;

  const hasCurrent = !!current;
  const toneToolsEl = useMemo(() => (
    <div className="tone-tools">
      <button className="btn small" disabled={!hasCurrent || values.neg_on === 1}
              title={t(values.neg_on === 1 ? "app.tone.negativeHint"
                : values.tm_mode === 1 ? "app.tone.agxHint" : "app.tone.basicHint")}
              onClick={() => void runAutoTone()}>{t("app.action.auto")}</button>
    </div>
  ), [hasCurrent, values.neg_on, values.tm_mode]);
  const denoiseImgid = session.current?.imgid ?? null;
  const denoiseRaw = session.current?.raw ?? false;
  const aidnProfiled = (values.nr_luminance ?? 0) > 0 || (values.nr_color ?? 0) > 0;
  const denoiseToolsEl = useMemo(() => (<>
    {aidnEdit && (
      <AiDenoiseStatus imgid={denoiseImgid} on={values.aidn_on === 1} profiled={aidnProfiled} />
    )}
    {aidnDng && session.current && !denoiseRaw ? !aidnEdit && <div className="note-plain">{t("app.denoise.rawOnly")}</div>
    : aidnRemote
      ? <div className="denoise-tools">
          <button className="btn small" disabled={aiBusy || denoiseRunning || !!moveDialog || !!folderMoveDialog}
                  onClick={() => void saveImmichForDenoise(currentEntry!)}>{t("app.denoise.saveLocal")}</button>
          <span className="note-plain">{t("app.denoise.saveLocalHint")}</span>
        </div>
    : (
      <div className="denoise-tools">
        <button className="btn small" disabled={!hasCurrent || aiBusy || denoiseRunning || generativeBusy || recipeLoading}
                title={denoiseRunning ? t("app.denoise.running") : undefined}
                onClick={openDenoise}>{t("app.denoise.action")}</button>
        <span className="note-plain">{t(aidnDng ? "app.enhance.denoiseHint" : "dialogs.denoise.inplaceHint")}</span>
      </div>
    )}
  </>), [aidnEdit, denoiseImgid, values.aidn_on, aidnProfiled, aidnDng, denoiseMode, denoiseRaw, aidnRemote, hasCurrent, aiBusy, denoiseRunning, generativeBusy, recipeLoading, !!moveDialog, !!folderMoveDialog]);
  const wbAsShotTemp = session.current?.neutral.temp;
  const wbAsShotTint = session.current?.neutral.tint;
  const wbToolsEl = useMemo(() => (
    <WBTools values={{ temp: values.temp, tint: values.tint }}
             asShot={wbAsShotTemp !== undefined && wbAsShotTint !== undefined ? { temp: wbAsShotTemp, tint: wbAsShotTint } : null}
             picking={picking} disabled={!hasCurrent || values.bw_mode === 1} negative={values.neg_on === 1}
             onPick={() => setPicking(!pickingRef.current)}
             onAuto={() => void startWB(null)}
             onPreset={(wb) => changeMany([["temp", wb.temp], ["tint", wb.tint]])} />
  ), [values.temp, values.tint, wbAsShotTemp, wbAsShotTint, picking, hasCurrent, values.bw_mode, values.neg_on]);
  const hslPicking = hslPick?.scope === "global" ? hslPick.mode : null;
  const hslPinned = globalCustomHslActive && hslRangePinned;
  const customHslProp = useMemo(() => ({
    colors: customHsl,
    activeIndex: customHslIndex,
    picking: hslPicking,
    rangePreviewPinned: hslPinned,
    onSelectIndex: setCustomHslIndex,
    onChange: (colors: typeof customHsl) => editCustomHsl(colors),
    onPick: (mode: typeof hslPicking) => {
      const curIdx = Math.min(customHslIndex, Math.max(0, customHsl.length - 1));
      startHslPick("global", mode, mode === "repick" ? curIdx : undefined);
    },
    onPreviewToggle: toggleHslRange,
    onRangeHover: hoverHslRange,
    onTabActive: setHslCustomTabOpen,
  }), [customHsl, customHslIndex, hslPicking, hslPinned]);
  const lookSizeVal = lookViewSize();
  const lookAspectVal = full.current ? full.current.w / full.current.h : 0;
  const moodHost = {
    session: () => session.current,
    runAi: (model: string, working: string, run: () => Promise<ObjectShape["paths"]>, done: (paths: ObjectShape["paths"]) => void) =>
      runAi(model, working, run, done),
    changeMany: (entries: [string, number][], label?: string, gesture?: number) => changeMany(entries, label, gesture),
    step: (label: string, run: () => void) => {
      record(["mood_subject"], label);
      holdRecord.current = true;
      try { run(); } finally { holdRecord.current = false; }
    },
    syncMasks: () => syncMasks(),
    status: (text: string) => setStatus(text),
  };
  const mood = useMoodSubject(moodHost, aiBusy);
  // the Mood picker's box is placed over the photo when it appears
  useEffect(() => {
    if (mood.picking || mood.flash) placeLayers();
  }, [mood.picking, mood.flash]); // eslint-disable-line react-hooks/exhaustive-deps
  const lookViewProp = useMemo(() => ({
    size: lookSizeVal,
    aspect: lookAspectVal,
    show: (paint: PadPaint | null, dropped?: boolean) => lookShow(paint, dropped),
    resumeBase: () => resumeBase(),
  }), [lookSizeVal, lookAspectVal]);

  return (
    <CheckerViewer.Provider value={{ host: current && !grid && !cropping && !preview && !before && !holding
      && !sheet && !cellsPage && baMode === "off" && compare === null ? checkerHost : null,
      active: checkerActive, setActive: setCheckerActive, photo: current }}>
    <div className={`window${preview ? " preview" : ""}`} data-module-choices={JSON.stringify(Object.fromEntries(Object.entries(values).filter(([id]) => id.startsWith("mod_"))))}>
    {/* the photos are being written: nothing is clicked or typed meanwhile,
        and the progress is the activity line under the photo */}
    {pasting && <div className="batch-busy" data-batch-paste="busy" aria-busy="true" aria-label={t("app.action.pasting")}
      onKeyDownCapture={e => { e.preventDefault(); e.stopPropagation(); }} tabIndex={-1} ref={el => el?.focus()} />}
    {grid && !statsOpen && <GridCulling key={folder ?? "remote"} images={lightboxList ?? shown} scope={lightboxScope} allImages={images}
      keywordScope={ordinaryPhotoScope} covers={partners} selection={selection}
      anchor={pickAnchor.current}
      thumbnail={id => loader.current?.get(id)}
      activeEditorId={session.current?.imgid}
      revisionOf={id => pasteRevisions.current.get(id) ?? 0}
      refreshPending={id => loader.current?.refreshPending(id) ?? false}
      prepare={async id => { if (session.current?.imgid === id) await session.current.saveForPreview(); }}
      onEdit={(i) => { setGrid(false); void openEntry(i); }} onMeta={(i, fields) => void setMeta(i.imgid, fields)}
      onTogglePick={(photos) => void togglePick(photos)}
      onKeywords={(id, list) => {
        patchImage(id, {
          keywords: list,
          ...clearedMetadataFields(entryOf(id) ?? {}, ["keywords"]),
        });
        if (id === inspectedId) setKeywordsFor(id, list);
        // new words are suggested at once: the known ones are read only once
        setKnownKeywords((k) => list.every((w) => k.includes(w)) ? k
          : [...new Set([...k, ...list])].sort((a, b) => a.localeCompare(b)));
      }}
      onCullChanges={applyCullChanges} onShortcuts={() => setShortcutsOpen(true)} closeSignal={lightboxClose} />}
    {grid && !statsOpen && cull.plan && <CullMenus />}
    {grid && !statsOpen && cull.plan && <CullDialogs />}
    {/* the window's title bar is hidden (tauri.conf.json); this strip moves
        the window and leaves room for the traffic lights */}
    {/* full screen has no traffic lights to hold, and the photo wants the room */}
    {!fullscreen && <div className={`titlebar${!IS_MAC ? " with-menus" : ""}`} data-tauri-drag-region><span data-tauri-drag-region>Immage</span>{!IS_MAC && <MenuBar menus={otherMenus} disabled={disabledMenuActions} onAction={runMenuAction} />}</div>}
    {booksOpen && <div className="books-slot" style={{ top: fullscreen ? 0 : 34 }}>
      <Suspense fallback={null}>
        <BooksView request={bookRequest} show={bookShow} onClose={() => { booksOpenRef.current = false; setBooksOpen(false); setBookRequest(null); setBookShow(null); }}
                   onLearnMore={() => menuActionsRef.current["user-guide"]?.()}
                   inView={() => {
                     const sel = selectionRef.current;
                     const pool = shownRef.current.filter((i) => !isVideo(i) && !i.indexOnly && !i.remote);
                     const picked = pool.filter((i) => sel.has(i.imgid));
                     const list = picked.length ? picked : pool;
                     return { photos: bookPhotos(list), title: folderRef.current ? baseName(folderRef.current) : "", seq: Date.now() };
                   }} />
      </Suspense>
    </div>}
    <div className={`app${sliding ? " sliding" : ""}`} inert={booksOpen || undefined} style={{
      gridTemplateColumns: preview ? "0px 0px minmax(0, 1fr) 0px 0px 0px 0px"
        : `${docked.left ? layout.leftWidth : 0}px ${docked.left ? 8 : 0}px minmax(0, 1fr)`
          + ` ${docked.right ? 8 : 0}px ${docked.right ? rightWidth : 0}px 8px 44px`,
    }}>
      <div className={`slot left-slot${layout.left ? "" : " closed"}${floating.left ? " floating" : ""}`
                      + `${floating.left && revealed.left ? " revealed" : ""}`}>
      <aside className="left" ref={leftAside} style={{ width: layout.leftWidth }}>
        {/* The grid hides the Navigator but keeps its canvas mounted for
            the photo preview and Denoise dialog. The pin stays accessible. */}
        {grid && <div className="panel-head left-head"><div className="head-tools">
          {pinButton("left")}
        </div></div>}
        <div style={{ display: grid ? "none" : "contents" }}>
        <Navigator thumb={navThumb} zoom={zoom} placement={placement} disabled={!current}
                   tools={!grid && pinButton("left")}
                   onZoom={(z) => { if (z !== "fit" && z !== "half") navZoom.current = z; setZoom(z); }}
                   onPan={(x, y, done) => {
                     center.current = clampViewCenter({ x, y });
                     placeLayers();
                     if (done) { updatePlacement(); session.current?.requestRender(); }
                   }} />
        </div>
        {/* the Navigator, or the grid's header row, holds the top-right tools, so only the cards below it scroll */}
        <div className="left-scroll" ref={leftScroll}>
        {/* these act on the photos of the grid, which Statistics covers */}
        <div style={{ display: statsOpen ? "none" : "contents" }}>
        <EditingPresets entries={editingEntries} grid={grid} presetPick={editingPresetPick} targetCount={editingPresetTargets.length}
                        targetLabel={!grid && editingPresetTargets.length ? t("editingPresets.openPhoto") : undefined}
                        canCreate={!grid && !!session.current && !cropping}
                        open={editingPresetsOpen} onToggle={(alt) => toggleLeft("editingPresets", alt)}
                        onCreate={() => setNewPreset("plain")} onApply={applyEditingPreset}
                        onHover={(entry) => {
                          // only the open photo, never a grid selection; a preset that needs lens
                          // or module choices is not shown half done
                          const p = entry && !grid && entry.source === "editing" && !entry.lensName
                            ? [...BUILTIN_PRESETS, ...presets].find(({ id }) => id === entry.id) : null;
                          if (p && !p.modulePresets?.length) hoverTile(`p:${p.id}`);
                          else if (hoverFrom.current === "tiles") hoverTile(null);
                        }}
                        onPick={() => setEditingPresetPick(undefined)}
                        onManage={grid ? undefined : () => { setManageEditingPresets(true); showRight("presets", true); }}
                        targetIdentity={editingPresetTargets.map(({ imgid }) => imgid).join(",")}
                        amount={!grid && amount ? { name: amount.name, value: amount.value } : undefined}
                        onAmount={changeAmount} />
        <MetadataPanel image={inspectedEntry} text={metaText}
                       editableLens={metadataBatchTargets.length > 0}
                       batch={metadataBatchTargets.length > 1 ? metadataBatchTargets : []}
                       onBatchText={(field, value) => setMetadataForSelection(metadataBatchTargets, field, value)}
                       onBatchMeta={(fields) => inspectedEntry && rateSelection(inspectedEntry, fields)}
                       onBatchLocation={setLocationForSelection}
                       onLocationSaved={(location) => inspectedEntry && localPhoto(inspectedEntry) && patchImage(inspectedEntry.imgid, {
                         location,
                         ...clearedMetadataFields(inspectedEntry, ["location"]),
                       })}
                       onCaptureTime={() => { if (inspectedEntry && localPhoto(inspectedEntry)) {
                         const base = ordinarySelectedPhotos({ from: inspectedEntry, selection: selectionRef.current });
                         startCaptureAdjustment(withPartners(base), inspectedEntry);
                       } }}
                       open={leftOpen.has("metadata")} onToggle={(alt) => toggleLeft("metadata", alt)}
                       onMeta={(fields) => inspectedEntry && canMark(inspectedEntry) && setMeta(inspectedEntry.imgid, fields)}
                       onText={(field, value) => {
                         if (!inspectedEntry || !localPhoto(inspectedEntry)) return;
                         setMetaText((t) => (t ? { ...t, [field]: value } : t));
                         const metadata = imagesRef.current.find((i) => i.imgid === inspectedEntry.imgid)?.metadata
                           ?? inspectedEntry.metadata ?? metaText;
                         void setMeta(inspectedEntry.imgid, { [field]: value }, { metadata: { ...metadata, [field]: value } });
                       }} />
        <KeywordingPanel keywords={keywords} loading={inspectedId !== undefined && keywords === null} known={knownKeywords}
                         open={leftOpen.has("keywording")} onToggle={(alt) => toggleLeft("keywording", alt)}
                         suggest={{
                           photos: inspectedEntry && inspectedId !== undefined && keywords ? [{
                             id: inspectedId, path: inspectedEntry.path, version: inspectedEntry.version ?? 0,
                             datetime: inspectedEntry.exif.datetime, keywords,
                             analyzable: localPhoto(inspectedEntry) && !inspectedEntry.indexOnly,
                           }] : [],
                           all: images,
                           onAccept: (name) => void setPhotoKeywords([name], []),
                         }}
                         onAdd={(names) => void setPhotoKeywords(names, [])}
                         onRemove={(name) => void setPhotoKeywords([], [name])} />
        {facesAvailable && <PeopleCard path={inspectedEntry && !isRemote(inspectedEntry) ? inspectedEntry.path : null}
                                       open={leftOpen.has("people")} onToggle={(alt) => toggleLeft("people", alt)}
                                       overlay={showFaces} onOverlay={setShowFaces} selected={faceSel} onSelect={setFaceSel} />}
        </div>
        {/* a card as Metadata and Keywording are, open until folded, and
            kept as it was left */}
        <div className="panel folders-panel" data-tour="folders">
          <PanelHead title={t("app.library.folders")} open={foldersOpen} onToggle={(alt) => toggleLeft("folders", alt)}>
            {!foldersOpen && <SectionStatus {...indexUi.status} />}
            <PanelAction label={t("app.library.refreshFolders")}
                         onClick={() => {
                           setFolderRefresh((n) => n + 1);
                           if (folder) void showFolder(folder, true);
                         }}><RefreshIcon /></PanelAction>
          </PanelHead>
          <Collapse open={foldersOpen}>
            <div className="folders-body">
              <label className="sub-toggle" title={t("app.library.includeSubfoldersHint")}>
                <span>{t("app.library.includeSubfolders")}</span>
                <input type="checkbox" className="switch" checked={includeSub} onChange={(e) => {
                  const on = e.target.checked;
                  setIncludeSub(on);
                  storeIncludeSubfolders(on);
                  includeSubRef.current = on;
                  if (folder) void showFolder(folder);
                }} />
              </label>
              {indexUi.totals && <div className="idx-summary">
                <SegmentedControl
                  className="idx-view"
                  label={t("catalog.list.show")}
                  value={indexOnly ? "only" : "all"}
                  onChange={(v) => showIndexOnly(v === "only")}
                  options={[
                    { value: "all", label: t("catalog.list.all") },
                    { value: "only", label: t("catalog.list.only") },
                  ]}
                />
                <span className="idx-total">{t("catalog.list.total", { n: indexUi.totals.folders, folders: formatNumber(indexUi.totals.folders),
                  photos: formatNumber(indexUi.totals.photos, indexUi.totals.photos > 99_999 ? { notation: "compact", maximumFractionDigits: 1 } : undefined) })}</span>
              </div>}
              {indexUi.roots.length === 0 && <p className="idx-empty">{t("catalog.empty")}</p>}
              <FolderTree roots={indexUi.roots} volumes={volumes} hostNames={hostNames} folded={foldedVolumes}
                          current={treeFolder} photo={photoDir} expanded={expanded} hidden={hidden}
                          refresh={folderRefresh} held={heldFolders.current} revealKey={folderRevealKey} transfer={folderTransfer}
                          onDropFolder={(source, dest, copy) => {
                            if (!folderMoveDialog && !moveDialog && !folderTransfer) askFolderMove(source, dest, copy);
                          }}
                          icon={<FolderIcon />} driveIcon={<DriveIcon />} networkIcon={<NetworkIcon />}
                          index={indexUi.index} onStats={openStats} offlineOpens={statsOpen}
                          onFold={(m) => {
                            const next = new Set(foldedVolumes);
                            if (next.has(m)) next.delete(m); else next.add(m);
                            setFoldedVolumes(next);
                            saveLibrary({ foldedVolumes: [...next] });
                          }}
                          onOpen={(d) => { if (statsOpenRef.current) { showStatsFolder(d); return; } void showFolder(d); setGrid(true); }}
                          onRemove={(d) => { if (!indexUi.askUnlist(d)) removeFolder(d); }}
                          onRemoveDrive={(list) => { removeRoots(list); indexUi.dropIndexed(list); }}
                          onError={setStatus}
                          onRenameHost={(host, name) => {
                            const next = { ...hostNames, [host]: name };
                            if (!name) delete next[host];
                            setHostNames(next);
                            saveLibrary({ hostNames: next });
                          }}
                          onToggle={(d) => {
                            const next = new Set(expanded);
                            if (next.has(d)) next.delete(d); else next.add(d);
                            setExpandedTo(next);
                          }} />
              <button className="folder add" onClick={addFolder}><span>{t("app.library.addFolder")}</span></button>
            </div>
          </Collapse>
        </div>
        <SavedFiltersPanel current={checkedSavedId} open={leftOpen.has("savedFilters")}
                           onToggle={(alt) => toggleLeft("savedFilters", alt)} onApply={applySaved}
                           immichServer={immichBase} prefsOpen={!!prefsOpen} find={find}
                           onAlbum={(id) => {
                             setSavedId(null);
                             setGrid(true);
                             changeFind(immichAlbumFind(id), true);
                           }} />
        {/* History is the open photo's edits: the Library grid has none to show */}
        {!grid && <HistoryPanel base={historyBase.filter((h) => !session.current?.deleted.has(instanceKey(h)))
                             .map((h) => {
                               const st = session.current?.moduleStates.get(instanceKey(h));
                               return st ? { ...h, enabled: st.enabled } : h;
                             })}
                      actionOf={historyAction} onChange={historyChange}
                      steps={[...undo.current.past, ...[...undo.current.future].reverse()].map((x) => x.label)}
                      at={undo.current.past.length} disabled={!current || cropping || !!pasting}
                      open={leftOpen.has("history")} onToggle={(alt) => toggleLeft("history", alt)}
                      onGo={(n) => {
                        const d = n - undo.current.past.length;
                        if (d) stepHistory(d < 0, Math.abs(d));
                      }}
                      onCompress={() => void compressHistory()} onTruncate={truncateHistory}
                      onStartOver={() => void startOver()}
                      snapshots={photoSnapshots} taking={!!current && taking === current.imgid} comparedId={comparedId}
                      onTake={() => void takeSnapshot()}
                      snapshotActions={{ onCompare: compareSnapshot, onRestore: (x) => void restoreSnapshot(x),
                                         onRename: renameTaken, onDelete: deleteSnapshot }} />}
        </div>
      </aside>
      </div>

      <Splitter axis="x" value={layout.leftWidth} min={220} max={560} hidden={!docked.left}
                onChange={(v) => setLayout((l) => ({ ...l, leftWidth: v }))} />
      <section className={`center${grid ? " library-grid" : ""}${statsOpen ? " stats-open" : ""}${peopleOn ? " people-open" : ""}${mapOpen && trip.large ? " map-open" : ""}`}>
        <main data-tour="viewer" className={`viewer zoom-${centeredZoom(zoom) ? "fit" : "in"}${picking || loupePicking || wbPicking ? " picking" : ""}${picking ? " wb-picking" : ""}${wbPointer && spotPick && !spaceHeld && !spaceDragging ? " spot-pointer-active" : ""}${wbPointer && picking && !spaceHeld && !spaceDragging ? " wb-pointer-active" : ""}${aiBusy ? " busy" : ""}${(spaceHeld || spaceDragging) && current && !centeredZoom(zoom) ? (spaceDragging ? " space-pan space-dragging" : " space-pan") : ""}${straightening || line || (shiftHeld && !rotateShown && !(compare !== null && spaceHeld) && !guiding && current && !grid && (cropping || (!masksMode && !healMode)) && !preview) ? " straightening" : ""}${cropping && cropReady && !preview && !guiding && !straightening && rotateUsable && (rotateShown || (!shiftHeld && !spaceHeld)) ? " crop-rotate" : ""}${canvasColor !== "dark" ? ` canvas-${canvasColor}` : ""}${baMode === "overlay" ? " hold-view" : ""}${optPreview?.kind === "gray" ? " gray-view" : ""}${sheet ? " print-view" : ""}`} ref={viewer}
              onPointerDownCapture={(e) => {
                // no second button starts anything while the photo is being turned
                if (rotateRef.current) { e.stopPropagation(); return; }
                if ((e.target as Element).closest(".om-live-view") || onSpacePanDown(e)) return;
                if (!(e.target as Element).closest(".checker-corner") && !onLoupePickDown(e)) onStraightenDown(e);
              }}
              onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
              onPointerCancel={() => { endRotate(); if (lineRef.current) clearStraighten(); }}
              onPointerLeave={() => { leaveProbe(); clearWbPointer(); }}>
          {wbBox && <div className="wb-area-box" style={wbBox} />}
          {wbPointer && (picking || spotPick) && !spaceHeld && !spaceDragging && (
            // Physical pointer coordinates apply in every writing direction.
            // A compositor transform avoids repaint trails over the photo layers.
            <div className={`wb-pointer${wbPointer.flipX ? " flip-x" : ""}${wbPointer.flipY ? " flip-y" : ""}`}
                 style={{ transform: `translate(${wbPointer.x}px, ${wbPointer.y}px)` }} aria-hidden="true">
              <PipetteIcon />
              {wbPointer.temp !== null && <span>{t("fields.wb.pointerTemperature", { temperature: formatNumber(wbPointer.temp, { maximumFractionDigits: 0 }) })}</span>}
            </div>
          )}
          {adjust.on && !adjustBlocked && <AdjustBar id={adjust.id} value={adjust.id ? values[adjustControl(adjust.id)?.id ?? adjust.id] ?? adjustControl(adjust.id)?.neutral ?? 0 : 0} values={values}
                                                     layer={adjustControl(adjust.id) ? shownLayer(adjustControl(adjust.id)!, values) : 0}
                                                     typed={adjust.typed} usable={!!adjust.id && adjustUsable(adjust.id)} />}
          {adjust.on && adjust.id && <style>{`.panels [data-control-id="${adjustControl(adjust.id)?.id ?? adjust.id}"] { outline: 1px solid var(--accent); outline-offset: 2px; border-radius: 4px; }`}</style>}
          {sheet && (
            <div className="print-sheet" data-print-page={`${printPage!.page.width}x${printPage!.page.height}`}
                 style={sheet.page}>
              {sheet.fits && <div className="print-area" style={{ left: sheet.area.left - sheet.page.left,
                                                                    top: sheet.area.top - sheet.page.top,
                                                                    width: sheet.area.width, height: sheet.area.height }} />}
            </div>
          )}
          {cellsSheet && cellsPage && (
            <div className="print-sheet" data-print-page={`${cellsPage.page.width}x${cellsPage.page.height}`}
                 data-print-cells={`${cellsPage.columns}x${cellsPage.rows}`} style={cellsSheet.page}>
              <div className="print-area" style={{ left: cellsPage.area.x * cellsSheet.k, top: cellsPage.area.y * cellsSheet.k,
                                                   width: cellsPage.area.width * cellsSheet.k,
                                                   height: cellsPage.area.height * cellsSheet.k }} />
              {cellsPage.slots.map((slot, n) => {
                const cell = cellsSheet.cells.find((c) => c.slot === slot);
                const k = cellsSheet.k;
                return (
                  <Fragment key={n}>
                    <div className={`print-cell${cell ? "" : " empty"}${slot.label ? " named" : ""}`} data-print-cell={cell?.photo.imgid}
                         style={{ left: slot.box.x * k, top: slot.box.y * k, width: slot.box.width * k, height: slot.box.height * k }}>
                      {cell && (cell.photo.imgid >= 0
                        ? <CellCanvas loader={loader.current ?? undefined} imgid={cell.photo.imgid} proof={proofApplied !== "off"} proofKey={proofApplied}
                                      pixels={Math.max(slot.box.width, slot.box.height) * k * (window.devicePixelRatio || 1)} />
                        : <ThumbCanvas loader={loader.current ?? undefined} imgid={cell.photo.imgid} />)}
                    </div>
                    {cell && slot.label && (
                      <div className="print-label" style={{ left: slot.label.x * k, top: slot.label.y * k,
                                                           width: slot.label.width * k, height: slot.label.height * k,
                                                           fontSize: LABEL_POINTS * 25.4 / 72 * k,
                                                           lineHeight: `${slot.label.height * k}px` }}>
                        {cell.photo.name}
                      </div>
                    )}
                  </Fragment>
                );
              })}
            </div>
          )}
          {cellsPage && cellsPage.pages > 1 && (
            <div className="print-pager" onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()}>
              <button aria-label={t("app.print.previousPage")} disabled={cellPageNo <= 0}
                      onClick={() => setSheetPageNo(cellPageNo - 1)}>‹</button>
              <span data-print-pager>{t("app.print.page", { page: cellPageNo + 1, total: cellsPage.pages })}</span>
              <button aria-label={t("app.print.nextPage")} disabled={cellPageNo >= cellsPage.pages - 1}
                      onClick={() => setSheetPageNo(cellPageNo + 1)}>›</button>
            </div>
          )}
          <div ref={pane} className={`after-pane${sheet ? " on-page" : baMode === "side" ? " half" : compare !== null ? " half-left" : ""}`}
               style={sheet ? (sheet.fits ? { left: sheet.image.left - MARGIN, top: sheet.image.top - MARGIN,
                                              width: sheet.image.width + 2 * MARGIN, height: sheet.image.height + 2 * MARGIN }
                                          : { left: 0, top: 0, width: "100%", height: "100%", visibility: "hidden" })
                             : cellsPage ? { visibility: "hidden" } : undefined}>
            <div ref={layerClip} className="layer-clip">
              <canvas ref={baseCanvas} className={`layer base${current ? "" : " empty"}`} />
              <canvas ref={clipBase} className={`layer clip${current && (clipShown.low || clipShown.high) ? "" : " empty"}`} />
              {/* it carries neither the Before view nor the clipping overlay */}
              <canvas ref={copyCanvas} className={`layer copy${current && copyOn && !before && baMode === "off"
                        && !clipShown.low && !clipShown.high ? "" : " empty"}`} />
              <canvas ref={canvas} className={`layer sharp${current ? "" : " empty"}`} />

              <canvas ref={clipSharp} className={`layer clip${current && (clipShown.low || clipShown.high) ? "" : " empty"}`} />
            </div>
            {perfHud && current && <PerfHud onClose={() => { setPerfHud(false); perf.enable(false); }} />}
            <canvas ref={hoverCanvas} className={`hover-preview${(hoverShown === "tiles" && (tilesShown || (layout.left && leftOpen.has("editingPresets") && !cropping)))
                      || (hoverShown === "panel" && rightMode === "adjust" && !cropping) ? "" : " off"}`} />
            {showFaces && facesAvailable && currentEntry && !grid && !cropping && !preview && full.current && (
              <div className="mask-box face-box-layer" ref={faceBox}>
                <FaceOverlay path={currentEntry.path} frame={`${full.current.w}x${full.current.h}:${historyRev}`} selected={faceSel} onSelect={setFaceSel} />
              </div>
            )}
            {masksMode && current && !cropping && !preview && full.current && (
              <div className="mask-box" ref={maskBox}>
                <MaskOverlay boxRef={maskBox} image={full.current} region={shownRegion}
                             mask={masks.find((m) => m.name === maskSel) ?? null} peek={peekMask}
                             ranges={rangeFor === (peekMask ?? selMask)?.name ? rangeMap : null}
                             final={finalMap && finalMap.session === session.current && finalMap.name === (peekMask ?? selMask)?.name
                                    && finalMap.shapes === (peekMask ?? selMask)?.shapes
                                    && finalMap.invert === (peekMask ?? selMask)?.invert
                                    && wantsFinal(peekMask ?? selMask!) ? finalMap.map : null}
                             awaitFinal={(() => {
                               const t = peekMask ?? selMask;
                               return !!t && (isRefined(t) || readsBackdrop(t) || hasPixels(t)) && !t.hidden && finalMissing !== t.name
                                 && !(finalMap && finalMap.session === session.current && finalMap.name === t.name
                                      && finalMap.shapes === t.shapes && finalMap.invert === t.invert);
                             })()}
                             onPick={(x, y) => void pickRange(x, y)}
                             onObject={(p) => void selectObject(p)}
                             onPickArea={(area, at) => void pickArea(area, at)}
                             color={(() => {
                               const p = selMask?.shapes[shapeSel];
                               return pmTab && p?.type === "parametric" ? channelTint(pmTab, p.channels[pmTab]) : null;
                             })()}
                             overlayColor={maskOverlayRgb(overlayColor)}
                             onHoverPick={pickShow && selMask?.shapes[shapeSel]?.type === "parametric" ? hoverPick : null}
                             // all the faces need no click, so the photo pans as without a tool
                             tool={faceOpen && !facePicking ? null : maskTool}
                             faces={faceOpen && faceBoxes ? { boxes: faceBoxes, on: (k) => !facePicking || facePicked.includes(k),
                                                              onToggle: facePicking ? toggleFace : null } : null}
                             brush={brush} showOverlay={(maskShown && !adjusting) || maskEditingShown} adding={addingTo} shaping={refining} selected={shapeSel}
                             newMask={toolTarget === "new" && !!maskTool}
                             subtract={toolTarget === "subtract" && !!maskTool}
                             onSelect={setShapeSel}
                             pathActionsRef={pathActionsRef}
                             photoKey={current.path}
                             onChange={(shapes, done) => {
                               if (!maskSel) return;
                               record([`mask:drag:${maskSel}`], undefined, maskDragGesture.current);
                               if (done) maskDragGesture.current++;
                               session.current?.setShapes(maskSel, shapes);
                               syncMasks();
                             }}
                             onCreate={createShape} />
              </div>
            )}
            {(zoneShown || zoneBoxing) && full.current && (
              <div className="mask-box" ref={zoneBox}>
                {zoneShown && <canvas ref={zoneCanvas} className="mask-tint zone-tint" />}
                {zoneBoxing && <ObjectBox onPrompt={boxZoneObject} />}
              </div>
            )}
            {spotTint && (
              <div className="mask-box" ref={spotRangeBox} aria-hidden="true">
                <canvas ref={spotRangeCanvas} className="mask-tint" />
              </div>
            )}
            {((mood.picking && !cropping && !preview && full.current) || mood.flash) && (
              <div className="mask-box" ref={moodBox} aria-hidden={!mood.picking}>
                {mood.flash && <MoodOutline paths={mood.flash} />}
                {mood.picking && <ObjectBox onPrompt={mood.onPrompt} adding={mood.picking === "add"} />}
              </div>
            )}
            {(hslTint || (hslPick && !cropping && !preview && full.current)) && (
              <div className="mask-box" ref={hslRangeBox} aria-hidden={!hslPick}>
                {hslTint && <canvas ref={hslRangeCanvas} className="mask-tint" />}
                {hslPick && <ObjectBox onPrompt={({ box, points }) => {
                  if (box && box[0] < box[2] && box[1] < box[3]) {
                    void pickHslPoint((box[0] + box[2]) / 2, (box[1] + box[3]) / 2, box);
                  } else {
                    const [x, y] = points?.[0] ?? (box ? [box[0], box[1]] : [0.5, 0.5]);
                    void pickHslPoint(x, y, null);
                  }
                }} />}
              </div>
            )}
            <div className="mask-box checker-box" ref={setCheckerBox} />
            {negWhole && !cropping && full.current && (
              <div className="mask-box" ref={negBox}>
                {negArea && (
                  <div className="neg-area" style={{
                    left: `${negArea[0] * 100}%`, top: `${negArea[1] * 100}%`,
                    width: `${(negArea[2] - negArea[0]) * 100}%`, height: `${(negArea[3] - negArea[1]) * 100}%`,
                  }} />
                )}
                {negPick && (
                  <ObjectBox onPrompt={(pr) => {
                    // a click reads a small box round it, as darktable's picker does
                    const [x, y] = pr.points?.[0] ?? [0.5, 0.5];
                    void negPicked(negPick, pr.box ?? [Math.max(0, x - 0.01), Math.max(0, y - 0.01),
                                                       Math.min(1, x + 0.01), Math.min(1, y + 0.01)]);
                  }} />
                )}
              </div>
            )}
            {maskOp && full.current && (
              <div className="mask-box" ref={detailBox}>
                <canvas ref={detailCanvas} className="mask-tint detail-mask" />
              </div>
            )}
            {healMode && current && !cropping && !preview && full.current && (
              <div className="mask-box" ref={maskBox}>
                {generativePreview && generativePreview.imgid === current.imgid
                  && generativePreview.path === current.path && (
                  <canvas ref={generativeCanvasRef} className="mask-tint lama-remove-preview" aria-hidden="true" />
                )}
                {!generativePreview && (removeTool === "brush" || removeShapes.length > 0) && (
                  <div className="mask-box" style={{ inset: 0 }} data-removal-shapes={removeShapes.length}>
                    <MaskOverlay boxRef={maskBox} image={full.current} region={shownRegion}
                                 mask={removeOverlay} peek={null} ranges={null} final={null} awaitFinal={false}
                                 shaping={false} tool={removeTool === "brush" && !generativeBusy ? "brush" : null}
                                 brush={{ size: spotTool.size, hardness: 1 - spotTool.feather, density: 1, erase: removeErase }}
                                 showOverlay adding={false} newMask={false} subtract={false} selected={-1}
                                 onSelect={() => {}} onChange={() => {}} onCreate={addRemovalStroke}
                                 onPick={() => {}} onObject={() => {}} onPickArea={() => {}}
                                 onHoverPick={null} color={null} overlayColor={maskOverlayRgb(overlayColor)} />
                  </div>
                )}
                {/* a preview is for looking at: the selection changes after Back to selection */}
                {!generativeBusy && removeTool !== "brush" && !(removeTool && generativePreview) && (removeTool === "object" ? (
                  <ObjectBox adding={removeShapes.length > 0} onPrompt={(p) => void runGenerativeObject(p)} />
                ) : (
                  <SpotOverlay boxRef={maskBox} image={full.current} region={shownRegion} spots={spots} selected={spotSel} selection={spotSelection} tool={spotTool}
                               show={showSpots} showOverlay={showSpotOverlay} visualize={visualize} base={baseCanvas} baseTick={baseTick} overlayColor={maskOverlayRgb(overlayColor)}
                               picking={spotPick !== null} onPickPoint={(x, y) => void pickSpotPoint(x, y)}
                               onSelect={setSpotSel} onCreate={(sp) => void createSpot(sp)}
                               onChange={(next) => editSpots(next, "spot:drag")} />
                ))}
                {!generativeBusy && spotPick === "color" && <ObjectBox onPrompt={({ box, points }) => {
                  if (box && box[0] < box[2] && box[1] < box[3]) {
                    void pickSpotPoint((box[0] + box[2]) / 2, (box[1] + box[3]) / 2, box);
                  } else {
                    const [x, y] = points?.[0] ?? (box ? [box[0], box[1]] : [0.5, 0.5]);
                    void pickSpotPoint(x, y);
                  }
                }} />}
              </div>
            )}
            {transformView && full.current && (
              <div className="mask-box" ref={guideBox}>
                <GuideOverlay image={full.current} guides={guidesShown} guided={guiding} grid
                              onCommit={(i, g) => void commitGuide(i, g)} onDelete={(i) => void deleteGuide(i)} />
              </div>
            )}
            {vignetteGuides && full.current && session.current && (
              <div className="mask-box" ref={maskBox}>
                <VignetteOverlay image={full.current} values={values} ctx={session.current.context} sliding={vigSliding}
                                 onChange={(entries) => {
                                   if (entries.length === 1) change(controlById.get(entries[0][0])!, entries[0][1]);
                                   else { setAmount(null); changeMany(entries); }
                                 }} />
              </div>
            )}
            {vigAdvancedGuides && vigActive && vigAdvState && full.current && session.current && (() => {
              const s = session.current!;
              const p = vigAdvState.params;
              return (
                <div className="mask-box" ref={maskBox}>
                  <VignetteOverlay
                    image={full.current}
                    alwaysShow
                    params={{
                      scale: p.scale ?? 80,
                      falloff_scale: p.falloff_scale ?? 50,
                      "center.x": p["center.x"] ?? 0,
                      "center.y": p["center.y"] ?? 0,
                      shape: p.shape ?? 1,
                      autoratio: p.autoratio ?? 0,
                      whratio: p.whratio ?? 1,
                    }}
                    onDragParams={(edit, gesture) => {
                      record([`${vigActive.op}#${vigActive.priority}:overlay`], "Vignetting", gesture);
                      s.setFields(vigActive.op, vigActive.priority, edit, true);
                    }}
                    onCommitParams={(lastEdit) => {
                      s.setFields(vigActive.op, vigActive.priority, lastEdit, false);
                      setHistoryRev((n) => n + 1);
                    }}
                  />
                </div>
              );
            })()}
            {gndActive && gndPoints && full.current && session.current && !cropping && !preview && (rightMode === "adjust" || rightMode === "masks") && editMode === "advanced" && (() => {
              const s = session.current!;
              const st = s.advanced.get(`${gndActive.op}#${gndActive.priority}`);
              if (!st?.enabled) return null;
              return (
                <div className="mask-box" ref={maskBox}>
                  <GraduatedNdOverlay
                    width={full.current.w}
                    height={full.current.h}
                    rotation={st.params.rotation ?? 0}
                    offset={st.params.offset ?? 50}
                    density={st.params.density ?? 1}
                    hardness={st.params.hardness ?? 0}
                    points={gndPoints}
                    onDragPoints={(pts, preserveRotation, gesture) => {
                      void s.graduatedndPoints(gndActive, "to_grad", pts.xa, pts.ya, pts.xb, pts.yb).then((res) => {
                        if (!res) return;
                        const edit: Record<string, number> = { offset: res.offset };
                        if (!preserveRotation) edit.rotation = res.rotation;
                        // before the change, or Undo would go back to the dragged line; one step a drag
                        record([`${gndActive.op}#${gndActive.priority}:placement`], "Graduated density", gesture);
                        s.setFields(gndActive.op, gndActive.priority, edit, true);
                      });
                    }}
                    onWheelAdjust={(field, val) => {
                      record([`${gndActive.op}#${gndActive.priority}:${field}`], "Graduated density");
                      s.setFields(gndActive.op, gndActive.priority, { [field]: val }, true);
                    }}
                  />
                </div>
              );
            })()}
            {liqOverlayShown && liqActive && liqState && full.current && session.current && (() => {
              const s = session.current!;
              return (
                <div className="mask-box" ref={liquifyBox}>
                  <LiquifyOverlay
                    image={full.current}
                    state={liqState}
                    onRegisterWheel={(fn) => { liquifyWheelRef.current = fn; }}
                    onChange={(paths, enabled, coalesce, editId, gesture) => {
                      record([`adv:${liqActive.op}#${liqActive.priority}:${editId}`], "Liquify", gesture);
                      s.setLiquify(liqActive.priority, paths, enabled, coalesce);
                    }}
                  />
                </div>
              );
            })()}
          </div>
          {sheet?.fits && (
            <div className="print-align" style={sheet.area}>
              {Array.from({ length: 9 }, (_, k) => (
                <button key={k} className={k === printSettings.alignment ? "on" : ""}
                        aria-label={t("app.print.place", { place: t(`app.print.position.${k}`) })} title={t("app.print.place", { place: t(`app.print.position.${k}`) })}
                        onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()}
                        onClick={() => setPrintSettings({ ...printSettings, alignment: k })} />
              ))}
            </div>
          )}
          {/* the split views and compare label their halves in this corner */}
          {current && infoMode < 2 && compare === null && (baMode === "off" || baMode === "overlay") && (
            <InfoOverlay mode={infoMode} name={`${fileName}${copyName(currentEntry)}`} dir={fileDir ?? ""}
                         entry={currentEntry} />
          )}
          {baMode !== "off" && current && (
            <>
              <div className={`before-clip ${baMode}${baMode === "overlay" && !holding ? " hidden" : ""}`}
                   style={baMode === "vsplit" ? { width: `${splitPos * 100}%` }
                          : baMode === "hsplit" ? { height: `${splitPos * 100}%` } : undefined}>
                <canvas ref={beforeCanvas} className="layer" />
              </div>
              {(baMode === "vsplit" || baMode === "hsplit") && (
                <div className={`split-bar${baMode === "hsplit" ? " h" : ""}`}
                     style={baMode === "vsplit" ? { left: `${splitPos * 100}%` } : { top: `${splitPos * 100}%` }}
                     onPointerDown={(e) => {
                       e.stopPropagation();
                       (e.target as HTMLElement).setPointerCapture(e.pointerId);
                     }}
                     onPointerMove={(e) => {
                       if (!(e.target as HTMLElement).hasPointerCapture(e.pointerId)) return;
                       const r = viewer.current!.getBoundingClientRect();
                       const at = baMode === "vsplit" ? (e.clientX - r.left) / r.width : (e.clientY - r.top) / r.height;
                       setSplitPos(Math.min(0.98, Math.max(0.02, at)));
                     }}
                     onPointerUp={(e) => e.stopPropagation()}>
                  <span className="split-grip" />
                </div>
              )}
              {baMode === "side" && <div className="side-gap" />}
              {baMode !== "overlay" && <>
                <div className={`split-label left${beforeName ? " named" : ""}`}>{beforeName ?? t("app.beforeAfter.before")}</div>
                <div className={`split-label ${baMode === "hsplit" ? "bottom" : baMode === "side" ? "pane-left" : "right"}`}>{t("app.beforeAfter.after")}</div>
              </>}
            </>
          )}
          {compare !== null && current && (() => {
            const cand = images.find((i) => i.imgid === compare);
            return (
              <>
                <CandPane entry={cand ?? null} full={!centeredZoom(zoom)} margin={MARGIN} gate={candGate}
                          thumbnail={id => loader.current?.get(id)}
                          prepare={async id => { if (session.current?.imgid === id) await session.current.saveForPreview(); }}
                          view={() => viewZ.current ? { z: viewZ.current, fitA: fitScale(), centered: viewZ.current <= fitScale() * 1.001, center: center.current } : null}
                          offset={alignOffset} geom={candGeom} placeRef={candPlace} />
                <div className="side-gap" />
                <div className="split-label left">A · {fileName}{copyName(currentEntry)}</div>
                <div className="split-label cand">
                  B · {cand?.filename ?? ""}{copyName(cand)}
                  {cand && <button title={t("app.compare.editAndCompare")}
                                   onClick={() => {
                                     if (!currentEntry) return;
                                     swapping.current = true;
                                     setCompare(currentEntry.imgid);
                                     void openFile(cand.path, cand.imgid).finally(() => { swapping.current = false; });
                                   }}>⇄</button>}
                </div>
              </>
            );
          })()}
          {cropping && cropReady && !preview && !guiding && !tfSliding && !straightening && (
            <CropOverlay rect={cropRect} overlayRef={cropOverlayBox} frame={frameSize()} onChange={setCropRect}
                         onOrient={setCropPortrait}
                         aspect={pixelAspect(findAspect(cropAspect, cropChoices), cropPortrait, frameSize())}
                         grid={cropGrid} flip={cropFlips[cropGrid] ?? 0} />
          )}
          {(before || holding) && <div className={`split-label left${beforeName ? " named" : ""}`}>{beforeName ?? t("app.beforeAfter.before")}</div>}
          {current && proof.mode !== "off" && !printOpen && (
            <div className="proof-badge" data-proof-badge>
              {t("app.print.softProof")}: {printProfiles.find((p) => p.file === proof.profile)?.name ?? t("app.print.printerProfile")}
              {proof.mode === "gamut" ? t("app.print.gamutWarning") : ""}</div>
          )}
          {modeFlash && <div className="mode-flash">{modeFlash}</div>}
          {healMode && !cropping && !preview && generativePreview && generativePreview.imgid === current?.imgid
            && generativePreview.path === current.path && (
            <div className="proof-badge removal-badge">{t("fields.heal.generative.previewBadge")}</div>
          )}
          {holdHint && <div className="hold-hint">{t("app.beforeAfter.holdHint")}</div>}
          {line && (
            <svg className="straighten-line">
              <line x1={line.x0} y1={line.y0} x2={line.x1} y2={line.y1} />
              <text className="straighten-angle" x={(line.x0 + line.x1) / 2} y={(line.y0 + line.y1) / 2 - 10}
                    textAnchor="middle" direction="ltr">
                {angleText(straightenTarget(line, values.tf_rotate ?? 0) - (values.tf_rotate ?? 0))}
              </text>
            </svg>
          )}
          {rotateShown && (
            <svg className="straighten-line">
              <text ref={rotateBadgeRef} className="straighten-angle" x={rotateShown.x} y={rotateShown.y} textAnchor="middle" direction="ltr">
                {angleText(rotateShown.value)}
              </text>
            </svg>
          )}
          <div className={`working${working ? " on" : ""}`} title={t("app.status.working")} aria-hidden={!working}><span /></div>
          {biasPhoto !== null && biasPhoto === current?.imgid && !grid && !cropping && !preview && compare === null
            && shotBias(currentEntry?.exif.exposure_bias) !== 0 && (
            <CameraBiasNotice ev={shotBias(currentEntry?.exif.exposure_bias)}
                              onKeep={() => answerBias(false)} onUndo={() => answerBias(true)} />
          )}
          <Notice className="status" stamp={statusStamp} active={status !== ""} onDone={() => setStatusRaw("")}>
            {status}{isEngineExit(status) && <button className="status-action"
            onClick={() => void openSupportBundleRef.current()}>{t("app.status.supportBundle")}</button>}</Notice>
          <div className={`activities${omShooting ? " camera-capture-active" : ""}${pasting?.onStop ? " stoppable" : ""}`} style={gridUnder}>
          {omShooting && <CameraCaptureActivity updates={omCaptureProgress} />}
          {pasting && <ActivityBar what={t("app.action.pasting")} label={pasting.label} done={pasting.done} total={pasting.total}
            indeterminate={!pasting.total} onStop={pasting.onStop} />}
          {/* in the grid the cull's own line, with Pause, Live and Review, stands for its job line */}
          {/* By set the review bar and the headings say what the finished run found */}
          {grid && (cull.progress || !bySet || cull.notice?.kind !== "done") && <CullPill onShow={() => showCullRunRef.current()} onReview={() => showCullingRef.current()} />}
          {backgroundJobs.filter((j) => !(grid && j.cancel === "cull")).map((j) => <JobActivity key={j.id} job={j} />)}
          {morfPhotoCoverage && (
            <Notice className="activity waiting" stamp={morfPhotoCoverage} onDone={() => setMorfPhotoCoverage(null)} role="status">
              <span>{t("morfphoto.coverage", {
                indexed: formatNumber(morfPhotoCoverage.indexed),
                eligible: formatNumber(morfPhotoCoverage.eligible),
              })}</span>
            </Notice>
          )}
          {morfPhotoFallback && (
            <Notice className="activity waiting" stamp={morfPhotoFallback} onDone={() => setMorfPhotoFallback(null)} role="status">
              <span>{"immichReason" in morfPhotoFallback
                ? t("immich.semanticFallback", { reason: morfPhotoFallback.immichReason })
                : "reason" in morfPhotoFallback
                ? t(morfPhotoFallback.fallback === "immich" ? "morfphoto.semanticFallbackImmich" : "morfphoto.semanticFallback", morfPhotoFallback)
                : t("morfphoto.fallback", morfPhotoFallback)}</span>
            </Notice>
          )}
          {grid && folder && !reading && !immich && !statsResult && folderIssues.length > 0 && (
            <div className="activity waiting metadata-notice" {...keepPointer}>
              <div>
                {folderIssues.map(({ key, names }) => (
                  <div key={key}>
                    <span role="status">{t(key, { n: names.length, count: formatNumber(names.length) })}</span>
                    {names.length === 1 ? <div><bdi>{names[0]}</bdi></div> : <details>
                      <summary>{t("app.status.showFilenames")}</summary>
                      <ul tabIndex={0}>{names.map((name, i) => <li key={i}><bdi>{name}</bdi></li>)}</ul>
                    </details>}
                  </div>
                ))}
              </div>
              <button onClick={() => setFolderIssues([])}>{t("cull.done.dismiss")}</button>
            </div>
          )}
          {engineNotice?.kind === "slow" && (
            <div className="activity waiting" {...keepPointer}>
              <span>{t("app.status.engineNotAnswering")}</span>
              <button onClick={hideEngineNotice}>{t("app.status.wait")}</button>
              <button onClick={() => { hideEngineNotice(); void commands.engineRestart().catch((e) => setStatus(t("app.status.error", { error: metadataErrorText(e) }))); }}>{t("app.status.restart")}</button>
            </div>
          )}
          {saveError && (
            <Notice className="activity waiting" data-save-error stamp={saveError} onDone={() => setSaveError(null)}>
              <span className="failed">{t("app.status.saveError", { error: saveError })}</span></Notice>
          )}
          {engineNotice?.kind === "failed" && !failedHidden && (
            <Notice className="activity waiting" stamp={engineNotice} onDone={() => setFailedHidden(true)}>
              <span className="failed">{t("app.status.engineKeepsStopping")}</span>
              <button className="status-action" onClick={() => void openSupportBundleRef.current()}>{t("app.status.supportBundle")}</button></Notice>
          )}
          {(() => {
            // the folder's reading, then its thumbnails
            if (immich?.busy) return <div className="activity waiting" {...keepPointer}><span>{t("app.status.searching")}</span>
              <button onClick={() => { combined.current?.cancel(); const prev = immichRef.current; if (prev) setImmich({ ...prev, busy: false, next: null }); setStatus(t("app.status.searchStopped")); }}>{t("app.status.stop")}</button></div>;
            const w = [...waiting].reverse().find(wait => wait.total > 0);
            if (w && !reading) return (
              <div className="activity waiting" {...keepPointer}>
                <span>{t("app.status.waiting", { name: w.name, progress: w.total > 1 ? t("app.status.waitingProgress", { back: w.back, total: w.total }) : "" })}</span>
                <button onClick={() => void commands.pluginCancel(w.token)}>{t("app.status.stopWaiting")}</button>
              </div>
            );
            return reading ? <ActivityBar what={t("app.status.readingPhotos")} done={reading.done} total={reading.total} />
              : <ThumbProgress loader={loader.current!} />;
          })()}
          </div>
        </main>
        <div data-tour="filmstrip" ref={stripSlot}
             style={grid ? {
               // the grid makes way for a floating side panel shown over it, which
               // would hide its first or last column (the panels' edges are the
               // viewer's, styles.css: auto-hide), and covers the photo in the gap
               ...(floating.left && revealed.left ? { marginLeft: layout.leftWidth } : {}),
               ...(floating.right && revealed.right ? { marginRight: rightWidth } : {}),
             } : floating.strip ? { bottom: toolbarSpace } : undefined}
             className={`strip-slot${layout.strip || grid ? "" : " closed"}${floating.strip ? " floating" : ""}${grid && (cull.plan || statsResult) ? " with-bar" : ""}`
                        + `${floating.strip && revealed.strip ? " revealed" : ""}${grid ? " grid" : ""}`}>
          {/* the review bar is outside the cull area, but a press on it leaves the review's keys on (useCullKeys.ts, BAR) */}
          {grid && cull.plan && <CullReviewBar onChanges={applyCullChanges} onRunAgain={showCullRun} onClose={closeReview} announce={setStatus}
            keywording={{ all: images, known: knownKeywords, write: (changes) => writeKeywordChangesRef.current(changes) }} />}
          {grid && !cull.plan && statsResult && <section className="browse-note stats-result" aria-label={t("stats.title")}>
            <button type="button" className="btn small" onClick={() => openStats()}>{t("stats.back")}</button>
            <span title={statsResult.title || undefined}><b>{t("app.title.photos", { n: statsResult.count, count: formatNumber(statsResult.count) })}</b>{statsResult.title && ` ${statsResult.title}`}</span>
            <RemoveButton label={t("stats.closeGrid")} onClick={clearStatsResult} />
          </section>}
          <div data-cull-area={arranged ? "" : undefined} style={gridUnder}>
            {(cells.length > 0 || pending.length > 0) && !grid && (
              <Splitter axis="y" value={layout.stripHeight} min={90} max={300} invert hidden={!layout.strip}
                        onChange={(v) => setLayout((l) => ({ ...l, stripHeight: v }))} />
            )}
            <Filmstrip images={cells} stackBadges={stackBadges} onToggleStack={toggleStack} pending={pending}
                       empty={reviewing ? t("cull.group.nothing") : immich ? (immich.busy ? "searching photos…" : "no photos match the search")
                              : reading ? "reading the folder…"
                              : images.length ? "no photos match the filters"
                              : folder ? `no photos in this folder${includeSub ? "" : " (Include subfolders shows its subfolders' photos)"}`
                              : "add a folder to start"} current={inspectedEntry?.imgid ?? null}
                       currentKey={inspectedEntry ? knownKey(inspectedEntry) : !grid && current ? `0:${current.path}` : null} loader={loader.current!} onMenu={showFileMenu}
                       height={layout.stripHeight} grid={grid} gridSize={gridSize} onGridZoom={zoomGrid} selection={selection} onPick={pickPhoto}
                       gridViewKey={JSON.stringify([folder, includeSub, immich?.search, filter, statsResult?.id])}
                       gridFolderKey={folder && saveFolderPosition && !immich && !reviewing && !filling
                         ? JSON.stringify([folder, includeSub]) : null}
                       restoreSavedGrid={restoreSavedGrid} readingGrid={!!reading || restoringLibrary}
                       libraryLayout={libraryLayout} navigation={libraryNavigation} arranged={arranged} timeline={newest}
                       reviewFiltered={reviewing && cull.chip !== "all"}
                       revealThumb={thumbRevealKey} source={folderSource}
                       onPress={pressPhotoForMap}
                       candidate={compare}
                       onDouble={(i) => {
                         // during a review a photo opens in the lightbox, where Compare shows it beside its set's best
                         if (isVideo(i) || reviewing) { openCulling(i.imgid); return; }
                         setCompare(null); void openEntry(i); setGrid(false);
                       }}
                       onOpenKnown={(k, double) => {
                         // a comparison's candidate waits for its photo to be read, and so
                         // does a virtual copy: by its path alone, the original would open
                         if ((compare !== null && !double) || k.copy) return;
                         if (isVideo(k)) {
                           const resolved = imagesRef.current.find(i => i.path === k.path && isVideo(i));
                           if (double && resolved) openCulling(resolved.imgid);
                           return;
                         }
                         if (isOffline(k.path, folderSource)) { setStatus(t("app.status.photoOffline", { name: k.filename })); return; }
                         if (double) { setCompare(null); setGrid(false); }
                         setSelection(new Set());
                         void openFile(k.path);
                       }}
                       more={immich?.next ? () => void searchImmich(immich.search, true) : undefined}
                       onBackMenu={showResultsMenu}
                       onMeta={rateSelection} markPartners={partners}
                       onMark={(photo, mark) => {
                         const entry = imagesRef.current.find((i) => i.imgid === photo.imgid);
                         if (entry) applyMark(markTargets([entry], partnersRef.current), mark);
                       }} />
            {arranged ? <ReviewOverlays /> : grid && <ToastOverlay />}
          </div>
        </div>
        {mapOpen && trip.large && <div className="map-large" ref={setMapSlot} />}
        {peopleOn && <div className="people-pane-slot"><div className="people-host">
          <PeoplePane folder={folder}
            onOpenPhoto={(p) => { setPeopleOn(false); setGrid(false); void openLaunched(p); }}
            onOpenGrid={(p) => { changeFind(setPeople(find, { ...NO_PEOPLE, include: [{ source: "local", id: p.uid }] })); setPeopleOn(false); }} />
        </div></div>}
        {statsOpen && <div className="stats-slot" style={floating.left && revealed.left ? { marginInlineStart: layout.leftWidth } : undefined}>
          <Suspense fallback={null}>
            <Statistics onAddFolders={() => void addFolder()} onClose={closeStats}
                        onLearnMore={() => menuActionsRef.current["user-guide"]?.()}
                        onOpenPhoto={(p) => { setGrid(false); void openLaunched(p.path); }}
                        onOpenInGrid={(ids, title) => void showStatsResult(ids, title)} />
          </Suspense>
        </div>}
        <Toolbar rightPanel={rightPanel}
                 marking={<MarkSelection summary={summarizeMarks(barMarkTargets)}
                   onMark={(mark) => applyMark(barMarkTargets, mark)} />}
                 layout={layout} ref={toolbar} pin={pinButton("strip")}
                 viewTools={<>
                   {grid && !reviewing && !filling && <>
                     <button className={`tool view${stackPairs ? " on" : ""}`} aria-pressed={stackPairs}
                             aria-label={t("library.toolbar.stackPairs")}
                             title={t(stackPairs ? "library.toolbar.unstackPairs" : "library.toolbar.stackPairs")}
                             onClick={toggleStacking}><StackPairsIcon /></button>
                     <span className="sep" />
                   </>}
                   <button className={`tool view${baMode !== "off" || before ? " on" : ""}`} disabled={!current || cropping}
                           title={t("app.beforeAfter.tooltip", { mode: t(`app.beforeAfter.mode.${baMode}`) })}
                           onClick={cycleBaButtonMode}><BeforeAfterIcon /></button>
                   <button className={`tool view${compare !== null ? " on" : ""}`} disabled={(!current && !grid) || cropping}
                           title={t("app.compare.hint")}
                           onClick={toggleCompare}><CompareIcon /></button>
                   <RawOverexposedButton state={rawOverexposed} disabled={!current || grid || cropping || !isRaw}
                                         onToggle={() => toggleRawOverexposedRef.current()}
                                         onChange={changeRawOverexposed} />
                 </>}
                 grid={grid}
                 // in the grid the zoom bar sizes the thumbnails; the photo's
                 // stays mounted, hidden, so it still shows the photo's zoom after
                 zoomBar={<>
                   {grid && <GridZoomBar size={gridSize} min={GRID_SIZE_MIN} max={GRID_SIZE_MAX} standard={GRID_SIZE_DEFAULT}
                                         onSize={chooseGridSize} />}
                   <div style={grid ? { display: "none" } : { display: "contents" }}>
                     <ZoomBar disabled={!current || !!sheet} register={(f) => { zoomShow.current = f; }}
                              onZoom={(z) => setZoom(z)}
                              onToggle={() => setZoom(zoomRef.current === "fit" ? 1 : "fit")}
                              fit={() => fitScale()} />
                   </div>
                 </>}
                 onLayout={toggleSide} />
        {saveDialog && <SaveDialog initial="" onCancel={() => setSaveDialog(false)}
                                   onSave={(name) => { setSavedId(addSaved(name, find).id); setSaveDialog(false); }} />}
        {manageSaved && <ManageSavedDialog onClose={() => setManageSaved(false)} />}
      </section>

      <Splitter axis="x" value={rightWidth} min={280} max={620} invert hidden={!docked.right}
                onChange={(v) => setLayout((l) => ({ ...l, rightWidth: v }))} />
      <div className={`slot right-slot${rightPanelOpen ? "" : " closed"}${floating.right ? " floating" : ""}`
                      + `${floating.right && revealed.right ? " revealed" : ""}`}>
      <aside className="right" ref={rightAside} style={{ width: rightWidth }}>
        {findLocked && renderFind()}
        {/* stays mounted under Find, as the zoom bar's photo does in the grid */}
        <div style={{ display: findLocked ? "none" : "contents" }}>
        <div className="panel-head"><h1>{cropping ? t("app.panel.crop") : rightMode === "presets"
          ? t(manageEditingPresets ? "editingPresets.manageTitle" : "editingPresets.looks") : RIGHT_TITLES[rightMode]}</h1>
          <div className="head-tools">
            {pinButton("right")}
            {photoTools && <button className={`tool edit-mode${editMode === "advanced" ? " on" : ""}`} aria-pressed={editMode === "advanced"}
                      onClick={() => chooseEditMode(editMode === "advanced" ? "simple" : "advanced")}
                      data-tour="advanced-mode"
                      aria-label={modeLabel}
                      aria-describedby={photoAdvancedEdits?.modules.length ? "photo-advanced-edits" : undefined}
                      title={photoAdvancedEdits?.modules.length ? undefined : modeLabel}>
                <ModulesIcon />
                {!!photoAdvancedEdits?.modules.length && <>
                  <span className="advanced-dot" aria-hidden="true" />
                  <span className="edit-mode-tooltip" id="photo-advanced-edits" role="tooltip">
                    <span aria-hidden="true">{modeLabel}</span>
                    <strong>{t("app.mode.adjustedModules")}</strong>
                    {photoAdvancedEdits.modules.map(({ instance, title }) => (
                      <span key={`${instance.op}#${instance.priority}`}>
                        {fieldText(title)}{instance.label ? ` ${instance.label}` : ""}
                      </span>
                    ))}
                  </span>
                </>}
            </button>}
            {!mapOpen && <button className="tool" onClick={toggleAllPanels} disabled={!canFoldPanels}
                    title={anyOpen ? keys(t("app.panels.collapseAll")) : t("app.panels.expandAll")}>
              <FoldIcon open={anyOpen} />
            </button>}
            {photoTools && editMode === "simple" && <button className={`tool${adjust.on ? " on" : ""}`}
                      disabled={!adjust.on && adjustBlocked} aria-pressed={adjust.on} aria-label={t("app.adjustMode.toggleLabel")}
                      title={t("app.adjustMode.toggle")}
                      onClick={() => setAdjust({ ...adjust, on: !adjust.on, typed: null })}><SlidersHorizontal size={16} /></button>}
            {photoTools && <ResetAll disabled={!current || grid} onReset={requestResetAll} />}
          </div></div>
        {photoTools && <Profiler id="histogram" onRender={perf.reactCommit}><HistogramView histograms={histograms} values={values} disabled={!current || grid} exif={currentEntry?.exif ?? null}
                       neutral={(id) => session.current?.neutral[id] ?? controlById.get(id)?.neutral ?? 0}
                       onChange={change} clip={clipOn} onClip={(end) => setClipOn((o) => ({ ...o, [end]: !o[end] }))}
                       onClipPeek={setClipPeek} scope={scope} onScope={setScope} /></Profiler>}
        {tetherPanel && <div ref={setTetheringHistogramHost} />}
        <div className="panels" data-tour="panels" ref={panelsRef}
             onScroll={(e) => panelScroll.current.set(shownKey.current, e.currentTarget.scrollTop)}>
          {tetherPanel && <div className="om-capture">
            <TetheringCard title={t("app.shooting.title")} {...tetheringCard("session")}>
              <ShootingSessions sessions={shootingSessions} folder={folder}
                busy={omShooting || resumingShooting} onResume={entry => void resumeShooting(entry)}
                captureWatch={captureWatchRow} filmReference={filmReferenceRow} reviewDefault={reviewDefault}
                onReviewDefault={seconds => { setReviewDefault(seconds); saveDefaultReviewDuration(seconds); }}
                onClose={() => {
                  shootingSessions.activate(null);
                  setCaptureReady(false);
                  setCaptureFolder(null);
                }} />
            </TetheringCard>
            {cameraRef && (tetherCaptureReady || (gphotoActive && cameraPanelVisible))
              ? <OmPreview key={JSON.stringify([captureFolder, cameraRef, shootingSessions.active?.id])}
                  camera={cameraRef}
                  recoveryCheck={omRecoveryCheck} disabled={!gphotoActive && omCamera.busy}
                  captureEnabled={tetherCaptureReady}
                  sessionFrames={shootingSessions.active ? sessionFrames : null}
                  capturing={omShooting} reviewSeconds={shootingSessions.active?.reviewSeconds ?? reviewDefault}
                  sessionCrop={shootingSessions.active ? shootingSessions.active.crop ?? null : undefined}
                  onSessionCrop={shootingSessions.active
                    ? rect => shootingSessions.setCrop(shootingSessions.active!, rect) : undefined}
                  filmScanning={shootingSessions.filmScanning}
                  filmReference={shootingSessions.filmScanning && shootingSessions.active
                    ? (isReference(shootingSessions.active.calibration) ? "set" : "needed") : undefined}
                  histogramHost={tetheringHistogramHost}
                  clip={clipOn} clipMode={scope.clipMode}
                  onClip={end => setClipOn(previous => ({ ...previous, [end]: !previous[end] }))}
                  footer={tetheringFooter} renderCards={renderTetheringCards} onCapture={takeOmPhoto} onPrepareCapture={prepareOmCapture} images={images}
                  onOpenCapture={(photo, negative) => void openTetheredCapture(photo, negative)}
                  showViewer={() => setGrid(false)} viewer={viewer}
                  overlayPhoto={currentEntry && "imgid" in currentEntry && !isRemote(currentEntry as ImageEntry)
                    ? currentEntry as ImageEntry : null} />
              : renderTetheringCards(null)}
          </div>}
          {masksMode && !cropping && (
            <MasksPanel fold={maskFold} onAnyOpen={setMaskGroupsOpen} masks={masks} selected={maskSel} shape={shapeSel} tool={maskTool} target={toolTarget}
                        advancedMode={editMode === "advanced"} session={session.current} sessionRevision={historyRev}
                        pick={maskPick} onPicked={maskPicked}
                        onAdvancedEdit={record} onAdvancedEdits={openEditingMode} photos={shown}
                        brush={brush} overlay={maskShown} disabled={!current} mono={values.bw_mode === 1} photo={values}
                        renderSlider={(c, v, onChange, glow, module) => {
                          const target = selMask ? resolveMaskJump({
                            moduleOp: moduleOpFor(c.id, { ...values, ...selMask.values }, "masks"),
                            maskName: selMask.name,
                            instances: photoInstances,
                          }) : null;
                          return (
                          <div key={c.id}
                               onPointerDownCapture={() => { if (c.id.startsWith("r_c")) { rangeInteracting.current = true; refined(); } }}
                               onPointerUpCapture={() => { if (c.id.startsWith("r_c")) { rangeInteracting.current = false; refined(); } }}
                               onPointerCancelCapture={() => { rangeInteracting.current = false; refined(); }}
                               onFocusCapture={() => { if (c.id.startsWith("r_c")) { rangeInteracting.current = true; refined(); } }}
                               onBlurCapture={() => { if (c.id.startsWith("r_c")) { rangeInteracting.current = false; refined(); } }}>
                          <Slider control={c} value={v} neutral={c.neutral ?? 0} disabled={!current}
                                  values={selMask ? { ...values, ...selMask.values } : values} onChange={onChange} glow={glow}
                                  moduleChoice={module?.choice} moduleValue={module?.value} onModule={module?.onPick}
                                  moduleScope="masks"
                                  onJump={target ? () => jumpToMaskAdvanced(target) : undefined} /></div>
                          );
                        }}
                        fresh={freshMask} onHslShown={setMaskHslShown}
                        onTool={(t, target) => {
                          if (t === "parametric") { addParametric(target); return; }
                          setMaskTool(t); setToolTarget(target);
                        }}
                        onAi={(kind, target) => void selectAi(kind, target)}
                        face={{ parts: faceParts, installed: faceModelInstalled, onParts: chooseFaceParts,
                                count: faceBoxes?.length ?? null, error: faceFail, pick: facePick, picked: facePicked.length,
                                onPick: setFacePick, onCreate: createFaceMask, onClose: () => setMaskTool(null),
                                onSetUp: () => { setPrefsCard("ai-models/face"); setPrefsOpen("general"); } }}
                        aiBusy={aiBusy} focusMode={focusMode} presenceLoupe={maskPresenceLoupeEl}
                        onSelect={(name) => { setMaskSel(name); setShapeSel(0); }}
                        onShape={setShapeSel}
                        onShapeMode={(k) => editShapes((sh) => sh.map((x, i) => (i === k
                          ? { ...x, mode: x.mode === "subtract" ? "add" : "subtract" } : x)))}
                        onShapeDelete={(k) => {
                          const m = masks.find((x) => x.name === maskSel);
                          if (m && m.shapes.length === 1) { deleteMask(m.name); return; }
                          editShapes((sh) => sh.filter((_, i) => i !== k));
                          setShapeSel(0);
                        }}
                        onInvert={(inv) => { if (maskSel) { record(["mask:invert"]); session.current?.setInvert(maskSel, inv); syncMasks(); } }}
                        onOpacity={(v) => { if (maskSel) { adjusted(); overlayEvent("adjust"); record([`mask:${maskSel}:opacity`]); session.current?.setOpacity(maskSel, v); syncMasks(); } }}
                        onRefine={(patch: Partial<Refine>) => {
                          const m = masks.find((x) => x.name === maskSel);
                          if (!m) return;
                          refined();
                          record([`mask:${m.name}:refine:${Object.keys(patch).join()}`]);
                          session.current?.setRefine(m.name, { ...NO_REFINE, ...m.refine, ...patch });
                          syncMasks();
                        }}
                        onHidden={(name, hidden) => { record([`mask:${name}:hidden`]); session.current?.setHidden(name, hidden); syncMasks(); }}
                        onDuplicate={duplicateMask}
                        onResetAdjustments={resetMaskAdjustments}
                        raw={session.current?.raw ?? true} image={full.current} thumbMaps={thumbMaps}
                        onDelete={deleteMask}
                        onPeek={setPeekName} onRangeHover={hoverMaskRange}
                        onRename={(from, typed) => {
                          const s = session.current;
                          const to = fitMaskName(typed);
                          if (!s || to === from) return;
                          if (s.masks.some((q) => q.name === to)) { setStatus(t("app.status.masksAlreadyNamed", { name: to })); return; }
                          record(["mask:rename"]);
                          s.renameMask(from, to);
                          if (maskSel === from) setMaskSel(to);
                          syncMasks();
                        }}
                        onBrush={setBrush}
                        onOverlay={toggleMaskOverlay}
                        onLocal={(id, v) => { if (maskSel) { adjusted(); overlayEvent("adjust"); record([`mask:${maskSel}:${id}`]); session.current?.setLocal(maskSel, id, v); syncMasks(); } }}
                        onLocalMany={(entries, what, gesture) => {
                          const s = session.current;
                          const mask = s?.masks.find((m) => m.name === maskSel);
                          if (!s || !mask || entries.every(([id, v]) => mask.values[id] === v)) return;
                          adjusted();
                          overlayEvent("adjust");
                          record(entries.map(([id]) => `mask:${mask.name}:${id}`),
                            `${mask.name}: ${what}`, gesture);
                          s.setLocalMany(mask.name, entries);
                          syncMasks();
                        }}
                        onRange={(k, patch) => { refined(); editShapes((sh) => sh.map((x, i) => (i === k ? { ...x, ...patch } as Shape : x))); }}
                        onDepth={(k, depth, feather) => { refined(); void editDepth(k, depth, feather); }}
                        onFeather={(k, patch) => { refined(); editShapes((sh) => sh.map((x, i) => (i === k ? { ...x, ...patch } as Shape : x))); }}
                        picked={picked} pickShow={pickShow} pickSet={maskTool === "picker" ? pickChan : null}
                        onParametric={(k, ch) => editParametric(k, ch)}
                        onPickShow={(on) => { setPickShow(on); if (!on) setPicked(null); }}
                        onPickTab={setPmTab}
                        onPickSet={(c) => {
                          if (c) { setPickChan(c); setMaskTool("picker"); setToolTarget("add"); }
                          else setMaskTool(null);
                        }}
                        customHsl={{
                          activeIndex: selMask ? (maskHslIndices[selMask.name] ?? 0) : 0,
                          picking: hslPick?.scope === "mask" ? hslPick.mode : null,
                          rangePreviewPinned: maskCustomHslActive && hslRangePinned,
                          onSelectIndex: (idx) => {
                            if (selMask) setMaskHslIndices((prev) => ({ ...prev, [selMask.name]: idx }));
                          },
                          onChange: (colors) => {
                            if (selMask) editCustomHsl(colors, selMask.name);
                          },
                          onPick: (mode) => {
                            if (!selMask) return;
                            const curIdx = Math.min(maskHslIndices[selMask.name] ?? 0, Math.max(0, (selMask.customHsl?.length ?? 0) - 1));
                            startHslPick("mask", mode, mode === "repick" ? curIdx : undefined);
                          },
                          onPreviewToggle: toggleHslRange,
                          onRangeHover: hoverHslRange,
                          onTabActive: setMaskHslCustomTabOpen,
                        }} />
          )}
          {healMode && !cropping && (
            <HealPanel key={current?.imgid ?? current?.path} tool={spotTool} spots={spots} selection={spotSelection} onSelect={(index) => { setRemoveToolState(null); toggleSpotSelection(index); }} show={showSpots} showOverlay={showSpotOverlay} visualize={visualize} disabled={!current || generativeBusy}
                       fill={spotFill} picking={spotPick} onFill={editFill} onPick={(pick) => { setRemoveToolState(null); setSpotPick(pick); }}
                       layers={spotLayers} activeLayer={activeLayer} onAddLayer={addLayer} onRemoveLayer={removeLayer}
                       onGenerativeRemove={() => void (removesInPlace(denoiseMode, !!session.current && session.current !== copyOnly && (session.current.raw || /\.jpe?g$/i.test(current?.path ?? "")), session.current?.hasRemovals)
                         ? runInPlaceRemoval(null) : runGenerativeRemove())}
                       inPlace={removesInPlace(denoiseMode, !!session.current && session.current !== copyOnly && (session.current.raw || /\.jpe?g$/i.test(current?.path ?? "")), session.current?.hasRemovals)}
                       inPlaceRemovals={liveRemovals && liveRemovals.owner === session.current ? liveRemovals.list : undefined} onUndoInPlace={(index) => void runInPlaceRemoval(index)}
                       generativeBusy={generativeBusy} generativePreview={!!generativePreview}
                       modelInstalled={lamaModelInstalled} aiBusy={aiBusy}
                       removeTool={removeTool} onRemoveTool={setRemoveTool}
                       removeErase={removeErase} onRemoveErase={setRemoveErase}
                       removalObjects={removalObjects(removeShapes)} removeFinding={removeFinding}
                       removalCopy={removalCopy} removalSaved={removeSaved && (current?.path === removeSaved.from || current?.path === removeSaved.to) ? baseName(removeSaved.to) : null}
                       hasRemoval={removeShapes.length > 0} onClearRemoval={() => stepRemoval(() => [])}
                       coveringSpots={coveringSpots.length}
                       onDeleteCovering={() => {
                         const covering = new Set(coveringSpots);
                         editSpots(spots.filter((_, i) => !covering.has(i)), "spot:delete");
                         setSpotSel(null);
                       }}
                       onDismissGenerative={() => {
                         generativeRequest.current++;
                         setGenerativePreview(null);
                         setGenerativeApply(null);
                       }}
                       onOpenModelPreferences={() => { setPrefsCard("ai-models/lama"); setPrefsOpen("general"); }}
                       onApply={() => void runGenerativeApply()}
                       canApply={!!generativeApply && !!generativePreview}
                       generativeApplying={generativeApplying}
                       appliedRemovals={sharedRecipe?.removals}
                       undoDisabled={denoiseRunning || aiBusy}
                       onUndoRemoval={(id) => void undoEnhancement({ kind: "undoRemoval", id })}
                       onActiveLayer={(k) => { setActiveLayer(k); if (selectedLayer !== null && selectedLayer !== k) setSpotSel(null); }}
                       fillHidden={fillHidden} onFillHidden={(hidden) => {
                         setFillHidden(hidden);
                         baseStale.current = true;
                         session.current?.setFillPreviewHidden(hidden);
                       }}
                       rangePreviewPinned={spotRangePinned} onRangePreviewToggle={toggleSpotRange} onRangeHover={hoverSpotRange}
                       onShowOverlay={setShowSpotOverlay} onDeselect={() => setSpotSel(null)}
                       renderSlider={(c, v, onChange) => (
                         <Slider key={c.id} control={c} value={v} neutral={c.neutral ?? 0} disabled={!current || generativeBusy}
                                 values={values} onChange={onChange} />
                       )}
                       onTool={setSpotTool}
                       onSpot={editSelectedSpots}
                       onDelete={deleteSpot}
                       onClear={() => { editSpots([], "spot:clear"); setSpotSel(null); }}
                       onShow={setShowSpots} onVisualize={setVisualize} />
          )}
          {rightMode === "zones" && !cropping && (
            <div className="panel">
              <PanelHead title={t("app.panel.zoneSystem")}>
                {values.bw_mode === 1 && <AdvancedToggle on={zonesAdvanced} onToggle={toggleZonesAdvanced} />}
              </PanelHead>
              {values.bw_mode === 1 ? (
                <ZoneSystem advanced={zonesAdvanced} data={zoneData} unplaced={zoneUnplaced} stale={zoneStale} error={zoneError}
                            disabled={!current} pinned={zonePinned} onPin={setZonePinned} onHover={setZoneHover}
                            transition={zoneMaskOf(zonePinned)?.w ?? DEFAULT_TRANSITION} cover={zoneCover}
                            reach={placeReach}
                            overlay={zoneOverlay} onOverlay={setZoneOverlay}
                            onReset={zoneMasks.length || offsetsOf(values).some((o) => o !== 0) ? () => {
                              const s = session.current;
                              if (!s) return;
                              record(["zones:reset"], "Reset Zone System");
                              holdRecord.current = true;
                              try {
                                for (const m of zoneMasks) s.deleteMask(m.name);
                                changeMany(placeIds.map((id) => [id, 0]));
                              } finally {
                                holdRecord.current = false;
                              }
                              syncMasks();
                            } : undefined}>
                  <ZoneAdjust pinned={zonePinned} offsets={offsetsOf(values)} disabled={!current}
                              onReach={(t) => {
                                // a change of transition shows over the photo, overlay on or not
                                if (t !== null && placeReach !== null && t !== placeReach) refined();
                                setPlaceReach(t);
                              }}
                              onPlace={(next) => changeMany(placeIds.map((id, i) => [id, Math.round(next[i] * 1000) / 1000]))}
                              zoneMasks={zoneMasks} selected={zoneMaskOf(zonePinned)}
                              part={zonePart} parts={[...ZONE_PARTS, ...zoneObjects.map((k): [string, string] => [k, partLabel(k)!])]}
                              partBusy={aiBusy} onPart={pickZonePart} boxing={zoneBoxing} onBoxing={setZoneBoxing}
                              onLocal={(r, id, v) => zoneEdit(r, id, (s, n) => {
                                adjusted();
                                s.setLocal(n, id, v);
                                // contrast pivots on the zones' middle
                                if (id === "l_contrast") s.setLocal(n, "l_fulcrum", v !== 0 ? rangeCenter(r) - 5 : 0);
                              })}
                              onOpacity={(r, v) => zoneEdit(r, "opacity", (s, n) => { adjusted(); s.setOpacity(n, v); })}
                              onTransition={(r, w) => zoneEdit(r, "transition", (s, n) => {
                                refined();
                                const m = s.masks.find((x) => x.name === n)!;
                                s.setShapes(n, [zoneShape(r, w) as Shape, ...m.shapes.filter((x) => x.type !== "luminance")]);
                              })}
                              onEdge={(r, v) => zoneEdit(r, "edge", (s, n) => {
                                const m = s.masks.find((x) => x.name === n)!;
                                s.setRefine(n, { ...NO_REFINE, ...m.refine, feather: v * 2.5 });
                              })}
                              onPickMask={(r, part) => { setZonePinned(r); setZonePart(part); }}
                              onDeleteMask={deleteMask}
                              renderSlider={(c, v, onChange) => (
                                <Slider key={c.id} control={c} value={v} neutral={c.neutral ?? 0} disabled={!current}
                                        values={values} onChange={onChange} />
                              )} />
                </ZoneSystem>
              
              ) : (
                <section>
                  <p className="zone-hint">{t("app.panel.zoneHint")}</p>
                  <button className="btn small" disabled={!current}
                          onClick={() => change(controlById.get("bw_mode")!, 1)}>{t("app.panel.convertBW")}</button>
                </section>
              )}
            </div>
          )}
          {rightMode === "negative" && !cropping && negativePanelEl}
          {rightMode === "film" && !cropping && (
            <FilmPanel darkroomChanged={advancedEdited(filmAdvancedIds(values), values, session.current?.neutral ?? {})} values={values} disabled={!current} on={values.sf_on === 1} stocks={sfStocks} fetch={sfFetch}
                       checking={sfChecking} onCheck={() => sfFetchAction("check")} onUpdate={() => sfFetchAction("update")}
                       onDownload={() => sfFetchAction("start")} onCancel={sfCancel} onTurnOn={() => void sfTurnOn()}
                       onPacks={() => setSfPackTurn((n) => n + 1)} onUsePack={(pack) => void sfUsePack(pack)}
                       onPreset={(name) => void sfTurnOn(name)} onFilm={sfFilm} onPaper={sfPaper}
                       preview={(key) => previews.current!.get(key)}
                       onWant={(keys) => { wantedTiles.current = keys; requestTiles(); }} onHover={hoverTile}
                       renderControl={(id, override, onChange, value) => {
                         const c = { ...controlById.get(id)!, ...override };
                         const props = { control: c, value: value ?? values[id] ?? c.neutral ?? 0,
                                         neutral: session.current?.neutral[id] ?? c.neutral ?? 0,
                                         disabled: !current, values,
                                         onChange: onChange ?? ((v: number) => change(c, v)) };
                         return c.kind === "choice" ? <Choice key={id} {...props} />
                           : c.kind === "toggle" ? <Toggle key={id} {...props} /> : <Slider key={id} {...props} />;
                       }} />
          )}
          {mapOpen && <Suspense fallback={null}><MapPanel
            images={mapImages} thumbs={mapThumbs} largeSlot={mapSlot} folder={folder ? baseName(folder) : ""}
            mode={mapMode} onMode={setMapMode} pointReader={mapPointReader} dropReader={mapDropReader}
            refineReader={mapRefineReader} geotagBusy={geotagOperationActive(geotag) || geotagRecovering}
            onGeotagBusy={() => setStatus(t("geotag.operationActive"))}
            onGeotagPoint={(point) => stageGeotagPoint(point)}
            dates={<MapDates state={find} onChange={changeFind} images={images} immichAvailable={!!immichBase} />}
            selection={selection} onPickPhoto={(photo, event, order) => pickPhoto(photo, event, order, stripPickAnchor)}
            onOpenPhoto={openFromMap} onShowGrid={() => { setTrip({ large: false }); setGrid(true); }}
            onSearchSetUp={() => { setPrefsCard("map-search"); setPrefsOpen("general"); }}
            captureGeotagPoint={captureGeotagPoint}
            onGeotagDraft={reviewGeotagGroup}
            geotag={<GeotagPanel photos={geotagImages} view={shown} selection={selection} companions={partners}
              busy={geotagOperationActive(geotag) || geotagRecovering} recovering={geotagRecovering}
              epoch={engine.current.epoch} onStage={stageGeotagTargets} onApply={applyGeotag}
              onRefine={() => mapRefineReader.current?.()}
              onStop={stopGeotag} onUndo={undoGeotag} onReread={(target) => void rereadGeotag(target)} />}
            targetStrip={<GeotagTargetStrip photos={geotagMapTargetPhotos} thumbs={mapThumbs} selection={selection}
              epoch={engine.current.epoch} busy={geotagOperationActive(geotag) || geotagRecovering}
              needsOnly={geotagNeedsOnly} onNeedsOnly={setGeotagNeedsOnly}
              onSelectAll={() => setSelection(new Set(geotagMapTargetPhotos.map((photo) => photo.imgid)))}
              onPick={(photo, event) => pickPhoto(photo, event, geotagMapTargetPhotos, stripPickAnchor)}
              onPress={pressPhotoForMap} />}
          /></Suspense>}
          {rightMode === "print" && !cropping && (
            <PrintPanel settings={printSettings} onSettings={setPrintSettings} available={printAvailable}
                        printers={printers} info={printInfo?.name === printSettings.printer ? printInfo.info : null}
                        infoError={printInfo?.name === printSettings.printer ? printInfo.error : null}
                        profiles={printProfiles} onAddProfile={() => void addPrintProfile()}
                        aspect={placement ? placement.fullWidth / placement.fullHeight : 1.5}
                        pixelWidth={placement?.fullWidth ?? 0} photos={sheetPhotos.length}
                        proof={proof}
                        onProof={(mode) => changeProof({ mode, profile: printSettings.profile, intent: printSettings.intent })}
                        busy={printBusy} note={printNote} onPrint={() => void printNow()} disabled={!current} />
          )}
          {rightMode === "presets" && !cropping && (
            <PresetsPanel looksOnly={!manageEditingPresets} fold={presetFold} onAnyOpen={setPresetGroupsOpen} focusMode={focusMode}
                          presets={[...BUILTIN_PRESETS, ...presets]} looks={looks} look={look} disabled={!current}
                          preview={(key) => previews.current!.get(key)}
                          onWant={(keys) => { wantedTiles.current = keys; requestTiles(); }}
                          onLook={applyLook}
                          onApply={(preset) => {
                            const entry = editingEntries.find(({ id }) => id === preset.id);
                            if (Object.keys(getPresetMetadata(preset)).length) {
                              showLeftCard("editingPresets");
                              if (!layoutRef.current.left) toggleSide("left");
                              setEditingPresetPick(preset.id);
                            } else if (preset.modulePresets?.length && entry) applyEditingPreset(entry, false, false, false);
                            else applyPreset(preset);
                          }}
                          onHover={hoverTile}
                          lookAmount={lookAmount}
                          onLookAmount={(v) => { record(["look:amount"]); setLookAmount(v); session.current?.setLookAmount(v); }}
                          newPhotos={newPhotos}
                          onNewPhotos={(id) => { setNewPhotos(id); storeNewPhotosPreset(id); }}
                          amount={amount ? { name: amount.name, value: amount.value } : null}
                          onAmount={changeAmount}
                          onRename={(p, name) => storePresets(presets.map((q) => (q.id === p.id ? { ...q, name } : q)))}
                          onUpdate={(p) => {
                            const now = session.current?.values ?? values;
                            const nowCustomHsl = session.current?.customHsl ?? customHsl;
                            if (storePresets(presets.map((q) => (q.id === p.id ? { ...q,
                              values: Object.fromEntries(Object.keys(q.values).map((id) => [id, now[id] ?? q.values[id]])),
                              ...(presetHasHsl(p) ? { customHsl: structuredClone(nowCustomHsl) } : {}) } : q))))
                              setStatus(t("app.status.presetUpdated", { name: p.name }));
                          }}
                          onCreate={() => setNewPreset("plain")}
                          onDelete={(p) => storePresets(presets.filter((q) => q.id !== p.id))}
                          onImport={() => void importShared()}
                          onExportPreset={(p) => void exportPreset(p)}
                          onExportLook={(l) => void exportLook(l)}
                          onDeleteLook={(l) => void deleteLook(l)} />
          )}
          {cropping && (
            <div className="panel crop-card">
              <PanelHead title={t("app.panel.crop")} />
              <section>
                <div className="row-label">{t("app.panel.aspect")}</div>
                <div className="crop-aspect">
                  <select value={cropAspect} onChange={(e) => {
                    if (e.target.value !== "enter-custom") { chooseAspect(e.target.value, cropPortrait); return; }
                    // start from the aspect as it is, as typed for a custom
                    const a = findAspect(cropAspect, cropChoices);
                    const [s, l] = a.id.startsWith("custom:") ? a.label.split(" × ")
                      : Array.isArray(a.ratio) ? [`${a.ratio[1]}`, `${a.ratio[0]}`] : ["1", "1"];
                    setCropEntry(cropPortrait ? [s, l] : [l, s]);
                  }}>
                    {ASPECTS.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                    {cropChoices.length > 0 && <option disabled>──────────</option>}
                    {cropChoices.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                    <option value="enter-custom">{t("app.panel.enterCustom")}</option>
                  </select>
                  <button className="btn" title={t("app.panel.swapOrientation")} disabled={cropAspect === "free"}
                          onClick={() => chooseAspect(cropAspect, !cropPortrait)}>
                    {cropPortrait ? t("app.panel.portrait") : t("app.panel.landscape")}
                  </button>
                </div>
                {cropEntry && (
                  <div className="crop-custom"
                       onKeyDown={(e) => {
                         if (e.key === "Enter") setCustomAspect();
                         else if (e.key === "Escape") setCropEntry(null);
                       }}>
                    <input type="number" min={0} step="any" aria-label={t("app.panel.width")} autoFocus value={cropEntry[0]}
                           onChange={(e) => setCropEntry([e.target.value, cropEntry[1]])} />
                    <span>×</span>
                    <input type="number" min={0} step="any" aria-label={t("app.panel.height")} value={cropEntry[1]}
                           onChange={(e) => setCropEntry([cropEntry[0], e.target.value])} />
                    <button className="btn" onClick={setCustomAspect}>{t("app.action.set")}</button>
                  </div>
                )}
                {cropReady && (() => {
                  const frame = frameSize();
                  const cropped = cropPixels(cropRect, frame);
                  return (
                    <div className="crop-dims">
                      <div className="crop-dim">
                        <span>{t("app.panel.cropDimensions")}</span>
                        <span>{t("app.panel.pixels", { width: formatNumber(cropped.w), height: formatNumber(cropped.h) })}</span>
                      </div>
                      <div className="crop-dim">
                        <span>{t("app.panel.originalDimensions")}</span>
                        <span>{t("app.panel.pixels", { width: formatNumber(frame.w), height: formatNumber(frame.h) })}</span>
                      </div>
                    </div>
                  );
                })()}
                <div className="crop-angle">
                  <button className={`tool${straightening ? " on" : ""}`} disabled={!current}
                          title={keys(t("app.straighten.hint"))}
                          aria-label={t("app.straighten.action")} aria-pressed={straightening}
                          onClick={() => { setGuiding(false); setStraightening(!straighteningRef.current); }}><RulerIcon /></button>
                  {cropTransformSlider("tf_rotate")}
                  <button className="btn small" disabled={!current || uprightBusy || (values.tf_upright ?? 0) !== 0}
                          title={t((values.tf_upright ?? 0) !== 0 ? "app.straighten.uprightHint" : "app.straighten.autoHint")}
                          onClick={() => void runAutoStraighten()}>{t("app.action.auto")}</button>
                </div>
                {autoAngleNote && <div className="note-plain">{autoAngleNote}</div>}
                <div className="row-label">{t("app.panel.rotateFlip")}</div>
                <div className="crop-turn">
                  <button className="tool" title={keys(t("app.action.rotateLeft"))} onClick={() => void turn("ccw")}><RotateIcon /></button>
                  <button className="tool" title={keys(t("app.action.rotateRight"))} onClick={() => void turn("cw")}><RotateIcon right /></button>
                  <button className="tool" title={t("app.panel.flipHorizontal")} onClick={() => void turn("h")}><FlipIcon /></button>
                  <button className="tool" title={t("app.panel.flipVertical")} onClick={() => void turn("v")}><FlipIcon vertical /></button>
                </div>
                <div className="row-label">{t("app.panel.grid")}</div>
                <div className="crop-guide-row">
                  <select className="field" aria-label={t("app.panel.grid")} title={keys(t("app.panel.gridHint"))}
                          data-crop-grid value={cropGrid}
                          onChange={(e) => chooseCropGrid(asCropGrid(e.target.value))}>
                    {CROP_GRIDS.map((g) => <option key={g} value={g}>{t(cropGridLabels[g])}</option>)}
                  </select>
                </div>
                <div className="crop-transform">
                  <div className="row-label">{t("app.panel.perspective")}</div>
                  <div className="upright-tools">
                    <SegmentedControl
                      className="choice upright"
                      label={t("app.panel.perspective")}
                      disabled={!current || uprightBusy}
                      value={guiding ? UPRIGHT_GUIDED : (values.tf_upright ?? 0)}
                      onChange={(m) => void runUpright(m)}
                      options={uprightLabels.map((label, m) => {
                        const Icon = UPRIGHT_ICONS[m];
                        return {
                          value: m,
                          label: <Icon size={15} strokeWidth={1.8} />,
                          title: t("fields.compositeLabel", { group: label, field: t(UPRIGHT_TITLES[m]) }),
                          ariaLabel: label,
                        };
                      })}
                    />
                    {guiding && (
                      <div className="upright-guided">
                        <span className="note-plain">{t("app.straighten.guideCount", { count: values.tf_gn ?? 0, total: MAX_GUIDES })}</span>
                        <button className="btn small" onClick={() => setGuiding(false)}>{t("app.action.done")}</button>
                      </div>
                    )}
                    {uprightNote && <div className="note-plain">{uprightNote}</div>}
                  </div>
                  <div className="row-label">{fieldText("Manual")}</div>
                  {["tf_vertical", "tf_horizontal", "tf_shear", "tf_aspect"].map(cropTransformSlider)}
                  {(() => {
                    const c = controlById.get("tf_constrain")!;
                    const s = session.current;
                    return <Toggle control={c} value={values.tf_constrain ?? c.neutral ?? 1} neutral={s?.neutral.tf_constrain ?? c.neutral ?? 1}
                                   disabled={!current || !controlUsable(c, values, s?.raw)} values={values}
                                   onChange={(v) => change(c, v)} />;
                  })()}
                </div>
                <div className="crop-buttons">
                  <button className="btn" disabled={uprightBusy} onClick={resetCrop}>{t("app.action.reset")}</button>
                  <button className="btn" onClick={() => leaveCrop(false)}>{t("app.action.cancel")}</button>
                  <button className="btn primary" onClick={() => leaveCrop(true)}>{t("app.action.done")}</button>
                </div>
              </section>
            </div>
          )}
          {rightMode === "adjust" && !cropping && editMode === "advanced" && (
            <AdvancedSearch photo={!!current} onPick={searchPick} onOrder={() => setOrderOpen(true)}
                            onCustomize={() => { setPrefsCard("advanced-modules"); setPrefsOpen("modules"); }}
                            applicable={(op) => {
                              if (TONE_MAPPER_OPS.has(op) && !session.current?.toneMappable) return false;
                              if (LAYOUTS.some((layout) => layout.op === op && layout.existingOnly))
                                return !!session.current?.instances.some((i) => i.op === op && i.owner === null && (i.enabled || i.in_history));
                              const i = session.current?.instances.find((x) => x.op === op && x.priority === 0);
                              return !!i && i.switchable !== false;
                            }}
                            reasonFor={(op) => TONE_MAPPER_OPS.has(op) && session.current && !session.current.toneMappable
                              ? t("fields.advanced.toneMapperNonRaw") : undefined} />
          )}
          {rightMode === "adjust" && !cropping && panels.filter((p) => !p.hidden && (p.id !== "transform" || editMode === "advanced")
            && (!p.showIf || editMode === "advanced" || p.showIf(values))).map((p) => (
            <Profiler key={p.id} id={`panel.${p.id}`} onRender={perf.reactCommit}><PanelView editMode={editMode} sessionRevision={historyRev} onPeek={peekPanel} advancedEdits={photoAdvancedEdits?.counts.get(p.id) ?? 0} onAdvancedEdits={openEditingMode} pick={pick?.group === p.id ? pick : null} onPicked={searchPicked} photos={shown} instances={photoInstances} onJumpAdvanced={jumpToAdvanced} onAdvancedEdit={record} onToneMapperGuard={setTmWarning} onTurn={(how) => void turn(how)} panel={p} open={openPanels.has(p.id)} onToggle={(solo) => togglePanel(p.id, solo)}
                       values={values} liveValues={liveValues} session={session.current} disabled={!current} onChange={panelChange}
                       detailLoupe={p.id === "detail" ? detailLoupeEl : undefined}
                       presenceLoupe={p.id === "basic" ? presenceLoupeEl : undefined}
                       onChangeMany={changeMany} histograms={histograms} onPreview={hoverValues}
                       lookView={p.id === "basic" || p.id === "colorgrading" ? lookViewProp : undefined}
                       mood={p.id === "colorgrading" ? mood.subject : undefined}
                       toneTools={p.id === "basic" ? toneToolsEl : undefined}
                       denoiseTools={p.id === "detail" ? denoiseToolsEl : undefined}
                       denoiseHidden={p.id === "detail" && !aidnEdit}
                       colorNoise={p.id === "detail" && (values.aidn_on === 1 || aidnDenoised || (values.cn_amount ?? 0) > 0)}
                       wbTools={p.id === "basic" ? wbToolsEl : undefined}
                       onOptionPreview={setOptPreview}
                       customHsl={p.id === "hsl" ? customHslProp : undefined}
                       onAuto={p.id === "bw" ? () => {
                         if (session.current && autoPending.current.start(session.current)) baseStale.current = true;
                       } : undefined} /></Profiler>
          ))}
          {rightMode === "adjust" && !cropping && editMode === "advanced" && (
            <AdvancedGroup id={TECHNICAL_ID} title={t("app.panel.technical")} photos={shown} session={session.current} revision={historyRev} record={record} pick={pick?.group === TECHNICAL_ID ? pick : null} onPicked={searchPicked} open={openPanels.has(TECHNICAL_ID)} onToggle={(solo) => togglePanel(TECHNICAL_ID, solo)} />
          )}
        </div>
        {!cropping && current && rightMode === "film" && values.sf_on === 1 && (
          <PositiveFooter format={positiveFormat} exporting={positiveExporting} disabled={negBusy || !!negPick}
                          onFormat={(f) => { setPositiveFormat(f); storeNegativeExportFormat(f); }}
                          onExport={() => exportPositive("film")}
                          onTurnOff={sfTurnOff}
                          turnOffLabel={t("app.film.turnOff")}
                          turnOffTitle={t("app.film.turnOffTitle")} />
        )}
        </div>
        {tetherPanel && <div className="right-foot tethering-footer" ref={setTetheringFooter}>
          {!gphotoActive && !tetherCaptureReady && <ShutterButton disabled capturing={omShooting} />}
        </div>}
        {photoTools && <div className="right-foot">
          <button className="btn small" disabled={videoSelected || (!current && inspectedId === undefined) || cropping} onClick={() => setCopying(true)}
                  data-action="copy-settings" title={keys(t("app.action.copyHint"))}>{t("app.action.copy")}</button>
          <button className="btn small" disabled={videoSelected || (!current && inspectedId === undefined) || cropping || !hasClip} onClick={() => void pasteSettings()}
                  data-action="paste-settings" title={keys(t("app.action.pasteHint"))}>{t("app.action.paste")}</button>
          <button className="btn small" disabled={videoSelected || (!current && inspectedId === undefined) || cropping || !previous.current} onClick={pastePrevious}
                  data-action="paste-previous" title={keys(t("app.action.previousHint"))}>{t("app.action.previous")}</button>
        </div>}
      </aside>
      </div>
      {/* the gap before the rail's column */}
      <div />
      <nav className="rail" ref={rail}
           onPointerDown={(e) => { railClickGuard.current.pointerDown(e.button); }}
           onClickCapture={(e) => { if (railClickGuard.current.click(e.detail)) { e.stopPropagation(); e.preventDefault(); } }}
           onContextMenu={onRailContextMenu}
           onKeyDown={onRailKeyDown}>
        {/* in the order of the work: bring photos in, edit them, send them out */}
        <button className={`tool${importOpen ? " on" : ""}`} title={keys(t("app.rail.import"))} data-tour="import"
                onClick={openImport}><ImportIcon /></button>
        {/* the library: the grid of the folder's photos, and back to the filmstrip */}
        <button className={`tool library-toggle${grid && !statsOpen && !peopleOn && !mapOpen ? " on" : ""}`} data-tour="library"
                title={t(grid && !statsOpen && !peopleOn && !mapOpen ? "library.toolbar.filmstrip" : "library.toolbar.grid")}
                onContextMenu={canShowResultsMenu(immichBase, immich?.search) ? showResultsMenu : undefined}
                onClick={() => {
                  const wasCropping = croppingRef.current;
                  if (wasCropping) leaveCrop(false);
                  if (statsOpen) setStatsOpen(false);
                  else if (peopleOn) setPeopleOn(false);
                  else if (!wasCropping && grid && rightMode !== "print" && rightMode !== "map") leaveGridRef.current();
                  else {
                    if (rightMode === "print" || rightMode === "map") setRightMode("adjust");
                    setGrid(true);
                  }
                }}>
          <LibraryIcon />
        </button>
        {/* People: the faces in the photos, in the grid's place; a dot while faces wait to be named */}
        {!hiddenRail.has("people") && (
          <button className={`tool${peopleOn ? " on" : ""}`} title={keys(t("app.rail.people"))} aria-pressed={peopleOn}
                  data-rail-item="people"
                  onClick={() => menuActionsRef.current["people"]?.()}>
            <Users className="icon" size={20} strokeWidth={1.7} />{peopleBadge && <span className="rail-dot" aria-hidden="true" />}
          </button>
        )}
        {/* Map: where the photos in the grid were taken, beside it. People and Statistics have the panel's place */}
        {!hiddenRail.has("map") && (
          <button className={`tool${mapOpen ? " on" : ""}`} title={t("app.rail.map")} aria-label={t("app.rail.map")} aria-pressed={mapOpen}
                  data-tool="map" data-rail-item="map"
                  onClick={() => {
                    const covered = peopleOn || statsOpen;
                    if (peopleOn) setPeopleOn(false);
                    if (statsOpen) setStatsOpen(false);
                    showRight("map", covered);
                  }}>
            <Globe className="icon" size={20} strokeWidth={1.7} />
          </button>
        )}
        <div className="rail-sep" />
        <div className="rail-group" data-tour="edit">
        {/* the tools work on the open photo, not its cell: one opened before
            its folder listed it, or from elsewhere, has none */}
        <button className={`tool${rightOpen && !cropping && rightMode === "adjust" ? " on" : ""}`} title={t("app.rail.adjustments")}
                data-tour="adjust" disabled={videoSelected} onClick={() => showRight("adjust")}>
          <SlidersIcon /></button>
        <button className={`tool${cropping ? " on" : ""}`} title={t("app.rail.crop")} data-tour="crop" disabled={videoSelected || (!current && !gridEntry)}
                onClick={() => (cropping ? leaveCrop(true) : enterCrop())}><CropIcon /></button>
        <button className={`tool${rightOpen && !cropping && masksMode ? " on" : ""}`} title={t("app.rail.masks")} data-tour="masks"
                disabled={videoSelected || !current} onClick={() => showRight("masks")}><LayersIcon /></button>
        <button className={`tool${rightOpen && !cropping && healMode ? " on" : ""}`} title={t("app.rail.heal")}
                data-tour="heal"
                disabled={videoSelected || !current} onClick={() => showRight("heal")}><HealIcon /></button>
        {!hiddenRail.has("zones") && (
          <button className={`tool${rightOpen && !cropping && rightMode === "zones" ? " on" : ""}`} title={t("app.rail.zones")}
                  data-tour="zones" data-rail-item="zones" disabled={videoSelected || !current} onClick={() => showRight("zones")}><ZonesIcon /></button>
        )}
        {!hiddenRail.has("film") && (
          <button className={`tool${rightOpen && !cropping && rightMode === "film" ? " on" : ""}`}
                  title={t("app.rail.filmSimulation")} data-tour="film" data-rail-item="film" disabled={videoSelected || !current} onClick={() => showRight("film")}><FilmSimIcon /></button>
        )}
        {!hiddenRail.has("negative") && (
          <button className={`tool${rightOpen && !cropping && rightMode === "negative" ? " on" : ""}`}
                  title={t("app.rail.filmNegative")} data-tour="negative" data-rail-item="negative" disabled={videoSelected || !current} onClick={() => openNegative()}><FilmIcon /></button>
        )}
        {!hiddenRail.has("presets") && (
          <button className={`tool${rightOpen && !cropping && rightMode === "presets" ? " on" : ""}`} title={t("editingPresets.looks")}
                  data-tour="presets" data-rail-item="presets" disabled={videoSelected}
                  onClick={() => { setManageEditingPresets(false); showRight("presets", manageEditingPresets); }}><PresetsIcon /></button>
        )}
        </div>
        {tethering && <button className={`tool${rightOpen && tetherPanel ? " on" : ""}`}
          title={t("app.rail.tethering")} aria-label={t("app.rail.tethering")}
          aria-pressed={rightOpen && tetherPanel} data-tool="tethering" onClick={() => showRight("tether")}>
          <Camera size={18} />
        </button>}
        <div className="rail-sep" />
        <div className="rail-group" data-tour="send-out">
        <button className="tool" title={keys(t("app.rail.export"))} data-tour="export" disabled={videoSelected} onClick={() => setExporting(true)}><ExportIcon /></button>
        {!hiddenRail.has("print") && (
          <button className={`tool${rightOpen && !cropping && rightMode === "print" ? " on" : ""}`} title={keys(t("app.rail.print"))}
                  data-tour="print" data-rail-item="print" disabled={videoSelected} onClick={() => showRight("print")}><PrintIcon /></button>
        )}
        </div>
        <div className="rail-fill" />
        <button className="tool" title={t("app.rail.guide")} onClick={() => setTouring(true)}><HelpIcon /></button>
        <button className="tool" title={keys(t("app.rail.shortcuts"))} onClick={() => setShortcutsOpen(true)}><KeyboardIcon /></button>
        <button className="tool" title={keys(t("app.rail.preferences"))} data-tour="prefs" onClick={() => setPrefsOpen(true)}><GearIcon /></button>
      </nav>
    </div>
    {railMenu && <PeopleMenu menu={railMenu} label={t("app.rail.menu.aria")} onClose={() => setRailMenu(null)} />}
    {shortcutsOpen && <ShortcutsDialog onClose={() => setShortcutsOpen(false)} />}
    {!!confirmMapClose && <GeotagDiscardDialog text={t("geotag.leaveConfirmText")}
      onClose={() => { setConfirmMapClose(false); mapCloseAction.current = null; }} onDiscard={() => {
        if (geotagExitBlocked()) { setConfirmMapClose(false); mapCloseAction.current = null; return; }
        clearGeotagDraft();
        const action = mapCloseAction.current;
        mapCloseAction.current = null;
        setConfirmMapClose(false);
        action?.();
      }} onReview={() => {
        setConfirmMapClose(false);
        mapCloseAction.current = null;
        document.querySelector<HTMLElement>(".geotag-apply")?.scrollIntoView({ block: "nearest" });
      }} />}
    {unsavedPhoto && <UnsavedPhotoDialog {...unsavedPhoto} />}
    {/* that question is answered first: quitting waits for it */}
    {quitView && !unsavedPhoto && <QuitDialog view={quitView} name={baseName(current?.path ?? "")}
                             onAnyway={() => quitting.anyway()} onKeep={() => quitting.keep()} />}
    {resetConfirmation && <ResetPhotosDialog count={resetConfirmation.count} sidecar={resetConfirmation.sidecar}
      onClose={() => setResetConfirmation(null)} onConfirm={(skipConfirmation, deleteSidecar) => {
        setResetConfirmation(null);
        if (skipConfirmation) settings.set("immage.skipResetConfirmation", "1");
        resetConfirmation.run(deleteSidecar);
      }} />}
    {supportBundle && <SupportBundleDialog values={supportBundle} onClose={() => setSupportBundle(null)} />}
    {folderMoveDialog && <FolderMoveDialog key={folderMoveDialog.job} {...folderMoveDialog}
      onConfirm={(copy, overwrite) => void confirmFolderMove(copy, overwrite)} onClose={closeFolderMove} />}
    {indexUi.overlays}
    {moveDialog && <MoveDialog plan={moveDialog.plan} error={moveDialog.error} copy={moveDialog.copy}
                               companions={moveDialog.companions.length} withCompanions={moveDialog.withCompanions}
                               onCompanions={(on) => void planMove({ ...moveDialog, withCompanions: on })}
                               pattern={moveDialog.pattern} lastPattern={loadMovePattern()}
                               onPattern={(pattern) => {
                                 storeMoveSubfolders(pattern);
                                 if (pattern !== moveDialog.pattern) void planMove({ ...moveDialog, pattern });
                               }}
                               onConfirm={(copy, keep) => void confirmMove(copy, keep)} onClose={() => setMoveDialog(null)} />}
    {orderOpen && current && session.current && <ModuleOrderDialog session={session.current}
      onBeforeApply={() => record([`order:${performance.now()}`], t("dialogs.moduleOrder.title"))}
      onClose={() => setOrderOpen(false)} />}
    {photoCraftChoice && <EditInChoiceDialog spec={photoCraftChoice.spec} busy={!!photoCraftBusy}
      onClose={() => closePhotoCraftChoice(photoCraftChoice.focusId)}
      onEdit={(choice) => {
        const allowPsb = !!photoCraftChoice.spec.modes.find(mode => mode.value === choice)?.tag;
        void editIn(photoCraftChoice.action, photoCraftChoice.targets, choice, photoCraftChoice, allowPsb);
      }} />}
    {pureRawChoice && <EditInChoiceDialog spec={pureRawChoice.spec} busy={pureRawBusy}
      onClose={() => closePureRaw(pureRawChoice.focusId)}
      onEdit={(mode) => void choosePureRaw(pureRawChoice.action, pureRawChoice.targets, pureRawChoice.focusId, false, mode)} />}
    {heliconChoice && <EditInChoiceDialog spec={heliconChoice.spec} busy={heliconBusy}
      onClose={() => closeHelicon(heliconChoice.focusId)}
      onEdit={(mode) => void chooseHelicon(heliconChoice.action, heliconChoice.targets, heliconChoice.focusId, false, mode)} />}
    {renameGroups && <RenameDialog groups={renameGroups} onApply={applyRename} onClose={() => setRenameGroups(null)} />}
    {captureDialog && <CaptureTimeDialog {...captureDialog} onApply={applyCaptureTimes} onClose={() => setCaptureDialog(null)} />}
    {fileMenu && (() => {
      const hit = images.find((i) => i.imgid === fileMenu.imgid);
      const local = fileMenu.targets.filter(localPhoto);
      // a stacked JPEG or HEIF gets no virtual copy of its own; its raw does
      const behindRaw = new Set([...partners.values()].flat().map((p) => p.imgid));
      const sources = editInTargets(fileMenu.targets);
      const markable = fileMenu.targets.filter(canMark);
      // in place, a JPEG or other RGB photo is denoised too; a DNG is made only from raws
      const denoiseInplace = denoiseMode === "inplace";
      const denoiseTargets = [...new Map(fileMenu.selected.map(originalOf)
        .filter((i) => localPhoto(i) && (denoiseInplace || fileKind(i.filename) === "RAW")).map((i) => [i.imgid, i])).values()];
      const hitOriginal = hit && originalOf(hit);
      const denoisePreview = denoiseTargets.find((i) => i.imgid === hitOriginal?.imgid) ?? denoiseTargets[0];
      const copies = local.filter((i) => i.copy);
      const transformable = grid ? transformTargets(fileMenu.targets, behindRaw, (i) => !localPhoto(i)) : [];
      const resettable = grid ? resetTargets(fileMenu.targets, behindRaw, (i) => !localPhoto(i)) : [];
      // a paste changes exactly the photos clicked or selected, not their stacked partners (pasteTargets)
      const pastable = grid ? fileMenu.selected.filter(localPhoto) : [];
      const jumpTarget = showInLibraryTarget(hit, { activeSearch: !!immich, currentFolder: folder, grid, roots: folders });
      const immichItems = immichMenuState({ immichBase, immichSearch: immich?.search, hit, photoUrl, searchUrl });
      return (
        <FileMenu x={fileMenu.x} y={fileMenu.y}
                  cull={(() => {
                    // an Auto Cull under review: its verdict on the photos, shown only where it would change one
                    if (!reviewing) return null;
                    const ds = fileMenu.selected.map((i) => ({ i, d: cull.decisions.get(decisionKey(i.path, i.version)) })).filter((x) => x.d);
                    if (!ds.length) return null;
                    const list = ds.map((x) => x.i);
                    return {
                      keep: ds.some((x) => x.d!.status !== "keep") ? () => void cullDecide(list, "keep", null) : undefined,
                      reject: ds.some((x) => x.d!.status !== "reject") ? () => void cullDecide(list, "reject", null) : undefined,
                      best: ds.length === 1 && ds[0].d!.group !== null && !(ds[0].d!.best && ds[0].d!.status === "keep") ? () => void cullDecide(list, "keep", true) : undefined,
                      // "Undo my change": the photos whose status, set or best mark differs from the proposal
                      undo: ds.some((x) => x.d!.edited) ? () => void cullDecide(list.filter((i) => !!cull.decisions.get(decisionKey(i.path, i.version))?.edited), "proposed", null) : undefined,
                      // By set, the frames can leave their set, move to another or be picked up
                      remove: bySet && ds.some((x) => x.d!.group !== null) ? () => void removeFromSet(ds.map((x) => x.d!)) : undefined,
                      move: bySet ? () => openMenu({ kind: "move", x: fileMenu.x, y: fileMenu.y, ids: list.map((i) => i.imgid) }) : undefined,
                      pickUp: bySet ? () => pickUp(list.map((i) => i.imgid)) : undefined,
                    };
                  })()}
                  onSimilar={grid && hit && photoOnly(hit) && smartAvailable(clipReady, !!immichBase, remoteClip) ? () => void showSimilar(hit) : undefined}
                  rate={hit && canMark(hit) && markable.length ? {
                    rating: markable.every((i) => i.rating === markable[0].rating && !i.rejected) ? markable[0].rating : null,
                    labels: markable.reduce((m, i) => m & i.labels, 31),
                    rejected: markable.every((i) => i.rejected),
                    picked: markable.every(isPicked),
                    togglePick: () => void togglePick(markable),
                    setRating: (n) => rateSelection(hit, { rating: n, rejected: false }, markable),
                    toggleLabel: (bit) => rateSelection(hit, { labels: bit }, markable),
                    toggleReject: () => rateSelection(hit, { rejected: !markable.every((i) => i.rejected) }, markable),
                  } : null}
                  onKeywords={grid && markable.length ? () => window.dispatchEvent(new CustomEvent("grid-keywords", {
                    detail: markable.map(i => i.imgid),
                  })) : undefined}
                  onMoveTo={fileMenu.targets.some(photoOnly) ? (copy) => void moveToFolder(copy, fileMenu.targets) : undefined}
                  onRename={grid && local.length > 0 && local.length === fileMenu.targets.length
                    ? () => startRename(local) : undefined}
                  captureCount={local.length} onCaptureTime={() => startCaptureAdjustment(local, hit)}
                  canUndoCapture={captureUndo.length > 0} onUndoCapture={startCaptureUndo}
                  onTransform={transformable.length ? (how) => void transformPhotos(transformable, how) : undefined}
                  adjust={grid ? {
                    copy: hit && localPhoto(hit) && !cropping ? () => {
                      copyFromMenu.current = hit;
                      const open = currentRef.current;
                      reopenAfterCopy.current = open && !isOpen(hit) ? { path: open.path, imgid: open.imgid } : null;
                      setCopying(true);
                    } : undefined,
                    paste: hasClip && pastable.length && !cropping ? () => void pasteSettings(undefined, undefined, pastable) : undefined,
                    pasteCount: Math.max(1, pastable.length),
                  } : undefined}
                  resetCount={resettable.length}
                  onReset={resettable.length ? () => requestResetPhotos(resettable) : undefined}
                  copyable={sources.length} copies={copies.length === local.length ? copies.length : 0}
                  onCopy={() => void createCopies(sources)} onRemoveCopies={() => void removeCopies(copies)}
                  mergeable={hdrBrackets(sources.map(originalOf)).length}
                  onMergeHdr={() => setHdrMerging(hdrBrackets(sources.map(originalOf)))}
                  stitchable={panoFrames(sources).length} onMergePano={() => setPanoMerging(panoFrames(sources))}
                  onDenoise={grid && denoisePreview ? () => {
                    setBatchDenoise({
                      preview: denoisePreview, photos: denoiseTargets, skipped: fileMenu.selected.length - denoiseTargets.length,
                      inPlace: denoiseInplace,
                    });
                  } : undefined} denoiseBusy={denoiseRunning}
                  onShowInLibrary={jumpTarget ? () => showInLibrary(jumpTarget) : undefined}
                  reveal={!hit ? null : hit.remote ? hit.remote.localPath ?? (isRemote(hit) ? null : hit.path) : hit.path}
                  rejected={hit && localPhoto(hit) ? local.filter((i) => i.rejected).length : null}
                  photo={immichItems.photo}
                  results={immichItems.results}
                  parentFolder={immichItems.parentFolder}
                  onImportParent={importImmichParent}
                  onDelete={() => void deleteRejected(local.filter((i) => i.rejected))}
                  editIn={hit && localPhoto(hit) ? plugins.map((cfg) => {
                    const action = { cfg };
                    const handoff = pluginHandoff(cfg);
                    const busy = handoff === "photocraft" ? photoCraftBusy : null;
                    const stacker = handoff === "helicon" || handoff === "macrostudio";
                    const pureRaw = handoff === "pureraw";
                    const busyReason = busy?.choice === "copy" ? t("app.status.pluginBusyCopying", { name: cfg.name, file: busy.file })
                      : busy?.choice === "original" ? t("app.status.pluginOpening", { name: cfg.name, file: busy.file })
                      : busy || (heliconBusy && stacker) || (pureRawBusy && pureRaw) ? t("app.status.pluginBusy", { name: cfg.name }) : null;
                    const plan = editInMenu;
                    const hint = plan?.menu === fileMenu && plan.programs === plugins ? plan.hints.get(cfg.id) : undefined;
                    const needsPreflight = needsMenuPreflight(cfg, sources, fileMenu.selected.length);
                    const why = busyReason ?? unfit(action, sources)
                      ?? (needsPreflight && hint === undefined ? t("dialogs.common.preparing") : null)
                      ?? (hint === false ? t("plugins.menu.unavailable") : null);
                    const name = cfg.name.replace(/\.{3}/gu, "…").replace(/[\s…]+$/u, "");
                    const opensChooser = !why && (needsPreflight ? hint === null : handoff !== "photocraft"
                      || !!photoCraftChoiceKind(handoff, fileMenu.selected.length, sources));
                    return { action, label: name + (opensChooser ? "…" : ""), why,
                      hint: why ?? (hint || t(opensChooser ? "plugins.custom.askHint" : "plugins.menu.open")) };
                  }) : null}
                  onEditInOpen={() => setEditInMenuOpened(fileMenu)}
                  onEditIn={(action, optionHeld) => void chooseEditIn(action, sources, fileMenu.selected.length, fileMenu.imgid, optionHeld)} onSetUpPlugins={() => setPrefsOpen("plugins")}
                  onClose={() => { setFileMenu(null); setEditInMenuOpened(null); setEditInMenu(undefined); }} />
      );
    })()}
    <AgxPresetLoader ready={!!current} photo={current} onPick={(v) => change(controlById.get("profile")!, v)} onStatus={setStatus} />
    {prefsOpen && (
      <PreferencesDialog onOpenPeople={() => menuActionsRef.current["people"]?.()} tethering={tethering} omCamera={omCamera}
                         omTransport={omTransport}
                         onOmTransport={(next) => { settings.set("immage.omTransport", next); setOmTransport(next); }}
                         onTethering={(enabled) => {
        settings.set("immage.tethering", enabled ? "1" : "0");
        setTethering(enabled);
        if (!enabled) {
          setCaptureFolder(null);
          setCaptureReady(false);
          if (rightMode === "tether") setRightMode("adjust");
        }
      }} openGenerated={openGenerated} onOpenGenerated={(on) => { storeOpenGenerated(on); setOpenGenerated(on); }} loupe={loupeEnabled} onLoupe={(on) => { storeLoupe(on); setLoupeEnabled(on); loupeEnabledRef.current = on; setLoupePicking(false); setLoupeShown(false); if (on && !gridRef.current) session.current?.requestLoupe(); }} presets={[...BUILTIN_PRESETS, ...presets].filter((preset) => !Object.keys(getPresetMetadata(preset)).length && !preset.modulePresets?.length
        && (Object.keys(preset.values).length || presetHasHsl(preset)))} newPhotos={newPhotos}
                         onNewPhotos={(id) => { setNewPhotos(id); storeNewPhotosPreset(id); }}
                         onSaveCurrent={current ? () => setNewPreset("newPhotos") : null}
                         focus={prefsOpen === true ? undefined : prefsOpen} card={prefsCard}
                         plugins={plugins} onPlugins={setPlugins} addingPlugin={addingPlugin || !pluginsReady} onAddPlugin={addProgram}
                         canvas={canvasColor} onCanvas={(v) => { setCanvasColor(v); storeCanvas(v); }}
                         overlayColor={overlayColor} onOverlayColor={(v) => { setOverlayColor(v); storeOverlayColor(v); }}
                         guideColor={guideColor} onGuideColor={(v) => { setGuideColor(v); storeGuideColor(v); }}
                         focusMode={focusMode} onFocusMode={(on) => { setFocusMode(on); storeFocusMode(on); }}
                         editMode={editMode} onEditMode={chooseEditMode}
                         accel={accel}
                         autoHide={autoHide} onAutoHide={(on) => { setAutoHide(on); storeAutoHide(on); }}
                         perfHud={perfHud} onPerfHud={(on) => { setPerfHud(on); perf.enable(on); }}
                         onBenchmark={current ? () => {
                           setPrefsOpen(false);
                           runGuiBenchmark().then(({ path }) => setStatus(t("app.status.benchmarkSaved", { path })))
                             .catch((e) => setStatus(t("app.status.benchmarkError", { error: e })));
                         } : null}
                         onGpuCheck={current ? () => {
                           setPrefsOpen(false);
                           runGpuCheck().then(({ path, passed, total }) => setStatus(t("app.status.gpuCheckSaved", { path, passed, total })))
                             .catch((e) => setStatus(t("app.status.gpuCheckError", { error: e })));
                         } : null}
                         onTune={current ? () => { setPrefsOpen(false); setTunerOpen(true); } : null}
                         onRelaunch={saveAndRelaunch}
                         onClose={() => { session.current?.refreshModuleChoices(); setPrefsOpen(false); setPrefsCard(undefined); }} />
    )}
    {tunerOpen && <PerformanceTuner run={runGuiBenchmark} photo={current?.path} raw={session.current?.raw} previewArea={viewport()}
      onOverlay={setPerfHud}
      onRelaunch={saveAndRelaunch}
      onClose={() => { setTunerOpen(false); setPrefsOpen("performance"); }} />}
    {stopWork && <StopWorkDialog {...stopWork} />}
    <UpdateBanner prepare={stopEngine} wait={beforeUpdate} mayStop={mayStopWork} resume={() => { void commands.cameraResume(); }} />
    {newPreset && (
      <NewPresetDialog values={values} customHsl={customHsl} groups={[...new Set(presets.map((p) => p.group))].sort()}
                       forNewPhotos={newPreset === "newPhotos"}
                       moduleChoices={newPreset === "plain" ? moduleChoices : undefined}
                       startEmpty={newPreset === "plain" && editingPresetsOpen}
                       metadata={newPreset === "plain" && currentEntry && localPhoto(currentEntry) ? {
                         ...currentEntry.metadata,
                         ...(inspectedEntry && isOpen(inspectedEntry) ? metaText : null),
                         rating: currentEntry.rating,
                         labels: currentEntry.labels,
                         location: currentEntry.location ?? null,
                         captureTime: currentEntry.exif.datetime,
                       } : undefined}
                       onClose={() => setNewPreset(false)}
                       onSave={(p, forNew) => {
                         if (storePresets([...presets, p])) {
                           if (editingPresetsOpen) setEditingPresetPick(p.id);
                           if (forNew) { setNewPhotos(p.id); storeNewPhotosPreset(p.id); }
                         }
                         setNewPreset(false);
                       }} />
    )}
    {importOpen && (
      <ImportView onClose={() => setImportOpen(false)} onImportDone={importDone} onShowImported={showImported}
                  onOpenSettings={openImmichPrefs} />
    )}
    {touring && <Tour onClose={endTour} />}
    {dropping && <div className="drop-target"><span>{t("app.dropTarget")}</span></div>}
    {copying && <CopyDialog onCopy={copySettings} readModules={readCopyModules} readMasks={readCopyMasks}
                            inPlace={denoiseMode === "inplace" || values.aidn_on === 1 || (values.cn_amount ?? 0) > 0}
                            onClose={() => {
                              copyFromMenu.current = null;
                              setCopying(false);
                              const was = reopenAfterCopy.current;
                              reopenAfterCopy.current = null;
                              // queued after the copy, which runs in its own engine turn
                              if (was) void engineTurn(async () => { if (!session.current) await reopenAfterBatch(was); });
                            }} />}
    {hdrMerging && <HdrDialog count={hdrMerging.length} onRun={(align) => runHdrMerge(hdrMerging, align)}
                              onClose={() => setHdrMerging(null)} />}
    {panoMerging && <PanoDialog photos={panoMerging}
                                onRun={(projection, crop) => runPanoMerge(panoMerging, projection, crop)}
                                onClose={() => setPanoMerging(null)} />}
    {denoising && <DenoiseDialog thumb={navThumb} imgid={denoising.imgid} path={denoising.path} explain={(e) => String(enhanceError(e))}
      center={viewCenter()} shared={denoising.recipe}
      inPlace={denoising.inPlace ? { on: values.aidn_on === 1, amount: values.aidn_amount, detail: values.aidn_detail } : undefined}
      sharpening={session.current?.imgid === denoising.imgid ? denoiseSharpening(session.current) : undefined}
      colorNoise={session.current?.imgid === denoising.imgid ? denoiseColor(session.current) : undefined}
      onUndo={() => {
        const { inPlace, imgid } = denoising;
        setDenoising(null);
        if (!inPlace) void undoEnhancement({ kind: "denoiseOff" });
        else if (session.current?.imgid === imgid) changeMany([["aidn_on", 0], ["cn_amount", 0]], t("dialogs.denoise.title"));
      }}
      prepare={async () => {
        const s = session.current;
        if (s?.imgid === denoising.imgid) await s.saveForPreview();
        await denoiseModel(denoising.inPlace ? { path: denoising.path, raw: s?.raw !== false } : undefined);
      }}
      onRun={(choice) => {
        const open = session.current?.imgid === denoising.imgid;
        const edits = open ? Object.entries(choice.sharpening) : [];
        if (open && choice.color !== undefined && choice.color !== (session.current!.values.cn_amount ?? 0))
          edits.push(["cn_amount", choice.color]);
        // one step in History: the denoise in place with its sharpening
        if (denoising.inPlace && open)
          edits.push(["aidn_on", 1], ["aidn_amount", choice.amount], ["aidn_detail", choice.detail]);
        if (edits.length) changeMany(edits, t("dialogs.denoise.title"));
        // the DNG is made from the saved edit (denoisePhoto), so it has the sharpening
        if (!denoising.inPlace) runDenoise([denoising], choice);
      }}
      onClose={() => setDenoising(null)} />}
    {batchDenoise && <DenoiseDialog imgid={batchDenoise.preview.imgid} path={batchDenoise.preview.path} explain={(e) => String(enhanceError(e))} center={{ u: 0.5, v: 0.5 }}
      batch={{ preview: batchDenoise.preview, count: batchDenoise.photos.length, skipped: batchDenoise.skipped }}
      inPlace={batchDenoise.inPlace ? {} : undefined}
      colorNoise={batchDenoise.inPlace ? BATCH_COLOR : undefined}
      prepare={async () => {
        if (session.current?.imgid === batchDenoise.preview.imgid) await session.current.saveForPreview();
        await denoiseModel(batchDenoise.inPlace
          ? { path: batchDenoise.preview.path, raw: fileKind(batchDenoise.preview.filename) === "RAW" } : undefined);
      }}
      onRun={(choice) => {
        if (!batchDenoise.inPlace) return runDenoise(batchDenoise.photos, choice, true);
        // the edit goes on each photo as a paste does, and each is prepared when opened
        void pasteSettings({ values: { aidn_on: 1, aidn_amount: choice.amount, aidn_detail: choice.detail,
                                          cn_amount: choice.color ?? 0 } },
                           { name: t("dialogs.denoise.title"), targets: batchDenoise.photos, grid, options: {} });
      }}
      onClose={() => setBatchDenoise(null)} />}
    {negWarning && (
      <div className="modal-backdrop">
        <div className="modal neg-warn" role="dialog" aria-modal="true" aria-labelledby="neg-warn-title">
          <div className="modal-head"><h2 id="neg-warn-title">{t("app.negative.title")}</h2></div>
          <div className="modal-body">
            <p>{t("app.negative.warningTools")}</p>
            <p>{t("app.negative.warningControls")}</p>
            <label className="row check">
              <input type="checkbox" checked={negNoWarn} onChange={(e) => setNegNoWarn(e.target.checked)} />
              {t("app.negative.dontWarn")}
            </label>
          </div>
          <div className="modal-foot">
            <button className="btn" onClick={() => { negWarnStay.current = false; setNegWarning(false); }}>{t("app.action.cancel")}</button>
            <button className="btn primary" autoFocus onClick={() => {
              if (negNoWarn) storeNegWarn(false);
              setNegWarning(false);
              if (negWarnStay.current) negWarnStay.current = false;
              else showRight("negative", true);
            }}>{t("app.action.continue")}</button>
          </div>
        </div>
      </div>
    )}
    <InPlaceDialog />
    {exclusive && (
      <div className="modal-backdrop">
        <div className="modal neg-warn" role="dialog" aria-modal="true" aria-labelledby="exclusive-warn-title">
          <div className="modal-head"><h2 id="exclusive-warn-title">{exclusive.title}</h2></div>
          <div className="modal-body"><p>{exclusive.body}</p></div>
          <div className="modal-foot">
            <button className="btn" onClick={() => setExclusive(null)}>{t("app.action.cancel")}</button>
            <button className="btn primary" autoFocus onClick={() => { const go = exclusive.go; setExclusive(null); go(); }}>
              {t("app.action.continue")}</button>
          </div>
        </div>
      </div>
    )}
    {tmWarning && (
      <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={t("app.tonemapper.warningTitle")} data-tonemapper-warning>
        <div className="modal neg-warn">
          <div className="modal-head"><h2>{t("app.tonemapper.warningTitle")}</h2></div>
          <div className="modal-body">
            <p>{t("app.tonemapper.warningBody", { current: tmWarning.current, next: tmWarning.next })}</p>
          </div>
          <div className="modal-foot">
            <button className="btn" onClick={() => setTmWarning(null)}>{t("app.action.cancel")}</button>
            <button className="btn" onClick={() => { const go = tmWarning.onEnableAnyway; setTmWarning(null); go(); }}>
              {t("app.tonemapper.enableAnyway")}</button>
            <button className="btn primary" autoFocus onClick={() => { const go = tmWarning.onSwitch; setTmWarning(null); go(); }}>
              {t("app.tonemapper.switchTo", { name: tmWarning.next })}</button>
          </div>
        </div>
      </div>
    )}
    {exporting && <ExportDialog current={inspectedEntry && localPhoto(inspectedEntry) ? inspectedEntry : ordinaryCurrentEntry} shown={oldestFirst.filter(localPhoto)} canUpscale={!!accel?.length}
                                selected={oldestFirst.filter((i) => selection.has(i.imgid) && localPhoto(i))}
                                unsavedRemoval={generativePreview && current && generativePreview.imgid === current.imgid ? {
                                  imgid: current.imgid, name: baseName(current.path), update: !!removalCopy?.update,
                                  onSave: generativeApply && !generativeBusy && !aiBusy ? () => void runGenerativeApply() : null,
                                } : null}
                                onClose={() => setExporting(false)} onKeywordsChanged={(tagged) => {
                                  patchImages(new Map(tagged.map(({ imgid, keywords }) =>
                                    [imgid, { keywords, ...clearedMetadataFields(currentEntryOf(imgid) ?? {}, ["keywords"]) }])));
                                  reloadKeywords();
                                }} />}
    </div>
    </CheckerViewer.Provider>
  );
}

// the open photo: its file, and which version of it (a virtual copy's own
// imgid), null until the engine has opened a file named by its path alone
type Opened = { path: string; imgid: number | null };



type RightMode = "adjust" | "presets" | "masks" | "heal" | "zones" | "film" | "negative" | "print" | "map" | "tether";
// the photo area a film border pick reads before one is picked: darktable's
// default picker box
const NEG_AREA: [number, number, number, number] = [0.02, 0.02, 0.98, 0.98];
// the Negative panel's eyedroppers for one control each
const NEG_AUTO = { dmax: autoDmax, offset: autoOffset, black: autoBlack, exposure: autoPrintExposure,
                   shadows: autoWbLow, highlights: autoWbHigh };
const NEG_PICK_LABELS: Record<NegPick, string> = {
  border: "Film border", area: "Photo area", dmax: "White Point", offset: "Black Point", black: "Blacks",
  exposure: "Negative Exposure", shadows: "Neutral Shadows", highlights: "Neutral Highlights",
};
// the Library panel's foldable cards; each keeps its open state under
// immage.<id>.open
const LEFT_CARDS = ["editingPresets", "metadata", "keywording", "people", "folders", "savedFilters", "history"] as const;
type LeftCard = typeof LEFT_CARDS[number];
const RIGHT_TITLES: Record<RightMode, string> = { adjust: t("app.panel.adjustments"), presets: t("app.panel.presets"), masks: t("app.panel.masks"), heal: t("app.panel.heal"),
                                                  zones: t("app.panel.zoneSystem"), film: t("app.panel.filmSimulation"), negative: t("app.panel.negative"),
                                                  print: t("app.panel.print"), map: t("app.panel.map"), tether: t("app.rail.tethering") };

