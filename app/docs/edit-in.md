# Edit In

Send photos to another application with **Edit In**. Use **DxO PureRAW** for
noise reduction and lens sharpening on raw photos, **Macro Studio** for
[focus stacking](#macro-studio-focus-stacking), **Helicon Focus** for
[focus stacking on Windows and macOS](#stack-a-focus-bracket-in-helicon-focus), or
**PhotoCraft** for [layered editing](#open-photos-as-layers-in-photocraft).

The returned file appears beside its original. For PureRAW, Immage can switch
off corrections PureRAW has already made.

<a id="setting-it-up"></a>
<a id="set-up-an-editor"></a>

## Add a program

1. In **Preferences › Plugins**, click **+ Add Program**.
2. Select a program from the list or use **Other…** to locate it on disk.
3. Review the recognized preset or choose **Raster Editor**, **RAW
   Preprocessor**, **Focus Stacker**, or **Generic** for a custom app.
4. Click **Add** followed by the program's name. The program appears in
   **Edit In** right away.

Immage saves the program and its settings when you quit and reopen the app.
Use **Choose…** beside **Application** on the program's card to select a
different copy later. Changing **Processing strategy** on a custom card
resets the options and **Default action** to their initial values.
Click **Preview Edit In ›** in any program card header to open the chooser
with sample photos. **Remove** takes the program out of the menu.

Use the **Default action** drop-down to choose **Ask every time** or an
offered action. In **Edit In**, an ellipsis (…)
marks a program that opens the chooser for the selection. The hint beside
each program shows its action, whether it asks, or why it is unavailable.

On Windows, the list includes applications registered with Windows.
On Linux, the list includes applications whose desktop launcher gives a full path to the executable.
Use **Other…** to locate other applications.

## Set up a custom editor

Choose **Raster Editor** for a pixel editor. **Copy format** sets the format of
rendered copies with your Immage adjustments. Choose **16-bit TIFF**,
**8-bit TIFF**, or **PSD**. **Several photos** lets you open photos separately
or render them as layers in one document beside the first photo. **Edit a
Copy** sends a byte-for-byte TIFF copy, and **Can save back to original**
adds **Edit Original** for writable, unshared TIFFs. Both of these modes
require separate delivery when you select several photos.

Choose **Generic** for another app that opens photos. With **Sends** set to
**Original file**, **Edit a Copy** duplicates the source file in its original
format. Choose a TIFF or PSD format to also offer a rendered copy with your
Immage adjustments. Use **Several photos** to send each file on its own or
pass them all together. **Can save back to original** adds **Edit Original**
for writable, unshared raster files at their original paths.

Both strategies start with **Ask every time**. Set **Default action** to run
an offered mode directly. Hold **Option** or **Alt** to open the chooser.
If the default is unavailable, the chooser opens and explains why. Use
**Choose what the chooser offers** to hide actions you don’t use.
Copy modes need write access to each destination folder. If a layered TIFF or
PSD exceeds the format or memory limit, choose fewer or smaller photos.

## Set up a custom focus stacker

Choose **Focus Stacker** and select at least two photos before opening
**Edit In**. Choose **RAWs** for unmodified source RAWs or **16-bit TIFFs**
for rendered copies with your Immage edits. **16-bit TIFFs go** sets
where Immage writes those copies. If you choose **Beside each photo**, every
source folder must be writable. **Temporary folder** keeps the copies in
Immage’s cache. Immage removes temporary copies at least seven days old when
it starts or when you send another stack to a temporary folder. Save your
composite beside the first frame. Zerene Stacker receives 16-bit TIFFs.

Turn on **Background Auto DNG** only for an app that supports the Helicon
Focus command-line arguments `-silent -i <file-list> -save:<output.dng>`.
Auto DNG saves a composite beside the first frame. **Default action**
starts at **Ask every time**. Hold **Option** or **Alt** to open the chooser
when you have a saved default. Use **Choose what the chooser offers** to
hide modes you never use.

## Set up a custom RAW preprocessor

Leave **Results folder** empty if the external app saves DNGs beside each RAW
or in its **DxO** subfolder. For another destination, set the same folder in
the external app and under **Results folder**.
Start each DNG’s filename with the stem of the RAW you sent. Separate any
suffix with punctuation or a space. For example, a result for `DSC04812.ARW`
can be `DSC04812-Processed.dng`.

The **Default action** starts at **Ask every time**. Turn on **Offer
Process a RAW Copy** if you want an option to send a byte copy beside the
original and keep the returned DNG under the copy's name. Select RAW photos
and open the custom program from **Edit In**. Use **Choose what the chooser
offers** to manage the available actions.

<a id="setting-up-dxo-pureraw"></a>

## Set up DxO PureRAW

1. [Add DxO PureRAW](#add-a-program).
2. In PureRAW, set it to save **DNG** files.
3. Leave **Results folder** empty if PureRAW saves to a "DxO" folder beside
   the photo, or directly beside the photo. Otherwise set **Results folder**
   to the same destination you use in PureRAW.
4. Choose what to switch off on a returned file, the first time it opens:
   - **Turn off lens corrections**: on, as PureRAW has corrected the lens
   - **Turn off noise reduction**: on, as PureRAW has removed the noise
   - **Turn off sharpening**: off; turn it on if PureRAW's lens sharpness
     was on

The DxO PureRAW card uses the **RAW Preprocessor** strategy. **Name** sets
what the Edit In menu calls it. **Default action** lets you choose **Process
Original RAW**, **Process a RAW Copy**, or **Ask every time**. Turn off
**Offer Process a RAW Copy** to hide the copy action. If it was your default,
Immage switches the setting to **Ask every time**. Immage saves these settings
when you change them.

<!-- screenshot: Preferences > Plugins with one DxO PureRAW card, application found -->

## Customize a preset

In **Preferences › Plugins**, open **Choose what the chooser offers** on
the PhotoCraft, Helicon Focus, Macro Studio, or DxO PureRAW card. Turn off
the modes you want to hide. At least one mode stays on. If you hide the
default, Immage switches to **Ask every time**.

**Customized** appears in the card heading when its settings differ from
the preset. Click **Reset to preset** to restore the preset’s settings and
offered modes while keeping the selected application. Changes apply
immediately and carry over when you quit and reopen Immage.

<a id="sending-photos"></a>

## Send photos to an editor

Select one or more RAW photos, right-click, and choose **Edit In › DxO PureRAW…**.
By default, Immage sends the original RAWs immediately. Hold **⌥ Option**
to open **Process in DxO PureRAW** with your default selected when it can run.
Set **Default action** to **Ask every time** to open the chooser on every
handoff. If the saved action can’t run, the chooser opens and explains why.

- **Process Original RAW** sends the RAW to PureRAW. PureRAW reads the original
  and saves a separate DNG.
- **Process a RAW Copy** duplicates each RAW beside its original with a unique
  suffix starting at `-1`. PureRAW names the DNG after the copy. Immage groups
  the copy and DNG beside the original in the default folder order.

Immage sends each source file once when you select its virtual copies. Every
results folder must be writable. **Process a RAW Copy** also needs write
access to each original’s folder. Immage checks again when you click
**Process**. If permissions changed, the chooser stays open and shows which
actions are available.

While PureRAW works, a banner reads **Waiting for DxO PureRAW · 1 of 3
back…**, with **Stop waiting**. You can keep editing meanwhile.

## What comes back

As each DNG is saved, it appears in the filmstrip beside its raw. The first
one opens. The first time each opens, the corrections you chose are
switched off, and the History card shows it, for example
**DxO PureRAW: lens corrections, noise reduction off**. After that it is a
photo like any other.

Immage stops waiting when every photo is back, when you click **Stop
waiting**, or after three hours.

For saves outside an Edit In handoff, reopen the photo to see the new preview
and refresh the folder to update its thumbnail.

After an external editor finishes writing a photo beside the source, Immage
adds it to the Library and filmstrip. The result uses its own thumbnail and
photo information. In the default folder order, TIFF and DNG results that
Immage tracks from Edit In appear after their original in a consistent order
in local folders. A PhotoCraft Save As TIFF also groups with its source
when you add `-Edit` to the filename and keep the same folder and extension.
They keep that position when you refresh the folder or restart Immage.
After a PhotoCraft handoff, Immage watches the folder for
up to three hours and picks up later saves during that time.

<a id="when-edit-in-is-grayed-out"></a>

## When an Edit In action is unavailable

| Reason shown | Why |
| --- | --- |
| **choose its application in Preferences** | Immage couldn't find the editor. Set **Application**. |
| **raw files only** | PureRAW, Macro Studio's **Raws**, and Helicon Focus's **RAWs** and **Auto DNG** take RAW files. |
| **select at least 2 photos** | Macro Studio and Helicon Focus stack two or more photos. |
| **select distinct RAW files, not virtual copies** | Helicon Focus's **RAWs** and **Auto DNG** take each RAW file once. Select the originals, or use **16-bit TIFFs** to stack virtual copies. |
| **only photos on this computer** | An Immich result that hasn't been opened or downloaded yet. |

## Macro Studio: focus stacking

[Macro Studio](https://macrostudio.pro) merges a focus bracket, the same
subject shot at a run of focus distances, into one photo sharp from front
to back. Immage hands it the bracket and takes back the stack.

**If you've used another editor:** this is the same handoff Macro
Studio's plugins for other editors use: the stack opens in Macro Studio
for you to check and retouch, and comes back when you save it there.

<span id="setting-it-up-1"></span>

### Set up Macro Studio

1. [Add Macro Studio](#add-a-program).
2. Use **Name** to change the entry in **Edit In**. The preset uses the
   **Focus Stacker** processing strategy.
3. Set **Look** to **Natural** to leave the stack as it is, **Enhanced** to
   sharpen it and add clarity, or **Default** to use Macro Studio's own setting.
4. Set **Default action** to **RAWs**, **16-bit TIFFs**, or **Ask every time**.
   Existing Send settings carry over. Immage always writes the rendered
   16-bit TIFFs beside their source photos.

### Stacking

Select at least two frames from different source files. Right-click and
choose **Edit In › Macro Studio…**. Hold **⌥ Option** to open the
chooser when you have a saved default. If the default cannot run, Immage
opens the chooser and explains why. You can then select an available action.

- **Raws** sends the original files without Immage edits and requires
  write access to the first frame's folder.
- **16-bit TIFFs** renders the Immage edits into **-Edit** TIFFs beside
  each source. It also accepts photos in other formats. Every source
  folder must be writable. Very saturated colors can clip.

Immage checks the selection again when you click **Stack**. If the job
cannot start, the chooser stays open and explains what changed. Rendered
TIFFs appear beside their sources in the default library order.
Once Macro Studio starts, **Waiting for Macro Studio…** appears while you
continue editing.

Save the stack in Macro Studio, as DNG for the most latitude. It appears
in the filmstrip beside the first frame, named after it
(**P1010001-stacked.dng**), and opens. A stack made from raws starts
with the defaults a new raw gets. Saved again, it comes back again.

A stack saved after Immage stopped waiting, or while Immage was closed,
comes back the next time its folder is shown. Immage stops waiting when
the stack is saved or closed in Macro Studio, when you click **Stop
waiting**, or if Macro Studio doesn't start or stops responding.


The first returned result opens automatically when **Open generated photos**
is enabled in Preferences › General › Workspace. Turn it off to keep editing
the current photo and open the result from its completion notification.

## Stack a focus bracket in Helicon Focus

Install Helicon Focus on Windows or macOS. [Download Helicon Focus](https://www.heliconsoft.com/software-downloads/)

1. [Add Helicon Focus](#add-a-program). If Immage doesn't find it, use
   **Other…** to select the app on macOS or `HeliconFocus.exe` on Windows.
2. Select at least two photos from one focus bracket. Right-click and choose
   **Edit In › Helicon Focus…**. With **Ask every time**, choose how to
   send the bracket, then click **Stack**.
   - **RAWs** opens the original RAW files in Helicon Focus.
     Choose a rendering method and adjust the stack there. Save as DNG to
     develop the composite as a RAW in Immage.
   - **16-bit TIFFs** renders the photos in Linear ProPhoto
     RGB with their Immage edits and opens those TIFFs in Helicon Focus.
     Choose your rendering settings and save the composite as a TIFF.
   - **Auto DNG** uses Helicon Focus's current settings to
     stack the original RAW files in the background. Immage saves the
     result beside the first photo with `-Helicon.dng` in its name.
   The chooser checks the first photo's folder again when you click
   **Stack**. Every mode needs that folder to be writable so it can hold the
   composite. If the destination is read-only, mount its volume with write
   access or copy the photos to a writable local folder and open them there.
   **RAWs** and **Auto DNG** need distinct RAW originals.
   **16-bit TIFFs** accepts virtual copies and other photo formats.
3. For either interactive option, Helicon Focus defaults to saving in the
   first photo's folder. Immage lists each finished composite beside the first
   photo in the default capture-time order.
   Quit the Helicon Focus session when you are ready to send another bracket.
   If you save the composite next to the 16-bit TIFFs instead, Immage moves
   it to the first photo's folder when you quit Helicon Focus.

Use **Default action** on the Helicon Focus card to start an eligible mode
straight away. Hold **⌥ Option** while choosing **Edit In › Helicon Focus…**
to open the chooser. If the default is unavailable, the chooser explains
why and waits for you to choose. Use **Background Auto DNG** to control
whether Immage can run Auto DNG. It is on by default.

Under **16-bit TIFFs go**, choose **Temporary folder** to stage all inputs
together, or **Beside each photo** to stage them in their source folders.
**Beside each photo** requires every source folder to be writable. Immage
removes the staged TIFF inputs after the handoff. The composite goes beside
the first photo in either case.

DNG output requires Helicon Focus Pro, Adobe DNG Converter, and the
Raw-in-DNG-out loader. [Helicon Focus RAW requirements](https://www.heliconsoft.com/focus/help9/english/HeliconFocus.html#processing-of-raw-files)

Select the composite in Immage and choose **Edit In › PhotoCraft** to continue
editing it there.

## Open photos as layers in PhotoCraft

Install a version of PhotoCraft that includes `photocraft-cli` and supports
**Load Files into Stack**.
[PhotoCraft downloads](https://github.com/storytold/photocraft/releases)

1. [Add PhotoCraft](#add-a-program). PhotoCraft uses the **Raster Editor** preset.
   If Immage doesn't find PhotoCraft, use **Other…**.
   On macOS, select **PhotoCraft.app**. On Windows, select `photocraft.exe`
   in the same folder as `photocraft-cli.exe`. On Linux, select the executable
   PhotoCraft AppImage with its original filename, or select `photocraft` in the
   same folder as `photocraft-cli`.
2. Select one or more photos in the filmstrip or Library grid.
3. Right-click the selection and choose **Edit In › PhotoCraft**.

The **Edit in PhotoCraft** chooser offers three actions for a single local TIFF:

- **Edit a Copy with Immage Adjustments** renders your adjustments into a new
  document with one pixel layer.
- **Edit a Copy** keeps the TIFF's layers and embedded metadata. It starts
  without your Immage edits or masks. The duplicate has the same file size as
  the source. On supported volumes, the copy can initially share disk blocks
  with the source.
- **Edit Original** opens the TIFF itself. Saving in PhotoCraft overwrites it.
  This option requires a writable TIFF. Immage must
  also confirm that no other versions use the TIFF. Select the TIFF at its
  original path. TIFFs with hard links and TIFFs opened through symbolic
  links can be copied. When the save finishes,
  Immage updates the open preview, thumbnail, and photo information, including
  any changes to the TIFF's dimensions and EXIF.

A read-only TIFF in a writable folder can still be copied. If the folder is
read-only, the chooser disables both copy options and focuses **Cancel**.
If the TIFF is still writable, you can explicitly select **Edit Original**.
On a read-only volume every option is disabled. Mount the volume with write
access or copy the photos to a writable folder.

The chooser stays open while Immage checks again and starts PhotoCraft. If
the folder becomes read-only or the original becomes shared, an alert
explains what changed. Focus moves to the first available option or to
**Cancel** if every option is unavailable.

For a single local RAW, the chooser offers **Open as Layers with Immage
Adjustments**. Use the arrow keys to move through enabled choices. Home and
End jump to the first or last enabled choice. Tab moves between the selected
choice, **Cancel**, and **Edit**. Press Enter to confirm or Escape to cancel.

Set **Default action** on the PhotoCraft card to run an action immediately
when it can run on a single RAW or TIFF. The chooser opens for several photos. **Ask every time** opens the chooser with
the rendered mode selected. If the default is unavailable, the chooser
explains why and waits for you to confirm. Hold **⌥ Option** while choosing
**Edit In › PhotoCraft** to open the chooser even when the default can run.
Use **Remove** on the card to remove PhotoCraft from the Edit In menu.

With multiple photos, the chooser offers **Open as Layers with Immage
Adjustments**. The chips name the selected photos. The banners name and count
shared and read-only files. Only the first photo’s folder needs write access.
Immage renders each photo or virtual copy as a separate layer at full
resolution in 16-bit linear ProPhoto RGB. Single photos in other formats
use the rendered workflow and open the chooser when a .psb is needed.

Copies go beside the first source photo, with names such as
`P1010001-Edit.tif` and `P1010001-Edit-1.tif`. Rendered documents use
ZIP-compressed layered TIFF up to an estimated 2 GiB. Above that estimate,
the chooser marks the rendered action with a **.psb** tag and explains what
will happen. It asks you to confirm even if you saved that action as the
default. The chooser also offers PSB if PhotoCraft can’t write the layered
TIFF. Immage can’t display the PSB result. To bring it back into Immage,
save a flattened 16-bit TIFF from PhotoCraft beside the source.

Immage shows the new TIFF in the folder and offers **Open** in the activity
line. Use **Save** in PhotoCraft to update the document. If the TIFF is
already open in Immage, switch to another photo and back to see the
updated composite.

When you **Edit Original**, Immage keeps the XMP and mask files. Tone and
color adjustments reapply to the new composite. If you crop, rotate, or
resize the canvas in PhotoCraft, check the crop, spots, and masks in Immage.
AI masks can go stale when the content changes. Redo them as needed.
