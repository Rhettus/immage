#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Select the UI runtime before linuxdeploy can add bundled library paths.
set -eu
appdir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
export APPDIR="$appdir"
mode=${IMMAGE_WEBKIT:-auto}
# The command line (cli.rs, wanted) opens no webview: skip the choice and its
# message. AppRun.bundled changes the working folder, so pass on the caller's,
# for a photo to open too. Keep the words in step with cli.rs, wanted.
export IMMAGE_CWD="$PWD"
cli=no
case "${1:-}" in backup|process|presets|mcp|--help|-h|--version|--json|--yes|--overwrite|--only|--only=*)
    cli=yes; mode=bundled;; esac
case "$mode" in auto|system|bundled) ;; *)
    echo "Immage: IMMAGE_WEBKIT must be auto, system or bundled" >&2; exit 2;; esac

# DISPLAY is also set under XWayland. An explicit, single GTK backend wins;
# ambiguous backend lists deliberately keep the bundled runtime.
backend=unknown
case "${GDK_BACKEND:-}" in
    x11|wayland) backend=$GDK_BACKEND ;;
    '') case "${XDG_SESSION_TYPE:-}" in
        x11|wayland) backend=$XDG_SESSION_TYPE ;;
        *) if [ -n "${WAYLAND_DISPLAY:-}" ]; then backend=wayland
           elif [ -n "${DISPLAY:-}" ]; then backend=x11; fi ;;
    esac ;;
esac
nvidia=no
for driver in /sys/class/drm/card*/device/driver; do
    if [ "$(basename "$(readlink "$driver" 2>/dev/null || :)" )" = nvidia ]; then
        nvidia=yes; break
    fi
done
[ ! -r /proc/driver/nvidia/version ] || nvidia=yes
# NVIDIA's eglWaitSync leaks a sync_file descriptor on WebKit's DMA-BUF path
# with each redraw, until the web process runs out and the window hangs. An
# explicit value, 0 included, takes precedence over this default.
if [ "$backend" = x11 ] && [ "$nvidia" = yes ] && \
   [ "${WEBKIT_DISABLE_DMABUF_RENDERER+x}" != x ]; then
    export WEBKIT_DISABLE_DMABUF_RENDERER=1
fi
selected=$mode
if [ "$mode" = auto ]; then
    selected=bundled
    if [ "$backend" = x11 ] && [ "$nvidia" = yes ]; then selected=system; fi
fi

# System mode uses the complete host UI dependency closure. Never source the
# GTK AppRun hook or inherit library/helper paths from another AppImage.
clean_host_env() {
    unset LD_LIBRARY_PATH LD_PRELOAD LD_AUDIT \
        WEBKIT_EXEC_PATH WEBKIT_INJECTED_BUNDLE_PATH \
        GTK_PATH GTK_EXE_PREFIX GTK_DATA_PREFIX GTK_IM_MODULE_FILE \
        GIO_MODULE_DIR GI_TYPELIB_PATH GSETTINGS_SCHEMA_DIR \
        GDK_PIXBUF_MODULE_FILE
}
host_env() (
    clean_host_env
    "$@"
)
check_elf() {
    output=$(host_env ldd -r "$1" 2>&1) || return 1
    case "$output" in *'not found'*|*'undefined symbol:'*|*"$appdir/usr/lib"*) return 1;; esac
}
reason='host libraries or frame extension are incompatible'
if [ "$selected" = system ]; then
    if check_elf "$appdir/usr/bin/immage-system" && \
       check_elf "$appdir/usr/lib/Immage/webext/libimmage-frames.so"; then
        # Derive the helper directory from the actual host WebKit library.
        webkit=$(host_env ldd "$appdir/usr/bin/immage-system" | \
            awk '$1 == "libwebkit2gtk-4.1.so.0" && $2 == "=>" {print $3}')
        helperdir=
        for candidate in "$(dirname "$webkit")/webkit2gtk-4.1" /usr/libexec/webkit2gtk-4.1; do
            if [ -x "$candidate/WebKitWebProcess" ] && \
               [ -x "$candidate/WebKitNetworkProcess" ] && \
               [ -f "$candidate/injected-bundle/libwebkit2gtkinjectedbundle.so" ] && \
               check_elf "$candidate/WebKitWebProcess" && \
               check_elf "$candidate/WebKitNetworkProcess" && \
               check_elf "$candidate/injected-bundle/libwebkit2gtkinjectedbundle.so"; then
                helperdir=$candidate; break
            fi
        done
        if [ -n "$helperdir" ]; then
            # Mint/X11/NVIDIA can abort creating a GBM EGL display even with
            # system WebKit. Keep the confirmed fast path, with an explicit
            # 0 (enable GBM) or 1 (disable GBM) taking precedence over our default.
            if [ "$backend" = x11 ] && [ "$nvidia" = yes ] && \
               [ "${WEBKIT_DMABUF_RENDERER_DISABLE_GBM+x}" != x ]; then
                export WEBKIT_DMABUF_RENDERER_DISABLE_GBM=1
            fi
            echo "Immage: WebKit=system backend=$backend NVIDIA=$nvidia library=$webkit GBM-disable=${WEBKIT_DMABUF_RENDERER_DISABLE_GBM-unset} DMABUF-disable=${WEBKIT_DISABLE_DMABUF_RENDERER-unset}" >&2
            export IMMAGE_WEBKIT_SELECTED=system
            # Freeze a detected backend so GTK cannot silently choose another.
            case "$backend" in x11|wayland) export GDK_BACKEND=$backend;; esac
            clean_host_env
            export WEBKIT_EXEC_PATH="$helperdir"
            export WEBKIT_INJECTED_BUNDLE_PATH="$helperdir/injected-bundle"
            exec "$appdir/usr/bin/immage-system" "$@"
        fi
        reason='matching host WebKit helpers are missing or incompatible'
    fi
    echo "Immage: system WebKit unavailable: $reason" >&2
    [ "$mode" != system ] || exit 1
    echo 'Immage: falling back to bundled WebKit' >&2
fi
export IMMAGE_WEBKIT_SELECTED=bundled
# The bundled WebKit links the GStreamer and GLib it was built with; a newer
# host's plugins need functions those lack, so videos would show no frame and
# the player would stall. Read only the plugins packaged with them, and keep
# their registry apart from the host's (bundle_gstreamer.py).
gst="$appdir/usr/lib/gstreamer-1.0"
if [ -d "$gst" ]; then
    unset GST_PLUGIN_PATH GST_PLUGIN_PATH_1_0 GST_PLUGIN_SYSTEM_PATH GST_PLUGIN_SCANNER
    export GST_PLUGIN_SYSTEM_PATH_1_0="$gst"
    export GST_PLUGIN_SCANNER_1_0="$appdir/usr/libexec/gstreamer-1.0/gst-plugin-scanner"
    export GST_REGISTRY_1_0="${XDG_CACHE_HOME:-${HOME:-/tmp}/.cache}/immage/gstreamer-1.0-$(uname -m).bin"
fi
case "$backend" in x11|wayland) export GDK_BACKEND=$backend;; esac
[ "$cli" = yes ] || echo "Immage: WebKit=bundled backend=$backend NVIDIA=$nvidia DMABUF-disable=${WEBKIT_DISABLE_DMABUF_RENDERER-unset}" >&2
exec "$appdir/AppRun.bundled" "$@"
