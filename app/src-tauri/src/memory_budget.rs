//! One memory budget for Immage's caches, from the computer's RAM and the
//! Memory level (Preferences). The figure is darktable's own available
//! memory at that level (darktable.c: dt_get_available_mem and the
//! resourcelevel fractions). The page's frame cache and thumbnails take a
//! share of it up to a ceiling for the level: past that they only hold what
//! the disk cache or a render gives back quickly.

use serde::Serialize;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, State};

use crate::{engine, AppState};

#[derive(Serialize, Debug, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MemoryBudget {
    pub total_mb: u64,
    pub level: String,
    pub budget_mb: u64,
    pub frame_cache_mb: u64,
    pub thumb_memory_mb: u64,
}

/// the level's share of memory, in 1024ths (darktable.c resource levels)
fn fraction(level: &str) -> u64 {
    match level {
        "small" => 128,
        "large" => 700,
        _ => 512,
    }
}

/// the most the page keeps at a level, in MB: views shown, thumbnails. a
/// share of the RAM alone let them reach 2.7 GB on a 24 GB computer
fn ceilings(level: &str) -> (u64, u64) {
    match level {
        "small" => (128, 256),
        "large" => (512, 1024),
        _ => (256, 512),
    }
}

pub fn compute(total_mb: u64, level: &str) -> MemoryBudget {
    let level = if engine::RESOURCE_LEVELS.contains(&level) { level } else { "default" };
    // darktable leaves a gigabyte to the system below 8 GB
    let usable = if total_mb < 8192 { total_mb.saturating_sub(1024) } else { total_mb };
    let budget_mb = (usable * fraction(level) / 1024).max(512);
    let (frames, thumbs) = ceilings(level);
    MemoryBudget {
        total_mb,
        level: level.to_string(),
        budget_mb,
        frame_cache_mb: (budget_mb / 10).clamp(128, frames),
        thumb_memory_mb: (budget_mb / 8).clamp(128, thumbs),
    }
}

#[tauri::command]
#[specta::specta]
pub fn memory_budget(state: State<'_, AppState>) -> MemoryBudget {
    use sysinfo::{MemoryRefreshKind, RefreshKind, System};
    let sys = System::new_with_specifics(RefreshKind::nothing().with_memory(MemoryRefreshKind::nothing().with_ram()));
    compute(sys.total_memory() / (1 << 20), &engine::resource_level(&state.runtime))
}

const CHECK_EVERY: Duration = Duration::from_secs(5);
const REPEAT_AFTER: Duration = Duration::from_secs(30);

/// less than a tenth of memory available (the engine's Linux rule)
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn low(available: u64, total: u64) -> bool {
    total > 0 && available < total / 10
}

/// the kernel's memory pressure level: 1 normal, 2 warning, 4 critical, the
/// levels the engine hears of (main.c, _pressure_watch). sysinfo's available
/// memory counts the pages other apps are using on macOS, so it hardly ever
/// falls under a tenth
#[cfg(target_os = "macos")]
fn short_of_memory() -> bool {
    let mut level: libc::c_int = 0;
    let mut size = std::mem::size_of::<libc::c_int>();
    // SAFETY: the name is NUL-terminated, and `size` is that of `level`
    let read = unsafe {
        libc::sysctlbyname(
            c"kern.memorystatus_vm_pressure_level".as_ptr(),
            (&raw mut level).cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    read == 0 && level >= 2
}

#[cfg(not(target_os = "macos"))]
fn short_of_memory() -> bool {
    use sysinfo::{MemoryRefreshKind, RefreshKind, System};
    let sys = System::new_with_specifics(RefreshKind::nothing().with_memory(MemoryRefreshKind::nothing().with_ram()));
    low(sys.available_memory(), sys.total_memory())
}

/// what the Subject model needs free: a run peaks at about 6.5 GB (engine/ai.c,
/// _mask_run), and the rest is left to the computer
const SUBJECT_ROOM: u64 = 7 << 30;

/// memory that could not be read (a total of 0) holds nothing back
fn subject_fits(available: u64, total: u64, short: bool) -> bool {
    total == 0 || (!short && available >= SUBJECT_ROOM)
}

/// whether the Subject model can run without taking the computer's last
/// memory, for work that runs it unasked (maskScene.ts). on macOS the
/// pressure level says more than the available figure (short_of_memory)
#[tauri::command]
#[specta::specta]
pub async fn subject_model_fits() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(|| {
        use sysinfo::{MemoryRefreshKind, RefreshKind, System};
        let sys =
            System::new_with_specifics(RefreshKind::nothing().with_memory(MemoryRefreshKind::nothing().with_ram()));
        subject_fits(sys.available_memory(), sys.total_memory(), short_of_memory())
    })
    .await
    .map_err(|e| e.to_string())
}

/// whether to tell the page the computer is short of memory: not within 30 s
/// of the last notice, so a lasting shortage trims again but not in a loop
pub fn should_emit(short: bool, last_emit: Option<Instant>, now: Instant) -> bool {
    short
        && last_emit.is_none_or(|t| now.saturating_duration_since(t) >= REPEAT_AFTER)
}

/// polls for a shortage of memory and emits `memory-pressure` for the page to let go
/// of what it keeps (shown views, off-screen thumbnails); nothing is
/// trimmed while memory is plentiful
pub fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last = None;
        loop {
            std::thread::sleep(CHECK_EVERY);
            let now = Instant::now();
            if should_emit(short_of_memory(), last, now) {
                last = Some(now);
                let _ = app.emit("memory-pressure", ());
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_level_sizes() {
        let b = compute(8192, "default");
        assert_eq!((b.budget_mb, b.frame_cache_mb, b.thumb_memory_mb), (4096, 256, 512));
        let b = compute(16384, "default");
        assert_eq!((b.budget_mb, b.frame_cache_mb, b.thumb_memory_mb), (8192, 256, 512));
        let b = compute(65536, "default");
        assert_eq!((b.budget_mb, b.frame_cache_mb, b.thumb_memory_mb), (32768, 256, 512));
    }

    #[test]
    fn levels_scale() {
        assert_eq!(compute(16384, "small").budget_mb, 2048);
        assert_eq!(compute(16384, "large").budget_mb, 11200);
        assert_eq!(compute(65536, "small").budget_mb, 8192);
        assert_eq!(compute(65536, "large").budget_mb, 44800);
        let page = |level| { let b = compute(24576, level); (b.frame_cache_mb, b.thumb_memory_mb) };
        assert_eq!((page("small"), page("default"), page("large")), ((128, 256), (256, 512), (512, 1024)));
    }

    #[test]
    fn under_8gb_leaves_a_gigabyte() {
        assert_eq!(compute(4096, "default").budget_mb, 1536);
        assert_eq!(compute(7168, "default").budget_mb, 3072);
    }

    #[test]
    fn clamps_and_unknown_level() {
        let b = compute(1024, "small");
        assert_eq!((b.budget_mb, b.frame_cache_mb, b.thumb_memory_mb), (512, 128, 128));
        let b = compute(1 << 20, "large");
        assert_eq!((b.frame_cache_mb, b.thumb_memory_mb), (512, 1024));
        assert_eq!(compute(16384, "bogus"), compute(16384, "default"));
    }

    #[test]
    fn subject_model_needs_room() {
        const GIB: u64 = 1 << 30;
        assert!(!subject_fits(5 * GIB, 12 * GIB, false));
        assert!(subject_fits(9 * GIB, 12 * GIB, false));
        assert!(!subject_fits(9 * GIB, 12 * GIB, true));
        assert!(subject_fits(0, 0, false));
    }

    #[test]
    fn pressure_notice_rules() {
        let t0 = Instant::now();
        let later = t0 + Duration::from_secs(31);
        assert!(!low(2000, 10000));
        assert!(low(999, 10000));
        assert!(!low(0, 0));
        assert!(!should_emit(false, None, t0));
        assert!(should_emit(true, None, t0));
        assert!(!should_emit(true, Some(t0), t0 + Duration::from_secs(10)));
        assert!(should_emit(true, Some(t0), later));
    }
}
