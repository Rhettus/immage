// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the typed command protocol: every command the page calls is listed in
// `commands()`, and its signature and reply type are exported to
// app/src/bindings.ts, which the page calls through app/src/commands.ts. a new
// command takes #[specta::specta] after #[tauri::command] and a line here;
// the tests below fail when one is missing
//
// regenerate the file after changing a typed command or reply type:
//   IMMAGE_WRITE_BINDINGS=1 cargo test --locked bindings
// plain `cargo test` fails when the committed file is out of date
use serde::{Deserialize, Serialize};
use serde_json::Number;
use specta::Type;
use tauri::ipc::{Invoke, InvokeResponseBody, IpcResponse};
use tauri_specta::{collect_commands, Commands};

pub fn commands() -> Commands<tauri::Wry> {
    collect_commands![
        crate::settings::settings_all,
        crate::search_cmds::search_status,
        crate::local_search_cmds::local_search,
        crate::local_search_cmds::local_search_cancel,
        crate::local_search_cmds::local_search_seed,
        crate::find_facets::find_facets,
        crate::search_cmds::search_pause,
        crate::search_cmds::search_analysis_status,
        crate::search_cmds::search_cache_clear,
        crate::clip_infer::search_model_probe,
        crate::clip_models::search_model_download,
        crate::clip_models::search_model_cancel,
        // AI models (model packs and analysis switches)
        crate::pack_cmds::pack_list,
        crate::pack_cmds::pack_download,
        crate::pack_cmds::pack_cancel,
        crate::pack_cmds::pack_verify,
        crate::pack_cmds::pack_remove,
        crate::pack_cmds::pack_license,
        crate::pack_cmds::analysis_get,
        crate::pack_cmds::analysis_set,
        crate::pack_cmds::analysis_status,
        crate::pack_cmds::analysis_pause,
        crate::faces_cmds::faces_status,
        crate::faces_cmds::faces_scan_folder,
        crate::faces_cmds::faces_scan_folder_with,
        crate::faces_cmds::faces_network_source,
        crate::faces_cmds::faces_unignore,
        crate::faces_cmds::faces_failed_photos,
        crate::faces_cmds::faces_crop_bytes,
        crate::faces_cmds::faces_pause,
        crate::faces_cmds::faces_retry,
        crate::faces_cmds::faces_settings,
        crate::faces_cmds::faces_set_strictness,
        crate::faces_cmds::faces_reprocess,
        crate::faces_cmds::faces_set_detect_size,
        crate::faces_cmds::faces_set_recognizer,
        crate::faces_cmds::faces_people,
        crate::faces_cmds::faces_groups,
        crate::faces_cmds::faces_list,
        crate::faces_cmds::faces_person_create,
        crate::faces_cmds::faces_person_rename,
        crate::faces_cmds::faces_person_merge,
        crate::faces_cmds::faces_person_remove,
        crate::faces_cmds::faces_person_cover,
        crate::faces_cmds::faces_assign,
        crate::faces_cmds::faces_unassign,
        crate::faces_cmds::faces_merge_suggestions,
        crate::faces_cmds::faces_merge_groups,
        crate::faces_cmds::faces_person_photos,
        crate::faces_cmds::faces_stats,
        crate::faces_cmds::faces_photo_faces,
        crate::faces_cmds::faces_photo_faces_shown,
        crate::faces_cmds::faces_filter_paths,
        crate::faces_cmds::faces_not_same,
        crate::faces_cmds::faces_not_person,
        crate::faces_cmds::faces_not_face,
        crate::faces_cmds::faces_undo,
        crate::faces_cmds::faces_delete_all,
        crate::faces_cmds::faces_crop,
        crate::catalog_cmds::sources_list,
        crate::catalog_cmds::source_add,
        crate::catalog_cmds::source_update,
        crate::catalog_cmds::source_remove,
        crate::catalog_cmds::source_relink,
        crate::catalog_cmds::scan_start,
        crate::catalog_cmds::job_pause,
        crate::catalog_cmds::job_resume,
        crate::catalog_cmds::job_cancel,
        crate::catalog_cmds::jobs_active,
        crate::catalog_cmds::catalog_status,
        crate::catalog_cmds::catalog_settings_get,
        crate::catalog_cmds::catalog_set_auto_index,
        crate::catalog_cmds::catalog_set_excluded,
        crate::catalog_cmds::catalog_clear_embeddings,
        crate::catalog_cmds::catalog_tree_children,
        crate::catalog_cmds::catalog_rebuild,
        crate::catalog_cmds::catalog_reindex,
        crate::catalog_cmds::metadata_start,
        crate::catalog_cmds::metadata_jobs_active,
        crate::catalog_cmds::catalog_stats,
        crate::stats_cmds::stats_query,
        crate::stats_cmds::stats_place,
        crate::stats_cmds::stats_top_page,
        crate::stats_cmds::stats_open_in_grid,
        crate::stats_cmds::stats_grid_entries,
        crate::stats_cmds::stats_coverage,
        crate::settings::settings_set,
        crate::assistant_window::assistant_window,
        crate::assistant_window::assistant_window_set,
        crate::assistant_window::assistant_program,
        crate::assistant_clients::assistant_clients,
        crate::assistant_clients::assistant_client_connect,
        crate::assistant_clients::assistant_client_disconnect,
        crate::assistant_window::assistant_ready,
        crate::assistant_window::assistant_reply,
        crate::library_cmds::meta,
        crate::library_cmds::paired_jpeg_size,
        crate::library_cmds::meta_set,
        crate::library_cmds::location_get,
        crate::library_cmds::location_set,
        crate::session_cmds::points,
        crate::library_cmds::path_kind,
        crate::library_cmds::drag_out,
        crate::app_cmds::build,
        crate::app_cmds::about,
        crate::map_tiles::map_tile,
        crate::map_tiles::map_source_tile,
        crate::trip_export::trip_export_begin,
        crate::trip_export::trip_export_frame,
        crate::trip_export::trip_export_finish,
        crate::trip_export::trip_export_cancel,
        crate::map_tiles::place_names,
        // the open-photo path
        crate::session_cmds::open_image,
        crate::session_cmds::close_image,
        crate::session_cmds::history,
        crate::session_cmds::module_state,
        crate::session_cmds::get_params,
        crate::session_cmds::set_params,
        crate::session_cmds::sample,
        crate::session_cmds::color_profiles,
        crate::session_cmds::agx_auto,
        crate::session_cmds::match_camera,
        crate::session_cmds::match_stamp,
        crate::session_cmds::agx_auto_instance,
        crate::session_cmds::exposure_pick,
        crate::session_cmds::exposure_info,
        crate::session_cmds::rgblevels_pick,
        crate::session_cmds::filmic_pick,
        crate::session_cmds::agx_pick,
        crate::session_cmds::toneequal_auto,
        crate::session_cmds::toneequal_histogram,
        crate::session_cmds::profilegamma_auto,
        crate::session_cmds::profilegamma_pick,
        crate::session_cmds::colorequal_hue_pick,
        crate::session_cmds::colorbalance_pick,
        crate::session_cmds::colorequal_white_pick,
        crate::session_cmds::monochrome_pick,
        crate::session_cmds::colorharmonizer_pick,
        crate::session_cmds::colorharmonizer_auto,
        crate::session_cmds::graduatednd_pick,
        crate::session_cmds::graduatednd_points,
        crate::session_cmds::channelmixerrgb_pick,
        crate::session_cmds::splittoning_pick,
        crate::session_cmds::colorize_pick,
        crate::session_cmds::borders_pick,
        crate::session_cmds::watermark_pick,
        crate::session_cmds::colorzones_pick,
        crate::session_cmds::colorchecker_pick,
        crate::session_cmds::colorbalance_lgg_pick,
        crate::session_cmds::satcurvergb_pick,
        crate::session_cmds::satcurvergb_histogram,
        crate::session_cmds::tonecurve_pick,
        crate::session_cmds::rgbcurve_pick,
        crate::session_cmds::rgbcurve_set_values,
        crate::session_cmds::render,
        crate::session_cmds::cancel_base,
        crate::session_cmds::cancel_render,
        crate::session_cmds::save,
        crate::session_cmds::baseline_end,
        crate::session_cmds::before_view,
        crate::session_cmds::rawoverexposed,
        crate::session_cmds::preview,
        crate::session_cmds::paste_batch,
        crate::session_cmds::history_discard,
        crate::session_cmds::snapshot,
        // the library
        crate::library_cmds::open_folder,
        crate::library_cmds::register_capture,
        crate::library_cmds::capture_candidates,
        crate::om_capture::load_om_pairing,
        crate::om_capture::save_om_pairing,
        crate::om_capture::usb_pair::om_usb_pairing_supported,
        crate::om_capture::om_usb_tethering_supported,
        crate::om_capture::usb_pair::om_usb_read_slots,
        crate::om_capture::usb_pair::om_usb_pair_slot,
        crate::om_capture::usb_pair::om_usb_clear_slot,
        crate::camera::camera_discover,
        crate::camera::camera_capabilities,
        crate::camera::camera_settings,
        crate::camera::camera_more_settings,
        crate::camera::camera_capture,
        crate::camera::camera_preview_recovery_pending,
        crate::camera::camera_preview_recovery_discard,
        crate::camera::camera_preview_start,
        crate::camera::camera_preview_stop,
        crate::camera::camera_preview_frame,
        crate::camera::camera_preview_control,
        crate::camera::camera_wait,
        crate::camera::camera_release,
        crate::camera::camera_finish,
        crate::camera::camera_resume,
        crate::library_cmds::list_subfolders,
        crate::library_cmds::create_folder,
        crate::library_cmds::folder_volumes,
        crate::library_cmds::thumb,
        crate::library_cmds::thumb_threads,
        crate::library_cmds::thumb_cached,
        crate::library_cmds::opening_preview,
        crate::library_cmds::opening_preview_put,
        crate::library_cmds::photo_id,
        crate::library_cmds::thumb_known_current,
        crate::library_cmds::thumb_known,
        crate::library_cmds::thumbs_saved,
        crate::library_cmds::prefetch,
        crate::library_cmds::rest_photo,
        crate::library_cmds::keywords,
        crate::library_cmds::keywords_set,
        crate::keyword_suggest::keyword_scores,
        crate::library_cmds::capture_times,
        crate::library_cmds::sample_folder,
        crate::library_cmds::trash_files,
        crate::library_cmds::on_network_share,
        crate::library_cmds::create_virtual_copy,
        crate::library_cmds::remove_virtual_copy,
        crate::library_cmds::path_exists,
        crate::library_cmds::cache_limits,
        crate::library_cmds::cache_usage,
        crate::library_cmds::cache_clear,
        crate::library_cmds::launch_file,
        crate::app_cmds::display_scale,
        crate::map_search::map_search,
        crate::map_search::map_search_key_status,
        crate::map_search::map_search_key_save,
        crate::map_search::map_search_key_remove,
        // the editing, export and print commands
        crate::export_cmds::export_images,
        crate::export_cmds::export_cancel,
        crate::move_cmds::move_plan,
        crate::move_cmds::move_files,
        crate::move_cmds::move_cancel,
        crate::move_cmds::folder::folder_move_plan,
        crate::move_cmds::folder::folder_move,
        crate::move_cmds::rename_preview,
        crate::move_cmds::rename_files,
        crate::export_cmds::export_existing,
        crate::export_cmds::export_formats,
        crate::export_cmds::export_preview,
        crate::export_cmds::export_presets_load,
        crate::export_cmds::export_presets_save,
        crate::export_cmds::export_presets_export,
        crate::export_cmds::export_presets_import,
        crate::export_cmds::presets_load,
        crate::export_cmds::presets_save,
        crate::print_cmds::print_profiles,
        crate::print_cmds::print_profile_add,
        crate::print_cmds::softproof,
        crate::print_cmds::printers,
        crate::print_cmds::printer_info,
        crate::print_cmds::print_photo,
        crate::print_cmds::print_sheet,
        crate::print_cmds::fonts,
        crate::export_cmds::hdr_merge,
        crate::export_cmds::hdr_can_align,
        crate::export_cmds::pano_merge,
        crate::export_cmds::pano_preview,
        crate::export_cmds::pano_can_merge,
        crate::export_cmds::lama_remove,
        crate::export_cmds::remove_inplace,
        crate::export_cmds::removal_masks,
        crate::export_cmds::lama_apply,
        crate::export_cmds::enhance_apply,
        crate::export_cmds::enhance_recipe,
        crate::export_cmds::merge_cancel,
        crate::ai_cmds::ai_object,
        crate::ai_cmds::ai_object_candidates,
        crate::ai_cmds::ai_model_ensure,
        crate::ai_cmds::ai_model_reinstall,
        crate::ai_cmds::ai_model_status,
        crate::ai_cmds::ai_model_remove,
        crate::pack_cmds::eyes_model_status,
        crate::pack_cmds::eyes_model_download,
        crate::pack_cmds::eyes_model_remove,
        crate::pack_cmds::eyes_model_license,
        crate::ai_cmds::ai_mask,
        crate::ai_cmds::ai_face,
        crate::ai_cmds::ai_faces,
        crate::ai_cmds::ai_depth,
        crate::ai_cmds::dtdata_sweep,
        crate::ai_cmds::ai_denoise,
        crate::ai_cmds::ai_denoise_preview,
        crate::ai_cmds::aidenoise_prepare,
        crate::ai_cmds::aidenoise_cancel,
        crate::ai_cmds::aidenoise_status,
        crate::ai_cmds::aidenoise_cache,
        crate::ai_cmds::ai_accel,
        crate::edit_cmds::mask_shapes,
        crate::edit_cmds::combine,
        crate::edit_cmds::masks,
        crate::edit_cmds::mask_delete,
        crate::edit_cmds::mask_rename,
        crate::edit_cmds::mask_map,
        crate::edit_cmds::range_map,
        crate::edit_cmds::zones,
        crate::edit_cmds::spots,
        crate::edit_cmds::spots_enable,
        crate::edit_cmds::spots_fill,
        crate::edit_cmds::hsl_custom,
        crate::edit_cmds::spot_source,
        crate::edit_cmds::upright,
        crate::edit_cmds::looks_list,
        crate::export_cmds::shared_import,
        crate::edit_cmds::look_export,
        crate::edit_cmds::look_delete,
        crate::edit_cmds::look_apply,
        crate::edit_cmds::look_amount,
        crate::edit_cmds::agx_presets,
        crate::edit_cmds::agx_presets_pick,
        crate::edit_cmds::agx_own_presets,
        crate::edit_cmds::agx_profiles_load,
        crate::edit_cmds::agx_profiles_save,
        crate::export_cmds::positive_export,
        crate::edit_cmds::spektra_stocks,
        crate::edit_cmds::spektra_fetch,
        crate::film_packs::film_packs,
        crate::film_packs::film_pack_install,
        crate::film_packs::film_pack_remove,
        crate::edit_cmds::lenses,
        crate::edit_cmds::wb_presets,
        crate::edit_cmds::lut_files,
        crate::edit_cmds::checker_analyze,
        crate::edit_cmds::colormapping_acquire,
        crate::edit_cmds::lut_folder,
        crate::export_cmds::pick_folder,
        crate::edit_cmds::watermarks,
        crate::edit_cmds::rasterfile_info,
        crate::edit_cmds::rasterfile_import,
        crate::edit_cmds::rasterfile_clear,
        crate::edit_cmds::liquify_get,
        crate::edit_cmds::liquify_set,
        crate::edit_cmds::module_schema,
        crate::edit_cmds::instances,
        crate::edit_cmds::presets,
        crate::edit_cmds::module_preset_import,
        crate::edit_cmds::instance,
        crate::edit_cmds::order_info,
        crate::edit_cmds::order_set,
        // Preferences, performance reports and the app itself
        crate::app_cmds::darktable_resources,
        crate::app_cmds::darktable_resources_set,
        crate::memory_budget::memory_budget,
        crate::memory_budget::subject_model_fits,
        crate::app_cmds::gpu_edits,
        crate::app_cmds::gpu_edits_set,
        crate::app_cmds::opencl_status,
        crate::app_cmds::webview_renderer,
        crate::app_cmds::webview_renderer_set,
        crate::app_cmds::licenses,
        crate::app_cmds::engine_quit,
        crate::app_cmds::engine_restart,
        crate::quit::quit_app,
        crate::quit::quit_ready,
        crate::quit::quit_step,
        crate::app_cmds::menu_set,
        crate::app_cmds::csp_violation,
        crate::app_cmds::page_error,
        crate::stall_watch::stall_beat,
        crate::app_cmds::preview_fullscreen,
        crate::app_cmds::perf_set,
        crate::app_cmds::perf_trace_start,
        crate::app_cmds::perf_trace_stop,
        crate::app_cmds::perf_modules,
        crate::app_cmds::perf_report_write,
        crate::app_cmds::perf_machine,
        crate::app_cmds::perf_ping,
        crate::app_cmds::gpu_check_parity,
        crate::resources::perf_resources_start,
        crate::resources::perf_resources_stop,
        // Auto Cull
        crate::cull_cmds::cull_plan,
        crate::cull_cmds::cull_cancel,
        crate::books_cmds::books_list,
        crate::books_cmds::book_read,
        crate::books_cmds::book_revision,
        crate::books_cmds::book_create,
        crate::books_analysis::book_create_smart,
        crate::books_analysis::book_analyse,
        crate::books_analysis::book_analysis_cancel,
        crate::books_analysis::book_eligible,
        crate::books_cmds::book_apply,
        crate::books_cmds::book_put,
        crate::books_cmds::book_duplicate,
        crate::books_cmds::book_delete,
        crate::books_cmds::book_undelete,
        crate::books_cmds::book_versions,
        crate::books_cmds::book_restore,
        crate::books_cmds::book_sizes,
        crate::books_cmds::book_photo_id,
        crate::books_proof::book_page_picture,
        crate::books_export::book_export_targets,
        crate::books_export::book_export,
            crate::books_cmds::book_photo,
        crate::books_cmds::book_open_request,
        crate::books_cmds::assistant_library,
        crate::books_cmds::assistant_library_set,
        crate::books_chat::books_chat_send,
        crate::books_chat::books_chat_stop,
        crate::books_chat::books_chat_reset,
        crate::books_chat::books_chat_models,
        crate::cull_cmds::cull_clip_missing,
        crate::cull_cmds::cull_sessions,
        crate::cull_cmds::cull_unfinished,
        crate::cull_cmds::cull_session,
        crate::cull_cmds::cull_delete_session,
        crate::cull_cmds::cull_cache_clear,
        crate::cull_cmds::cull_learning,
        crate::cull_cmds::cull_learning_clear,
        crate::cull_cmds::cull_override,
        crate::cull_cmds::cull_edit,
        crate::cull_cmds::cull_edit_undo,
        crate::cull_cmds::cull_edit_redo,
        crate::cull_cmds::cull_edit_jump,
        crate::cull_cmds::cull_history,
        crate::cull_cmds::cull_carry_edits,
        crate::cull_cmds::cull_apply,
        crate::cull_cmds::cull_undo,
        // Immich
        crate::immich_cmds::immich_albums,
        crate::immich_cmds::immich_create_album,
        crate::immich_cmds::immich_export_check,
        crate::immich_cmds::immich_browse_check,
        crate::immich_cmds::immich_search,
        crate::immich_cmds::immich_libraries,
        crate::immich_cmds::immich_suggestions,
        crate::immich_cmds::immich_people,
        crate::immich_cmds::immich_tags,
        crate::immich_cmds::immich_thumb,
        crate::immich_cmds::immich_resolve,
        crate::video::video_playback_ready,
        crate::video::video_open,
        crate::video::video_close,
        crate::video::video_metadata,
        crate::video::video_metadata_set,
        crate::morf_photo_cmds::morf_photo_status,
        crate::morf_photo_cmds::morf_photo_metrics,
        crate::morf_photo_cmds::morf_photo_rescan,
        crate::morf_photo_cmds::morf_photo_thumbnail,
        crate::morf_photo_cmds::edited_thumbnail,
        crate::morf_photo_cmds::morf_photo_set_share_edited,
        crate::morf_photo_cmds::morf_photo_set_fill_edited,
        crate::morf_photo_cmds::morf_photo_set_sync_thumbnails,
        crate::morf_photo_cmds::morf_photo_save,
        crate::morf_photo_cmds::morf_photo_test,
        crate::morf_photo_cmds::morf_photo_forget,
        crate::morf_photo_cmds::morf_mirror_status,
        crate::morf_photo_cmds::morf_mirror_resync,
        // Edit In plugins, backups and the support bundle
        crate::plugins::plugin_find_apps,
        crate::plugins::plugin_config,
        crate::plugins::plugin_config_save,
        crate::plugins::plugin_add_app,
        crate::plugins::plugin_pick_app,
        crate::plugins::plugin_choose_app,
        crate::plugins::plugin_pure_raw,
        crate::plugins::plugin_pure_raw_preflight,
        crate::plugins::plugin_photo_craft,
        crate::plugins::plugin_photo_craft_preflight,
        crate::plugins::plugin_helicon_preflight,
        crate::plugins::plugin_helicon_focus,
        crate::plugins::plugin_watch,
        crate::plugins::plugin_cancel,
        crate::plugins::plugin_job,
        crate::plugins::plugin_returns,
        crate::plugins::plugin_return_applied,
        crate::backup::backup_components,
        crate::backup::backup_pick_save,
        crate::backup::backup_pick_open,
        crate::backup::backup_create,
        crate::backup::backup_inspect,
        crate::backup::backup_restore,
        crate::support_bundle::support_bundle_preview,
        crate::support_bundle::support_bundle_add_benchmark,
        crate::support_bundle::support_bundle_save,
        crate::support_bundle::support_bundle_discard,
    ]
}

// the app's invoke handler, which serves the commands above
pub fn handler() -> impl Fn(Invoke<tauri::Wry>) -> bool + Send + Sync + 'static {
    let commands = commands().0;
    move |invoke| {
        let name = invoke.message.command().to_string();
        crate::stall_watch::dispatch(name, || commands(invoke))
    }
}

#[cfg(test)]
pub fn builder() -> tauri_specta::Builder<tauri::Wry> {
    tauri_specta::Builder::<tauri::Wry>::new()
        .commands(commands())
        // ids and sizes are serde_json numbers on the wire, never past 2^53
        .dangerously_cast_bigints_to_number()
        // one type per reply, not a Serialize and a Deserialize variant
        .disable_serde_phases()
}

// a binary reply (a frame, a map tile): tauri sends the bytes raw and the
// page receives an ArrayBuffer. specta has no type for tauri's Response
pub struct Frame(pub tauri::ipc::Response);

impl IpcResponse for Frame {
    fn body(self) -> tauri::Result<InvokeResponseBody> {
        self.0.body()
    }
}

impl Type for Frame {
    fn definition(_types: &mut specta::Types) -> specta::datatype::DataType {
        specta::datatype::DataType::Reference(specta_typescript::define("ArrayBuffer"))
    }
}

// the engine's `meta` reply. the engine's own JSON is read into these, so a
// field the engine adds does not break the page and one it drops shows up here
#[derive(Serialize, Deserialize, Type)]
pub struct MetaReply {
    pub image: MetaImage,
}

#[derive(Serialize, Deserialize, Type)]
pub struct MetaImage {
    pub imgid: i64,
    pub path: String,
    pub filename: String,
    // 0-5; 0 when rejected
    pub rating: u8,
    pub rejected: bool,
    // bits: red 1, yellow 2, green 4, blue 8, purple 16
    pub labels: u32,
    pub edited: bool,
    pub width: u32,
    pub height: u32,
    pub location: Option<Location>,
    pub exif: MetaExif,
    // darktable's tags, "|" between levels
    pub keywords: Vec<String>,
    // the file's version: every one but the lowest is a virtual copy
    pub version: u32,
    pub copy: bool,
    // the text fields, which `meta` always sends
    pub metadata: MetaText,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata_incomplete: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata_incomplete_fields: Option<Vec<String>>,
}

#[derive(Clone, Serialize, Deserialize, Type)]
pub struct Location {
    pub latitude: Number,
    pub longitude: Number,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub elevation: Option<Number>,
}

// serde_json's Number is always finite, which specta exports as a plain
// `number` (an f64 would be `number | null`)
fn zero() -> Number {
    Number::from(0)
}

#[derive(Clone, Serialize, Deserialize, Type)]
pub struct MetaExif {
    pub maker: String,
    pub model: String,
    pub lens: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub body_serial: String,
    pub exposure: Number,
    pub aperture: Number,
    pub iso: Number,
    pub focal_length: Number,
    pub exposure_bias: Number,
    pub focus_distance: Number,
    // 0 when the camera did not record it
    #[serde(default = "zero")]
    pub crop_factor: Number,
    #[serde(default)]
    pub white_balance: String,
    #[serde(default)]
    pub flash: String,
    #[serde(default)]
    pub exposure_program: String,
    #[serde(default)]
    pub metering_mode: String,
    // the file's own pixel size, before any crop
    #[serde(default)]
    pub file_width: u32,
    #[serde(default)]
    pub file_height: u32,
    #[serde(default)]
    pub sensor_width: u32,
    #[serde(default)]
    pub sensor_height: u32,
    pub datetime: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub capture_time_raw: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub capture_offset: String,
    // the file's modified time, sent only when there is no capture time
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub file_datetime: String,
}

#[derive(Clone, Serialize, Deserialize, Type)]
pub struct MetaText {
    pub title: String,
    pub description: String,
    pub creator: String,
    pub publisher: String,
    pub rights: String,
    pub notes: String,
    #[serde(default)]
    pub lens_override: String,
}

#[derive(Serialize, Deserialize, Type)]
pub struct BuildInfo {
    pub app: String,
    // none when built outside Git
    pub commit: Option<String>,
}

#[derive(Serialize, Deserialize, Type)]
pub struct AboutInfo {
    pub app: String,
    pub commit: Option<String>,
    pub darktable: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    const COMMITTED: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../src/bindings.ts");

    fn generate() -> String {
        static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let tmp = std::env::temp_dir().join(format!("immage-bindings-{}-{n}.ts", std::process::id()));
        builder().export(specta_typescript::Typescript::default(), &tmp).expect("cannot export the bindings");
        let text = std::fs::read_to_string(&tmp).expect("cannot read the exported bindings");
        let _ = std::fs::remove_file(&tmp);
        text
    }

    // regenerate with: IMMAGE_WRITE_BINDINGS=1 cargo test --locked bindings
    #[test]
    fn bindings_are_current() {
        let fresh = generate();
        if std::env::var_os("IMMAGE_WRITE_BINDINGS").is_some() {
            std::fs::write(COMMITTED, &fresh).expect("cannot write app/src/bindings.ts");
            return;
        }
        let committed = std::fs::read_to_string(COMMITTED).unwrap_or_default();
        assert!(
            committed == fresh,
            "app/src/bindings.ts is out of date with the Rust commands. regenerate it with:\n  \
             cd app/src-tauri && IMMAGE_WRITE_BINDINGS=1 cargo test --locked bindings"
        );
    }

    #[test]
    fn bindings_are_deterministic() {
        assert_eq!(generate(), generate());
    }

    use crate::typed_edit::*;
    use crate::typed_export::*;
    use crate::typed_library::*;
    use crate::typed_session::*;
    use serde::de::DeserializeOwned;

    type ReplyCheck = fn(serde_json::Value) -> Result<(), serde_json::Error>;

    fn reads<T: DeserializeOwned>(reply: serde_json::Value) -> Result<(), serde_json::Error> {
        serde_json::from_value::<T>(reply).map(|_| ())
    }

    // every engine command whose reply the Rust layer reads into a typed
    // struct, with that struct: the commands that pass an engine reply
    // through. each needs a file of real replies in tests/engine-replies,
    // which verify/engine-protocol.py --fixtures writes from the built
    // engine. a new entry without a file fails below, and an engine reply
    // that no longer fits its type fails here rather than in the app
    const ENGINE_REPLIES: &[(&str, ReplyCheck)] = &[
        ("meta", reads::<MetaReply>),
        ("open", reads::<OpenReply>),
        ("aidenoise_status", reads::<crate::typed_export::DenoisePlaneStates>),
        ("aidenoise_cache", reads::<crate::typed_export::DenoiseCache>),
        ("history", reads::<HistoryReply>),
        ("module_state", reads::<ModuleStateReply>),
        ("get", reads::<GetReply>),
        ("sample", reads::<SampleReply>),
        ("color_profiles", reads::<ColorProfiles>),
        ("agx_auto", reads::<AgxAutoReply>),
        ("match_camera", reads::<MatchCameraReply>),
        ("agx_pick", reads::<AgxAutoReply>),
        ("exposure_pick", reads::<ExposurePickReply>),
        ("exposure_info", reads::<ExposureInfoReply>),
        ("profilegamma_auto", reads::<ProfilegammaAutoReply>),
        ("monochrome_pick", reads::<MonochromePickReply>),
        ("save", reads::<SaveReply>),
        ("paste_batch", reads::<PasteBatchReply>),
        ("history_discard", reads::<DiscardReply>),
        ("snapshot", reads::<SnapshotReply>),
        ("render", reads::<RenderReply>),
        ("preview", reads::<PreviewReply>),
        ("import", reads::<FolderReply>),
        ("copy", reads::<CopyReply>),
        ("sidecars", reads::<FilesReply>),
        ("remove_copy", reads::<FilesReply>),
        ("keywords", reads::<KeywordsReply>),
        ("keywords_set", reads::<KeywordsReply>),
        ("thumb", reads::<ThumbReply>),
        ("capture_times", reads::<CaptureTimesReply>),
        ("location_set", reads::<LocationSetReply>),
        ("masks", reads::<MasksReply>),
        ("spots", reads::<SpotsReply>),
        ("spots_fill", reads::<SpotsFillReply>),
        ("hsl_custom", reads::<HslCustomReply>),
        ("spot_source", reads::<SpotSource>),
        ("upright", reads::<UprightReply>),
        ("fonts", reads::<FontsReply>),
        ("export_formats", reads::<ExportFormatsReply>),
        ("lenses", reads::<LensMenu>),
        ("wb_presets", reads::<WbPresets>),
        ("lut_files", reads::<LutFiles>),
        ("checker_analyze", reads::<CheckerReply>),
        ("colormapping_acquire", reads::<ColormappingClusters>),
        ("watermarks", reads::<Watermarks>),
        ("rasterfile_info", reads::<RasterfileInfo>),
        ("rasterfile_import", reads::<RasterfileInfo>),
        ("rasterfile_clear", reads::<RasterfileInfo>),
        ("liquify_get", reads::<LiquifyState>),
        ("liquify_set", reads::<LiquifyState>),
        ("module_schema", reads::<ModuleSchema>),
        ("instances", reads::<InstancesReply>),
        ("presets", reads::<PresetsReply>),
        ("instance", reads::<InstanceReply>),
        ("order_info", reads::<OrderInfoReply>),
        ("order", reads::<OrderReply>),
        ("ai_accel", reads::<AiAccelReply>),
        ("opencl", reads::<crate::typed_app::OpenclReply>),
        ("look", reads::<LookReply>),
        ("agx_presets", reads::<AgxPresetsReply>),
        ("spektra_stocks", reads::<FilmStocks>),
        ("spektra_fetch", reads::<FilmFetch>),
        ("spektra_packs", reads::<FilmPacks>),
        ("print_profiles", reads::<PrintProfilesReply>),
        ("printers", reads::<PrintersReply>),
        ("print", reads::<PrintReply>),
        ("rawoverexposed", reads::<RawOverexposedReply>),
    ];

    #[test]
    fn typed_engine_replies_read_the_engines_fixtures() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/engine-replies");
        for (command, check) in ENGINE_REPLIES {
            let file = dir.join(format!("{command}.json"));
            let text = std::fs::read_to_string(&file).unwrap_or_else(|_| {
                panic!(
                    "no fixture for the engine's {command} reply ({}). write them with:\n  \
                     python3 -I verify/engine-protocol.py --fixtures app/src-tauri/tests/engine-replies",
                    file.display()
                )
            });
            let fixtures: Vec<serde_json::Value> = serde_json::from_str(&text).expect("a fixture file is a JSON list");
            assert!(!fixtures.is_empty(), "{command}: no replies in its fixture file");
            for fixture in fixtures {
                let label = fixture["label"].clone();
                if let Err(e) = check(fixture["reply"].clone()) {
                    panic!("the engine's {command} reply ({label}) no longer fits its type: {e}");
                }
            }
        }
    }

    // the same typed replies, for a field the fixtures do not carry
    #[test]
    fn meta_reply_ignores_fields_it_does_not_know() {
        let reply: MetaReply = serde_json::from_value(serde_json::json!({
            "image": { "imgid": 3, "path": "/a.nef", "filename": "a.nef", "rating": 2, "rejected": false,
                "width": 10, "height": 8, "location": null,
                "exif": { "maker": "", "model": "", "lens": "", "exposure": 0.1, "aperture": 2.8, "iso": 100.0,
                    "focal_length": 50.0, "exposure_bias": 0.0, "focus_distance": 0.0, "datetime": "",
                    "something_new": 1 },
                "labels": 0, "edited": false, "version": 0, "copy": false, "keywords": ["a|b"],
                "metadata": { "title": "", "description": "", "creator": "", "publisher": "", "rights": "", "notes": "" } },
            "extra": true
        }))
        .unwrap();
        assert_eq!(reply.image.imgid, 3);
        assert_eq!(reply.image.metadata.title, "");
    }
}
