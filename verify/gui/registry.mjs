import { editInChoice } from './specs/edit-in-choice.mjs';
import { editInRefresh } from './specs/edit-in-refresh.mjs';
import { importBackup } from './specs/import-backup.mjs';
import { importPrecull } from './specs/import-precull.mjs';
import { clippingMode } from './specs/clipping-mode.mjs';
import { beforeHold } from './specs/before-hold.mjs';
import { lookPad, lookPadDrag, lookPadFilled, lookPadLeave } from './specs/look-pad.mjs';
import { panelFollows } from './specs/panel-follows.mjs';
import { sliderRightClick, sliderRightDrag } from './specs/slider-right-click.mjs';
import { straightenDrag, straightenRightClick } from './specs/straighten-drag.mjs';
import { metadataLabels } from './specs/metadata-labels.mjs';
import { italianScreens, japaneseScreens, portugueseScreens } from './specs/italian-screens.mjs';
import { exportDng } from './specs/export-dng.mjs';
import { exportHdr } from './specs/export-hdr.mjs';
import { assistantOff, assistantLive, assistantNoop, assistantStopUser, assistantUndoDuring, assistantDialog, assistantTurnOff, assistantHidden, assistantAdvanced, assistantNewPhoto, assistantRender, assistantGrid, assistantSwitchPhoto, assistantEngineRestart, assistantQuit } from './specs/assistant-window.mjs';
import { exportCaptionFit } from './specs/export-caption-fit.mjs';
import { presetTileMenu } from './specs/preset-tile-menu.mjs';
import { aiModelsPage } from './specs/ai-models-page.mjs';
import { aiModelsMoved } from './specs/ai-models-moved.mjs';
import { marksInStack } from './specs/marks-in-stack.mjs';
import { dngStacks, dngStacksRename, dngStacksView, dngStacksCull, dngStacksMove } from './specs/dng-stacks.mjs';
import { locationMap } from './specs/location.mjs';
import { aiMaskPaste } from "./specs/ai-mask-paste.mjs";
import { maskMatch } from "./specs/mask-match.mjs";
import { pathMask } from "./specs/path-mask.mjs";
import { faceMaskSetup, faceMaskAll, faceMaskPick, faceMaskNone } from "./specs/face-masks.mjs";
import { pixelMaskSelect, pixelMaskSubtract, pixelMaskPersist, pixelMaskDarktable } from "./specs/pixel-masks.mjs";
import { batchDenoise, sharedEnhanceRaw } from './specs/batch-denoise.mjs';
import { colorRange } from './specs/color-range.mjs';
import { colorProfiles } from "./specs/color-profiles.mjs";
import { maskFold } from './specs/mask-fold.mjs';
import { overlayOvershoot } from './specs/overlay-overshoot.mjs';
import { curvedGradient } from './specs/curved-gradient.mjs';
import { maskHiddenEdit } from './specs/mask-hidden-edit.mjs';
import { maskMenu, maskResetSliders } from './specs/mask-menu.mjs';
import { assistantMask, assistantMaskRefused, assistantMaskAi } from './specs/assistant-masks.mjs';
import { maskInvertRange } from './specs/mask-invert-range.mjs';
import { negativeProfileMemory } from './specs/negative-profile-memory.mjs';
import { negativeSteps } from './specs/negative-steps.mjs';
import { negativeRoll } from './specs/negative-roll.mjs';
import { agxPresets } from './specs/agx-presets.mjs';
import { agxOwnPresets } from './specs/agx-own-presets.mjs';
import { matchCamera } from './specs/match-camera.mjs';
import { resetAllProfile } from './specs/reset-all-profile.mjs';
// SPDX-License-Identifier: GPL-3.0-or-later
import { photoMarks } from './specs/photo-marks.mjs';
import { startup, exposure, splash } from './specs/smoke.mjs';
import { sliderInput, sliderClick, history, rail, sliders, panelScroll, leftScroll } from './specs/controls.mjs';
import { sliderAdvancedJump } from './specs/slider-advanced-jump.mjs';
import { moduleOptions, preferencesHelp, preferencesSearch, preferencesSize, preferencesLanguages } from './specs/preferences.mjs';
import { batchPaste } from './specs/batch-paste.mjs';
import { guiBenchmark } from './specs/benchmark.mjs';
import { cases } from './suites.mjs';
import { cropGuides,cropLocked,cropPortrait,cropOptions,cropAutoStraighten,cropStraightenReset,cropGuidedUpright,cropUndo,cropShear,beforeAfterIdle,cropZoomDims,cropFromGridInfo,cropDiscardOnGrid,cropGuideOverlays,cropDragRotate } from './specs/crop.mjs';
import { rangeContract,choiceContract,wbPicker } from './specs/ranges.mjs';
import * as workflows from './specs/workflows.mjs';
import * as dialogs from './specs/dialogs.mjs';
import * as regressions from './specs/regressions.mjs';
import { moduleOutput,moduleSwitch,panorama,immichWorkflow } from './specs/modules.mjs';
import { siteShots } from './specs/site.mjs';
import { zoomReady, fitDetail, zoomBelowFit, navigatorZoom } from './specs/zoom.mjs';
import { demo } from './specs/demo.mjs';
import { overlayOpacity } from './specs/overlay.mjs';
import { shiftRange } from './specs/shift-range.mjs';
import { lensProfile, lensPick, lensOtherMount, demosaicMethod } from './specs/lens.mjs';
import { themes, workspaceLayout } from './specs/themes.mjs';
import { engineRestart } from './specs/engine-restart.mjs';
import { saveFailure } from './specs/save-failure.mjs';
import { supportBundle } from './specs/support-bundle.mjs';
import { menus, menusGuards, menusViewMode } from './specs/menus.mjs';
import * as release0450 from './specs/release-0450.mjs';
import { hostileText } from './specs/hostile-text.mjs';
import { settingsStore } from './specs/settings-store.mjs';
import { editingMode } from './specs/editing-mode.mjs';
import { advancedExposure } from './specs/advanced-exposure.mjs';
import { advancedInstances, advancedNamedInstance } from './specs/advanced-instances.mjs';
import { advancedMaskCards } from './specs/advanced-mask-cards.mjs';
import { advancedPresets } from './specs/advanced-presets.mjs';
import { editingPresets } from './specs/editing-presets.mjs';
import { advancedTonemapper } from './specs/advanced-tonemapper.mjs';
import { tonemapperLdr, tonemapperRawGuard } from './specs/tonemapper-guard.mjs';
import { advancedGroups, advancedModuleControls, toneequalDiagnostics } from './specs/advanced-groups.mjs';
import { advancedModuleOrder } from './specs/advanced-module-order.mjs';
import { advancedSearch } from './specs/advanced-search.mjs';
import { advancedHidden } from './specs/advanced-hidden.mjs';
import { advancedSync } from './specs/advanced-sync.mjs';
import { advancedEditors } from './specs/advanced-editors.mjs';
import { advancedColorCards } from './specs/advanced-color-cards.mjs';
import { advancedChecker } from './specs/advanced-checker.mjs';
import { advancedCurveCards, retouchWavelet, retouchShapeScales } from './specs/advanced-curve-cards.mjs';
import { advancedRawCards, profiledDenoiseProfiles } from './specs/advanced-raw-cards.mjs';
import { filmicBaseLevels, exposureAreaMapping, agxDiagnostics, colorBalanceMasks, colorBalancePickers, colorEqualizerMasks, colorEqualizerPickers, levelAreaPickers, colorHarmonizer, graduatedDensity, vignetteOverlay, splitToning, colorizeCard, bordersPickers, tonecurvePicker, rgbcurvePickers, watermarkPicker, colorzonesControls, satcurvergbControls } from './specs/level-area-pickers.mjs';
import { colorcheckerPickers, contrastntexturePreviews, colorbalanceControls, colorcalibrationCat, colorcorrectionGrid, lowlightCurve } from './specs/lab-cards.mjs';
import { advancedFileCards } from './specs/advanced-file-cards.mjs';
import { modulePickActive } from './specs/module-pick-active.mjs';
import { colorzonesCurves } from './specs/colorzones-curves.mjs';
import { rawOverexposed } from './specs/raw-overexposed.mjs';
import { railHide } from './specs/rail-hide.mjs';
import { sharpeningMasking } from './specs/sharpening-masking.mjs';
import { rasterfileCard, rasterfileLoaded } from './specs/rasterfile-card.mjs';
import { liquifyCard } from './specs/liquify-card.mjs';
import { healEyedropper, healFill } from './specs/heal-fill.mjs';
import { generativeRemove, generativeRemoveVirtualCopy } from './specs/generative-remove.mjs';
import { generativeRemoveRaw } from './specs/generative-remove-raw.mjs';
import { healRangeHover, maskRangeHover } from './specs/range-hover.mjs';
import { panelPeek } from './specs/panel-peek.mjs';
import { eyeOrder } from './specs/eye-order.mjs';
import { gridZoom } from './specs/grid-zoom.mjs';
import { gridReturn } from './specs/grid-return.mjs';
import { gridReturnReading } from './specs/grid-return-reading.mjs';
import { largeFolder } from './specs/large-folder.mjs';
import { movePhotos, moveCopy } from './specs/move-photos.mjs';
import { moveFolders } from './specs/move-folders.mjs';
import { moveCompanions, moveSubfolders, moveMenuItems } from './specs/move-options.mjs';
import { exportSubfolders } from './specs/export-subfolders.mjs';
import { exportNumberFields } from './specs/export-number-fields.mjs';
import { exportPresetOrder } from './specs/export-preset-order.mjs';
import { renamePhotos } from './specs/rename-photos.mjs';
import { unmountedShare } from './specs/unmounted-share.mjs';
import { folderMenu } from './specs/folder-menu.mjs';
import { removeDrive } from './specs/remove-drive.mjs';
import { libraryMenuRate } from './specs/library-menu-rate.mjs';
import { immichPrefs } from './specs/immich-prefs.mjs';
import { sharedCachePrefs } from './specs/shared-cache-prefs.mjs';
import { morfphotoPrefs } from './specs/morfphoto-prefs.mjs';
import { morfphotoMirror } from './specs/morfphoto-mirror.mjs';
import { detailGroup } from './specs/detail-group.mjs';
import { recentKeywords } from './specs/recent-keywords.mjs';
import { gridCulling, gridCullingControls, gridCullingPriority, virtualCopyKeywords } from './specs/grid-culling.mjs';
import { cullingAutoAdvance } from './specs/culling-auto-advance.mjs';
import { cullingPairFormat } from './specs/culling-pair-format.mjs';
import { editedCullingPreview } from './specs/edited-culling-preview.mjs';
import { openFailureRecovery } from './specs/open-failure.mjs';
import { photoFilter } from './specs/photo-filter.mjs';
import { startupRestore } from './specs/startup-restore.mjs';
import { cameraBias } from './specs/camera-bias.mjs';
import { aidenoiseMode } from './specs/aidenoise-mode.mjs';
import { removalInPlace, removalInPlaceJpeg } from './specs/removal-inplace.mjs';
import { firstExportWalkthrough } from './specs/first-export-walkthrough.mjs';
import { dngThumbnail } from './specs/dng-thumbnail.mjs';
import { libraryWorkers } from './specs/library-workers.mjs';
import { localSearch } from './specs/local-search.mjs';
import { findFolderReturn } from './specs/find-folder-return.mjs';
import { newPhotoDefaults } from './specs/new-photo-defaults.mjs';
import { jpegCrop } from './specs/jpeg-crop.mjs';
import { comparePan } from './specs/compare-pan.mjs';
import { compareZoom } from './specs/compare-zoom.mjs';
import { compareZoomSizes } from './specs/compare-zoom-sizes.mjs';
import { findLive, findNoClip, findPanelMemory, findRanges, findRangesExposure, findSizes, findSaved, pickFlag, savedFiltersSidebar } from './specs/find.mjs';
import { wheelUndo } from './specs/wheel-undo.mjs';
import { adjustMode } from './specs/adjust-mode.mjs';
import { historyPaint, historyRowActions } from './specs/history-paint.mjs';
import { libraryVideo } from './specs/library-video.mjs';
import { shootingSessions } from './specs/shooting-sessions.mjs';
import { tetheringPreferences } from './specs/tethering-preferences.mjs';
import { captureFolderWatch } from './specs/capture-folder-watch.mjs';
import { cullingPanel } from './specs/culling-panel.mjs';
import { autoCull, autoCullLearning } from './specs/auto-cull.mjs';
import { autoCullApply } from './specs/auto-cull-apply.mjs';
import { autoCullGridPosition } from './specs/auto-cull-grid-position.mjs';
import { autoCullLeave } from './specs/auto-cull-leave.mjs';
import { autoCullSets } from './specs/auto-cull-sets.mjs';
import { autoCullSections } from './specs/auto-cull-sections.mjs';
import { autoCullSectionDrag } from './specs/auto-cull-section-drag.mjs';
import { autoCullSetMarks } from './specs/auto-cull-set-marks.mjs';
import { autoCullKeywords } from './specs/auto-cull-keywords.mjs';
import { quitSaves } from './specs/quit-saves.mjs';
import { photoSwitch, gridHiddenPhoto } from './specs/photo-switch.mjs';
import { resetPhotoSidecar } from './specs/reset-photo-sidecar.mjs';
import { filmPacks } from './specs/film-packs.mjs';
import { peopleView } from './specs/people-view.mjs';
import { snapshots } from './specs/snapshots.mjs';
import { autoCullResume } from './specs/auto-cull-resume.mjs';
import { justifiedLayout } from './specs/justified-layout.mjs';
import { gridTimeline } from './specs/grid-timeline.mjs';
import { mapView } from './specs/map-view.mjs';
import { geotagApply, geotagReplace, geotagStrip, mapOnePlace } from './specs/map-geotag.mjs';
import { statistics } from './specs/statistics.mjs';
import { fitPreview } from './specs/fit-preview.mjs';
import { exportTokens, findMissing, healOverlay, keywordSelection } from './specs/release-0490.mjs';
import { gridTransform, batchMetadata, collectionsMenu, cropRatingKeys } from './specs/release-0510.mjs';
import { hslCustom } from './specs/hsl-custom.mjs';
import { editInPluginPrefs, editInPluginAdd } from './specs/edit-in-plugin-prefs.mjs';
import { editInProgramChoosers } from './specs/edit-in-program-choosers.mjs';
import { libraryIndex } from './specs/library-index.mjs';
import { localSearchIndex } from './specs/local-search.mjs';
import { segmentedAria, focusRings, hitTargets, keyboardReadout, curveKeyboard,
  modalFocusTrap, tooltipEscape, thumbnailBackgrounds, presetErrorCopy, jobNotices } from './specs/ui-interactions.mjs';
import { segmentedFitDe, segmentedFitEn, segmentedFitEs, segmentedFitFr, segmentedFitIt, segmentedFitJa, segmentedFitPt } from './specs/segmented-fit.mjs';

const implementations = { "ai-mask-paste": aiMaskPaste, 'color-range': colorRange, 'batch-paste': batchPaste, 'editing-presets': editingPresets, startup, splash, exposure, 'slider-input': sliderInput, 'slider-click': sliderClick, 'slider-advanced-jump': sliderAdvancedJump, history, rail, sliders, 'module-options': moduleOptions, 'module-switch': moduleSwitch,
  'segmented-fit-de': segmentedFitDe, 'segmented-fit-en': segmentedFitEn, 'segmented-fit-es': segmentedFitEs,
  'segmented-fit-fr': segmentedFitFr, 'segmented-fit-it': segmentedFitIt, 'segmented-fit-ja': segmentedFitJa, 'segmented-fit-pt': segmentedFitPt,
  'batch-denoise': batchDenoise,
  'shared-enhance-raw': sharedEnhanceRaw,
  'edit-in-choice': editInChoice,
  'edit-in-refresh': editInRefresh,
  'import-backup': importBackup,
  'import-precull': importPrecull,
  'metadata-labels': metadataLabels,
  'italian-screens': italianScreens,
  'japanese-screens': japaneseScreens,
  'portuguese-screens': portugueseScreens,
  'export-dng': exportDng,
  'export-hdr': exportHdr,
  'camera-bias': cameraBias,
  'aidenoise-mode': aidenoiseMode,
  'removal-inplace': removalInPlace,
  'removal-inplace-jpeg': removalInPlaceJpeg,
  'assistant-off': assistantOff,
  'assistant-live': assistantLive,
  'assistant-noop': assistantNoop,
  'assistant-stop-user': assistantStopUser,
  'assistant-undo-during': assistantUndoDuring,
  'assistant-dialog': assistantDialog,
  'assistant-turn-off': assistantTurnOff,
  'assistant-hidden': assistantHidden,
  'assistant-advanced': assistantAdvanced,
  'assistant-new-photo': assistantNewPhoto,
  'assistant-render': assistantRender,
  'assistant-grid': assistantGrid,
  'assistant-switch-photo': assistantSwitchPhoto,
  'assistant-engine-restart': assistantEngineRestart,
  'assistant-quit': assistantQuit,
  'assistant-mask': assistantMask,
  'assistant-mask-refused': assistantMaskRefused,
  'assistant-mask-ai': assistantMaskAi,
  'export-caption-fit': exportCaptionFit,
  'preset-tile-menu': presetTileMenu,
  'ai-models-page': aiModelsPage,
  'ai-models-moved': aiModelsMoved,
  'marks-in-stack': marksInStack,
  'dng-stacks': dngStacks,
  'dng-stacks-rename': dngStacksRename,
  'dng-stacks-view': dngStacksView,
  'dng-stacks-cull': dngStacksCull,
  'dng-stacks-move': dngStacksMove,
  'panel-scroll': panelScroll,
  'left-scroll': leftScroll,
  'history-paint': historyPaint,
  'history-row-actions': historyRowActions,
  'panel-peek': panelPeek,
  'eye-order': eyeOrder,
  'grid-zoom': gridZoom,
  'grid-return': gridReturn,
  'grid-return-reading': gridReturnReading,
  'large-folder': largeFolder,
  'recent-keywords': recentKeywords,
  'grid-culling': gridCulling,
  'library-video': libraryVideo,
  'capture-folder-watch': captureFolderWatch,
  'tethering-preferences': tetheringPreferences,
  'shooting-sessions': shootingSessions,
  'justified-layout': justifiedLayout,
  'grid-timeline': gridTimeline,
  'map-view': mapView,
  'map-one-place': mapOnePlace,
  'geotag-strip': geotagStrip,
  'geotag-apply': geotagApply,
  'geotag-replace': geotagReplace,
  statistics,
  'fit-preview': fitPreview,
  'grid-culling-controls': gridCullingControls,
  'culling-panel': cullingPanel,
  'auto-cull': autoCull,
  'auto-cull-learning': autoCullLearning,
  'auto-cull-apply': autoCullApply,
  'auto-cull-grid-position': autoCullGridPosition,
  'auto-cull-leave': autoCullLeave,
  'auto-cull-resume': autoCullResume,
  'photo-switch': photoSwitch,
  'mask-match': maskMatch,
  'path-mask': pathMask,
  'quit-saves': quitSaves,
  'grid-hidden-photo': gridHiddenPhoto,
  'reset-photo-sidecar': resetPhotoSidecar,
  'film-packs': filmPacks,
  'people-view': peopleView,
  snapshots,
  'auto-cull-sets': autoCullSets,
  'auto-cull-sections': autoCullSections,
  'auto-cull-section-drag': autoCullSectionDrag,
  'auto-cull-set-marks': autoCullSetMarks,
  'auto-cull-keywords': autoCullKeywords,
  'grid-culling-priority': gridCullingPriority,
  'virtual-copy-keywords': virtualCopyKeywords,
  'culling-auto-advance': cullingAutoAdvance,
  'culling-pair-format': cullingPairFormat,
  'edited-culling-preview': editedCullingPreview,
  'open-failure-recovery': openFailureRecovery,
  'photo-filter': photoFilter,
  'startup-restore': startupRestore,
  'first-export-walkthrough': firstExportWalkthrough,
  'dng-thumbnail': dngThumbnail,
  'library-workers': libraryWorkers,
  'local-search': localSearch,
  'find-folder-return': findFolderReturn,
  'new-photo-defaults': newPhotoDefaults,
  'jpeg-crop': jpegCrop,
  'compare-pan': comparePan,
  'compare-zoom': compareZoom,
  'compare-zoom-sizes': compareZoomSizes,
  'find-live': findLive,
  'find-no-clip': findNoClip,
  'find-sizes': findSizes,
  'find-panel-memory': findPanelMemory,
  'find-saved': findSaved,
  'find-ranges': findRanges,
  'find-ranges-exposure': findRangesExposure,
  'saved-filters-sidebar': savedFiltersSidebar,
  'pick-flag': pickFlag,
  'photo-marks': photoMarks,
  'wheel-undo': wheelUndo,
  'adjust-mode': adjustMode,
  'move-photos': movePhotos,
  'move-folders': moveFolders,
  'rename-photos': renamePhotos,
  'unmounted-share': unmountedShare,
  'move-copy': moveCopy,
  'move-companions': moveCompanions,
  'move-subfolders': moveSubfolders,
  'move-menu-items': moveMenuItems,
  'export-subfolders': exportSubfolders,
  'export-number-fields': exportNumberFields,
  'export-preset-order': exportPresetOrder,
  'folder-menu': folderMenu,
  'remove-drive': removeDrive,
  'library-menu-rate': libraryMenuRate,
  'grid-transform': gridTransform,
  'batch-metadata': batchMetadata,
  'collections-menu': collectionsMenu,
  'crop-rating-keys': cropRatingKeys,
  'immich-prefs': immichPrefs,
  'shared-cache-prefs': sharedCachePrefs,
  'morfphoto-prefs': morfphotoPrefs,
  'morfphoto-mirror': morfphotoMirror,
  'detail-group': detailGroup,
  'agx-presets': agxPresets,
  'agx-own-presets': agxOwnPresets,
  'match-camera': matchCamera,
  'reset-all-profile': resetAllProfile,
  'color-profiles': colorProfiles,
  'mask-fold': maskFold,
  'mask-hidden-edit': maskHiddenEdit,
  'face-mask-setup': faceMaskSetup,
  'face-mask-all': faceMaskAll,
  'face-mask-pick': faceMaskPick,
  'face-mask-none': faceMaskNone,
  'pixel-mask-select': pixelMaskSelect,
  'pixel-mask-subtract': pixelMaskSubtract,
  'pixel-mask-persist': pixelMaskPersist,
  'pixel-mask-darktable': pixelMaskDarktable,
  'mask-menu': maskMenu,
  'mask-reset-sliders': maskResetSliders,
  'overlay-overshoot': overlayOvershoot,
  'curved-gradient': curvedGradient,
  'mask-invert-range': maskInvertRange,
  'negative-profile-memory': negativeProfileMemory,
  'negative-steps': negativeSteps,
  'negative-roll': negativeRoll,
  'gui-benchmark': guiBenchmark,
  'gui-benchmark-screen': t => guiBenchmark(t, true),
  'gui-benchmark-whole': t => guiBenchmark(t, false),
  'crop-guides':cropGuides,'crop-guide-overlays':cropGuideOverlays,'crop-drag-rotate':cropDragRotate,'crop-locked':cropLocked,'crop-portrait':cropPortrait,'crop-options':cropOptions,'crop-auto-straighten':cropAutoStraighten,'crop-straighten-reset':cropStraightenReset,'crop-guided-upright':cropGuidedUpright,'crop-undo':cropUndo,'crop-shear':cropShear,'crop-zoom-dims':cropZoomDims,'crop-from-grid-info':cropFromGridInfo,'crop-discard-on-grid':cropDiscardOnGrid,'before-after-idle':beforeAfterIdle,'zoom-ready':zoomReady,'fit-detail':fitDetail,'zoom-below-fit':zoomBelowFit,'navigator-zoom':navigatorZoom,
  'native-reset':workflows.nativeReset,curves:workflows.curves,wheels:workflows.wheels,equalizer:workflows.equalizer,
  'saturation-curve':workflows.saturationCurve,
  masks:workflows.masks,heal:workflows.heal,'heal-native-forms':workflows.healNativeForms,negative:workflows.negative,film:workflows.film,zones:workflows.zones,print:workflows.print,
  'preferences-matrix':dialogs.preferencesMatrix,'slider-wheel':dialogs.sliderWheel,'export-options':dialogs.exportOptions,'export-destination':dialogs.exportDestination,
  filters:dialogs.filters,presets:dialogs.presets,shortcuts:dialogs.shortcuts,
  'clipping-mode': clippingMode,
  'before-hold': beforeHold,
  'look-pad': lookPad,
  'look-pad-filled': lookPadFilled,
  'look-pad-drag': lookPadDrag,
  'look-pad-leave': lookPadLeave,
  'panel-follows': panelFollows,
  'slider-right-click': sliderRightClick,
  'slider-right-drag': sliderRightDrag,
  'straighten-drag': straightenDrag,
  'straighten-right-click': straightenRightClick,
  'histogram-endpoints':regressions.histogramEndpoints,'preview-alignment':regressions.previewAlignment,
  'loupe-grid':regressions.loupeGrid,'mask-loupe':regressions.maskLoupe,'grain-hover':regressions.grainHover,'presets-hover-release':regressions.presetsHoverRelease,'detail-without-loupe':regressions.detailWithoutLoupe,'detail-fit-drag':regressions.detailFitDrag,'camera-body':regressions.cameraBody,
  'rejected-deletion':regressions.rejectedDeletion,'folder-race':regressions.folderRace,panorama,'immich-workflow':immichWorkflow,
  'overlay-opacity':overlayOpacity,'shift-range':shiftRange,'lens-profile':lensProfile,'lens-pick':lensPick,'lens-other-mount':lensOtherMount,'demosaic':demosaicMethod,
  'site-shots':siteShots,
  demo,
  themes,
  'workspace-layout': workspaceLayout,
  'preferences-help': preferencesHelp,
  'preferences-search': preferencesSearch,
  'preferences-size': t => preferencesSize(t),
  'preferences-languages': preferencesLanguages,
  'location-map': locationMap,
  menus,
  'engine-restart': engineRestart,
  'save-failure': saveFailure,
  'support-bundle': supportBundle,
  'menus-guards': menusGuards,
  'menus-view-mode': menusViewMode,
  'hostile-text': hostileText,
  'settings-store': settingsStore,
  'space-pan': release0450.spacePanTools,
  'heal-show-spots': release0450.healShowSpots,
  'jpeg-preset': release0450.jpegPreset,
  'brush-dot': release0450.brushDot,
  'editing-mode': editingMode,
  'advanced-exposure': advancedExposure,
  'advanced-instances': advancedInstances,
  'advanced-named-instance': advancedNamedInstance,
  'advanced-module-order': advancedModuleOrder,
  'advanced-mask-cards': advancedMaskCards,
  'advanced-presets': advancedPresets,
  'advanced-tonemapper': advancedTonemapper,
  'tonemapper-ldr': tonemapperLdr,
  'tonemapper-raw-guard': tonemapperRawGuard,
  'advanced-groups': advancedGroups,
  'advanced-module-controls': advancedModuleControls,
  'toneequal-diagnostics': toneequalDiagnostics,
  'advanced-search': advancedSearch,
  'advanced-hidden': advancedHidden,
  'advanced-sync': advancedSync,
  'advanced-editors': advancedEditors,
  'advanced-color-cards': advancedColorCards,
  'advanced-checker': advancedChecker,
  'advanced-curve-cards': advancedCurveCards,
  'retouch-wavelet': retouchWavelet,
  'retouch-shape-scales': retouchShapeScales,
  'advanced-raw-cards': advancedRawCards,
  'profiled-denoise-profiles': profiledDenoiseProfiles,
  'color-equalizer-pickers': colorEqualizerPickers,
  'color-equalizer-masks': colorEqualizerMasks,
  'color-balance-pickers': colorBalancePickers,
  'color-balance-masks': colorBalanceMasks,
  'level-area-pickers': levelAreaPickers,
  'filmic-base-levels': filmicBaseLevels,
  'agx-diagnostics': agxDiagnostics,
  'exposure-area-mapping': exposureAreaMapping,
  'wb-picker': wbPicker,
  'color-harmonizer': colorHarmonizer,
  'module-pick-active': modulePickActive,
  'graduated-density': graduatedDensity,
  'vignette': vignetteOverlay,
  'splittoning': splitToning,
  'colorize': colorizeCard,
  'borders-pickers': bordersPickers,
  'tonecurve-picker': tonecurvePicker,
  'rgbcurve-pickers': rgbcurvePickers,
  'watermark-picker': watermarkPicker,
  'colorzones-controls': colorzonesControls,
  'satcurvergb-controls': satcurvergbControls,
  'colorchecker-pickers': colorcheckerPickers,
  'colorcalibration-cat': colorcalibrationCat,
  'colorcorrection-grid': colorcorrectionGrid,
  'lowlight-curve': lowlightCurve,
  'contrastntexture-previews': contrastntexturePreviews,
  'colorbalance-controls': colorbalanceControls,
  'advanced-file-cards': advancedFileCards,
  'colorzones-curves': colorzonesCurves,
  'raw-overexposed': rawOverexposed,
  'rail-hide': railHide,
  'sharpening-masking': sharpeningMasking,
  'rasterfile-card': rasterfileCard,
  'rasterfile-loaded': rasterfileLoaded,
  'liquify-card': liquifyCard,
  'heal-fill': healFill,
  'heal-eyedropper': healEyedropper,
  'generative-remove': generativeRemove,
  'generative-remove-raw': generativeRemoveRaw,
  'generative-remove-virtual-copy': generativeRemoveVirtualCopy,
  'mask-range-hover': maskRangeHover,
  'heal-range-hover': healRangeHover,
  'heal-overlay': healOverlay,
  'export-tokens': exportTokens,
  'keyword-selection': keywordSelection,
  'find-missing': findMissing,
  'hsl-custom': hslCustom,
  'edit-in-plugin-prefs': editInPluginPrefs,
  'edit-in-plugin-add': editInPluginAdd,
  'edit-in-program-choosers': editInProgramChoosers,
  'library-index': libraryIndex,
  'local-search-index': localSearchIndex,
  'segmented-aria': segmentedAria,
  'focus-rings': focusRings,
  'hit-targets': hitTargets,
  'keyboard-readout': keyboardReadout,
  'curve-keyboard': curveKeyboard,
  'modal-focus-trap': modalFocusTrap,
  'tooltip-escape': tooltipEscape,
  'thumbnail-backgrounds': thumbnailBackgrounds,
  'preset-error-copy': presetErrorCopy,
  'job-notices': jobNotices,
};
for(const [name,definition] of Object.entries(cases)) if(definition.kind)
  implementations[name] = t => ({range:rangeContract,choice:choiceContract,module:moduleOutput}[definition.kind])(t,definition);

export function implementationFor(name) {
  if (!Object.hasOwn(implementations,name)) throw Error(`Missing GUI implementation: ${name}`);
  return implementations[name];
}
