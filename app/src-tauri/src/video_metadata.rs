// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Culling marks for clips. Sidecars belong to mounted originals. App data
//! keeps the same marks when an original is read-only or only on Immich.
use quick_xml::events::Event;
use quick_xml::name::{Namespace, ResolveResult};
use quick_xml::{NsReader, Writer};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use specta::Type;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, LazyLock};

const MAX_PACKET: u64 = 8 * 1024 * 1024;
const RDF: &str = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const XMP: &str = "http://ns.adobe.com/xap/1.0/";
const DT: &str = "http://darktable.sf.net/";
const DC: &str = "http://purl.org/dc/elements/1.1/";
const LR: &str = "http://ns.adobe.com/lightroom/1.0/";

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub(crate) struct VideoMetadata {
    pub rating: u8,
    pub rejected: bool,
    pub labels: u32,
    pub keywords: Vec<String>,
}

#[derive(Clone, Default, Serialize, Deserialize, Type)]
pub(crate) struct VideoMetadataPatch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rating: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rejected: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    labels: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    keywords: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    add_keywords: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    remove_keywords: Option<Vec<String>>,
}

fn valid_xml(ch: char) -> bool {
    matches!(ch, '\t' | '\n' | '\r' | '\u{20}'..='\u{d7ff}' | '\u{e000}'..='\u{fffd}' | '\u{10000}'..='\u{10ffff}')
}

impl VideoMetadataPatch {
    pub(crate) fn validate(&self) -> Result<(), String> {
        if self.rating.is_some_and(|value| value > 5) || self.labels.is_some_and(|value| value > 31)
        {
            return Err("Invalid video rating or labels".into());
        }
        for terms in [&self.keywords, &self.add_keywords, &self.remove_keywords]
            .into_iter()
            .flatten()
        {
            if terms.len() > 1000
                || terms.iter().any(|tag| {
                    tag.trim().is_empty() || tag.len() > 4096 || !tag.chars().all(valid_xml)
                })
            {
                return Err("Invalid video keywords".into());
            }
        }
        Ok(())
    }

    fn rating_changed(&self) -> bool {
        self.rating.is_some() || self.rejected.is_some()
    }
    fn keywords_changed(&self) -> bool {
        self.keywords.is_some() || self.add_keywords.is_some() || self.remove_keywords.is_some()
    }
    fn apply(&self, marks: &mut VideoMetadata) {
        if let Some(rating) = self.rating {
            marks.rating = rating;
            marks.rejected = false;
        }
        if let Some(rejected) = self.rejected {
            marks.rejected = rejected;
        }
        if marks.rejected {
            marks.rating = 0;
        }
        if let Some(labels) = self.labels {
            marks.labels = labels;
        }
        if let Some(keywords) = &self.keywords {
            marks.keywords.clone_from(keywords);
        }
        if let Some(remove) = &self.remove_keywords {
            marks.keywords.retain(|tag| !remove.contains(tag));
        }
        if let Some(add) = &self.add_keywords {
            marks.keywords.extend(add.iter().cloned());
        }
        marks.keywords.sort();
        marks.keywords.dedup();
    }

    fn combine(&mut self, update: &Self, effective: &VideoMetadata) {
        if update.rating_changed() {
            self.rating = Some(effective.rating);
            self.rejected = Some(effective.rejected);
        }
        if update.labels.is_some() {
            self.labels = update.labels;
        }
        if !update.keywords_changed() {
            return;
        }
        if update.keywords.is_some() || self.keywords.is_some() {
            self.keywords = Some(effective.keywords.clone());
            self.add_keywords = None;
            self.remove_keywords = None;
            return;
        }
        let added = self.add_keywords.get_or_insert_default();
        let removed = self.remove_keywords.get_or_insert_default();
        for term in update.remove_keywords.iter().flatten() {
            added.retain(|tag| tag != term);
            if !removed.contains(term) {
                removed.push(term.clone());
            }
        }
        for term in update.add_keywords.iter().flatten() {
            removed.retain(|tag| tag != term);
            if !added.contains(term) {
                added.push(term.clone());
            }
        }
    }

    fn manages(&self, name: Property) -> bool {
        match name {
            Property::Rating => self.rating_changed(),
            Property::Label | Property::Colors => self.labels.is_some(),
            Property::Keywords | Property::Hierarchical => self.keywords_changed(),
        }
    }
}

#[derive(Clone)]
pub(crate) struct Target {
    pub path: Option<PathBuf>,
    immich: Option<String>,
    base: VideoMetadata,
}

impl Target {
    pub(crate) fn mounted(path: PathBuf, base: VideoMetadata) -> Self {
        Self {
            path: Some(path),
            immich: None,
            base,
        }
    }
    pub(crate) fn immich(
        origin: &str,
        id: &str,
        path: Option<PathBuf>,
        base: VideoMetadata,
    ) -> Self {
        Self {
            path,
            immich: Some(digest(&["immich", origin, id])),
            base,
        }
    }
    fn mounted_key(&self) -> Option<String> {
        self.path
            .as_ref()
            .map(|path| digest(&["file", &path.to_string_lossy()]))
    }
    fn key(&self) -> Option<String> {
        self.immich.clone().or_else(|| self.mounted_key())
    }
}

fn digest(parts: &[&str]) -> String {
    let mut sha = Sha256::new();
    for part in parts {
        sha.update((part.len() as u64).to_le_bytes());
        sha.update(part.as_bytes());
    }
    format!("{:x}", sha.finalize())
}

#[derive(Serialize, Deserialize)]
struct Fallback {
    path: Option<PathBuf>,
    changes: VideoMetadataPatch,
    marks: VideoMetadata,
}

fn fallback_dir(runtime: &Path) -> PathBuf {
    runtime.join("video-metadata")
}
fn fallback_file(runtime: &Path, key: &str) -> PathBuf {
    fallback_dir(runtime).join(format!("{key}.json"))
}

fn read_fallback(path: &Path) -> Option<Fallback> {
    let bytes = read_limited(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}

pub(crate) fn mounted_fallbacks(runtime: &Path) -> Vec<(PathBuf, VideoMetadata)> {
    let Ok(entries) = fs::read_dir(fallback_dir(runtime)) else {
        return Vec::new();
    };
    entries
        .filter_map(|entry| {
            let file = entry.ok()?.path();
            if file.extension().and_then(|e| e.to_str()) != Some("json") {
                return None;
            }
            let saved = read_fallback(&file)?;
            Some((saved.path?, saved.marks))
        })
        .collect()
}

fn read_limited(path: &Path) -> io::Result<Vec<u8>> {
    let info = fs::symlink_metadata(path)?;
    if !info.file_type().is_file() || info.len() > MAX_PACKET {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "unsupported sidecar",
        ));
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = options.open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "unsupported sidecar",
        ));
    }
    let mut bytes = Vec::new();
    file.take(MAX_PACKET + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_PACKET {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "large sidecar"));
    }
    Ok(bytes)
}

fn sidecar(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(".xmp");
    PathBuf::from(name)
}

struct Current {
    marks: VideoMetadata,
    path: Option<PathBuf>,
    packet: Option<Option<Vec<u8>>>,
    mounted: Option<(PathBuf, Fallback)>,
    immich: Option<(PathBuf, Fallback)>,
}

impl Current {
    fn load(runtime: &Path, target: &Target) -> Self {
        let path = target
            .path
            .as_deref()
            .filter(|path| {
                crate::typed_library::video_candidate(path) && crate::volumes::answering(path)
            })
            .map(sidecar);
        let mut marks = target.base.clone();
        let packet = path.as_ref().and_then(|path| match read_limited(path) {
            Ok(bytes) => match scan(&bytes, None) {
                Ok((parsed, _)) => {
                    parsed.apply_to(&mut marks);
                    Some(Some(bytes))
                }
                Err(_) => None,
            },
            Err(err) if err.kind() == io::ErrorKind::NotFound => Some(None),
            Err(_) => None,
        });
        let load_fallback = |key: &str| {
            let file = fallback_file(runtime, key);
            read_fallback(&file).map(|record| (file, record))
        };
        let mounted = target.mounted_key().as_deref().and_then(load_fallback);
        let immich = target.immich.as_deref().and_then(load_fallback);
        for (_, fallback) in mounted.iter().chain(immich.iter()) {
            fallback.changes.apply(&mut marks);
        }
        Self {
            marks,
            path,
            packet,
            mounted,
            immich,
        }
    }
}

pub(crate) fn read(runtime: &Path, target: &Target) -> VideoMetadata {
    Current::load(runtime, target).marks
}

type Publish = Box<dyn FnOnce(&Path, &VideoMetadata) + Send>;

struct Update {
    runtime: PathBuf,
    target: Target,
    update: VideoMetadataPatch,
    reply: tokio::sync::oneshot::Sender<Result<VideoMetadata, String>>,
    publish: Publish,
}

// Mounted paths can alias one sidecar across case, symlinks, or mount points.
// An Immich result can also gain or lose a mounted path. A single writer
// orders saves and their publication across those identities. The caller
// gets its result before search refresh. No mutex is held during I/O.
static WRITER: LazyLock<mpsc::SyncSender<Update>> = LazyLock::new(|| {
    let (send, requests) = mpsc::sync_channel::<Update>(32);
    std::thread::spawn(move || {
        for task in requests {
            let result = write_now(&task.runtime, &task.target, &task.update);
            let publish = result.as_ref().ok().cloned();
            let _ = task.reply.send(result);
            if let (Some(path), Some(marks)) = (task.target.path.as_deref(), publish.as_ref()) {
                (task.publish)(path, marks);
            }
        }
    });
    send
});

pub(crate) async fn write(
    runtime: PathBuf,
    target: Target,
    update: VideoMetadataPatch,
    publish: impl FnOnce(&Path, &VideoMetadata) + Send + 'static,
) -> Result<VideoMetadata, String> {
    let (reply, response) = tokio::sync::oneshot::channel();
    WRITER
        .try_send(Update {
            runtime,
            target,
            update,
            reply,
            publish: Box::new(publish),
        })
        .map_err(|_| "Video metadata is busy")?;
    response
        .await
        .map_err(|_| "Video metadata worker stopped")?
}

fn write_now(
    runtime: &Path,
    target: &Target,
    update: &VideoMetadataPatch,
) -> Result<VideoMetadata, String> {
    for _ in 0..3 {
        if let Some(marks) = write_attempt(runtime, target, update)? {
            return Ok(marks);
        }
    }
    Err("Video sidecar kept changing during save".into())
}

fn write_attempt(
    runtime: &Path,
    target: &Target,
    update: &VideoMetadataPatch,
) -> Result<Option<VideoMetadata>, String> {
    let Current {
        mut marks,
        path,
        packet,
        mounted,
        immich,
    } = Current::load(runtime, target);
    update.apply(&mut marks);
    if !update.rating_changed() && update.labels.is_none() && !update.keywords_changed() {
        return Ok(Some(marks));
    }
    if let (Some(path), Some(before)) = (path, packet) {
        let can_write = target.path.as_deref().is_some_and(|original| {
            fs::symlink_metadata(original).is_ok_and(|info| info.file_type().is_file())
        });
        let mut changed = VideoMetadataPatch::default();
        for (_, overlay) in mounted.iter().chain(immich.iter()) {
            changed.combine(&overlay.changes, &marks);
        }
        changed.combine(update, &marks);
        let bytes = before.as_deref().unwrap_or(EMPTY_PACKET);
        if let Ok((_, Some(next))) = scan(bytes, Some((&changed, &marks))) {
            if can_write {
                match atomic_sidecar(&path, before.as_deref(), &next) {
                    Ok(()) => {
                        for (fallback, _) in mounted.iter().chain(immich.iter()) {
                            fs::remove_file(fallback).map_err(|e| e.to_string())?;
                        }
                        return Ok(Some(marks));
                    }
                    Err(err) if err.kind() == io::ErrorKind::WouldBlock => return Ok(None),
                    Err(_) => {}
                }
            }
        }
    }

    let prior = if target.immich.is_some() {
        immich
    } else {
        mounted
    };
    let mut changes = prior.map(|(_, prior)| prior.changes).unwrap_or_default();
    changes.combine(update, &marks);
    let record = Fallback {
        path: if target.immich.is_none() {
            target.path.clone()
        } else {
            None
        },
        changes,
        marks: marks.clone(),
    };
    let key = target.key().ok_or("Unknown video")?;
    let dir = fallback_dir(runtime);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let file = fallback_file(runtime, &key);
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    serde_json::to_writer(&mut temp, &record).map_err(|e| e.to_string())?;
    temp.as_file().sync_all().map_err(|e| e.to_string())?;
    persist(temp, &file, true).map_err(|e| e.to_string())?;
    Ok(Some(marks))
}

fn persist(temp: tempfile::NamedTempFile, path: &Path, replace: bool) -> io::Result<()> {
    if replace {
        temp.persist(path).map_err(|e| e.error)?;
    } else {
        temp.persist_noclobber(path).map_err(|e| e.error)?;
    }
    #[cfg(unix)]
    File::open(path.parent().unwrap_or(Path::new(".")))
        .and_then(|dir| dir.sync_all())
        .ok();
    Ok(())
}

fn atomic_sidecar(path: &Path, before: Option<&[u8]>, bytes: &[u8]) -> io::Result<()> {
    let dir = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let mut temp = tempfile::NamedTempFile::new_in(dir)?;
    temp.write_all(bytes)?;
    let conflict = || io::Error::new(io::ErrorKind::WouldBlock, "sidecar changed during save");
    let changed = |error: io::Error| {
        if matches!(
            error.kind(),
            io::ErrorKind::NotFound | io::ErrorKind::InvalidData
        ) {
            conflict()
        } else {
            error
        }
    };
    if let Some(before) = before {
        let perms = fs::symlink_metadata(path).map_err(changed)?.permissions();
        if perms.readonly() {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        temp.as_file().set_permissions(perms)?;
        temp.as_file().sync_all()?;
        if read_limited(path).map_err(changed)?.as_slice() != before {
            return Err(conflict());
        }
        persist(temp, path, true)
    } else {
        temp.as_file().sync_all()?;
        persist(temp, path, false).map_err(|error| {
            if error.kind() == io::ErrorKind::AlreadyExists {
                conflict()
            } else {
                error
            }
        })
    }
}

const EMPTY_PACKET: &[u8] = br#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"></rdf:RDF></x:xmpmeta>"#;

#[derive(Clone, Copy)]
enum Property {
    Rating,
    Label,
    Colors,
    Keywords,
    Hierarchical,
}

fn property(ns: Option<&str>, name: &str) -> Option<Property> {
    match (ns?, name) {
        (XMP, "Rating") => Some(Property::Rating),
        (XMP, "Label") => Some(Property::Label),
        (DT, "colorlabels") => Some(Property::Colors),
        (DC, "subject") => Some(Property::Keywords),
        (LR, "hierarchicalSubject") => Some(Property::Hierarchical),
        _ => None,
    }
}

fn namespace(name: ResolveResult<'_>) -> Option<&str> {
    if let ResolveResult::Bound(Namespace(uri)) = name {
        Some(uri)
    } else {
        None
    }
}

#[derive(Default)]
struct Parsed {
    rating: Option<i8>,
    label: Option<u32>,
    colorlabels: Option<u32>,
    keywords: Option<Vec<String>>,
    hierarchical: Option<Vec<String>>,
}

impl Parsed {
    fn mark(&mut self, field: Property) {
        match field {
            Property::Colors => {
                self.colorlabels.get_or_insert(0);
            }
            Property::Keywords => {
                self.keywords.get_or_insert_with(Vec::new);
            }
            Property::Hierarchical => {
                self.hierarchical.get_or_insert_with(Vec::new);
            }
            _ => (),
        }
    }

    fn add(&mut self, field: Property, text: &str) {
        match field {
            Property::Rating => {
                self.rating = text.trim().parse().ok().filter(|n| (-1..=5).contains(n))
            }
            Property::Label => {
                self.label = ["Red", "Yellow", "Green", "Blue", "Purple"]
                    .iter()
                    .position(|label| *label == text.trim())
                    .map(|i| 1 << i)
            }
            Property::Colors => {
                let labels = self.colorlabels.get_or_insert(0);
                for n in text
                    .split_whitespace()
                    .filter_map(|s| s.parse::<u32>().ok())
                {
                    if n < 5 {
                        *labels |= 1 << n;
                    }
                }
            }
            Property::Keywords | Property::Hierarchical if !text.trim().is_empty() => {
                let tags = if matches!(field, Property::Keywords) {
                    &mut self.keywords
                } else {
                    &mut self.hierarchical
                };
                tags.get_or_insert_with(Vec::new).push(text.to_owned());
            }
            _ => (),
        }
    }

    fn apply_to(self, marks: &mut VideoMetadata) {
        if let Some(rating) = self.rating {
            marks.rating = rating.max(0) as u8;
            marks.rejected = rating == -1;
        }
        if let Some(labels) = self.label.or(self.colorlabels) {
            marks.labels = labels;
        }
        if self.keywords.is_some() || self.hierarchical.is_some() {
            let mut tags = self.hierarchical.unwrap_or_default();
            let flat = self
                .keywords
                .unwrap_or_default()
                .into_iter()
                .filter(|word| {
                    !tags
                        .iter()
                        .any(|tag| tag.rsplit('|').next() == Some(word.as_str()))
                })
                .collect::<Vec<_>>();
            tags.extend(flat);
            tags.sort();
            tags.dedup();
            marks.keywords = tags;
        }
    }
}

fn scan(
    bytes: &[u8],
    rewrite: Option<(&VideoMetadataPatch, &VideoMetadata)>,
) -> Result<(Parsed, Option<Vec<u8>>), String> {
    let packet = std::str::from_utf8(bytes).map_err(|e| e.to_string())?;
    let mut reader = NsReader::from_str(packet.strip_prefix('\u{feff}').unwrap_or(packet));
    let mut writer = rewrite.map(|_| Writer::new(Vec::with_capacity(bytes.len())));
    let mut depth = 0usize;
    let mut rdf = None;
    let mut found = false;
    let mut description = None;
    let mut field = None;
    let mut item = None;
    let mut text = String::new();
    let mut parsed = Parsed::default();
    loop {
        let event = reader.read_event().map_err(|e| e.to_string())?;
        let empty = matches!(event, Event::Empty(_));
        let mut skip = false;
        let mut replacement = None;
        match &event {
            Event::Start(node) | Event::Empty(node) => {
                let (ns, local) = reader.resolver().resolve_element(node.name());
                let ns = namespace(ns);
                let name = local.as_ref();
                if !empty && rdf.is_none() && ns == Some(RDF) && name == "RDF" {
                    rdf = Some(depth);
                } else if rdf.is_some_and(|level| depth == level + 1)
                    && ns == Some(RDF)
                    && name == "Description"
                {
                    if !empty {
                        description = Some(depth);
                    }
                    let mut new = node.to_owned();
                    if rewrite.is_some() {
                        new.clear_attributes();
                    }
                    let mut removed = false;
                    for attr in node.attributes() {
                        let attr = attr.map_err(|e| e.to_string())?;
                        let (ns, local) = reader.resolver().resolve_attribute(attr.key);
                        let prop = property(namespace(ns), local.as_ref());
                        if let Some(prop) = prop {
                            let value = attr
                                .normalized_value(quick_xml::XmlVersion::Implicit1_0)
                                .map_err(|e| e.to_string())?;
                            parsed.add(prop, &value);
                        }
                        if rewrite.is_some_and(|(changes, _)| {
                            prop.is_some_and(|prop| changes.manages(prop))
                        }) {
                            removed = true;
                        } else if rewrite.is_some() {
                            new.push_attribute(attr);
                        }
                    }
                    if removed {
                        replacement = Some(if empty {
                            Event::Empty(new)
                        } else {
                            Event::Start(new)
                        });
                    }
                } else if description.is_some_and(|level| depth == level + 1) {
                    if let Some(prop) = property(ns, name) {
                        parsed.mark(prop);
                        skip = rewrite.is_some_and(|(changes, _)| changes.manages(prop));
                        if !empty {
                            field = Some((depth, prop, skip));
                            text.clear();
                        }
                    }
                } else if let Some((level, _, remove)) = field {
                    skip = remove;
                    if depth == level + 2 && ns == Some(RDF) && name == "li" && !empty {
                        item = Some(depth);
                        text.clear();
                    }
                }
                if !empty {
                    depth += 1;
                }
            }
            Event::End(_) => {
                depth = depth.checked_sub(1).ok_or("unbalanced XMP")?;
                if let Some((level, prop, remove)) = field {
                    skip = remove;
                    if item == Some(depth) {
                        parsed.add(prop, &text);
                        item = None;
                        text.clear();
                    }
                    if level == depth {
                        if matches!(prop, Property::Rating | Property::Label)
                            || !text.trim().is_empty()
                        {
                            parsed.add(prop, &text);
                        }
                        field = None;
                    }
                }
                if description == Some(depth) {
                    description = None;
                }
                if rdf == Some(depth) {
                    if let (Some((change, marks)), Some(output)) = (rewrite, &mut writer) {
                        output
                            .get_mut()
                            .extend_from_slice(properties(change, marks).as_bytes());
                    }
                    found = true;
                    rdf = None;
                }
            }
            Event::Text(value) => {
                if let Some((kind, _, remove)) = field {
                    skip = remove;
                    if depth == kind + 1 || item.is_some_and(|i| depth == i + 1) {
                        text.push_str(&value.xml10_content());
                    }
                }
            }
            Event::CData(value) => {
                if let Some((kind, _, remove)) = field {
                    skip = remove;
                    if depth == kind + 1 || item.is_some_and(|i| depth == i + 1) {
                        text.push_str(&value.xml10_content());
                    }
                }
            }
            Event::GeneralRef(reference) => {
                if let Some((kind, _, remove)) = field {
                    skip = remove;
                    if depth == kind + 1 || item.is_some_and(|i| depth == i + 1) {
                        if let Some(ch) = reference.resolve_char_ref().map_err(|e| e.to_string())? {
                            if !valid_xml(ch) {
                                return Err("invalid XMP character reference".into());
                            }
                            text.push(ch);
                        } else {
                            let name = reference.xml10_content();
                            let value = quick_xml::escape::resolve_predefined_entity(&name)
                                .ok_or("unknown XMP entity")?;
                            text.push_str(value);
                        }
                    }
                }
            }
            Event::Eof if found && depth == 0 => break,
            Event::Eof | Event::DocType(_) => return Err("unsupported XMP packet".into()),
            _ => skip = field.is_some_and(|(_, _, remove)| remove),
        }
        if !skip {
            if let Some(output) = &mut writer {
                output
                    .write_event(replacement.unwrap_or(event))
                    .map_err(|e| e.to_string())?;
            }
        }
    }
    Ok((parsed, writer.map(Writer::into_inner)))
}

fn properties(change: &VideoMetadataPatch, marks: &VideoMetadata) -> String {
    use std::fmt::Write;
    let mut xml = String::from(
        r#"<rdf:Description rdf:about="" xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:darktable="http://darktable.sf.net/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:lr="http://ns.adobe.com/lightroom/1.0/">"#,
    );
    if change.rating_changed() {
        let value = if marks.rejected {
            -1
        } else {
            i16::from(marks.rating)
        };
        let _ = write!(xml, "<xmp:Rating>{value}</xmp:Rating>");
    }
    if change.labels.is_some() {
        xml.push_str("<darktable:colorlabels><rdf:Seq>");
        for i in 0..5 {
            if marks.labels & (1 << i) != 0 {
                let _ = write!(xml, "<rdf:li>{i}</rdf:li>");
            }
        }
        xml.push_str("</rdf:Seq></darktable:colorlabels>");
    }
    if change.keywords_changed() {
        let flat = marks
            .keywords
            .iter()
            .filter_map(|tag| tag.rsplit('|').next())
            .collect::<std::collections::BTreeSet<_>>();
        for (name, terms) in [
            ("dc:subject", flat.into_iter().collect::<Vec<_>>()),
            (
                "lr:hierarchicalSubject",
                marks.keywords.iter().map(String::as_str).collect(),
            ),
        ] {
            let _ = write!(xml, "<{name}><rdf:Bag>");
            for term in terms {
                let _ = write!(xml, "<rdf:li>{}</rdf:li>", quick_xml::escape::escape(term));
            }
            let _ = write!(xml, "</rdf:Bag></{name}>");
        }
    }
    xml.push_str("</rdf:Description>");
    xml
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mounted_video_marks_round_trip_and_preserve_other_xmp() {
        let dir = tempfile::tempdir().unwrap();
        let clip = dir.path().join("scene.MOV");
        fs::write(&clip, b"original clip").unwrap();
        let xmp = sidecar(&clip);
        fs::write(&xmp, br#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Rating="2" xmp:CreatorTool="Camera"/></rdf:RDF></x:xmpmeta>"#).unwrap();
        let target = Target::mounted(clip.clone(), VideoMetadata::default());
        assert_eq!(read(dir.path(), &target).rating, 2);
        let patch = VideoMetadataPatch {
            rating: Some(4),
            labels: Some(17),
            add_keywords: Some(vec!["Pick".into(), "Places|Mountains".into()]),
            ..Default::default()
        };
        let marks = write_now(dir.path(), &target, &patch).unwrap();
        assert_eq!(marks.rating, 4);
        assert_eq!(marks.labels, 17);
        assert_eq!(marks.keywords, ["Pick", "Places|Mountains"]);
        assert_eq!(read(dir.path(), &target), marks);
        assert!(fs::read_to_string(xmp).unwrap().contains("Camera"));
        assert_eq!(fs::read(&clip).unwrap(), b"original clip");
    }

    #[test]
    fn fallback_is_preserved_and_merges_on_the_next_writable_update() {
        let dir = tempfile::tempdir().unwrap();
        let clip = dir.path().join("scene.mp4");
        fs::write(&clip, b"original clip").unwrap();
        let xmp = sidecar(&clip);
        fs::write(&xmp, b"incomplete sidecar").unwrap();
        let target = Target::mounted(clip.clone(), VideoMetadata::default());
        let rating = VideoMetadataPatch {
            rating: Some(5),
            ..Default::default()
        };
        let first = write_now(dir.path(), &target, &rating).unwrap();
        assert_eq!(fs::read(&xmp).unwrap(), b"incomplete sidecar");
        assert_eq!(read(dir.path(), &target), first);
        assert_eq!(mounted_fallbacks(dir.path()), [(clip, first)]);

        fs::remove_file(&xmp).unwrap();
        let label = VideoMetadataPatch {
            labels: Some(2),
            ..Default::default()
        };
        let merged = write_now(dir.path(), &target, &label).unwrap();
        assert_eq!((merged.rating, merged.labels), (5, 2));
        assert_eq!(read(dir.path(), &target), merged);
        assert!(mounted_fallbacks(dir.path()).is_empty());
    }

    #[test]
    fn sidecar_conflicts_preserve_the_packet_written_by_another_application() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("clip.mp4.xmp");
        fs::write(&path, b"external update").unwrap();
        for before in [None, Some(b"our old snapshot".as_slice())] {
            let error = atomic_sidecar(&path, before, b"our edit").unwrap_err();
            assert_eq!(error.kind(), io::ErrorKind::WouldBlock);
            assert_eq!(fs::read(&path).unwrap(), b"external update");
        }
    }

    #[test]
    fn mounted_writes_publish_before_the_next_save() {
        let dir = tempfile::tempdir().unwrap();
        let clip = dir.path().join("scene.mp4");
        fs::write(&clip, b"original clip").unwrap();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        let target = Target::mounted(clip, VideoMetadata::default());
        let (published, received) = mpsc::channel();
        let first = published.clone();
        runtime.block_on(async {
            write(
                dir.path().into(),
                target.clone(),
                VideoMetadataPatch {
                    rating: Some(1),
                    ..Default::default()
                },
                move |_, marks| first.send(marks.rating).unwrap(),
            )
            .await
            .unwrap();
            write(
                dir.path().into(),
                target,
                VideoMetadataPatch {
                    rating: Some(4),
                    ..Default::default()
                },
                move |_, marks| published.send(marks.rating).unwrap(),
            )
            .await
            .unwrap();
        });
        assert_eq!(
            received
                .recv_timeout(std::time::Duration::from_secs(2))
                .unwrap(),
            1
        );
        assert_eq!(
            received
                .recv_timeout(std::time::Duration::from_secs(2))
                .unwrap(),
            4
        );
    }

    #[test]
    fn immich_fallback_is_scoped_to_its_server_and_asset() {
        let dir = tempfile::tempdir().unwrap();
        let first = Target::immich("https://one.test", "abc", None, VideoMetadata::default());
        let other = Target::immich("https://two.test", "abc", None, VideoMetadata::default());
        let flag = VideoMetadataPatch {
            rejected: Some(true),
            ..Default::default()
        };
        write_now(dir.path(), &first, &flag).unwrap();
        assert!(read(dir.path(), &first).rejected);
        assert!(!read(dir.path(), &other).rejected);
    }
}
