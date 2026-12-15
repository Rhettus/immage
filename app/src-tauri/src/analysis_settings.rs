// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The per-analysis switches (Preferences > General > AI models) and the
//! consents behind them, kept in settings.json under `ai.*`. A switch is off
//! until the user turns it on.
//!
//! Keys (strings, like every settings value):
//!   ai.faces.enabled                  "1" | "0" (always off until the user turns it on)
//!   ai.faces.analysis_consent         unix seconds
//!   ai.<pack>.download_consent        unix seconds
use crate::settings::Settings;

#[derive(Clone, Copy, PartialEq, Eq, Debug, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum AnalysisId {
    Faces,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, specta::Type)]
pub struct AnalysisSettings {
    pub id: AnalysisId,
    pub enabled: bool,
}

pub fn enabled_key(id: AnalysisId) -> &'static str {
    match id {
        AnalysisId::Faces => "ai.faces.enabled",
    }
}
pub fn analysis_consent_key(id: AnalysisId) -> &'static str {
    match id {
        AnalysisId::Faces => "ai.faces.analysis_consent",
    }
}
pub fn download_consent_key(pack: crate::packs::PackId) -> &'static str {
    match pack {
        crate::packs::PackId::Faces => "ai.faces.download_consent",
    }
}
fn stamp() -> String {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs().to_string())
        .unwrap_or_else(|_| "0".into())
}
pub fn record_download_consent(settings: &Settings, pack: crate::packs::PackId) -> Result<(), String> {
    settings.set(download_consent_key(pack), &stamp())
}
pub fn record_analysis_consent(settings: &Settings, id: AnalysisId) -> Result<(), String> {
    settings.set(analysis_consent_key(id), &stamp())
}

/// The Faces switch: off until the user turns it on, whatever else is stored (embeddings are biometric).
pub fn load_faces(settings: &Settings) -> bool {
    settings.get(enabled_key(AnalysisId::Faces)).as_deref() == Some("1")
}
