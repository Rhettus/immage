// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The People side of Faces (`faces.sqlite` and the scan service), opened on first use. Nothing calls it at
//! start-up: Auto Cull needs only the detector and the eye model, and the `faces_*` commands open it when People
//! asks, so no database is opened and no thread runs for a user who never turns People on.
use crate::faces_service::Control;
use crate::faces_store::FaceStore;
use std::sync::{Arc, Mutex, OnceLock};

type Init = Box<dyn Fn(Arc<FaceStore>) -> Control + Send + Sync>;

pub struct Lazy {
    path: std::path::PathBuf,
    start: Init,
    store: OnceLock<Arc<FaceStore>>,
    /// Held while the store is first opened: People's commands run on several threads at once, and two first opens
    /// of a new file would both create its tables.
    opening: Mutex<()>,
    service: OnceLock<Control>,
}

impl Lazy {
    /// `start` runs the scan service over the store, once, when the service is first asked for.
    pub fn new(path: std::path::PathBuf, start: impl Fn(Arc<FaceStore>) -> Control + Send + Sync + 'static) -> Self {
        Self { path, start: Box::new(start), store: OnceLock::new(), opening: Mutex::new(()), service: OnceLock::new() }
    }

    /// The store, opened now if this is the first use.
    pub fn store(&self) -> Result<&Arc<FaceStore>, String> {
        if let Some(s) = self.store.get() {
            return Ok(s);
        }
        let _one = self.opening.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(s) = self.store.get() {
            return Ok(s);
        }
        let opened = Arc::new(FaceStore::open(&self.path).map_err(|e| format!("cannot open faces.sqlite: {e}"))?);
        Ok(self.store.get_or_init(|| opened))
    }

    /// The service, started now if this is the first use.
    pub fn service(&self) -> Result<&Control, String> {
        if let Some(c) = self.service.get() {
            return Ok(c);
        }
        let store = self.store()?.clone();
        Ok(self.service.get_or_init(|| (self.start)(store)))
    }

    /// Whether there is face data to read without creating it: the store is open, or its file exists.
    pub fn exists(&self) -> bool {
        self.store.get().is_some() || self.path.exists()
    }

    /// The store only if something has already opened it.
    pub fn opened(&self) -> Option<&Arc<FaceStore>> {
        self.store.get()
    }

    /// The service only if something has already started it.
    pub fn started(&self) -> Option<&Control> {
        self.service.get()
    }

    /// Tells the store about files Immage moved, if there is any face data. The files are in place whatever happens
    /// here, so a failure is only logged. Reads and writes the database: not for the event loop or under a lock.
    pub fn moved(&self, tell: impl FnOnce(&FaceStore) -> Result<usize, String>) -> bool {
        if !self.exists() {
            return false;
        }
        match self.store().and_then(|s| tell(s)) {
            Ok(n) => n > 0,
            Err(e) => {
                eprintln!("faces: moved photos keep their old place: {e}");
                false
            }
        }
    }
}
