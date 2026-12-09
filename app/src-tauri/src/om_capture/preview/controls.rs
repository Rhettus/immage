// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

use super::{event, write_property, Camera, FRAME_TIMEOUT, OK, STOP};
use crate::om_capture::exposure::parse_descriptor;
use serde::{Deserialize, Serialize};
use std::io;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

const GRID_ROWS: usize = 27;
const GRID_COLS: usize = 39;
const FRAME_WIDTH: f64 = 3200.0;
const FRAME_HEIGHT: f64 = 2400.0;
const GRID_END: usize = 8 + GRID_ROWS * GRID_COLS * 8;

#[derive(Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum PreviewControl {
    Focus { x: f64, y: f64 },
    Magnify { x: f64, y: f64 },
    Fit,
    AfOn,
    MfDrive { far: bool, step: u8 },
}

impl PreviewControl {
    pub(super) fn valid(&self) -> bool {
        match self {
            Self::Focus { x, y } | Self::Magnify { x, y } => {
                (0.0..=1.0).contains(x) && (0.0..=1.0).contains(y)
            }
            Self::Fit | Self::AfOn => true,
            Self::MfDrive { step, .. } => (1..=3).contains(step),
        }
    }
}

#[derive(Clone, Copy, Serialize, specta::Type)]
pub(crate) struct PreviewFocusFrame {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

pub(super) fn focus_target(
    grid: &[u8],
    choices: &[u32],
    x: f64,
    y: f64,
) -> Option<(u32, PreviewFocusFrame)> {
    // OM-1 Mark II full-frame grid from 0x94c4. The second grid starts
    // after this block. Ignore it when selecting by the D051 index.
    let header = [2, 0, 2, 0, 0x80, 0x0c, 0x60, 0x09];
    if !grid.starts_with(&header) || grid.get(GRID_END..GRID_END + 2) != Some(&[3, 0]) {
        return None;
    }
    let word = |bytes: &[u8]| f64::from(u16::from_le_bytes([bytes[0], bytes[1]]));
    let grid = &grid[8..GRID_END];
    choices
        .iter()
        .copied()
        .filter_map(|id| {
            let offset = usize::try_from(id.checked_sub(1)?).ok()?.checked_mul(8)?;
            let data = grid.get(offset..offset.checked_add(8)?)?;
            let frame = PreviewFocusFrame {
                x: word(&data[6..]) / FRAME_WIDTH,
                y: word(&data[4..]) / FRAME_HEIGHT,
                width: word(&data[2..]) / FRAME_WIDTH,
                height: word(data) / FRAME_HEIGHT,
            };
            if frame.width == 0.0
                || frame.height == 0.0
                || frame.x + frame.width > 1.0
                || frame.y + frame.height > 1.0
            {
                return None;
            }
            let dx = (frame.x + frame.width / 2.0 - x) * FRAME_WIDTH;
            let dy = (frame.y + frame.height / 2.0 - y) * FRAME_HEIGHT;
            Some((dx * dx + dy * dy, id, frame))
        })
        .min_by(|left, right| left.0.total_cmp(&right.0))
        .map(|(_, id, frame)| (id, frame))
}

pub(super) fn magnify_point(x: f64, y: f64) -> u32 {
    // 0x9483 uses the 1024 × 768 preview pixels, with X in the low word.
    let x = (x * 1024.0).floor().min(1023.0) as u32;
    let y = (y * 768.0).floor().min(767.0) as u32;
    x | (y << 16)
}

/// Maps manual focus drive direction and step (1..=3) to OM PTP 0x9487 arguments.
pub(super) fn mf_drive_params(far: bool, step: u8) -> Option<(u32, u32)> {
    let direction = if far { 2 } else { 1 };
    let step_size = match step {
        1 => 0x03,
        2 => 0x0e,
        3 => 0x3c,
        _ => return None,
    };
    Some((direction, step_size))
}

pub(super) type ControlResult = Result<Option<PreviewFocusFrame>, &'static str>;

#[derive(Default)]
pub(super) struct FocusCache {
    grid: Option<Vec<u8>>,
    choices: Option<Vec<u32>>,
}

pub(super) fn run(
    camera: &mut Camera,
    command: PreviewControl,
    magnified: &mut bool,
    cache: &mut FocusCache,
) -> io::Result<ControlResult> {
    camera.commands.deadline = Instant::now() + FRAME_TIMEOUT;
    match command {
        PreviewControl::Magnify { x, y } if !*magnified => {
            let point = magnify_point(x, y);
            if camera.operation(0x9483, &[point], io::sink(), 0)? != OK {
                return Ok(Err("magnify"));
            }
            if STOP.load(Ordering::Acquire) {
                return Ok(Err("stopped"));
            }
            // Record the intent before the write, whose result may be lost.
            *magnified = true;
            if write_property(camera, 0xd04b, 1)? != OK {
                *magnified = false;
                return Ok(Err("magnify"));
            }
            Ok(Ok(None))
        }
        PreviewControl::Fit if *magnified => {
            if write_property(camera, 0xd04b, 3)? != OK {
                return Ok(Err("magnify"));
            }
            *magnified = false;
            Ok(Ok(None))
        }
        PreviewControl::Focus { x, y } => focus(camera, x, y, *magnified, cache),
        PreviewControl::AfOn => autofocus(camera, *magnified, None),
        PreviewControl::MfDrive { far, step } => mf_drive(camera, far, step),
        _ => Ok(Ok(None)),
    }
}

fn focus(
    camera: &mut Camera,
    x: f64,
    y: f64,
    magnified: bool,
    cache: &mut FocusCache,
) -> io::Result<ControlResult> {
    let mut target = None;
    if !magnified {
        if cache.grid.is_none() {
            let mut grid = Vec::new();
            if camera.operation(0x94c4, &[], &mut grid, 64 * 1024)? != OK {
                return Ok(Err("target"));
            }
            cache.grid = Some(grid);
        }
        if cache.choices.is_none() {
            let mut descriptor = Vec::new();
            if camera.operation(0x1014, &[0xd051], &mut descriptor, 4096)? != OK {
                return Ok(Err("target"));
            }
            let Some(setting) = parse_descriptor(&descriptor, 0xd051, 4) else {
                return Ok(Err("target"));
            };
            cache.choices = Some(setting.choices);
        }
        let Some((id, frame)) = focus_target(
            cache.grid.as_deref().unwrap(),
            cache.choices.as_deref().unwrap(),
            x,
            y,
        ) else {
            return Ok(Err("target"));
        };
        if STOP.load(Ordering::Acquire) {
            return Ok(Err("stopped"));
        }
        if write_property(camera, 0xd051, id)? != OK {
            return Ok(Err("target"));
        }
        target = Some(frame);
    }

    autofocus(camera, magnified, target)
}

fn autofocus(
    camera: &mut Camera,
    magnified: bool,
    target: Option<PreviewFocusFrame>,
) -> io::Result<ControlResult> {
    // Drain notifications already received so an earlier AF result cannot
    // satisfy this press. Bound the drain by the same command deadline.
    while !STOP.load(Ordering::Acquire) && Instant::now() < camera.commands.deadline {
        if event(camera)?.is_none() {
            break;
        }
    }
    if STOP.load(Ordering::Acquire) {
        return Ok(Err("stopped"));
    }
    camera.commands.deadline = Instant::now() + FRAME_TIMEOUT;
    let mut press = AutofocusPress(Some(camera));
    let result = press.wait_for_focus(magnified);
    press.release()?;
    result.map(|locked| {
        if STOP.load(Ordering::Acquire) {
            Err("stopped")
        } else if locked {
            Ok(target)
        } else {
            Err("focus")
        }
    })
}

fn mf_drive(camera: &mut Camera, far: bool, step: u8) -> io::Result<ControlResult> {
    let Some((direction, step_size)) = mf_drive_params(far, step) else {
        return Ok(Err("mf_drive"));
    };
    if camera.operation(0x9487, &[direction, step_size], io::sink(), 0)? != OK {
        return Ok(Err("mf_drive"));
    }
    Ok(Ok(None))
}

struct AutofocusPress<'a>(Option<&'a mut Camera>);

impl AutofocusPress<'_> {
    fn wait_for_focus(&mut self, magnified: bool) -> io::Result<bool> {
        let camera = self.0.as_deref_mut().unwrap();
        if write_property(camera, 0xd0c4, 1)? != OK {
            return Ok(false);
        }
        let expected = if magnified { 0xc103u16 } else { 0xc111u16 };
        let previous_idle = camera.events.idle_timeout;
        camera.events.deadline = camera.commands.deadline;
        camera.events.idle_timeout = Duration::from_millis(50);
        let result = loop {
            if STOP.load(Ordering::Acquire) || Instant::now() >= camera.commands.deadline {
                break Ok(false);
            }
            match camera.events.packet_with_limit(1024) {
                Ok((8, body)) => {
                    if body.get(..2) == Some(&expected.to_le_bytes())
                        && body.get(6..10) == Some(&[1, 0, 0, 0])
                    {
                        break Ok(true);
                    }
                }
                Ok((13, data)) if data.is_empty() => camera.events.send(14, &[])?,
                Ok(_) => break Err(super::protocol()),
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock
                    ) =>
                {
                    continue;
                }
                Err(error) => break Err(error),
            }
        };
        camera.events.idle_timeout = previous_idle;
        result
    }

    fn release(&mut self) -> io::Result<()> {
        if let Some(camera) = self.0.take() {
            camera.commands.deadline = Instant::now() + FRAME_TIMEOUT;
            if write_property(camera, 0xd0c4, 2)? != OK {
                return Err(super::protocol());
            }
        }
        Ok(())
    }
}

impl Drop for AutofocusPress<'_> {
    fn drop(&mut self) {
        let _ = self.release();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn focus_target_uses_only_selectable_one_based_grid_entries() {
        let mut grid = vec![0; GRID_END + 2];
        grid[..8].copy_from_slice(&[2, 0, 2, 0, 0x80, 0x0c, 0x60, 0x09]);
        grid[GRID_END] = 3;
        grid[8..24].copy_from_slice(&[80, 0, 76, 0, 8, 0, 8, 0, 80, 0, 80, 0, 8, 0, 84, 0]);
        let (id, frame) = focus_target(&grid, &[0, 2, 1054], 0.0, 0.0).unwrap();
        assert_eq!(id, 2);
        assert_eq!(frame.x, 84.0 / 3200.0);
        assert_eq!(frame.y, 8.0 / 2400.0);
        assert!(focus_target(&grid[..GRID_END], &[2], 0.0, 0.0).is_none());
    }

    #[test]
    fn magnification_uses_preview_pixels_and_packs_x_first() {
        assert_eq!(magnify_point(0.5, 0.5), 0x0180_0200);
        assert_eq!(magnify_point(1.0, 1.0), 0x02ff_03ff);
    }

    #[test]
    fn preview_control_validates_af_on_and_mf_drive_steps() {
        assert!(PreviewControl::AfOn.valid());
        for step in 1..=3 {
            assert!(PreviewControl::MfDrive { far: false, step }.valid());
            assert!(PreviewControl::MfDrive { far: true, step }.valid());
        }
        assert!(!PreviewControl::MfDrive { far: false, step: 0 }.valid());
        assert!(!PreviewControl::MfDrive { far: true, step: 4 }.valid());
    }

    #[test]
    fn mf_drive_params_maps_direction_and_step_size() {
        assert_eq!(mf_drive_params(false, 1), Some((1, 0x03)));
        assert_eq!(mf_drive_params(false, 2), Some((1, 0x0e)));
        assert_eq!(mf_drive_params(false, 3), Some((1, 0x3c)));
        assert_eq!(mf_drive_params(true, 1), Some((2, 0x03)));
        assert_eq!(mf_drive_params(true, 2), Some((2, 0x0e)));
        assert_eq!(mf_drive_params(true, 3), Some((2, 0x3c)));
        assert_eq!(mf_drive_params(false, 0), None);
        assert_eq!(mf_drive_params(true, 4), None);
    }
}
