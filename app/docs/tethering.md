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

Direct capture and live view support the OM SYSTEM OM-1 Mark II over Wi-Fi
on all platforms and over USB on macOS.

<a id="connecting-a-camera"></a>
## Connect a camera

Open **Preferences → Tethering**. Under **OM SYSTEM**, set **Connection** to
**Wi-Fi** or **USB**. Wi-Fi works on all platforms; USB is currently supported on macOS.

<a id="usb-tethering-macos"></a>
### Connect by USB on macOS

1. Connect the OM-1 Mark II to your Mac with a USB cable.
2. Set **USB Mode** to **PC Remote** (**PC Remote (RAW/Control)** / Tether).
3. Close other tethering software, such as OM Capture.

<a id="wi-fi-pairing"></a>
### Pair the camera over Wi-Fi

Under **OM SYSTEM** in **Preferences → Tethering**, pair over USB on macOS: connect in **PC Remote (RAW/Control)** mode and select **Check USB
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

Immage saves transferred RAWs under unique names in the destination. **Capture
review duration** offers 3, 5, or 10 seconds. In review, choose **Hold review**,
**Resume timer**, **Dismiss review**, or **Open in editor**. High Res Shot can
send a preview and reference frame before its merged RAW. Choose **Tripod** or
**Handheld** for a multi-shot RAW, or **Off** for single-shot capture.

With **Film scanning** on, **Open in Negative** is the primary review action
and opens the scan in the Film scan card. Review stays open until you choose an
action.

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

Immage remembers the crop guide in named sessions, and applies changes to later
shots.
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

With film scanning on, a named session can save a
[roll calibration](negative.md#reuse-a-reference-conversion-across-a-roll)
with Negative settings from a reference RAW and apply them to later captures
automatically or on demand.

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

Choose **Help > Create Support Bundle…** if the camera stops responding or a
setting fails. Include the time, setting, camera model and firmware, operating
system, and Immage build. For live view, say whether the first frame appeared
and whether the feed resumed after a shot. See
[Support bundle](troubleshooting.md#support-bundle).
