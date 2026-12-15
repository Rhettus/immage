// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Map libgphoto2 configuration widgets onto the shared camera controls.

use super::types::{Setting, SettingKey, SettingValue};

pub(super) struct Widget {
    pub name: String,
    pub current: String,
    pub choices: Vec<String>,
    pub writable: bool,
}

// Earlier aliases take precedence when a camera exposes both forms. Keep focus,
// drive and metering separate even on cameras that expose only one of them.
const WIDGET_NAMES: &[(SettingKey, &[&str])] = &[
    (
        SettingKey::Mode,
        &["autoexposuremode", "expprogram", "shootingmode"],
    ),
    (SettingKey::Ev, &["exposurecompensation"]),
    (SettingKey::Shutter, &["shutterspeed2", "shutterspeed"]),
    (SettingKey::Aperture, &["f-number", "aperture"]),
    (SettingKey::Iso, &["iso"]),
    (SettingKey::Wb, &["whitebalance"]),
    (SettingKey::FocusMode, &["focusmode", "focusmode2"]),
    (SettingKey::Drive, &["drivemode", "capturemode"]),
    (SettingKey::Metering, &["meteringmode", "exposuremetermode"]),
];

fn setting_value(text: &str) -> SettingValue {
    SettingValue {
        code: text.to_owned(),
        text: Some(text.to_owned()),
    }
}

pub(super) fn map_settings(widgets: &[Widget]) -> Vec<(&str, Setting)> {
    WIDGET_NAMES
        .iter()
        .filter_map(|(key, names)| {
            let widget = names
                .iter()
                .find_map(|name| widgets.iter().find(|widget| &widget.name == name))?;
            Some((
                widget.name.as_str(),
                Setting {
                    key: key.clone(),
                    current: setting_value(&widget.current),
                    choices: widget
                        .choices
                        .iter()
                        .map(|value| setting_value(value))
                        .collect(),
                    writable: widget.writable && !widget.choices.is_empty(),
                },
            ))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn widget(name: &str, current: &str, choices: &[&str], writable: bool) -> Widget {
        Widget {
            name: name.to_owned(),
            current: current.to_owned(),
            choices: choices.iter().map(|choice| (*choice).to_owned()).collect(),
            writable,
        }
    }

    #[test]
    fn resolves_aliases_in_priority_order_and_preserves_driver_values() {
        let widgets = [
            widget("shutterspeed", "0.008", &["0.008"], true),
            widget("shutterspeed2", "1/125", &["1/60", "1/125", "1/250"], true),
            widget("aperture", "f/5.6", &["f/5.6", "f/8"], true),
        ];
        let mapped = map_settings(&widgets);
        assert_eq!(mapped.len(), 2);
        let (source, shutter) = &mapped[0];
        assert_eq!(*source, "shutterspeed2");
        assert_eq!(shutter.key, SettingKey::Shutter);
        assert_eq!(shutter.current.code, "1/125");
        assert_eq!(shutter.current.text.as_deref(), Some("1/125"));
        assert_eq!(shutter.choices[2].code, "1/250");
        assert!(shutter.writable);
        assert_eq!(mapped[1].0, "aperture");
        assert_eq!(mapped[1].1.key, SettingKey::Aperture);
    }

    #[test]
    fn omits_missing_controls_and_keeps_read_only_values() {
        let widgets = [
            widget("expprogram", "Manual", &["Manual", "Program"], false),
            widget("capturemode", "Single", &[], true),
            widget("manualfocusdrive", "Near 1", &["Near 1"], true),
        ];
        let mapped = map_settings(&widgets);
        assert_eq!(mapped.len(), 2);
        assert_eq!(mapped[0].1.key, SettingKey::Mode);
        assert!(!mapped[0].1.writable);
        assert_eq!(mapped[1].1.key, SettingKey::Drive);
        assert!(!mapped[1].1.writable);
    }
}
