//! Where downloaded models live: one `models` folder in the app's data
//! folder, with a subfolder for each kind. Before 0.53.0 the darktable models
//! filled `models` itself and the others were its siblings; `migrate` moves
//! them in once. A dev build keeps darktable's models in the checkout's
//! `build/ai-models`, which the verify scripts share (`main.rs` `places`).
use std::path::{Path, PathBuf};

const DARKTABLE: &str = "darktable";
const CLIP: &str = "clip";
const FACES: &str = "faces";
const FACES_EYES: &str = "faces-eyes";
// derived from the eye model's folder in `faces_models::Models::new`
const FACES_ARCFACE: &str = "faces-arcface";
// every subfolder `models` holds; anything else in it is an old darktable model
const KINDS: [&str; 5] = [DARKTABLE, CLIP, FACES, FACES_EYES, FACES_ARCFACE];

pub fn root(data: &Path) -> PathBuf {
    data.join("models")
}

/// darktable's AI models and the extra ones Immage fetches the same way
pub fn darktable(data: &Path) -> PathBuf {
    root(data).join(DARKTABLE)
}

pub fn clip(data: &Path) -> PathBuf {
    root(data).join(CLIP)
}

pub fn faces(data: &Path) -> PathBuf {
    root(data).join(FACES)
}

pub fn faces_eyes(data: &Path) -> PathBuf {
    root(data).join(FACES_EYES)
}

/// Moves models from where releases before 0.53.0 kept them. Renames within one
/// folder only, so nothing is copied; run with the data folder's lock held,
/// before anything opens a model. `darktable` is where this build keeps those:
/// the old loose ones move only when that is `models/darktable`.
pub fn migrate(data: &Path, darktable_dir: &Path) -> Result<(), String> {
    let root = root(data);
    let mut failed = Vec::new();
    let mut rename = |from: &Path, to: &Path| match std::fs::rename(from, to) {
        Ok(()) => {}
        // another process moved it first
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => failed.push(format!("{} -> {}: {e}", from.display(), to.display())),
    };
    if darktable_dir == darktable(data) {
        if let Ok(entries) = std::fs::read_dir(&root) {
            let loose: Vec<_> = entries.filter_map(|e| e.ok())
                .filter(|e| !KINDS.iter().any(|k| e.file_name() == *k))
                .map(|e| e.path())
                .collect();
            if !loose.is_empty() {
                std::fs::create_dir_all(darktable_dir).map_err(|e| format!("{}: {e}", darktable_dir.display()))?;
                for from in loose {
                    let to = darktable_dir.join(from.file_name().unwrap_or_default());
                    if to.exists() { continue }
                    rename(&from, &to);
                }
            }
        }
    }
    for (old, new) in [("clip-models", CLIP), ("faces-models", FACES), (FACES_EYES, FACES_EYES), (FACES_ARCFACE, FACES_ARCFACE)] {
        let (from, to) = (data.join(old), root.join(new));
        // a folder made since, say by a download after a failed move, wins
        if !from.exists() || to.exists() { continue }
        if let Err(e) = std::fs::create_dir_all(&root) {
            failed.push(format!("{}: {e}", root.display()));
            break;
        }
        rename(&from, &to);
    }
    if failed.is_empty() { Ok(()) } else { Err(failed.join("; ")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(path: &Path) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"x").unwrap();
    }

    #[test]
    fn old_folders_move_under_models() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path();
        put(&data.join("models/mask-object-sam21-small/config.json"));
        put(&data.join("models/lama/model.onnx"));
        put(&data.join("clip-models/model.onnx"));
        put(&data.join("faces-models/models/a.onnx"));
        put(&data.join("faces-eyes/models/ocec.onnx"));
        put(&data.join("faces-arcface/models/arcface.onnx"));
        migrate(data, &darktable(data)).unwrap();
        for moved in ["models/darktable/mask-object-sam21-small/config.json", "models/darktable/lama/model.onnx",
                      "models/clip/model.onnx", "models/faces/models/a.onnx", "models/faces-eyes/models/ocec.onnx",
                      "models/faces-arcface/models/arcface.onnx"] {
            assert!(data.join(moved).is_file(), "{moved}");
        }
        for gone in ["models/lama", "clip-models", "faces-models", "faces-eyes", "faces-arcface"] {
            assert!(!data.join(gone).exists(), "{gone}");
        }
        // again: nothing left to do, nothing changes
        migrate(data, &darktable(data)).unwrap();
        assert!(data.join("models/darktable/lama/model.onnx").is_file());
        assert!(!data.join("models/darktable/darktable").exists());
    }

    #[test]
    fn a_dev_build_leaves_darktable_models_elsewhere_and_new_folders_win() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path();
        put(&data.join("clip-models/old.onnx"));
        put(&data.join("models/clip/new.onnx"));
        put(&data.join("faces-models/models/a.onnx"));
        migrate(data, &data.join("elsewhere")).unwrap();
        assert!(data.join("models/clip/new.onnx").is_file());
        assert!(!data.join("models/clip/old.onnx").exists(), "the newer folder is kept whole");
        assert!(data.join("clip-models/old.onnx").is_file());
        assert!(data.join("models/faces/models/a.onnx").is_file());
        assert!(!data.join("models/darktable").exists());
    }

    #[cfg(unix)]
    #[test]
    fn rename_failure_reports_error_and_leaves_source_intact() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path();
        put(&data.join("clip-models/model.onnx"));
        let models = root(data);
        std::fs::create_dir_all(&models).unwrap();
        std::fs::set_permissions(&models, std::fs::Permissions::from_mode(0o555)).unwrap();
        let enforced = std::fs::File::create(models.join("probe")).is_err();
        let res = migrate(data, &data.join("elsewhere"));
        // restore permissions before asserting so tempdir cleanup always succeeds
        std::fs::set_permissions(&models, std::fs::Permissions::from_mode(0o755)).unwrap();
        if enforced {
            let err = res.expect_err("rename into read-only models/ must fail");
            assert!(err.contains("clip-models"), "expected error to name clip-models, got: {err}");
            assert!(data.join("clip-models/model.onnx").is_file());
        }
    }
}
