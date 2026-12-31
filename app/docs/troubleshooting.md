# Troubleshooting and reporting issues

Use the [GitHub bug report form](https://github.com/Rhettus/immage/issues/new?template=bug_report.yml)
to report a problem.
Search [existing issues](https://github.com/Rhettus/immage/issues) first; if someone
has reported the same problem, add your details there.

## Suggesting a feature

Use the [feature request form](https://github.com/Rhettus/immage/issues/new?template=feature_request.yml)
to suggest an improvement. Search existing issues first and add your use case
to an existing request when it matches your idea. Describe the problem, your
proposed change, and how it would benefit Immage users.

Requests are reviewed for their benefit to Immage and prioritized accordingly.
Submitting a request does not guarantee inclusion or an implementation timeline.

## What to include in a bug report

- [ ] **Immage version and build commit** from **Preferences → About**.
- [ ] **What you were doing** when the problem happened: the photo or folder
  you opened, the tool or control you used, and the steps leading up to it.
- [ ] **Expected and actual behavior**, including exact error messages,
  how often it happens, and the approximate time of the problem.
- [ ] **Operating system and version**. On Linux, include the distribution,
  desktop environment (such as GNOME or KDE Plasma), and Wayland or X11 session.
- [ ] **Screenshots** for interface problems, including display scaling and
  the control involved.
- [ ] **GUI benchmark JSON** for performance problems (instructions below).
- [ ] **engine.log** for crashes (instructions below).

The easiest way to gather the last three is a [support bundle](#support-bundle).

Report the problem even if you cannot collect all this information. Say which
diagnostics are unavailable and why. Logs and benchmark reports may contain
local file paths and machine details; review attachments before posting them
publicly. Share photos or sidecars only if you are comfortable making them public.

## Performance problems

Describe what feels slow and roughly how long it takes. Include your CPU, GPU,
RAM, display scaling, and relevant **Preferences → Performance** settings.

1. Open a copy of a photo that shows the problem.
2. Open **Preferences → Performance → Measuring → GUI benchmark → Run**.
3. Wait for it to finish and attach the JSON report from the path shown in
   the status bar. Installed builds save reports in the app data folder's
   `benchmarks` folder, beside `engine.log` (locations below).

The benchmark moves sliders and zooms the photo. Sliders return to their starting
values, but benchmark moves can add history, so use a copy. For comparisons,
keep the same photo, window size, display scaling and preview settings, and
identify the app version and settings used for each report.

See [Performance preferences](preferences.md#performance) for settings and
Linux launch and rendering troubleshooting. If the benchmark fails, include its
error and describe the slow action instead.

### Is the graphics card used?

**Preferences → Performance → GPU → Edit on the GPU** names the graphics
card photo processing runs on, or says that none was found and the CPU is
used. The **AI upscaling** row below it is only about AI upscaling at export.
On Linux it is always empty, because AI runs on the CPU there; that does not
mean the graphics card is missing. If **Edit on the GPU** finds no card on
Linux, install your card's OpenCL driver (see
[Performance preferences](preferences.md#performance)) and restart Immage.

### The engine keeps restarting

Some graphics drivers stop Immage's engine when a graphics card takes too long
on a large photo. This happens with some AMD graphics cards in Intel Macs.

On macOS and Linux, Immage then starts the engine again on the CPU and shows
**The graphics driver stopped the engine. Immage now edits on the CPU until you
quit and reopen Immage.** Editing and exports are slower on the CPU, but the
engine no longer stops. The next time you open Immage, it uses the graphics
card again. **Preferences → Performance → GPU** shows why the graphics card is
off.

Turning off **Edit on the GPU** does not prevent this: Immage still uses the
graphics card for exports and for rendering the whole photo in the background.
If the engine stops again after every start, create a
[support bundle](#support-bundle) and report it.

If the engine stops answering instead of restarting, use the restart button in
the message that appears.

### The window stops responding on Linux with NVIDIA

With an NVIDIA graphics card, Immage's window could stop responding after a
long session, though it could still be closed. Immage now draws the window's
pictures on the processor on these systems, which avoids it. To draw them on
the graphics card again, start Immage with
`WEBKIT_SKIA_ENABLE_CPU_RENDERING=0`. If the window still stops responding,
create a [support bundle](#support-bundle) and report it.

## An edit is not saved

Immage saves each edit beside the photo. If it cannot, **Edits are not being
saved** appears under the photo with the reason. Common causes are a full disk, a
read-only folder and a network drive that is not connected.

1. Fix the cause. For example, free some space or connect the drive.
2. Make another edit, or open another photo. Immage saves all your edits again.

If the save still fails when you open another photo, Immage asks what to do:

- **Stay on this photo** keeps the photo open, with your edit.
- **Leave without saving** opens the other photo. You can lose the edit.

## Support bundle

**Help > Create Support Bundle…** collects what a bug report needs into one
.zip file. The same button appears beside the "the engine exited" message and
the "The engine keeps stopping" notice.

The bundle holds:

- **engine.log**, the whole log of the photo engine;
- **tethering.log**: what Immage asked a tethered camera and what the camera
  answered, kept beside engine.log;
- **system.json**: Immage's version and build, the darktable version, an
  anonymous computer id, the operating system, processor, memory, graphics
  and OpenCL details;
- **preferences.json**: the preferences you have set;
- **benchmark.json**, only when you add a GUI benchmark report with
  **Add GUI Benchmark Report…** (pick one from the GUI benchmark folder).

Before anything is saved, Immage replaces private information with
placeholders: your user and computer names (`<user>`, `<host>`), your home
folder (`~`), folder and photo names (`folder-1`, `photo-1.ARW`), email
addresses, web addresses with credentials or private hosts, serial numbers and
other paths in user folders and on other drives. The same name always gets the
same placeholder, so the log still reads sensibly. Timestamps are left alone.
Your creator and copyright texts, keywords, saved filters, shooting sessions and
the names you gave to presets are left out of **preferences.json**.

The dialog shows the text of each file and how many replacements were made.
Click a line to leave it out of the bundle (it is struck through; click again to
bring it back), or Shift-click to leave out a range. **Save…** asks where to
put the file, named `immage-support-<date>.zip`. Nothing is uploaded; attach
the file to your issue yourself. Check the text before you save: the
replacement finds what it can, and you decide what is shared.

## Resetting settings

To start Immage with default settings, quit Immage and move `settings.json`
out of the app data folder (see
[Where settings are kept](preferences.md#where-settings-are-kept)), then start
Immage again. Keep the moved file if you may want those settings back: put it
back, with Immage closed, to restore them. Your photos and their edits are not
affected. To keep your settings first, use Preferences > General > **Backup**;
a restore keeps copies of what it replaces in the `backups` folder of the app
data folder, so you can undo it.

## Crashes

Attach **engine.log** and describe the last action before the crash, the time,
and whether the whole app closed or the photo engine stopped responding.
Collect the log promptly: it survives restarts, but is reset on engine startup
once it exceeds 5 MB. It may not explain every application crash; still report
what happened if it is missing or has no relevant error.

For installed builds:

| Platform | Log location | How to open the folder |
| --- | --- | --- |
| Linux | `~/.local/share/app.immage/engine.log` | Open `~/.local/share/app.immage` in your file manager. If `XDG_DATA_HOME` is set, use `$XDG_DATA_HOME/app.immage` instead. |
| macOS | `~/Library/Application Support/app.immage/engine.log` | In Finder, choose **Go → Go to Folder** and paste `~/Library/Application Support/app.immage`. |
| Windows | `%APPDATA%\app.immage\engine.log` | Paste `%APPDATA%\app.immage` into File Explorer's address bar. |

Development builds keep the log at `build/app-runtime/engine.log` and GUI
benchmark reports in `benchmarking/results/gui`, relative to the checkout.

## Something went wrong

If part of Immage fails, the window shows **Something went wrong** instead of
going blank.

1. Select **Copy details** and paste the text into your bug report.
2. Select **Reload** to keep working. Your edits are kept, because Immage saves
   them as you work.

Immage also writes the error to **webview.log**, in the same folder as
**engine.log** (see [Crashes](#crashes)).

## The engine stops or does not answer

Immage restarts the photo engine if it stops and tries to reopen the folder,
search and photo you were using. The reopened photo uses its last saved edit;
recent changes that were not saved may be lost. Undo history is cleared, and
running exports fail. Export holds and printer profiles added during the session
must be set up again.

If the engine stops again while reopening the same photo, Immage leaves it
closed. Check the file, then open it yourself. If the engine keeps stopping,
restart Immage and attach **engine.log** as described in [Crashes](#crashes).

If Immage says **The engine is not answering**, choose **Wait** to keep waiting
for work to finish. Choose **Restart** only if the engine appears stuck; it
reopens the last saved photo, and running exports fail.
