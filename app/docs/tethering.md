# Tethering (Experimental)

Capture directly from a compatible camera, compose with live view, and review
shots in Immage. You can also watch a folder where another tethering app saves
RAW files.

Tethering is off by default. Turn on **Experimental tethering** in
**Preferences → Tethering**, then select the camera icon on the right rail.
The **Tethering** panel contains:

<a id="the-tethering-panel"></a>

| Card | Use it for |
| --- | --- |
| **Session** | Choose a destination, review duration, film scanning, and capture watch. |
| **Film scan** | Convert and crop film scans when **Film scanning** is on. |
| **Camera** | Change exposure and camera settings, take photos, and control live view. |

The OM SYSTEM OM-1 Mark II supports Wi-Fi capture and live view on all
platforms, and USB on macOS and Linux. USB on Windows 11 is experimental and
needs a one-time driver setup: see
[Connect by USB on Windows](#windows-usb-tethering-experimental).
Wi-Fi pairing over USB and **Other USB cameras** are available on macOS and
Linux.

<a id="other-usb-cameras-on-macos-and-linux"></a>
## Connect another USB camera on macOS or Linux

1. Connect the camera by USB and select its tethering or remote-control mode.
2. In the **Camera** card, choose **Other USB cameras (experimental)** and
   select your model. Select **Scan for cameras** after reconnecting or
   changing USB mode.
3. Adjust the available settings. Refresh them after changing the shooting mode
   on the camera.
4. Open a writable destination folder and turn on **Capture watch**. When the
   camera supports remote capture, its shutter appears and shots open in review.

Camera controls depend on the model and mode. Supported cameras may offer still
capture, timer, interval, live view, autofocus, and manual focus. Exposure
bracketing is available through the OM camera option. If Immage cannot open a
camera, close other tethering software or eject it from the file manager, then
scan again. If scanning fails, create a support bundle after the scan; it
includes the failure details.

<a id="connecting-a-camera"></a>
## Connect a camera

Open **Preferences → Tethering**. Under **OM SYSTEM**, set **Connection** to
**USB** or **Wi-Fi**. **USB** is the default. Wi-Fi works on all platforms. USB
works on macOS and Linux, and experimentally on Windows 11 after a one-time
driver setup.

<a id="usb-tethering-macos-and-linux"></a>
### Connect by USB on macOS or Linux

1. Connect the OM-1 Mark II and set **USB Mode** to **PC Remote** (**PC Remote
   (RAW/Control)** / Tether). Storage or MTP mode is not tether mode.
2. Close other camera software, such as OM Capture.
3. On Linux, no extra software is required. If Immage reports a permission
   error, create `/etc/udev/rules.d/70-immage-om.rules` with:

   ```
   SUBSYSTEM=="usb", ATTR{idVendor}=="33a2", TAG+="uaccess"
   ```

   Run `sudo udevadm control --reload`, then unplug and reconnect the camera.
   If another app holds the camera, eject it in the file manager or close that
   app. Immage releases the camera when you close Tethering, turn tethering
   off, choose Wi-Fi, or quit.

<a id="windows-usb-tethering-experimental"></a>
### Connect by USB on Windows (experimental)

Set up the WinUSB driver for the camera once, then tether over USB. Windows
does not let Immage reach the camera through its own camera driver. These steps
are also shown in **Preferences → Tethering** when **Connection** is **USB**.
Testing with a camera on Windows 11 is pending.

1. Set the camera's **USB Mode** to **PC Remote (RAW/Control)** and connect the
   camera. Close OM Capture and OM Workspace.
2. Download Zadig, a free driver tool, from
   [zadig.akeo.ie](https://zadig.akeo.ie/). **Preferences → Tethering** has a
   **Download Zadig** button.
3. Open Zadig and choose **Options → List All Devices**.
4. Select the camera in the list. Its USB ID starts with `33A2`. If the list
   shows interfaces, choose **Interface 0**.
5. Set the driver to **WinUSB** and select **Replace Driver**.
6. Unplug the camera and connect it again. In Immage, set **Connection** to
   **USB** in **Preferences → Tethering**, then open Tethering. The **Camera**
   card reads the camera's settings.

While WinUSB is set, OM Capture and File Explorer cannot see the camera. To
undo the change, open Device Manager, uninstall the camera and its driver, and
connect the camera again. Windows then uses its own camera driver.

If Immage says the camera needs the WinUSB driver, repeat these steps and check
that you selected the camera in step 4.

<a id="wi-fi-pairing"></a>
### Pair the camera over Wi-Fi

Under **OM SYSTEM** in **Preferences → Tethering**, pair over USB on macOS or
Linux: connect in **PC Remote (RAW/Control)** mode and select **Check USB
camera**. Choose a computer name (up to 15 bytes), then pair into an empty slot
or replace/clear a slot with confirmation. Unplug USB, select that slot under
**Wi-Fi Connection → PC Connection** on the camera, and enter its local IPv4
address.

On Windows, or for an existing pairing, enter the camera's local IPv4 address,
paired computer name, and 32-digit hexadecimal PTP/IP GUID. **Save pairing**
stores these values in the system keychain. **Use for this session** keeps the
values until Immage quits. **Forget pairing** clears saved and active values.

<a id="taking-a-photo"></a>
## Take a tethered photo

Use a writable local destination. Start capture watch and connect the camera by
USB or Wi-Fi. For Wi-Fi, put the camera in **Wi-Fi Connection → PC
Connection** on the same local network.

1. Set single-shot drive, RAW or RAW+JPEG, and a shutter speed of one second or
   faster. Close other tethering software.
2. Check the **Camera** card. It reads exposure mode, compensation, shutter,
   aperture, ISO, white balance, High Res Shot, AF, drive, and metering. Change
   settings by selecting a value tile. Use **Read camera exposure** to refresh
   settings changed on the camera when live view is off.
3. Select the large shutter button. Keep Immage open until the photo is
   transferred and saved. During live view the feed pauses on its last frame,
   then resumes after capture.

Exposure compensation uses step buttons from -5 to +5 EV. Available settings
and values depend on camera mode. Additional settings open from icons for
**Bracketing**, **Shooting**, **Focus**, **Image**, **White balance**, and
**Flash**; unsupported groups are hidden. A dot marks active bracketing or
subject detection. During live view, settings also update when
you change them on the camera. The live view pauses while the camera menu is
open. **Image quality** is shown but cannot be changed because capture needs a
RAW-capable quality setting.

<a id="capture-options"></a>
### Set a capture sequence

Select **Capture options** beside the shutter.

| Option | Choices and behavior |
| --- | --- |
| **Self-timer** | Off, 2, 5, or 10 seconds before the first shot. |
| **Shots** | 1–999 shots, or sets when bracketing is on. |
| **Interval** | Delay between shots or sets; 0 starts the next as soon as the previous is saved. Shown for multiple shots. |
| **Bracketing** | Off, or 3, 5, or 7 frames at 1/3, 2/3, 1, 2, or 3 EV. In M mode shutter speed changes; in P, A, or S, exposure compensation changes. |

Choices are remembered. A dot marks active options. During a sequence the
shutter becomes **Stop**; stopping keeps the current shot and ends the
sequence. After bracketing, Immage restores the changed camera setting when
possible.

Immage saves transferred RAWs under unique names in the destination. **Capture
review duration** offers 3, 5, or 10 seconds. In review, choose **Hold review**,
**Resume timer**, **Dismiss review**, or **Open in editor**. High Res Shot can
send a preview and reference frame before its merged RAW. Choose **Tripod** or
**Handheld** for a multi-shot RAW, or **Off** for single-shot capture.

With **Film scanning** on, review stays open until you choose an action:

- Without a named session, choose **Open in Negative**.
- Before a session has a reference frame, choose **Prepare reference**. Convert
  the photo by following the steps in **Film scan**. The card shows how to
  pick the film border and photo area and apply a crop.
  Select **Save reference** and check for **Reference saved** and the filename.
- Later RAWs shot with Immage’s shutter use the saved conversion and crop.
  If you set a live-view crop guide, Immage uses that crop. Review offers
  **Next frame**, **Open in Negative**, and **Open in editor**. A failed conversion is marked **Not converted**.

The main view briefly shows the new capture, then returns to live view or the
active photo. If the destination changes during capture, open the saved RAW
from its destination before shooting again. If Immage reports an uncertain
capture, check the camera and destination first; Immage sends each shutter
request once. OM-1 Mark II Wi-Fi capture was verified with firmware 1.00.

<a id="live-view-focus-and-framing"></a>
## Frame and focus with live view

Select **Start live view** at the bottom of Tethering. The camera feed replaces
the main photo and the RGB histogram shows the camera's JPEG preview. Clipping
triangles mark shadows and highlights; press **J** to toggle both overlays or
select a triangle for one. The colors follow the editor's RGB or luminance
clipping mode. Hover a triangle to see the share of preview pixels clipped.
The captured RAW may have different highlight headroom.

| Control | Action |
| --- | --- |
| **Adjust crop guide** | Drag the rectangle to move it; drag an edge or corner to resize. **Done adjusting crop** hides handles. **Clear crop guide** removes it. New captures keep the full RAW and receive this editable crop. |
| **Focus** | Select a subject in the full view to use the nearest autofocus point. **Half / AF-On** focuses without capture. **Near** and **Far** drive manual focus in small, medium, or large steps. |
| **Magnify live view** | Inspect the clicked point, or the frame center. Choose **Focus at center** or **Fit live view**. **Review last capture** reopens the latest shot. |
| **Rotate / Flip** | Rotate the view 90 degrees clockwise or flip horizontally. These affect display only. Return to normal view to adjust the crop guide. |
| **Library overlay** | **Show a library photo over live view**. Set **Opacity**, **Blend** (Normal, Difference, Overlay, Lighten, Darken), and **Split**. The overlay does not block focus clicks. |
| **Grid** | Show Thirds, Golden ratio, 4 × 4, Diagonals, or Center cross. The grid is for live view only and does not block clicks. |

Immage remembers the crop guide in named sessions, and applies changes to later
shots. With a film reference, clear the guide to use the reference crop.
**Stop live view** ends the feed and restores camera settings. Changing the
watched folder or closing Tethering also stops it. After an interruption,
Immage attempts to restore saved settings. If it fails, reconnect and start live
view to retry, or select **Discard saved settings** and confirm.

<a id="saving-and-resuming-shooting-sessions"></a>
## Save and resume a shooting session

1. In **Session**, select **New session**, name it, and choose a writable local
   **Destination**.
2. Set **Filename pattern**, **Next sequence**, and **Capture review duration**;
   select **Save and resume**. Immage opens the destination and starts capture
   watch.
3. To continue later, select the saved session and choose **Resume session**.

Use one `{seq}` token. Other characters may be letters, digits, spaces, hyphens,
or underscores. Immage adds `.ORF`; `Studio-{seq}` starting at 1 gives
`Studio-0001.ORF`. Existing names are skipped. **Edit session** changes its
settings. **Use as preset** copies destination, pattern, and review duration to
a new session starting at 1. **End session** stops watching but keeps the
session. External tethering apps keep their original filenames.

The shutter shows a session frame count since start or resume. Timer, interval,
and bracketed frames count; failed or cancelled shots do not. The count is not
saved. With film scanning on, a named session can save one converted, cropped
[reference frame](negative.md#reuse-a-reference-conversion-across-a-roll) for
later captures. Use **Open reference** to edit it and **Clear reference** to
remove it. Older roll calibrations can still be applied on demand, but do not
automatically convert new shots.

<a id="watching-a-folder-for-captures"></a>
## Watch a folder for captures

Open a filesystem folder, then choose **Turn on** in the **Capture watch** row
of **Session**. New RAWs from another app appear in the grid and filmstrip as
they finish saving. Immage keeps the current photo and selection. The watch
covers the open folder only; it ignores files already there, JPEGs, and
subfolders. Choose **Turn off**, change folders, or open search results to stop
watching. A capture already being read may finish. This works for filesystem
folders only.

<a id="reporting-a-problem"></a>
## Report a camera problem

Choose **Help > Create Support Bundle…** after a camera stops responding or a
setting fails. Include the time and setting. The bundle contains
**tethering.log**, which records requests and replies. For experimental USB
cameras, report the model, firmware, operating system, Immage build, USB mode,
controls tested, and what happened after reconnecting. For live view, say
whether the first frame appeared, which focus controls worked, and whether the
feed resumed after capture. See [Support bundle](troubleshooting.md#support-bundle).
