// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Session handles for cached library rows, never SQLite or darktable IDs.
//! Only advertised cached rows need a handle; uncached engine IDs pass through.
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

const FIRST_HANDLE: i64 = 1 << 40; // exact in JS, outside darktable's int32 IDs
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Photo {
    pub path: String,
    pub version: i64,
}

// Errors from resolving a location request's stable handle to the real id in
// the current engine epoch. Keep these structural: the command layer must not
// infer whether a request was sent from an error string.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LocationIdError {
    UnknownHandle,
    NotImported,
    Mismatch,
    Retired,
}

pub(crate) fn location_id_message(error: LocationIdError, photo: &Photo) -> String {
    match error {
        LocationIdError::UnknownHandle => "unknown cached photo handle".into(),
        LocationIdError::NotImported => "cached photo not imported yet".into(),
        LocationIdError::Mismatch => format!(
            "photo identity mismatch for {} version {}", photo.path, photo.version
        ),
        LocationIdError::Retired => format!(
            "photo version {} is no longer available: {}", photo.version, photo.path
        ),
    }
}

#[derive(Default)]
pub struct LibraryIds {
    next: i64,
    handles: HashMap<i64, Photo>,
    by_photo: HashMap<Photo, i64>,
    real: HashMap<Photo, i64>,
    // Real-id bindings used for ordinary reply translation.
    reverse: HashMap<i64, i64>,
    // Only handles returned by advertise() may replace real ids in ordinary
    // library replies. Location handles share the handle space but not this
    // advertisement state.
    advertised: HashSet<i64>,
    gates: HashMap<String, Arc<Mutex<()>>>,
    active: Option<Photo>,
    retired_versions: HashSet<Photo>,
}
impl LibraryIds {
    pub fn advertise(&mut self, path: &str, version: i64) -> i64 {
        let photo = Photo {
            path: path.into(),
            version,
        };
        self.retired_versions.remove(&photo);
        if let Some(id) = self.by_photo.get(&photo).copied() {
            // An advertised handle keeps its handle-first identity. A handle
            // created only for location resolution must not displace a real
            // id that ordinary clients already use.
            if self.advertised.contains(&id) || !self.real.contains_key(&photo) {
                self.advertised.insert(id);
                return id;
            }
        }
        if let Some(id) = self.real.get(&photo) {
            return *id;
        }
        let id = self.insert_handle(photo);
        self.advertised.insert(id);
        id
    }

    // Location requests always start with a stable handle, even when a real
    // id is already cached. The real id is looked up again after the epoch
    // check, rather than accepted from the caller or from advertise's fast
    // path. Reverse bindings are exposed by translate only for handles that
    // advertise() explicitly marked as ordinary-client visible.
    fn insert_handle(&mut self, photo: Photo) -> i64 {
        if let Some(id) = self.by_photo.get(&photo).copied() {
            if self.advertised.contains(&id) {
                if let Some(real) = self.real.get(&photo).copied() {
                    self.reverse.entry(real).or_insert(id);
                }
            }
            return id;
        }
        self.next = self.next.max(FIRST_HANDLE) + 1;
        let id = self.next;
        let real = self.real.get(&photo).copied();
        self.handles.insert(id, photo.clone());
        self.by_photo.insert(photo, id);
        if self.advertised.contains(&id) {
            if let Some(real) = real {
                self.reverse.entry(real).or_insert(id);
            }
        }
        id
    }

    pub fn location_handle(&mut self, path: &str, version: i64) -> Result<i64, LocationIdError> {
        let photo = Photo {
            path: path.into(),
            version,
        };
        if self.retired_versions.contains(&photo) {
            return Err(LocationIdError::Retired);
        }
        let handle = self.insert_handle(photo.clone());
        if self.handles.get(&handle) != Some(&photo) {
            return Err(LocationIdError::Mismatch);
        }
        Ok(handle)
    }

    // Resolve only an exact handle+path+version tuple. In particular, a real
    // id supplied by a caller is not a valid starting point: it may belong to
    // a different photo after an engine restart or a stale cache entry. The
    // real map is cleared by restart, and the caller must hold the engine lock
    // and check the epoch before using the returned id. Location resolution
    // deliberately does not use the ordinary reply translation map.
    pub fn resolve_location(&self, handle: i64, expected: &Photo) -> Result<i64, LocationIdError> {
        if self.retired_versions.contains(expected) {
            return Err(LocationIdError::Retired);
        }
        let Some(actual) = self.handles.get(&handle) else {
            return Err(LocationIdError::UnknownHandle);
        };
        if actual != expected {
            return Err(LocationIdError::Mismatch);
        }
        let real = self.real.get(expected).copied().ok_or(LocationIdError::NotImported)?;
        if self.lookup(real).as_ref() != Some(expected)
            || self.real.iter().any(|(photo, id)| *id == real && photo != expected)
        {
            return Err(LocationIdError::Mismatch);
        }
        Ok(real)
    }

    // A reply has already learned its real engine id and may have translated
    // that id to a stable handle. Accept either representation only when the
    // exact path+version, handle, and real-id map all agree, then return the
    // real id for an authoritative location_get identity. The handle comes
    // from the exact photo mapping, not from reverse reply translation.
    pub fn resolve_location_reply(&self, imgid: i64, expected: &Photo) -> Result<i64, LocationIdError> {
        let real = self.real.get(expected).copied().ok_or(LocationIdError::NotImported)?;
        let handle = self.by_photo.get(expected).copied().ok_or(LocationIdError::Mismatch)?;
        if imgid != real && imgid != handle {
            return Err(LocationIdError::Mismatch);
        }
        self.resolve_location(handle, expected)?;
        Ok(real)
    }

    pub fn photo(&self, id: i64) -> Result<Option<Photo>, String> {
        if crate::video::is_mounted_id(id) {
            return Err("This command requires a photo".into());
        }
        if id < FIRST_HANDLE {
            return Ok(None);
        }
        self.handles
            .get(&id)
            .cloned()
            .map(Some)
            .ok_or_else(|| "unknown cached photo handle".into())
    }
    pub fn resolved(&self, photo: &Photo) -> Option<i64> {
        self.real.get(photo).copied()
    }
    pub fn gate(&mut self, path: &str) -> Arc<Mutex<()>> {
        self.gates.entry(path.into()).or_default().clone()
    }
    pub fn restart(&mut self) {
        self.active = None;
        self.real.clear();
        self.reverse.clear();
    }
    pub(crate) fn lookup(&self, id: i64) -> Option<Photo> {
        self.handles.get(&id).cloned().or_else(|| {
            self.real
                .iter()
                .find(|(_, real)| **real == id)
                .map(|(photo, _)| photo.clone())
        })
    }

    pub(crate) fn versions(&self, path: &str) -> Option<Vec<i64>> {
        // A photo can have both a stable handle and a real id. In particular,
        // location_handle adds the former to an already-imported row; do not
        // count that implementation detail as a second version.
        let versions: HashSet<_> = self.by_photo.keys().chain(self.real.keys())
            .filter(|photo| photo.path == path && !self.retired_versions.contains(*photo))
            .map(|photo| photo.version)
            .collect();
        let versions: Vec<_> = versions.into_iter().collect();
        (!versions.is_empty()).then_some(versions)
    }

    pub(crate) fn active_photo(&self) -> Option<Photo> {
        self.active.clone()
    }

    /// Cache consequences of successful operations, shared by all request paths.
    pub fn changed(&mut self, req: &Value, reply: &Value) -> Vec<(Photo, bool)> {
        let command = req["cmd"].as_str().unwrap_or_default();
        let mut affected = Vec::new();
        // Open and close change the active session. Saved edits arrive separately.
        if command == "save" {
            if let Some(photo) = self.active.clone() {
                affected.push((photo, false));
            }
        }
        if command == "open" {
            self.active = reply["imgid"]
                .as_i64()
                .and_then(|id| self.lookup(id))
                .or_else(|| {
                    req["path"].as_str().map(|path| Photo {
                        path: path.into(),
                        version: 0,
                    })
                });
        } else if command == "close" {
            self.active = None;
        }
        if command == "forget_folder" {
            if let Some(path) = req["path"].as_str() {
                let folder = std::path::Path::new(path);
                self.real.retain(|photo, id| {
                    if std::path::Path::new(&photo.path).starts_with(folder) {
                        self.reverse.remove(id);
                        return false;
                    }
                    true
                });
                if self.active.as_ref().is_some_and(|photo| std::path::Path::new(&photo.path).starts_with(folder)) {
                    self.active = None;
                }
            }
        }
        // location_set replies carry their own outcome: only a real write
        // invalidates metadata, not an unchanged, conflict or failed target.
        let location_applied = command == "location_set" && reply["outcome"].as_str() == Some("applied");
        if matches!(
            command,
            "meta_set"
                | "keywords_set"
                | "capture_times"
                | "history_discard"
                | "paste_batch"
                | "remove_copy"
                | "forget"
        ) || location_applied {
            let mut identity = req.clone();
            let _ = request_ids(&mut identity, &mut |id| {
                if let Some(photo) = self.lookup(id) {
                    if !affected.iter().any(|(p, _)| *p == photo) {
                        affected.push((photo, command == "remove_copy"));
                    }
                }
                Ok(id)
            });
        }
        // a restore names only the snapshot: the photo is in the reply
        if command == "snapshot" && req["action"] == "restore" {
            if let Some(photo) = reply["imgid"].as_i64().and_then(|id| self.lookup(id)) {
                affected.push((photo, false));
            }
        }
        if command == "forget" {
            for (photo, _) in &affected {
                let removed: Vec<_> = self
                    .real
                    .iter()
                    .filter(|(p, _)| p.path == photo.path)
                    .map(|(p, id)| (p.clone(), *id))
                    .collect();
                for (p, id) in removed {
                    self.real.remove(&p);
                    self.reverse.remove(&id);
                }
            }
            // Files are removed/relocated by their owning command; forget only
            // clears engine bindings and must not delete a transferred index row.
            affected.clear();
        } else if command == "remove_copy" {
            for (photo, _) in &affected {
                if let Some(id) = self.real.remove(photo) {
                    self.reverse.remove(&id);
                }
                if self.by_photo.contains_key(photo) {
                    self.retired_versions.insert(photo.clone());
                }
            }
        }
        affected
    }

    // Learn imported versions before rewriting their IDs, including siblings.
    pub fn reply(&mut self, reply: &mut Value) {
        self.learn(reply);
        self.translate(reply);
    }
    fn learn(&mut self, value: &Value) {
        match value {
            Value::Object(fields) => {
                if let (Some(path), Some(id)) = (
                    fields.get("path").and_then(Value::as_str),
                    fields.get("imgid").and_then(Value::as_i64),
                ) {
                    if id > 0 && id < FIRST_HANDLE {
                        let photo = Photo {
                            path: path.into(),
                            version: fields.get("version").and_then(Value::as_i64).unwrap_or(0),
                        };
                        self.retired_versions.remove(&photo);
                        if let Some(old) = self.real.insert(photo.clone(), id) {
                            self.reverse.remove(&old);
                        }
                        if let Some(handle) = self.by_photo.get(&photo).copied() {
                            if self.advertised.contains(&handle) {
                                self.reverse.insert(id, handle);
                            }
                        }
                    }
                }
                for child in fields.values() {
                    self.learn(child);
                }
            }
            Value::Array(children) => {
                for child in children {
                    self.learn(child);
                }
            }
            _ => {}
        }
    }
    // Keep the advertisement check at the translation boundary too, so a
    // stale binding can never expose a location-only handle to ordinary clients.
    fn advertised_reverse(&self, real: i64) -> Option<i64> {
        self.reverse
            .get(&real)
            .copied()
            .filter(|handle| self.advertised.contains(handle))
    }
    fn translate(&self, value: &mut Value) {
        match value {
            Value::Object(fields) => {
                for (key, child) in fields {
                    if key == "imgid" {
                        if let Some(handle) = child.as_i64().and_then(|id| self.advertised_reverse(id)) {
                            *child = json!(handle);
                        }
                    } else if key == "imgids" {
                        if let Some(ids) = child.as_array_mut() {
                            for id in ids {
                                if let Some(handle) =
                                    id.as_i64().and_then(|id| self.advertised_reverse(id))
                                {
                                    *id = json!(handle);
                                }
                            }
                        }
                    } else {
                        self.translate(child);
                    }
                }
            }
            Value::Array(children) => {
                for child in children {
                    self.translate(child);
                }
            }
            _ => {}
        }
    }
}
/// Rewrites only image identity fields, never request/render/job numbers.
pub fn request_ids(
    value: &mut Value,
    resolve: &mut impl FnMut(i64) -> Result<i64, String>,
) -> Result<(), String> {
    request_ids_with(value, resolve)
}

// The phased request path uses the same traversal with a structured error;
// the original string-returning helper remains unchanged for other callers.
pub fn request_ids_with<E>(
    value: &mut Value,
    resolve: &mut impl FnMut(i64) -> Result<i64, E>,
) -> Result<(), E> {
    match value {
        Value::Object(fields) => {
            for (key, child) in fields {
                if key == "imgid" {
                    if let Some(id) = child.as_i64() {
                        *child = json!(resolve(id)?);
                    }
                } else if key == "imgids" {
                    if let Some(ids) = child.as_array_mut() {
                        for id in ids {
                            if let Some(n) = id.as_i64() {
                                *id = json!(resolve(n)?);
                            }
                        }
                    }
                } else {
                    request_ids_with(child, resolve)?;
                }
            }
        }
        Value::Array(children) => {
            for child in children {
                request_ids_with(child, resolve)?;
            }
        }
        _ => {}
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn forgetting_a_folder_clears_engine_ids_for_every_version() {
        let mut ids = LibraryIds::default();
        let path = "/library/month/nested/photo.jpg";
        let sibling = "/library/month-old/photo.jpg";
        let handles: Vec<_> = (0..=5).map(|version| ids.advertise(path, version)).collect();
        for version in 0..=5 {
            ids.reply(&mut json!({"path":path,"version":version,"imgid":version + 1}));
        }
        ids.reply(&mut json!({"path":sibling,"version":0,"imgid":7}));
        ids.changed(&json!({"cmd":"open","path":path,"imgid":1}), &json!({"imgid":1}));
        ids.changed(&json!({"cmd":"forget_folder","path":"/library/month"}), &json!({}));
        for id in handles {
            let photo = ids.photo(id).unwrap().unwrap();
            assert_eq!(ids.resolved(&photo), None);
        }
        assert_eq!(ids.advertise(sibling, 0), 7);
        assert_eq!(ids.active_photo(), None);
    }

    #[test]
    fn browsing_preserves_search_analysis_and_save_targets_the_active_copy() {
        let mut ids = LibraryIds::default();
        ids.reply(&mut json!({"images":[
            {"imgid":1,"path":"/a","version":0},
            {"imgid":2,"path":"/a","version":2},
            {"imgid":3,"path":"/b","version":0}
        ]}));
        for (path, id) in [("/a", 1), ("/b", 3), ("/a", 2)] {
            assert!(ids.changed(&json!({"cmd":"open","path":path}), &json!({"imgid":id})).is_empty());
        }
        assert_eq!(
            ids.changed(&json!({"cmd":"save"}), &json!({})),
            vec![(Photo { path: "/a".into(), version: 2 }, false)],
        );
        assert!(ids.changed(&json!({"cmd":"close"}), &json!({})).is_empty());
        assert_eq!(ids.active_photo(), None);
    }

    #[test]
    fn mutations_target_exact_versions_and_forget_does_not_remove_moved_cache_rows() {
        let mut ids = LibraryIds::default();
        let a = ids.advertise("/a", 0);
        let b = ids.advertise("/a", 2);
        ids.reply(&mut json!({"images":[{"imgid":1,"path":"/a","version":0},{"imgid":2,"path":"/a","version":2}]}));
        assert_eq!(
            ids.changed(&json!({"cmd":"keywords_set","imgid":b}), &json!({})),
            vec![(
                Photo {
                    path: "/a".into(),
                    version: 2
                },
                false
            )]
        );
        ids.changed(
            &json!({"cmd":"open","path":"/a","imgid":b}),
            &json!({"imgid":b}),
        );
        assert_eq!(
            ids.changed(&json!({"cmd":"save"}), &json!({})),
            vec![(
                Photo {
                    path: "/a".into(),
                    version: 2
                },
                false
            )]
        );
        assert_eq!(
            ids.changed(&json!({"cmd":"remove_copy","imgid":b}), &json!({})),
            vec![(
                Photo {
                    path: "/a".into(),
                    version: 2
                },
                true
            )]
        );
        assert_eq!(ids.resolved(&ids.photo(b).unwrap().unwrap()), None);
        assert!(ids
            .changed(&json!({"cmd":"forget","imgid":a}), &json!({}))
            .is_empty());
        assert_eq!(ids.resolved(&ids.photo(a).unwrap().unwrap()), None);
    }

    #[test]
    fn cached_handles_resolve_exact_versions_and_roundtrip_nested_replies() {
        let mut ids = LibraryIds::default();
        let a = ids.advertise("/a.raw", 0);
        let b = ids.advertise("/a.raw", 2);
        assert_ne!(a, b);
        assert_eq!(a, ids.advertise("/a.raw", 0));
        let photo = ids.photo(b).unwrap().unwrap();
        assert_eq!(ids.resolved(&photo), None);
        let mut reply = json!({"images":[{"path":"/a.raw","version":0,"imgid":17},{"path":"/a.raw","version":2,"imgid":19}],"imgids":[17,19],"rid":17});
        ids.reply(&mut reply);
        assert_eq!(reply["images"][0]["imgid"], a);
        assert_eq!(reply["images"][1]["imgid"], b);
        assert_eq!(reply["imgids"], json!([a, b]));
        assert_eq!(reply["rid"], 17);
        assert_eq!(ids.resolved(&photo), Some(19));
        let mut req = json!({"cmd":"capture_times","entries":[{"imgid":b}],"imgids":[a,b],"id":a,"job":b,"rid":a});
        request_ids(&mut req, &mut |id| {
            Ok(ids.photo(id)?.and_then(|p| ids.resolved(&p)).unwrap_or(id))
        })
        .unwrap();
        assert_eq!(req["entries"][0]["imgid"], 19);
        assert_eq!(req["imgids"], json!([17, 19]));
        assert_eq!(req["id"], a);
        assert_eq!(req["job"], b);
        assert_eq!(req["rid"], a);
    }
    #[test]
    fn real_first_location_handle_preserves_ordinary_real_ids() {
        let mut ids = LibraryIds::default();
        let photo = Photo { path: "/a.raw".into(), version: 2 };
        ids.reply(&mut json!({"image":{"path":"/a.raw","version":2,"imgid":7}}));
        assert_eq!(ids.advertise(&photo.path, photo.version), 7);

        let handle = ids.location_handle(&photo.path, photo.version).unwrap();
        assert!(handle >= FIRST_HANDLE);
        assert_eq!(ids.advertise(&photo.path, photo.version), 7);

        // Neither the row that taught us the real id nor unrelated nested
        // reply fields may be rewritten to the location-only handle.
        let mut reply = json!({
            "images": [{"path":"/a.raw","version":2,"imgid":7}],
            "nested": {"imgid":7,"imgids":[7]},
            "imgids": [7]
        });
        ids.reply(&mut reply);
        assert_eq!(reply["images"][0]["imgid"], json!(7));
        assert_eq!(reply["nested"]["imgid"], json!(7));
        assert_eq!(reply["nested"]["imgids"], json!([7]));
        assert_eq!(reply["imgids"], json!([7]));

        // Location resolution is independent of ordinary reply bindings and
        // still accepts exactly its handle or real id.
        ids.reverse.clear();
        assert_eq!(ids.resolve_location(handle, &photo), Ok(7));
        assert_eq!(ids.resolve_location(7, &photo), Err(LocationIdError::UnknownHandle));
        assert_eq!(ids.resolve_location_reply(handle, &photo), Ok(7));
        assert_eq!(ids.resolve_location_reply(7, &photo), Ok(7));
        assert_eq!(ids.resolve_location_reply(8, &photo), Err(LocationIdError::Mismatch));
    }

    #[test]
    fn advertised_handle_first_still_translates_nested_replies() {
        let mut ids = LibraryIds::default();
        let photo = Photo { path: "/a.raw".into(), version: 2 };
        let handle = ids.advertise(&photo.path, photo.version);
        assert!(handle >= FIRST_HANDLE);
        assert_eq!(ids.location_handle(&photo.path, photo.version), Ok(handle));

        let mut reply = json!({
            "outer": {
                "images": [{"path":"/a.raw","version":2,"imgid":7}],
                "imgids": [7]
            }
        });
        ids.reply(&mut reply);
        assert_eq!(reply["outer"]["images"][0]["imgid"], json!(handle));
        assert_eq!(reply["outer"]["imgids"], json!([handle]));
        assert_eq!(ids.advertise(&photo.path, photo.version), handle);
        assert_eq!(ids.resolve_location_reply(handle, &photo), Ok(7));
        assert_eq!(ids.resolve_location_reply(7, &photo), Ok(7));
    }

    #[test]
    fn location_set_invalidates_only_an_applied_reply() {
        let mut ids = LibraryIds::default();
        ids.advertise("/a.raw", 2);
        ids.reply(&mut json!({"image":{"path":"/a.raw","version":2,"imgid":7}}));
        let req = json!({"cmd":"location_set","imgid":7});
        let affected = ids.changed(&req, &json!({"outcome":"applied"}));
        assert_eq!(affected, vec![(Photo { path: "/a.raw".into(), version: 2 }, false)]);
        for outcome in ["unchanged", "conflict", "failed", "not_attempted", "unknown"] {
            assert!(ids.changed(&req, &json!({"outcome":outcome})).is_empty(), "{outcome}");
        }
    }

    #[test]
    fn location_identity_rejects_stale_real_ids_and_path_version_mismatches() {
        let mut ids = LibraryIds::default();
        ids.reply(&mut json!({"images": [
            {"path": "/a.raw", "version": 2, "imgid": 7},
            {"path": "/a.raw", "version": 3, "imgid": 8},
            {"path": "/b.raw", "version": 2, "imgid": 9}
        ]}));
        let photo = Photo { path: "/a.raw".into(), version: 2 };
        assert_eq!(ids.advertise(&photo.path, photo.version), 7);
        let handle = ids.location_handle(&photo.path, photo.version).unwrap();
        assert!(handle >= FIRST_HANDLE, "location must not start with real id 7");
        assert_eq!(ids.advertise(&photo.path, photo.version), 7);
        assert_eq!(ids.versions(&photo.path).unwrap().iter().filter(|&&version| version == 2).count(), 1);
        assert_eq!(ids.resolve_location(handle, &photo), Ok(7));
        assert_eq!(ids.resolve_location(7, &photo), Err(LocationIdError::UnknownHandle));
        assert_eq!(ids.resolve_location_reply(handle, &photo), Ok(7));
        assert_eq!(ids.resolve_location_reply(7, &photo), Ok(7));
        assert_eq!(ids.resolve_location_reply(8, &photo), Err(LocationIdError::Mismatch));
        assert_eq!(
            ids.resolve_location(handle, &Photo { path: "/a.raw".into(), version: 3 }),
            Err(LocationIdError::Mismatch),
        );
        let other_photo = Photo { path: "/b.raw".into(), version: 2 };
        let other = ids.location_handle(&other_photo.path, other_photo.version).unwrap();
        assert_eq!(ids.resolve_location(other, &photo), Err(LocationIdError::Mismatch));
        assert_eq!(ids.resolve_location_reply(other, &photo), Err(LocationIdError::Mismatch));
        assert_eq!(ids.resolve_location_reply(handle, &other_photo), Err(LocationIdError::Mismatch));
        assert_eq!(ids.resolve_location_reply(9, &photo), Err(LocationIdError::Mismatch));

        // A stale/duplicate real-id association is refused rather than
        // trusted, and a restart requires a fresh import before resolution.
        ids.reply(&mut json!({"path": "/stale.raw", "version": 0, "imgid": 7}));
        assert_eq!(ids.resolve_location(handle, &photo), Err(LocationIdError::Mismatch));
        ids.restart();
        assert_eq!(ids.resolve_location(handle, &photo), Err(LocationIdError::NotImported));
        ids.reply(&mut json!({"path": "/a.raw", "version": 2, "imgid": 42}));
        assert_eq!(ids.resolve_location(handle, &photo), Ok(42));
    }

    #[test]
    fn location_reply_identity_uses_path_version_when_imgid_order_is_reversed() {
        let mut ids = LibraryIds::default();
        let original = Photo { path: "/a.raw".into(), version: 2 };
        let copy = Photo { path: "/a.raw".into(), version: 3 };
        let original_handle = ids.location_handle(&original.path, original.version).unwrap();
        let copy_handle = ids.location_handle(&copy.path, copy.version).unwrap();
        let mut imported = json!({"images": [
            {"path": "/a.raw", "version": 3, "imgid": 7},
            {"path": "/a.raw", "version": 2, "imgid": 42}
        ]});
        ids.reply(&mut imported);
        // Location-only handles do not rewrite ordinary replies. Resolution
        // accepts the raw real id or the exact handle without reverse.
        assert_eq!(imported["images"][0]["imgid"], json!(7));
        assert_eq!(imported["images"][1]["imgid"], json!(42));
        assert_eq!(ids.resolve_location_reply(copy_handle, &copy), Ok(7));
        assert_eq!(ids.resolve_location_reply(original_handle, &original), Ok(42));
        assert_eq!(ids.resolve_location_reply(copy_handle, &original), Err(LocationIdError::Mismatch));

        // A post-restart meta reply supplies the new real id; neither the old
        // id nor the other version's lower id may be substituted for it.
        ids.restart();
        let mut meta = json!({"image": {"path": "/a.raw", "version": 2, "imgid": 9}});
        ids.reply(&mut meta);
        assert_eq!(meta["image"]["imgid"], json!(9));
        assert_eq!(ids.resolve_location_reply(original_handle, &original), Ok(9));
        assert_eq!(ids.resolve_location_reply(42, &original), Err(LocationIdError::Mismatch));
        assert_eq!(ids.resolve_location_reply(copy_handle, &copy), Err(LocationIdError::NotImported));
    }

    #[test]
    fn cold_ids_stay_unchanged_and_restart_keeps_handles_but_not_engine_ids() {
        let mut ids = LibraryIds::default();
        ids.reply(&mut json!({"image":{"path":"/cold","version":0,"imgid":5}}));
        assert_eq!(ids.advertise("/cold", 0), 5);
        let handle = ids.advertise("/warm", 3);
        let photo = ids.photo(handle).unwrap().unwrap();
        ids.reply(&mut json!({"image":{"path":"/warm","version":3,"imgid":7}}));
        assert_eq!(ids.resolved(&photo), Some(7));
        ids.restart();
        assert_eq!(ids.advertise("/warm", 3), handle);
        assert_eq!(ids.resolved(&photo), None);
        ids.reply(&mut json!({"image":{"path":"/warm","version":3,"imgid":42}}));
        assert_eq!(ids.resolved(&photo), Some(42));
        assert!(ids.photo(FIRST_HANDLE + 999).is_err());
        assert!(Arc::ptr_eq(&ids.gate("/warm"), &ids.gate("/warm")));
    }
}
