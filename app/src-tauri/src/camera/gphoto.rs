// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Access to the packaged libgphoto2 runtime. Camera handles belong to the
//! thread on which they are opened.

use super::{
    gphoto_settings::{map_settings, Widget},
    types::{CameraControl, CameraSettings, Capabilities, GphotoDevice, SettingChange},
    GPHOTO_CAPABILITIES,
};
use crate::om_capture::{CaptureNaming, CaptureProgress, SavedCapture};
use libloading::Library;
use std::{
    ffi::{c_char, c_int, c_void, CStr, CString},
    path::{Path, PathBuf},
    ptr,
    time::{Duration, Instant},
};

pub(super) mod preview;

type Handle = *mut c_void;
type New = unsafe extern "C" fn(*mut Handle) -> c_int;
type Free = unsafe extern "C" fn(Handle) -> c_int;
type ListString = unsafe extern "C" fn(Handle, c_int, *mut *const c_char) -> c_int;

// Values from libgphoto2's CameraWidgetType.
const WIDGET_TOGGLE: c_int = 4;
const WIDGET_RADIO: c_int = 5;
const WIDGET_MENU: c_int = 6;

fn focus_choice(choices: &[String], far: bool, step: u8) -> Option<&str> {
    let direction = if far { "Far" } else { "Near" };
    let name = format!("{direction} {step}");
    choices
        .iter()
        .find(|choice| choice.eq_ignore_ascii_case(&name))
        .map(String::as_str)
}

struct Api {
    // libgphoto2 also loads its camera and port modules relative to its
    // installation prefix. Keep the library loaded while its handles exist.
    library: Library,
}

impl Api {
    fn load(directory: &Path) -> Result<Self, String> {
        #[cfg(target_os = "linux")]
        let name = "libgphoto2.so.6";
        #[cfg(target_os = "macos")]
        let name = "libgphoto2.6.dylib";
        let library = unsafe { Library::new(directory.join(name)) }
            .map_err(|error| format!("libgphoto2: {error}"))?;
        Ok(Self { library })
    }

    fn function<T: Copy>(&self, name: &[u8]) -> Result<T, String> {
        unsafe { self.library.get::<T>(name) }
            .map(|symbol| *symbol)
            .map_err(|error| format!("libgphoto2: {error}"))
    }

    fn list(&self) -> Result<List, String> {
        let new: New = self.function(b"gp_list_new\0")?;
        let free: Free = self.function(b"gp_list_free\0")?;
        let mut handle = ptr::null_mut();
        check(unsafe { new(&mut handle) })?;
        Ok(List { handle, free })
    }

    fn autodetect(&self, context: Handle) -> Result<Vec<GphotoDevice>, String> {
        let list = self.list()?;
        let detect: unsafe extern "C" fn(Handle, Handle) -> c_int =
            self.function(b"gp_camera_autodetect\0")?;
        let name: ListString = self.function(b"gp_list_get_name\0")?;
        let value: ListString = self.function(b"gp_list_get_value\0")?;
        let count = unsafe { detect(list.handle, context) };
        if count < 0 {
            crate::om_capture::trace::note_later(format!(
                "[gphoto usb] gp_camera_autodetect returned {count}"
            ));
        }
        check(count)?;
        let mut devices = Vec::new();
        for index in 0..count {
            let model = list.get(name, index)?;
            let port = list.get(value, index)?;
            if port.starts_with("usb:") && !is_om(&model) {
                devices.push(GphotoDevice { model, port });
            }
        }
        Ok(devices)
    }
}

struct List {
    handle: Handle,
    free: Free,
}

impl List {
    fn get(&self, function: ListString, index: c_int) -> Result<String, String> {
        let mut value = ptr::null();
        check(unsafe { function(self.handle, index, &mut value) })?;
        if value.is_null() {
            return Err("libgphoto2 returned an empty list entry".into());
        }
        Ok(unsafe { CStr::from_ptr(value) }
            .to_string_lossy()
            .into_owned())
    }
}

impl Drop for List {
    fn drop(&mut self) {
        unsafe { (self.free)(self.handle) };
    }
}

fn check(result: c_int) -> Result<(), String> {
    match result {
        0.. => Ok(()),
        -6 => Err("unsupported".into()),
        -53 => Err("usbHeld".into()),
        -105 => Err("disconnected".into()),
        -110 => Err("busy".into()),
        -112 => Err("stopped".into()),
        _ => Err(format!("libgphoto2 error {result}")),
    }
}

fn is_om(model: &str) -> bool {
    let model = model.to_ascii_lowercase();
    model.contains("olympus") || model.contains("om system") || model.contains("om digital")
}

/// Detection reads USB descriptors on the blocking pool. No device is opened
/// for capture here.
pub(super) async fn discover(directory: PathBuf) -> Result<Vec<GphotoDevice>, String> {
    let result = tauri::async_runtime::spawn_blocking(move || {
        let api = Api::load(&directory).map_err(|error| format!("loading runtime: {error}"))?;
        api.autodetect(ptr::null_mut())
            .map_err(|error| format!("detecting cameras: {error}"))
    })
    .await
    .unwrap_or_else(|error| Err(format!("running scan worker: {error}")));
    let message = match &result {
        Ok(devices) => format!("[gphoto usb] scan found {} eligible camera(s)", devices.len()),
        Err(error) => format!("[gphoto usb] scan failed while {error}"),
    };
    crate::om_capture::trace::note_later(message);
    result
}

struct Object<'a> {
    api: &'a Api,
    handle: Handle,
    free: Free,
}

impl Drop for Object<'_> {
    fn drop(&mut self) {
        unsafe { (self.free)(self.handle) };
    }
}

impl Api {
    fn object(&self, new: &[u8], free: &[u8]) -> Result<Object<'_>, String> {
        let new: New = self.function(new)?;
        let free: Free = self.function(free)?;
        let mut handle = ptr::null_mut();
        check(unsafe { new(&mut handle) })?;
        Ok(Object {
            api: self,
            handle,
            free,
        })
    }

    fn open(&self, model: &str, port: &str, context: Handle) -> Result<Object<'_>, String> {
        if !self
            .autodetect(context)?
            .iter()
            .any(|device| device.port == port && device.model == model)
        {
            return Err("disconnected".into());
        }
        let port = CString::new(port).map_err(|_| "disconnected")?;
        let camera = self.object(b"gp_camera_new\0", b"gp_camera_free\0")?;
        let ports = self.object(b"gp_port_info_list_new\0", b"gp_port_info_list_free\0")?;
        let load: Free = self.function(b"gp_port_info_list_load\0")?;
        let lookup: unsafe extern "C" fn(Handle, *const c_char) -> c_int =
            self.function(b"gp_port_info_list_lookup_path\0")?;
        let get: unsafe extern "C" fn(Handle, c_int, *mut Handle) -> c_int =
            self.function(b"gp_port_info_list_get_info\0")?;
        let set: unsafe extern "C" fn(Handle, Handle) -> c_int =
            self.function(b"gp_camera_set_port_info\0")?;
        let init: unsafe extern "C" fn(Handle, Handle) -> c_int =
            self.function(b"gp_camera_init\0")?;
        check(unsafe { load(ports.handle) })?;
        let index = unsafe { lookup(ports.handle, port.as_ptr()) };
        check(index)?;
        let mut port_info = ptr::null_mut();
        check(unsafe { get(ports.handle, index, &mut port_info) })?;
        check(unsafe { set(camera.handle, port_info) })?;
        check(unsafe { init(camera.handle, context) })?;
        Ok(camera)
    }
}

impl<'a> Object<'a> {
    /// Capture one preview frame. The returned bytes are copied while the
    /// CameraFile is alive and accepted only when they form a complete JPEG.
    fn preview_frame(&self, context: Handle) -> Result<Vec<u8>, String> {
        let capture: unsafe extern "C" fn(Handle, Handle, Handle) -> c_int =
            self.api.function(b"gp_camera_capture_preview\0")?;
        let get_data: unsafe extern "C" fn(
            Handle,
            *mut *const c_char,
            *mut std::ffi::c_ulong,
        ) -> c_int = self.api.function(b"gp_file_get_data_and_size\0")?;
        if self.operations()? & (1 << 3) == 0 {
            return Err("unsupported".into());
        }
        let file = self.api.object(b"gp_file_new\0", b"gp_file_free\0")?;
        check(unsafe { capture(self.handle, file.handle, context) })?;
        let mut bytes = ptr::null();
        let mut size = 0;
        check(unsafe { get_data(file.handle, &mut bytes, &mut size) })?;
        let size = usize::try_from(size).map_err(|_| "preview")?;
        if bytes.is_null() || size < 4 || size > isize::MAX as usize {
            return Err("preview".into());
        }
        let data = unsafe { std::slice::from_raw_parts(bytes.cast::<u8>(), size) };
        if !data.starts_with(b"\xff\xd8\xff") || !data.ends_with(b"\xff\xd9") {
            return Err("preview".into());
        }
        Ok(data.to_vec())
    }

    fn writable_widget(
        &self,
        config: &Object<'_>,
        name: &CStr,
    ) -> Result<Option<(Handle, c_int)>, String> {
        let get: unsafe extern "C" fn(Handle, *const c_char, *mut Handle) -> c_int =
            self.api.function(b"gp_widget_get_child_by_name\0")?;
        let readonly: unsafe extern "C" fn(Handle, *mut c_int) -> c_int =
            self.api.function(b"gp_widget_get_readonly\0")?;
        let widget_type: unsafe extern "C" fn(Handle, *mut c_int) -> c_int =
            self.api.function(b"gp_widget_get_type\0")?;
        let mut widget = ptr::null_mut();
        if unsafe { get(config.handle, name.as_ptr(), &mut widget) } < 0 || widget.is_null() {
            return Ok(None);
        }
        let mut read_only = 1;
        check(unsafe { readonly(widget, &mut read_only) })?;
        let mut kind = -1;
        check(unsafe { widget_type(widget, &mut kind) })?;
        Ok((read_only == 0).then_some((widget, kind)))
    }

    fn set_widget(
        &self,
        config: &Object<'_>,
        widget: Handle,
        value: *const c_void,
        context: Handle,
    ) -> Result<(), String> {
        let set: unsafe extern "C" fn(Handle, *const c_void) -> c_int =
            self.api.function(b"gp_widget_set_value\0")?;
        let apply: unsafe extern "C" fn(Handle, Handle, Handle) -> c_int =
            self.api.function(b"gp_camera_set_config\0")?;
        check(unsafe { set(widget, value) })?;
        check(unsafe { apply(self.handle, config.handle, context) })
    }

    fn stop_viewfinder(&self) {
        let Ok(config) = self.config(ptr::null_mut()) else {
            return;
        };
        if let Ok(Some((widget, WIDGET_TOGGLE))) = self.writable_widget(&config, c"viewfinder") {
            let off: c_int = 0;
            let _ = self.set_widget(
                &config,
                widget,
                (&off as *const c_int).cast(),
                ptr::null_mut(),
            );
        }
    }

    fn manual_focus_choices(&self, widget: Handle) -> Result<Vec<String>, String> {
        let count: Free = self.api.function(b"gp_widget_count_choices\0")?;
        let get: ListString = self.api.function(b"gp_widget_get_choice\0")?;
        let mut choices = Vec::new();
        for index in 0..unsafe { count(widget) }.max(0) {
            let mut value = ptr::null();
            check(unsafe { get(widget, index, &mut value) })?;
            choices.extend(text(value));
        }
        Ok(choices)
    }

    fn focus_capabilities(&self, context: Handle) -> Result<(bool, u8), String> {
        let config = self.config(context)?;
        let af = matches!(
            self.writable_widget(&config, c"autofocusdrive")?,
            Some((_, WIDGET_TOGGLE))
        );
        let mut steps = 0;
        if let Some((widget, WIDGET_RADIO | WIDGET_MENU)) =
            self.writable_widget(&config, c"manualfocusdrive")?
        {
            let choices = self.manual_focus_choices(widget)?;
            steps = (1..=3)
                .take_while(|&step| {
                    focus_choice(&choices, false, step).is_some()
                        && focus_choice(&choices, true, step).is_some()
                })
                .count() as u8;
        }
        Ok((af, steps))
    }

    fn focus(&self, control: CameraControl, context: Handle) -> Result<(), String> {
        let config = self.config(context)?;
        match control {
            CameraControl::AfOn => {
                let Some((widget, WIDGET_TOGGLE)) =
                    self.writable_widget(&config, c"autofocusdrive")?
                else {
                    return Err("unsupported".into());
                };
                let on: c_int = 1;
                self.set_widget(&config, widget, (&on as *const c_int).cast(), context)
            }
            CameraControl::MfDrive { far, step } => {
                let Some((widget, WIDGET_RADIO | WIDGET_MENU)) =
                    self.writable_widget(&config, c"manualfocusdrive")?
                else {
                    return Err("unsupported".into());
                };
                let choices = self.manual_focus_choices(widget)?;
                let value = focus_choice(&choices, far, step).ok_or("unsupported")?;
                let value = CString::new(value).map_err(|_| "unsupported")?;
                self.set_widget(&config, widget, value.as_ptr().cast(), context)
            }
            _ => Err("unsupported".into()),
        }
    }

    fn config(&self, context: Handle) -> Result<Object<'a>, String> {
        let get: unsafe extern "C" fn(Handle, *mut Handle, Handle) -> c_int =
            self.api.function(b"gp_camera_get_config\0")?;
        let free: Free = self.api.function(b"gp_widget_free\0")?;
        let mut handle = ptr::null_mut();
        check(unsafe { get(self.handle, &mut handle, context) })?;
        Ok(Object {
            api: self.api,
            handle,
            free,
        })
    }

    fn settings(
        &self,
        change: Option<SettingChange>,
        context: Handle,
    ) -> Result<CameraSettings, String> {
        let operations = self.operations()?;
        let capabilities = self.capabilities(context)?;
        if operations & (1 << 4) == 0 {
            if change.is_some() {
                return Err("unsupported".into());
            }
            return Ok(CameraSettings {
                settings: Vec::new(),
                capabilities,
                confirmed: true,
            });
        }
        let config = match self.config(context) {
            Err(error) if error == "unsupported" && change.is_none() => {
                return Ok(CameraSettings {
                    settings: Vec::new(),
                    capabilities,
                    confirmed: true,
                });
            }
            result => result?,
        };
        let mut widgets = Vec::new();
        config.collect_widgets(config.handle, &mut widgets)?;
        let mapped = map_settings(&widgets);
        if let Some(change) = change {
            let (name, setting) = mapped
                .iter()
                .find(|(_, setting)| setting.key == change.key)
                .ok_or("unsupported")?;
            if !setting.writable
                || !setting
                    .choices
                    .iter()
                    .any(|value| value.code == change.code)
            {
                return Err("unsupported".into());
            }
            let name = CString::new(*name).map_err(|_| "unsupported")?;
            let value = CString::new(change.code.as_str()).map_err(|_| "unsupported")?;
            let get: unsafe extern "C" fn(Handle, *const c_char, *mut Handle) -> c_int =
                self.api.function(b"gp_widget_get_child_by_name\0")?;
            let set_value: unsafe extern "C" fn(Handle, *const c_void) -> c_int =
                self.api.function(b"gp_widget_set_value\0")?;
            let set_config: unsafe extern "C" fn(Handle, Handle, Handle) -> c_int =
                self.api.function(b"gp_camera_set_config\0")?;
            let mut widget = ptr::null_mut();
            check(unsafe { get(config.handle, name.as_ptr(), &mut widget) })?;
            check(unsafe { set_value(widget, value.as_ptr().cast()) })?;
            check(unsafe { set_config(self.handle, config.handle, context) })?;
            let mut updated = self.settings(None, context)?;
            updated.confirmed = updated
                .settings
                .iter()
                .any(|setting| setting.key == change.key && setting.current.code == change.code);
            return Ok(updated);
        }
        Ok(CameraSettings {
            settings: mapped.into_iter().map(|(_, setting)| setting).collect(),
            capabilities,
            confirmed: true,
        })
    }

    fn collect_widgets(&self, widget: Handle, widgets: &mut Vec<Widget>) -> Result<(), String> {
        let get_type: unsafe extern "C" fn(Handle, *mut c_int) -> c_int =
            self.api.function(b"gp_widget_get_type\0")?;
        let mut kind = 0;
        check(unsafe { get_type(widget, &mut kind) })?;
        if matches!(kind, 0 | 1) {
            let count: Free = self.api.function(b"gp_widget_count_children\0")?;
            let child: unsafe extern "C" fn(Handle, c_int, *mut Handle) -> c_int =
                self.api.function(b"gp_widget_get_child\0")?;
            let count = unsafe { count(widget) };
            check(count)?;
            for index in 0..count {
                let mut handle = ptr::null_mut();
                check(unsafe { child(widget, index, &mut handle) })?;
                self.collect_widgets(handle, widgets)?;
            }
        } else if matches!(kind, 2 | 5 | 6) {
            // The C API uses char pointers for Text, Radio and Menu only.
            let get_name: unsafe extern "C" fn(Handle, *mut *const c_char) -> c_int =
                self.api.function(b"gp_widget_get_name\0")?;
            let get_value: unsafe extern "C" fn(Handle, *mut c_void) -> c_int =
                self.api.function(b"gp_widget_get_value\0")?;
            let count: Free = self.api.function(b"gp_widget_count_choices\0")?;
            let get_choice: ListString = self.api.function(b"gp_widget_get_choice\0")?;
            let get_readonly: unsafe extern "C" fn(Handle, *mut c_int) -> c_int =
                self.api.function(b"gp_widget_get_readonly\0")?;
            let mut name = ptr::null();
            let mut current: *const c_char = ptr::null();
            let mut readonly = 1;
            check(unsafe { get_name(widget, &mut name) })?;
            check(unsafe { get_value(widget, (&mut current as *mut *const c_char).cast()) })?;
            check(unsafe { get_readonly(widget, &mut readonly) })?;
            let (Some(name), Some(current)) = (text(name), text(current)) else {
                return Ok(());
            };
            let mut choices = Vec::new();
            if matches!(kind, 5 | 6) {
                let count = unsafe { count(widget) };
                check(count)?;
                for index in 0..count {
                    let mut value = ptr::null();
                    check(unsafe { get_choice(widget, index, &mut value) })?;
                    choices.extend(text(value));
                }
            }
            widgets.push(Widget {
                name,
                current,
                choices,
                writable: readonly == 0,
            });
        }
        Ok(())
    }
}

/// Copy a string owned by a libgphoto2 object before that object is freed.
fn text(value: *const c_char) -> Option<String> {
    (!value.is_null()).then(|| {
        unsafe { CStr::from_ptr(value) }
            .to_string_lossy()
            .into_owned()
    })
}

pub(super) async fn settings(
    directory: PathBuf,
    model: String,
    port: String,
    change: Option<SettingChange>,
) -> Result<CameraSettings, String> {
    if let Some(result) = preview::try_settings(&model, &port, change.clone()).await {
        return result;
    }
    let reservation = preview::reserve()?;
    tauri::async_runtime::spawn_blocking(move || {
        let _reservation = reservation;
        Api::load(&directory)?
            .open(&model, &port, ptr::null_mut())?
            .settings(change, ptr::null_mut())
    })
    .await
    .map_err(|error| error.to_string())?
}

/// libgphoto2 2.5.34 CameraAbilities layout, including reserved ABI fields.
#[repr(C)]
struct CameraAbilities {
    model: [c_char; 128],
    status: c_int,
    port: c_int,
    speed: [c_int; 64],
    operations: c_int,
    file_operations: c_int,
    folder_operations: c_int,
    usb_vendor: c_int,
    usb_product: c_int,
    usb_class: c_int,
    usb_subclass: c_int,
    usb_protocol: c_int,
    library: [c_char; 1024],
    id: [c_char; 1024],
    device_type_and_reserved: [c_int; 8],
}

impl Object<'_> {
    fn operations(&self) -> Result<c_int, String> {
        let get: unsafe extern "C" fn(Handle, *mut CameraAbilities) -> c_int =
            self.api.function(b"gp_camera_get_abilities\0")?;
        let mut abilities = std::mem::MaybeUninit::uninit();
        check(unsafe { get(self.handle, abilities.as_mut_ptr()) })?;
        Ok(unsafe { abilities.assume_init() }.operations)
    }

    fn capabilities(&self, context: Handle) -> Result<Capabilities, String> {
        let operations = self.operations()?;
        let (af_on, mf_steps) = if operations & (1 << 4) != 0 {
            self.focus_capabilities(context).unwrap_or((false, 0))
        } else {
            (false, 0)
        };
        Ok(Capabilities {
            capture: operations & 1 != 0,
            live_view: operations & (1 << 3) != 0,
            af_on,
            mf_steps,
            ..GPHOTO_CAPABILITIES
        })
    }
}

pub(super) async fn capabilities(
    directory: PathBuf,
    model: String,
    port: String,
) -> Result<Capabilities, String> {
    if let Some(result) = preview::try_settings(&model, &port, None).await {
        return result.map(|settings| settings.capabilities);
    }
    let reservation = preview::reserve()?;
    tauri::async_runtime::spawn_blocking(move || {
        let _reservation = reservation;
        let api = Api::load(&directory)?;
        let camera = api.open(&model, &port, ptr::null_mut())?;
        camera.capabilities(ptr::null_mut())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[repr(C)]
struct CameraFilePath {
    name: [c_char; 128],
    folder: [c_char; 1024],
}

// Values from libgphoto2's CameraEventType. FILE_ADDED's data is a
// CameraFilePath; UNKNOWN's is a text.
const EVENT_TIMEOUT: c_int = 1;
const EVENT_FILE_ADDED: c_int = 2;
// A camera set to RAW+JPEG announces its second file after the capture call.
// Once it says nothing for QUIET_MS there is no more to come. One that never
// stops telling of other things is not listened to for longer than MORE_FILES.
const QUIET_MS: c_int = 500;
const MORE_FILES: Duration = Duration::from_secs(3);

// one file the camera made: its extension, and the bytes
type Fetched = (String, Vec<u8>);

impl Object<'_> {
    fn capture(
        &self,
        folder: &Path,
        naming: Option<&CaptureNaming>,
        progress: &tauri::ipc::Channel<CaptureProgress>,
    ) -> Result<SavedCapture, String> {
        let capture: unsafe extern "C" fn(Handle, c_int, *mut CameraFilePath, Handle) -> c_int =
            self.api.function(b"gp_camera_capture\0")?;
        if self.operations()? & 1 == 0 {
            return Err("unsupported".into());
        }

        let staged = crate::capture_file::staging(folder, ".part").map_err(|_| "destination")?;
        let mut path = CameraFilePath {
            name: [0; 128],
            folder: [0; 1024],
        };
        let _ = progress.send(CaptureProgress::WaitingForCamera);
        check(unsafe { capture(self.handle, 0, &mut path, ptr::null_mut()) })?;
        let (extension, data) = self.fetch(&path)?;
        let _ = progress.send(CaptureProgress::Saving);
        // the other file is fetched whatever became of this one: the camera
        // may hold it only in its memory
        let first = save_capture(staged, folder, &extension, &data, naming, None);
        drop(data);
        let mut until = Instant::now() + MORE_FILES;
        save_companions(first, folder, naming, || {
            let next = self.next_file(&path, until);
            until = Instant::now() + MORE_FILES;
            next
        })
    }

    fn fetch(&self, path: &CameraFilePath) -> Result<Fetched, String> {
        let fetch: unsafe extern "C" fn(
            Handle,
            *const c_char,
            *const c_char,
            c_int,
            Handle,
            Handle,
        ) -> c_int = self.api.function(b"gp_camera_file_get\0")?;
        let get_data: unsafe extern "C" fn(
            Handle,
            *mut *const c_char,
            *mut std::ffi::c_ulong,
        ) -> c_int = self.api.function(b"gp_file_get_data_and_size\0")?;
        let file = self.api.object(b"gp_file_new\0", b"gp_file_free\0")?;
        let name = bounded_cstr(&path.name).ok_or("noRaw")?;
        let camera_folder = bounded_cstr(&path.folder).ok_or("noRaw")?;
        check(unsafe {
            fetch(
                self.handle,
                camera_folder.as_ptr(),
                name.as_ptr(),
                1,
                file.handle,
                ptr::null_mut(),
            )
        })?;
        let mut bytes = ptr::null();
        let mut size = 0;
        check(unsafe { get_data(file.handle, &mut bytes, &mut size) })?;
        let size = usize::try_from(size).map_err(|_| "save")?;
        if bytes.is_null() || size == 0 || size > isize::MAX as usize {
            return Err("noRaw".into());
        }
        let data = unsafe { std::slice::from_raw_parts(bytes.cast::<u8>(), size) };
        Ok((camera_extension(&name.to_string_lossy()), data.to_vec()))
    }

    // The next file the camera tells of, other than `first`, or None once it is
    // quiet or `until` has passed.
    fn next_file(&self, first: &CameraFilePath, until: Instant) -> Result<Option<Fetched>, String> {
        let wait: unsafe extern "C" fn(Handle, c_int, *mut c_int, *mut *mut c_void, Handle) -> c_int =
            self.api.function(b"gp_camera_wait_for_event\0")?;
        while Instant::now() < until {
            let (mut event, mut data) = (EVENT_TIMEOUT, ptr::null_mut());
            // a camera that cannot tell has no more to give
            if check(unsafe { wait(self.handle, QUIET_MS, &mut event, &mut data, ptr::null_mut()) }).is_err() {
                return Ok(None);
            }
            let added = (event == EVENT_FILE_ADDED && !data.is_null())
                .then(|| unsafe { ptr::read(data.cast::<CameraFilePath>()) });
            unsafe { libc::free(data) };
            match added {
                Some(path) if path.name != first.name || path.folder != first.folder => {
                    return self.fetch(&path).map(Some);
                }
                None if event == EVENT_TIMEOUT => return Ok(None),
                _ => {}
            }
        }
        Ok(None)
    }
}

// The extension of a camera's file. One without a usable extension still has
// to be written somewhere, and capture_signature refuses "dat".
fn camera_extension(name: &str) -> String {
    Path::new(name)
        .extension()
        .and_then(|value| value.to_str())
        .filter(|value| value.chars().all(|c| c.is_ascii_alphanumeric()))
        .map_or_else(|| "dat".into(), str::to_ascii_lowercase)
}

// Saves the files that `next` gives after the first one, each under the first
// one's name. The result is the RAW of the shot when there is one, as that is
// the photo to open.
fn save_companions(
    first: Result<SavedCapture, String>,
    folder: &Path,
    naming: Option<&CaptureNaming>,
    mut next: impl FnMut() -> Result<Option<Fetched>, String>,
) -> Result<SavedCapture, String> {
    let is_raster = |saved: &SavedCapture| crate::library_cmds::raster_candidate(Path::new(&saved.filename));
    let mut result = first;
    loop {
        let saved = match next() {
            Ok(None) => return result,
            Ok(Some((extension, data))) => crate::capture_file::staging(folder, ".part")
                .map_err(|_| "save".to_string())
                .and_then(|staged| save_capture(staged, folder, &extension, &data, naming, result.as_ref().ok())),
            // announced, but it did not arrive
            Err(_) => return Err("save".into()),
        };
        result = match (result, saved) {
            (Ok(had), Ok(new)) => Ok(if is_raster(&had) && !is_raster(&new) { new } else { had }),
            (Err(error), _) | (_, Err(error)) => Err(error),
        };
    }
}

// Saves what the camera sent, under the name of `beside` when that is another
// file of the same shot. Whatever goes wrong, the bytes stay in the folder: the
// camera may have held them only in its memory.
fn save_capture(
    mut staged: tempfile::NamedTempFile,
    folder: &Path,
    extension: &str,
    data: &[u8],
    naming: Option<&CaptureNaming>,
    beside: Option<&SavedCapture>,
) -> Result<SavedCapture, String> {
    use std::io::Write;
    let written = staged.write_all(data).and_then(|()| staged.as_file().sync_all());
    if written.is_ok() && capture_signature(extension, data) {
        let mut same_name = beside.map(|first| {
            let path = folder.join(&first.filename).with_extension(extension);
            let filename = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
            (path, SavedCapture { filename, next_sequence: first.next_sequence })
        });
        while let Some((path, saved)) = same_name.take()
            .or_else(|| crate::om_capture::first_destination(folder, extension, naming).ok()) {
            match crate::capture_file::place(staged, &path) {
                Ok(()) => return Ok(saved),
                Err((error, file)) => {
                    staged = file;
                    if error.kind() != std::io::ErrorKind::AlreadyExists {
                        break;
                    }
                }
            }
        }
    }
    crate::capture_file::keep(staged, extension);
    Err("save".into())
}

fn bounded_cstr(bytes: &[c_char]) -> Option<&CStr> {
    // C char has one-byte size on the supported platforms; the array bounds
    // still apply if the driver forgot to terminate the name.
    let bytes = unsafe { std::slice::from_raw_parts(bytes.as_ptr().cast(), bytes.len()) };
    CStr::from_bytes_until_nul(bytes).ok()
}

// Whether the data can be what its extension says. A type without a check here
// (.3fr, .iiq, .x3f, .rwl, ...) is taken as it is: libgphoto2 has reported the
// whole file as read. Some cameras pad a JPEG after its end.
fn capture_signature(extension: &str, data: &[u8]) -> bool {
    match extension {
        "jpg" | "jpeg" => data.starts_with(b"\xff\xd8\xff"),
        "raf" => data.starts_with(b"FUJIFILMCCD-RAW"),
        "rw2" => data.starts_with(b"IIU\0"),
        "cr3" | "heif" | "heic" | "hif" => data.get(4..8) == Some(b"ftyp"),
        "arw" | "cr2" | "dng" | "nef" | "nrw" | "pef" | "srw" | "tif" | "tiff" => {
            data.starts_with(b"II*\0") || data.starts_with(b"MM\0*")
        }
        "dat" => false,
        _ => true,
    }
}

pub(super) async fn capture(
    directory: PathBuf,
    model: String,
    port: String,
    folder: String,
    naming: Option<CaptureNaming>,
    progress: tauri::ipc::Channel<CaptureProgress>,
) -> Result<SavedCapture, String> {
    let (folder, naming) = tauri::async_runtime::spawn_blocking(move || {
        if let Some(naming) = &naming {
            naming.validate()?;
        }
        let folder = PathBuf::from(folder);
        if !folder.is_absolute() || !crate::volumes::answering(&folder) {
            return Err("destination".into());
        }
        let folder = folder.canonicalize().map_err(|_| "destination")?;
        if crate::volumes::on_network(&folder) || !folder.is_dir()
            || crate::cache::free_space(&folder).is_none_or(|free| free < crate::om_capture::MAX_RAW)
        {
            return Err("destination".into());
        }
        Ok::<_, String>((folder, naming))
    })
    .await
    .map_err(|error| error.to_string())??;
    let (folder, naming, progress) =
        match preview::try_capture(&model, &port, folder, naming, progress).await {
            Ok(result) => return result,
            Err(args) => args,
        };
    let reservation = preview::reserve()?;
    tauri::async_runtime::spawn_blocking(move || {
        let _reservation = reservation;
        Api::load(&directory)?
            .open(&model, &port, ptr::null_mut())?
            .capture(&folder, naming.as_ref(), &progress)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    // the fetched bytes can be the only copy: the camera may hold it in RAM
    #[test]
    fn a_fetched_capture_that_cannot_be_published_is_kept() {
        let jpeg = b"\xff\xd8\xffdata\xff\xd9".to_vec();
        let taken: CaptureNaming =
            serde_json::from_value(serde_json::json!({ "pattern": "a{seq}", "sequence": 999_999_999 })).unwrap();
        for (case, data, naming) in [
            ("unrecognized type", b"unknown".to_vec(), None),
            ("no name left", jpeg, Some(&taken)),
        ] {
            let dir = tempfile::tempdir().unwrap();
            std::fs::write(dir.path().join("a999999999.jpg"), b"other").unwrap();
            let staged = tempfile::NamedTempFile::new_in(dir.path()).unwrap();
            assert_eq!(save_capture(staged, dir.path(), "jpg", &data, naming, None).unwrap_err(), "save", "{case}");
            assert!(dir.path().read_dir().unwrap()
                .any(|f| std::fs::read(f.unwrap().path()).unwrap() == data), "{case}");
        }
    }

    fn save(dir: &Path, name: &str, data: &[u8], naming: Option<&CaptureNaming>) -> Result<SavedCapture, String> {
        let staged = crate::capture_file::staging(dir, ".part").unwrap();
        save_capture(staged, dir, &camera_extension(name), data, naming, None)
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<_> = dir.read_dir().unwrap()
            .map(|f| f.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        names
    }

    fn numbered(sequence: u32) -> CaptureNaming {
        serde_json::from_value(serde_json::json!({ "pattern": "a{seq}", "sequence": sequence })).unwrap()
    }

    #[test]
    fn a_type_without_a_check_and_a_padded_jpeg_are_saved_by_name() {
        let dir = tempfile::tempdir().unwrap();
        let naming = numbered(1);
        assert_eq!(save(dir.path(), "B0001.3FR", b"any", Some(&naming)).unwrap().filename, "a0001.3fr");
        assert_eq!(save(dir.path(), "IMG.JPG", b"\xff\xd8\xffdata\xff\xd9\0\0", Some(&naming)).unwrap().filename, "a0001.jpg");
        // a name that gives no type: kept, and reported
        assert_eq!(save(dir.path(), "IMG", b"any", Some(&naming)).unwrap_err(), "save");
        assert!(names(dir.path()).iter().any(|n| n.starts_with("Recovered-") && n.ends_with(".dat")));
    }

    #[test]
    fn both_files_of_a_shot_are_saved_and_the_raw_is_the_one_to_open() {
        let (jpeg, raw) = (b"\xff\xd8\xffdata\xff\xd9".as_slice(), b"II*\0raw".as_slice());
        for files in [[("x.jpg", jpeg), ("y.cr2", raw)], [("x.cr2", raw), ("y.jpg", jpeg)]] {
            let dir = tempfile::tempdir().unwrap();
            let naming = numbered(7);
            let first = save(dir.path(), files[0].0, files[0].1, Some(&naming));
            let mut more = vec![(camera_extension(files[1].0), files[1].1.to_vec())].into_iter();
            let saved = save_companions(first, dir.path(), Some(&naming), || Ok(more.next())).unwrap();
            assert_eq!(saved, SavedCapture { filename: "a0007.cr2".into(), next_sequence: Some(8) });
            assert_eq!(names(dir.path()), ["a0007.cr2", "a0007.jpg"]);
        }
    }

    #[test]
    fn a_second_file_never_replaces_another_and_a_lost_one_is_reported() {
        let (jpeg, raw) = (b"\xff\xd8\xffdata\xff\xd9".as_slice(), b"II*\0raw".as_slice());
        let dir = tempfile::tempdir().unwrap();
        let naming = numbered(7);
        std::fs::write(dir.path().join("a0007.cr2"), b"other").unwrap();
        let first = save(dir.path(), "x.jpg", jpeg, Some(&naming));
        let mut more = vec![("cr2".to_string(), raw.to_vec())].into_iter();
        let saved = save_companions(first, dir.path(), Some(&naming), || Ok(more.next())).unwrap();
        assert_eq!(saved, SavedCapture { filename: "a0008.cr2".into(), next_sequence: Some(9) });
        assert_eq!(std::fs::read(dir.path().join("a0007.cr2")).unwrap(), b"other");
        // the first file is there, and the user is told of the other
        let first = save(dir.path(), "x.jpg", jpeg, None);
        assert_eq!(save_companions(first, dir.path(), None, || Err("busy".into())).unwrap_err(), "save");
        // a first file that failed does not keep the second from being saved
        let mut more = vec![("nef".to_string(), raw.to_vec())].into_iter();
        assert_eq!(save_companions(Err("save".into()), dir.path(), None, || Ok(more.next())).unwrap_err(), "save");
        assert!(names(dir.path()).iter().any(|n| n.ends_with(".nef")));
    }
}
