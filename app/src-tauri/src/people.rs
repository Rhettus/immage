// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The People side of Faces (`faces.sqlite` and the scan service), opened on first use. Nothing in this build
//! calls it at start-up: Auto Cull needs only the detector and the eye model, and the `faces_*` commands are not
//! registered until People ships, so no database is opened and no thread runs for a user who never asks.
use crate::faces_service::Control;
use crate::faces_store::FaceStore;
use std::sync::{Arc, OnceLock};

type Init = Box<dyn Fn(Arc<FaceStore>) -> Control + Send + Sync>;

pub struct Lazy {
    path: std::path::PathBuf,
    start: Init,
    store: OnceLock<Arc<FaceStore>>,
    service: OnceLock<Control>,
}

impl Lazy {
    /// `start` runs the scan service over the store, once, when the service is first asked for.
    pub fn new(path: std::path::PathBuf, start: impl Fn(Arc<FaceStore>) -> Control + Send + Sync + 'static) -> Self {
        Self { path, start: Box::new(start), store: OnceLock::new(), service: OnceLock::new() }
    }

    /// The store, opened now if this is the first use.
    pub fn store(&self) -> Result<&Arc<FaceStore>, String> {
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

    /// The service only if something has already started it.
    pub fn started(&self) -> Option<&Control> {
        self.service.get()
    }
}
