# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 the Immage authors

"""Check the bundled camera and USB modules without a physical camera."""

import ctypes
import os
import sys
from pathlib import Path


def check(result, step):
    if result < 0:
        raise RuntimeError(f"{step} returned {result}")


def verify(runtime):
    # Exercise the same default module lookup as the app.
    for name in ("CAMLIBS", "IOLIBS"):
        os.environ.pop(name, None)

    mac = sys.platform == "darwin"
    core = "libgphoto2.6.dylib" if mac else "libgphoto2.so.6"
    library = ctypes.CDLL(str(runtime / core))
    module = next(iter(sorted((runtime / "iolibs").glob("usb1.*"))), None)
    if module is None:
        raise RuntimeError(f"missing USB module in {runtime / 'iolibs'}")
    usb = ctypes.CDLL(str(module))
    if usb.gp_port_library_type() != 4:
        raise RuntimeError("USB module reported the wrong port type")

    abilities = ctypes.c_void_p()
    check(library.gp_abilities_list_new(ctypes.byref(abilities)), "creating the camera abilities list")
    try:
        check(library.gp_abilities_list_load(abilities, None), "loading camera modules")
        if library.gp_abilities_list_count(abilities) <= 0:
            raise RuntimeError("camera modules registered no models")
    finally:
        library.gp_abilities_list_free(abilities)

    # Headless Linux build hosts can lack the USB device filesystem.
    if mac or Path("/dev/bus/usb").is_dir():
        ports = ctypes.c_void_p()
        check(library.gp_port_info_list_new(ctypes.byref(ports)), "creating the port list")
        try:
            check(library.gp_port_info_list_load(ports), "loading port modules")
            check(library.gp_port_info_list_lookup_path(ports, b"usb:"), "looking up the USB port")
        finally:
            library.gp_port_info_list_free(ports)

    if mac:
        devices = ctypes.c_void_p()
        check(library.gp_list_new(ctypes.byref(devices)), "creating the camera list")
        try:
            check(library.gp_camera_autodetect(devices, None), "scanning for cameras")
        finally:
            library.gp_list_free(devices)


if __name__ == "__main__":
    runtime = Path(sys.argv[1]).resolve()
    try:
        verify(runtime)
    except (OSError, RuntimeError) as error:
        sys.exit(f"libgphoto2 check failed at {runtime}: {error}")
    print(f"Checked libgphoto2 runtime at {runtime}")
