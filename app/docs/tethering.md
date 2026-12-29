# Tethering (Experimental)

Capture directly from a compatible camera, compose with live view, and review
shots in Immage, or watch a folder where another tethering app saves RAW files.

Turn on **Experimental tethering** in **Preferences → Tethering**, then select
the camera icon on the right rail.

<a id="the-tethering-panel"></a>

| Card | Use it for |
| --- | --- |
| **Session** | Choose a destination, review duration, film scanning, and capture watch. |
| **Film scan** | Convert and crop film scans when **Film scanning** is on. |
| **Camera** | Change exposure and camera settings, take photos, and control live view. |

The OM SYSTEM OM-1 Mark II supports Wi-Fi capture and live view on all
platforms, and USB on macOS and Linux. USB on Windows 11 is experimental and
requires a one-time driver setup: see
[Connect by USB on Windows](#windows-usb-tethering-experimental).
Wi-Fi pairing over USB and **Other USB cameras** are available on macOS and
Linux.

<a id="other-usb-cameras-on-macos-and-linux"></a>
## Connect another USB camera on macOS or Linux

1. Connect the camera by USB and select its tethering or remote-control mode.
2. In the **Camera** card, choose **Other USB cameras (experimental)** and
   select your model. Select **Scan for cameras** after reconnecting or
   changing USB mode.
3. Adjust available settings. Refresh them after changing the shooting mode
   on the camera.
4. Open a writable destination folder and turn on **Capture watch**. When the
   camera supports remote capture, its shutter appears and shots open in review.
   With RAW+JPEG, both files are saved under the same name and the RAW opens.

Camera controls depend on the model and mode (still capture, timer, interval,
live view, autofocus, manual focus, bracketing). Close other tethering software
or eject the camera from the file manager if Immage cannot open it, then scan
again. Create a support bundle if scanning fails.

<a id="connecting-a-camera"></a>
## Connect a camera

Open **Preferences → Tethering**. Under **OM SYSTEM**, set **Connection** to
**USB** or **Wi-Fi** (**USB** is default).

<a id="usb-tethering-macos-and-linux"></a>
### Connect by USB on macOS or Linux

1. Connect the OM-1 Mark II and set **USB Mode** to **PC Remote** (**PC Remote
   (RAW/Control)** / Tether). Storage or MTP mode is not tether mode.
2. Close other camera software (such as OM Capture).
3. On Linux, if Immage reports a permission error, create
   `/etc/udev/rules.d/70-immage-om.rules` with:

   ```
   SUBSYSTEM=="usb", ATTR{idVendor}=="33a2", TAG+="uaccess"
   ```

   Run `sudo udevadm control --reload`, then unplug and reconnect the camera.
   Immage releases the camera when you close Tethering, turn tethering off,
   choose Wi-Fi, or quit.

<a id="windows-usb-tethering-experimental"></a>
### Connect by USB on Windows (experimental)

Set up the WinUSB driver once for USB tethering.

1. Set the camera's **USB Mode** to **PC Remote (RAW/Control)** and connect.
   Close OM Capture and OM Workspace.
2. Download Zadig from [zadig.akeo.ie](https://zadig.akeo.ie/) (or select
   **Download Zadig** in **Preferences → Tethering**).
3. Open Zadig and choose **Options → List All Devices**.
4. Select the camera in the list (USB ID starts with `33A2`; choose
   **Interface 0** if interfaces are shown).
5. Set the driver to **WinUSB** and select **Replace Driver**.
6. Unplug and reconnect the camera. In Immage, set **Connection** to **USB** in
   **Preferences → Tethering**, then open Tethering.

To undo, uninstall the camera and driver in Device Manager and reconnect. If
Immage reports the camera needs WinUSB, check step 4.

<a id="wi-fi-pairing"></a>
### Pair the camera over Wi-Fi

- **On macOS or Linux:** Connect by USB in **PC Remote (RAW/Control)** mode
  under **OM SYSTEM** in **Preferences → Tethering**, select **Check USB
  camera**, enter a computer name (up to 15 bytes), and pair into an empty slot
  (or replace/clear a slot). Unplug USB, select that slot under **Wi-Fi
  Connection → PC Connection** on the camera, and enter its local IPv4 address.
- **On Windows or existing pairing:** Enter the camera's local IPv4 address,
  paired computer name, and 32-digit hexadecimal PTP/IP GUID. **Save pairing**
  stores values in the system keychain, **Use for this session** keeps them
  until quit, and **Forget pairing** clears them.

<a id="taking-a-photo"></a>
## Take a tethered photo

Use a writable local destination with capture watch on. For Wi-Fi, put the camera
in **Wi-Fi Connection → PC Connection** on the same local network.

1. Set single-shot drive, RAW or RAW+JPEG, and a shutter speed of 1 second or
   faster. Close other tethering software.
2. Check the **Camera** card (exposure mode, compensation, shutter, aperture,
   ISO, white balance, High Res Shot, AF, drive, metering). Change settings by
   selecting a value tile or using **Read camera exposure**.
3. Select the large shutter button. Live view pauses during transfer.

During live view you can also press the shutter button on an OM System camera.
Immage saves the photo to the destination folder, with the same file naming.
Keep the destination folder open in the Library until the photo is saved. If the
camera is set to JPEG only, the photo is saved in a file whose name starts with
**Recovered-**.

If you quit during a transfer, Immage saves the photo first and then closes. Do
not turn off or unplug the camera until Immage has closed.

If a photo arrives but Immage cannot save it under its intended name, Immage
keeps it in the destination folder in a file whose name starts with
**Recovered-**. Such a file can be incomplete if the drive ran out of space or
disconnected. Check that it opens before you format the camera card or move on.

Exposure compensation uses step buttons from -5 to +5 EV. Additional settings
open from icons for **Bracketing**, **Shooting**, **Focus**, **Image**, **White
balance**, and **Flash**. Live view pauses while the camera menu is open.

<a id="capture-options"></a>
### Set a capture sequence

Select **Capture options** beside the shutter:

| Option | Choices and behavior |
| --- | --- |
| **Self-timer** | Off, 2, 5, or 10 seconds before the first shot. |
| **Shots** | 1–999 shots, or sets when bracketing is on. |
| **Interval** | Delay between shots (0 starts next as soon as saved). |
| **Bracketing** | Off, or 3, 5, or 7 frames at 1/3, 2/3, 1, 2, or 3 EV. |

During a sequence the shutter becomes **Stop**. Immage saves transferred RAWs
under unique names. **Capture review duration** offers 3, 5, or 10 seconds (with
options to **Hold review**, **Resume timer**, **Dismiss review**, or **Open in
editor**). High Res Shot sends a preview and reference frame before its merged
RAW (choose **Tripod**, **Handheld**, or **Off**).

With **Film scanning** on:
- Without a named session, choose **Open in Negative**.
- Before a session reference frame exists, choose **Prepare reference**, pick
  the border and photo area, apply a crop, and select **Save reference**.
- Later RAWs use the saved conversion and crop (or live-view crop guide). Review
  offers **Next frame**, **Open in Negative**, and **Open in editor**.

<a id="live-view-focus-and-framing"></a>
## Frame and focus with live view

Select **Start live view** at the bottom of Tethering. The camera feed replaces
the main photo with an RGB histogram and clipping triangles (press **J** to
toggle, or hover for clipped pixel share).

| Control | Action |
| --- | --- |
| **Adjust crop guide** | Drag rectangle or edges/corners to resize. **Done adjusting crop** hides handles. **Clear crop guide** removes it. |
| **Focus** | Select subject in view for nearest AF point. **Half / AF-On** focuses without capture. **Near** / **Far** drive manual focus steps. |
| **Magnify live view** | Inspect clicked point or center. Choose **Focus at center**, **Fit live view**, or **Review last capture**. |
| **Rotate / Flip** | Rotate 90° clockwise or flip horizontally (display only). |
| **Library overlay** | Overlay a library photo (**Opacity**, **Blend**, **Split**). |
| **Grid** | Show Thirds, Golden ratio, 4 × 4, Diagonals, or Center cross. |

Immage remembers the crop guide in named sessions. **Stop live view** ends the
feed.

<a id="saving-and-resuming-shooting-sessions"></a>
## Save and resume a shooting session

1. In **Session**, select **New session**, name it, and choose a writable local
   **Destination**.
2. Set **Filename pattern** (use one `{seq}` token), **Next sequence**, and
   **Capture review duration**, then select **Save and resume**.
3. To continue later, select the saved session and choose **Resume session**.

**Edit session** changes settings, **Use as preset** copies settings to a new
session, and **End session** stops watching. With film scanning on, save a
[reference frame](negative.md#reuse-a-reference-conversion-across-a-roll) for
later captures.

<a id="watching-a-folder-for-captures"></a>
## Watch a folder for captures

Open a filesystem folder and choose **Turn on** in the **Capture watch** row of
**Session**. New RAWs from another app appear in the grid and filmstrip. Choose
**Turn off**, change folders, or open search results to stop watching.

<a id="reporting-a-problem"></a>
## Report a camera problem

Choose **Help > Create Support Bundle…** after issues occur. See
[Support bundle](troubleshooting.md#support-bundle).
