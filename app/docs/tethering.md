# Tethering (Experimental)

Shoot directly from a tethered digital camera into Immage with live view,
exposure controls, capture review, and shooting sessions, or watch a local
folder for RAW files delivered by another tethering application.

Tethering is off by default. Under **Preferences → Tethering**, turn on
**Experimental tethering** to show the camera icon on the right rail. Click
the camera icon to open the **Tethering** panel. Turning the preference off
hides the tool, turns off capture watch, and ends live view.

The OM SYSTEM OM-1 Mark II supports direct capture and live view over Wi-Fi
on all platforms and over USB on macOS and Linux. Experimental direct USB
tethering is also available on Windows 11 for the OM-1 Mark II when its
tether-mode USB interface uses the WinUSB driver. This Windows prototype has
not yet been validated with camera hardware. USB pairing for Wi-Fi and
**Other USB cameras** remain available on macOS and Linux only.

## Other USB cameras on macOS and Linux

1. Connect your camera over USB and select its tethering or remote-control mode
   on the camera.
2. In the **Camera** card, choose **Other USB cameras (experimental)**. Select
   your model if more than one camera is listed. Use **Scan for cameras** after
   reconnecting the camera or changing its USB mode.
3. Adjust the settings shown for your camera. Use the refresh button after
   changing the shooting mode or settings on the camera body.
4. Open a local destination folder and turn on **Capture watch**. When the
   camera supports remote still capture, the shutter appears and each saved
   shot opens in capture review.

The available controls depend on the camera and its current mode. Still
capture, the self-timer, and interval shooting are available on cameras
that support remote still capture. Choose **Start live view** when your camera
offers it. During live view, **AF-ON** and the near and far focus buttons appear
when supported. You can adjust available settings and take a photo while live
view is running. Exposure bracketing is available through the OM camera option.
If the camera cannot be opened, quit other tethering software or eject it from
the file manager, then scan again.

If Immage reports that it could not scan for USB cameras, export a support
bundle after the failed scan. The bundle includes details about the failure.

## The Tethering panel

The **Tethering** panel has these parts, from top to bottom:

- **Session** shows the active session, its destination, and the next filename.
  It also holds the **Capture watch** status row, the **Film scanning** switch,
  and the **End session** button. **Session options** holds **Edit session** and
  **Use as preset**.
- **Film scan** appears under **Session** when **Film scanning** is on. It has
  the same steps as the [Negative panel](negative.md), plus **Use as reference**
  and **Apply roll calibration** for the active session.
- **Camera** shows the exposure mode as a large letter badge (M, A, S, or P)
  with an exposure compensation bar (`-5` to `+5` EV with `-`/`+` step buttons)
  beside it in the header. Shutter speed, aperture, ISO, white balance, High
  Res, AF mode (`S-AF`, `C-AF`, `MF`, etc.), Drive mode (Single, Silent,
  Sequential, Self-timer, etc.), and Metering (`ESP`, Center, Spot, etc.) are a
  grid of tiles with icons. Click a tile to choose a value. Below the grid,
  a row of icons, one per group of further camera settings: **Bracketing**,
  **Shooting**, **Focus**, **Image**, **White balance** and **Flash** (a group
  the camera does not offer is left out). Each icon opens a pop-up list of that
  group's settings, each with a menu of the values the camera offers; a dot on
  the icon shows that bracketing or subject detection is on. Most values are
  shown by name (On and Off, bracketing frames and steps, aspect ratios, flash
  power and so on); a few still show the camera's own numbers. **Image
  quality** is shown but cannot be changed,
  because tethering needs a quality that includes RAW. The live view
  controls are grouped under **Live view**.
- At the bottom, **Start live view** (or **Stop live view**), with a large
  shutter button below it. During live view, manual focus drive step buttons
  (`Near` / `Far` small, medium, and large steps) and a **Half / AF-On** button
  appear beside the shutter button in the live-view shutter footer.

The cards follow the workspace’s panel focus setting. Hold Alt (Option on Mac)
when opening a card to reverse the usual focus behavior. With focus on, the
Session card opens first, even when a session was left under way. Starting or resuming a session folds the Session card and opens the
Camera card, whichever focus setting you use.

## Connecting a camera

Open **Preferences → Tethering** and use **Connection** under the **OM SYSTEM**
card to choose between **Wi-Fi** (supported on all platforms) and **USB**
(supported on macOS and Linux).

### USB tethering (macOS and Linux)

When **Connection** is set to **USB**, no Wi-Fi pairing is needed:

1. Connect the OM-1 Mark II to your computer with a USB cable.
2. Set the camera’s **USB Mode** to **PC Remote** (**PC Remote (RAW/Control)** /
   Tether). In Storage or MTP mode Immage reports that the camera is not in
   tether mode.
3. Close any other tethering application (such as OM Capture).

On Linux Immage talks to the camera directly, so there is nothing to install.
Two things can get in the way:

- **Permission.** Systems that use systemd (most distributions) let the
  logged-in user open a camera like this without any setup. If Immage says
  Linux does not let it use the camera, add one rule and replug the camera.
  Create `/etc/udev/rules.d/70-immage-om.rules` containing

  ```
  SUBSYSTEM=="usb", ATTR{idVendor}=="33a2", TAG+="uaccess"
  ```

  then run `sudo udevadm control --reload` and unplug and replug the camera.
  Immage is an AppImage and cannot install the rule itself.
- **Another program holds the camera.** Some desktops open a camera in the
  file manager when it is plugged in. If Immage says another app is using the
  camera, eject the camera in the file manager (or close the other app) and
  try again. While the **Tethering** panel is open on Linux with **USB**
  selected, Immage keeps the camera claimed across setting reads, setting
  changes, live view, and captures; it releases the camera when you close the
  panel, turn tethering off, switch to **Wi-Fi**, or quit Immage.

### Windows USB tethering (experimental)

With WinUSB already bound to the camera's tether-mode interface, select
**PC Remote (RAW/Control)** on the camera and **USB** in **Preferences →
Tethering**. Hardware validation on Windows 11 is pending. Changing the
camera's driver binding can affect other software that uses the camera.

### Wi-Fi pairing

When **Connection** is set to **Wi-Fi**, manage camera pairing under the **OM
SYSTEM** card in **Preferences → Tethering**:

- **Pair over USB (macOS and Linux):** Connect the OM-1 Mark II over USB in **PC Remote
  (RAW/Control)** mode and click **Check USB camera** to read its four Wi-Fi
  pairing slots without OM Capture. Pick a computer name (up to 15 bytes) and
  pair into an empty slot, or replace or clear an existing slot with
  confirmation. Pairing writes a generated identity to the camera and fills in
  the paired computer name and PTP/IP GUID automatically. Unplug USB, switch the
  camera to **Wi-Fi Connection → PC Connection**, select that slot on the
  camera, and enter the camera’s local IPv4 address.
- **Manual pairing (Windows, or existing pairings):** Enter the camera’s
  local IPv4 address, the exact paired computer name, and the full 16-byte
  PTP/IP GUID as 32 hexadecimal digits.

**Save pairing** stores all three Wi-Fi values in the system keychain for
future app launches. **Use for this session** applies the entered values until
Immage quits and leaves any saved pairing intact. **Forget pairing** clears the
saved and active values. Immage asks for no separate password.

## Taking a photo

The **Camera** card shows direct controls once capture watch is on and your
chosen connection is ready (a USB camera connected on macOS or Linux, or Wi-Fi pairing
set up). Start with a writable folder on a local drive.

1. For **USB** (macOS and Linux), connect the camera by USB and set **USB Mode** to **PC
   Remote** (**PC Remote (RAW/Control)** / Tether). For **Wi-Fi**, put the
   camera in **Wi-Fi Connection → PC Connection** on the same local network.
   Close any other tethering application (such as OM Capture).
2. Set the camera to single-shot drive, RAW or RAW+JPEG, and a shutter speed
   of one second or faster.
3. With capture watch on and the camera reachable over USB or Wi-Fi pairing,
   Immage automatically reads the camera’s exposure mode, exposure compensation,
   shutter speed, aperture, ISO, white balance, High Res Shot, AF mode, drive
   mode, and metering into the **Camera** card. Use the `-` / `+` step buttons on the exposure compensation
   bar (`-5` to `+5` EV) beside the exposure mode badge to adjust compensation,
   and click any tile (such as **White balance**, **AF mode**, **Drive mode**, or
   **Metering**) to select a value offered by the camera. The aperture tile
   shows the f-number reported by the camera. The camera determines which values
   can be changed in its current mode. Immage reads the settings again after a
   change. During live view, the tiles also update when you change a setting
   on the camera itself, or when the camera changes one in answer to another
   (High Res Shot offers fewer drive modes, for example). Live view pauses
   while the camera's menu is open; settings changed there still show as
   you change them. Without live view,
   use **Read camera exposure** after changing settings on the camera.
   During live view, reading or changing a camera setting keeps the live-view
   session open and holds the last frame visible until the camera replies.
4. Click the large shutter button at the bottom of the **Tethering** panel and
   keep Immage open until the result appears. If live view is running, Immage
   shoots within the active live-view session, keeps the last frame visible
   during transfer, and resumes the feed right after capture.

### Capture options

The **Capture options** button beside the shutter opens a small panel:

- **Self-timer:** Off, 2, 5 or 10 seconds before the first shot.
- **Shots:** from 1 to 999. With bracketing on, this counts sets of frames.
- **Interval:** the seconds from the start of one shot (or set) to the start
  of the next; 0 shoots as soon as the last one is saved. It appears when
  Shots is more than 1.
- **Bracketing:** Off, or 3, 5 or 7 frames, stepped by 1/3, 2/3, 1, 2 or 3 EV.
  In manual mode the shutter speed steps; in P, A and S the exposure
  compensation steps. Each set shoots the normal frame, then darker and
  lighter ones in turn. Immage tells you if the camera cannot step that far.

Your choices are remembered, and a dot on the shutter and on the button shows
that an option is set. When you press the shutter, a line above it shows the
countdown or the shot ("Shot 2 of 5 · next in 0:12"), and the shutter
becomes **Stop**. Stop ends the sequence after the shot in progress, which is
kept. Review overlays are skipped between shots; the last photo is shown at the
end. After a bracketed run, Immage puts the changed camera setting back and
tells you if it could not.

The activity bar at the lower left of the viewer shows when Immage is waiting
for the camera, transferring a file, or saving the photo. Immage starts a direct
download as soon as the camera announces the file. Capture errors stay visible
in the Tethering panel. During transfer, it shows how much of the current file
has arrived. A High Res Shot can transfer a camera preview and reference frame
before the merged RAW.

For a multi-shot RAW, choose **Tripod** or **Handheld** under **High Res Shot**,
then press the shutter button and wait for the camera to finish merging and
transferring the result. Immage saves the merged ORF from the camera’s direct
transfer. Select **Off** under **High Res Shot** to return to single-shot
capture.

Immage saves the completed RAW under a unique filename in the original
destination. Direct transfer targets the computer, so check the destination for
your original RAW. Keep watching that folder to see the RAW enter the Library.
The main photo area briefly shows a review of the new capture and then returns
to live view or the active photo. Use **Capture review duration** to choose 3,
5, or 10 seconds in the session settings or, when shooting without a saved
session, in the **Session** card. During review, **Hold review** keeps the
capture visible, **Resume timer** restarts the countdown, **Dismiss review**
returns to the previous view, and **Open in editor** stops live view and opens
the captured RAW for editing. When **Film scanning** is turned on in the
**Session** card, capture review stays open until you choose an action and
keeps your work in the **Film scan** card inside **Tethering** so you do not
switch to the Negative panel and back:

- Without a named session, **Open in Negative** is the primary action.
- In a named session with no reference frame set yet, **Set as reference** is
  the primary action and opens the shot in the **Film scan** card so you can
  convert it, pick its film border and photo area, crop it, and click **Use as
  reference**.
- Once a reference frame is set, every later tethered shot arrives already
  converted and cropped (using the live-view crop guide if set, otherwise the
  reference frame's crop; clear the guide to use the reference crop). Capture
  review makes **Next frame** the primary action alongside **Open in Negative**
  and **Open in editor**, and notes **Not converted** if a shot could not be
  converted.

If you switch folders during
the shot, you can still return to the destination and open the saved RAW. If
Immage reports an uncertain capture or an unconfirmed release, check the camera
and destination folder before shooting again. Immage sends each shutter request
once.

The OM-1 Mark II Wi-Fi capture path was verified with firmware 1.00.

## Live view, focus, and framing

With the camera connected (over USB on macOS or Linux, or with the Wi-Fi pairing details)
and capture watch on, select **Start live view**
at the bottom of the **Tethering** panel. The main photo area displays the
camera feed and returns to the active photo when live view ends. The RGB
histogram above the cards shows the camera’s JPEG preview. The left triangle
shows shadow clipping and the right triangle shows highlight clipping. Press
**J** to toggle both clipping overlays on the feed, or click a triangle to
toggle its overlay individually. Shadows appear blue and highlights red. The
overlay uses the editor’s current RGB or luminance clipping mode. In RGB mode,
each triangle takes the color of the clipping channels. Hover over a triangle to
see the percentage of sampled preview pixels clipped at that end. The captured
RAW can have different headroom. The histogram holds its last reading when the
feed pauses.

The **Live view** group of the **Camera** card has icon buttons for magnifying
and for the crop guide; hold the pointer over one to see its name. Select the
crop icon (**Adjust crop guide**) to add a framing rectangle to live view. Drag
inside the rectangle to move it, or drag an edge or corner to resize it. Select
the check icon (**Done adjusting crop**) to leave the guide visible without the
drag handles, or the crossed-out crop icon (**Clear crop guide**) to remove it.
Immage uses the rectangle as an editable crop on new captures and saves the full
RAW. A named session remembers its crop guide when you resume it. Changing the
guide affects subsequent shots. When scanning film with a reference frame, the
live-view crop guide takes precedence over the reference crop; clear the guide
if you want shots to use the reference crop.

Click a subject in the full live view to select the nearest available autofocus
point and focus without taking a photo. The rectangle shows the selected point
after the camera confirms focus. Select **Half / AF-On** beside the shutter
button in the live-view footer to run autofocus without taking a photo, or use
the manual focus drive step buttons (`Near` / `Far` in small, medium, and large
steps) to adjust lens focus manually. Select the zoom icon (**Magnify live
view**) to inspect the last point you clicked, or the frame center if you have
not selected a point. While magnified, use **Focus at center** to focus on that
area or **Fit live view** to return to the full frame. **Review last capture**
in the same group reopens the most recent capture after review was dismissed.

The **Live view** group also turns the view to suit how the camera is mounted.
Select **Rotate live view 90 degrees** to turn the feed a quarter turn clockwise
and **Flip live view horizontally** to mirror it. The crop guide, focus
rectangle, focus clicks and photo overlay follow the turn, and Immage remembers
your choice. Rotating and flipping change only what you see; captures are not
changed. The crop guide cannot be adjusted while the view is rotated or
flipped, so return it to normal first.

Select **Show a library photo over live view** (the layers icon) to lay the
photo currently selected in the Library over the feed, for matching a framing
or lining up a repeat shot. The button is dimmed until a photo is selected.
Under the buttons, **Opacity** sets how strongly the photo shows, **Blend**
chooses how it mixes with the feed (Normal, Difference, Overlay, Lighten or
Darken; Difference shows what has moved), and **Split** limits the photo to the
right of a line you drag across the view. The photo does not take clicks, so
you can still select a focus point through it. Opacity, blend and split are
remembered. Select the button again to remove the overlay.

The **Grid** button draws a composition grid over the feed, with small ruler
ticks along the edges and a triangle where each line meets the frame. A
**Grid** list under the buttons chooses Thirds (the default), Golden ratio,
4 x 4, Diagonals (thirds with both diagonals) or Center cross. The grid follows
the view's rotation and flip, does not take clicks, and its state and type
are remembered. It is only on the live view, not on captured photos.

Select **Stop live view** to end the feed and restore the camera settings.
Changing the watched folder or closing the Tethering panel also ends live view.
Immage automatically attempts to restore saved settings from an interrupted
live-view session. If restoration fails, reconnect the camera and select
**Start live view** to retry recovery and open the feed. If you no longer want
Immage to restore the recorded values, select **Discard saved settings** and
confirm. Immage clears the record only after checking that the original camera
targets its card, with live view off and in its usual PC connection state.

## Saving and resuming shooting sessions

In the **Session** card, select **New session**, name the shoot, and choose a
writable local **Destination**. Set the **Filename pattern**, **Next sequence**,
and **Capture review duration**, then select **Save and resume**. Immage opens
the destination and starts watching for captures. Choose your connection (and pair
for Wi-Fi) in **Preferences → Tethering** to take direct photos.

Use one `{seq}` token in the pattern. Apart from the token, the pattern accepts
letters A–Z, digits, spaces, hyphens, and underscores. Immage adds `.ORF`. A
pattern of `Studio-{seq}` starting at 1 produces `Studio-0001.ORF`. Immage skips
occupied filenames and advances the sequence after saving the RAW. Starting
again with an earlier sequence also skips existing files.

After restarting Immage, open **Tethering**, select the saved session, and
choose **Resume session**. The **Session** card shows the active session and its
next filename. Under **Session options**, **Edit session** changes the session's
settings, and **Use as preset** copies the destination, pattern, and review
duration into a new named session with its own sequence starting at 1. **End
session** turns capture watch off and keeps the session available to resume. The
pattern and sequence apply to captures taken directly in Immage. Files delivered
by external tethering apps keep their original names.

While a session is active, a small counter above the shutter shows how many
frames you have taken since you started or resumed it, for example "24 frames".
Every frame of a timer, interval or bracketing sequence counts; a failed or
cancelled capture does not. The counter starts again at 0 each time you start
or resume the session and is not saved.

With **Film scanning** on, a named session can set a
[reference frame](negative.md#reuse-a-reference-conversion-across-a-roll) (a
converted, cropped shot with a picked film border and photo area) so every later
tethered shot in the session arrives converted and cropped. The **Session** card
shows the reference frame with **Open reference** and **Clear reference**, or
prompts you to set one. Older calibrations saved before reference frames still
work with **Apply roll calibration** on demand, but do not automatically
convert new tethered shots and must be replaced by setting a new reference.

## Watching a folder for captures

You can also use Immage to watch a folder for RAW files written by another
tethering application (such as OM Capture).

Open the destination folder in the Library, then select **Turn on** in the
**Capture watch** row of the **Session** card. When the row reads **Capture
watch on**, take a photo in your tethering app. New RAWs appear in the grid and
filmstrip as their data finishes arriving. The watch uses the original files in
the folder and keeps your current photo and selection.

The watch checks the open folder only. Files already present when the watch
starts, JPEGs, and subfolders are outside the watch. Select **Turn off**, switch
folders, or open search results to stop watching. An import already in progress
can finish in the catalog. This feature is available for folders opened from the
filesystem.

## Reporting a problem

If the camera stops answering, or a setting you change in the Camera card does
not take effect, choose **Help > Create Support Bundle…** straight away. The
bundle includes **tethering.log**, which lists what Immage asked the camera and
how the camera answered, with the time of each step. Note the time and the
setting you changed when you report it. See
[Support bundle](troubleshooting.md#support-bundle).

For an experimental USB camera, include the exact camera model, firmware,
operating system, Immage build, and the camera's USB mode. Say which controls
appeared and which ones worked. If shooting fails, check whether the shutter
fired and whether the camera saved a new photo before trying again. Include
what happened after reconnecting the camera. For live-view issues, report whether
the first frame appeared, which focus buttons worked, and whether the view
resumed after a shot.
