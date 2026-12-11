// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

use crate::om_capture::OmConnection;
use serde::{Deserialize, Serialize};

/// Which camera a command is for. One variant per driver.
#[derive(Clone, Debug, Deserialize, Serialize, specta::Type)]
#[serde(tag = "driver")]
pub(crate) enum CameraRef {
    Om { connection: OmConnection },
    Gphoto { model: String, port: String },
}

#[derive(Clone, Debug, Serialize, specta::Type)]
pub(crate) struct GphotoDevice {
    pub model: String,
    pub port: String,
}

/// What the page may offer for a camera.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, specta::Type)]
pub(crate) struct Capabilities {
    pub capture: bool,
    pub live_view: bool,
    pub af_point_click: bool,
    pub half_press: bool,
    pub af_on: bool,
    pub mf_steps: u8,
    pub magnify: bool,
    pub magnify_pan: bool,
    pub high_res: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize, specta::Type)]
pub(crate) enum SettingKey {
    Mode,
    Ev,
    Shutter,
    Aperture,
    Iso,
    Wb,
    HighRes,
    FocusMode,
    Drive,
    Metering,
    Other(String),
}

/// A value as the driver names it. For OM, `code` is a decimal u32 and `text`
/// is None (the page formats by key); another driver may use the camera's own
/// choice string for both.
#[derive(Clone, Debug, PartialEq, Serialize, specta::Type)]
pub(crate) struct SettingValue {
    pub code: String,
    pub text: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, specta::Type)]
pub(crate) struct Setting {
    pub key: SettingKey,
    pub current: SettingValue,
    pub choices: Vec<SettingValue>,
    pub writable: bool,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
pub(crate) struct CameraSettings {
    pub settings: Vec<Setting>,
    pub capabilities: Capabilities,
    /// A change was asked for and the camera read it back.
    pub confirmed: bool,
}

#[derive(Clone, Debug, Deserialize, specta::Type)]
pub(crate) struct SettingChange {
    pub key: SettingKey,
    pub code: String,
}

#[derive(Clone, Copy, Debug, Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum CameraControl {
    Focus { x: f64, y: f64 },
    Magnify { x: f64, y: f64 },
    Fit,
    AfOn,
    MfDrive { far: bool, step: u8 },
}
