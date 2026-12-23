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
2. Select a program or use **Other…** to locate it on disk.
3. Review the preset or choose **Raster Editor**, **RAW Preprocessor**,
   **Focus Stacker**, or **Generic**.
4. Click **Add** and the program's name at the bottom of the panel. The
   program appears under **External programs**.

Selecting a program does not add it until you click **Add**. After that,
Immage saves each change as you make it. Use **Choose…** beside **Application** to
change the path. Changing **Processing strategy** resets options and
**Default action**. Click **Preview Edit In ›** in any header to test with
sample photos. **Remove** deletes the entry.

Use **Default action** to choose an action or **Ask every time**. An ellipsis
(…) marks programs opening the chooser. The hint shows the action, status,
or unavailability reason.

## Set up a custom editor

- **Raster Editor**: Choose **16-bit TIFF**, **8-bit TIFF**, or **PSD**.
  **Several photos** opens separately or as layers. **Edit a Copy** sends a
  TIFF copy; **Can save back to original** adds **Edit Original** for writable
  TIFFs.
- **Generic**: Choose **Original file**, TIFF, or PSD. **Several photos** sends
  individually or together. **Can save back to original** adds **Edit Original**
  for writable raster files.

Hold **Option** or **Alt** to open the chooser. Use **Choose what the chooser
offers** to hide unused actions. Copy modes require write access to destination
folders.

## Set up a custom focus stacker

Choose **Focus Stacker** and select at least two photos.
- **Inputs**: **RAWs** (unmodified source RAWs) or **16-bit TIFFs** (rendered copies).
- **16-bit TIFFs go**: **Beside each photo** (requires writable source folders)
  or **Temporary folder** (removed after 7 days or restart).
- **Background Auto DNG**: For apps supporting Helicon Focus command-line arguments.

Hold **Option** or **Alt** to open the chooser. Use **Choose what the chooser
offers** to hide unused modes.

## Set up a custom RAW preprocessor

Leave **Results folder** empty if the app saves DNGs beside RAWs or in its **DxO**
subfolder; otherwise match the app's destination. Name DNG files starting with
the RAW stem plus any suffix (e.g., `DSC04812-Processed.dng`).

Turn on **Offer Process a RAW Copy** to send a byte copy beside the original.

<a id="setting-up-dxo-pureraw"></a>

## Set up DxO PureRAW

1. [Add DxO PureRAW](#add-a-program).
2. Set PureRAW to save **DNG** files.
3. Leave **Results folder** empty for default saving, or match PureRAW's folder.
4. Choose corrections to switch off on the returned file:
   - **Turn off lens corrections**: on
   - **Turn off noise reduction**: on
   - **Turn off sharpening**: off (or on if PureRAW sharpness was active)

**Default action** offers **Process Original RAW**, **Process a RAW Copy**, or
**Ask every time**.

<!-- screenshot: Preferences > Plugins with one DxO PureRAW card, application found -->

## Customize a preset

In **Preferences › Plugins**, open **Choose what the chooser offers** on any card
to toggle modes. Hiding the default switches to **Ask every time**.

**Customized** appears when settings differ from the preset. Click **Reset to
preset** to restore defaults while keeping the selected app.

<a id="sending-photos"></a>

## Send photos to an editor

Select RAW photos, right-click, and choose **Edit In › DxO PureRAW…**. By default,
Immage sends originals immediately. Hold **⌥ Option** to open the chooser.

- **Process Original RAW**: Sends raw to PureRAW for a separate DNG.
- **Process a RAW Copy**: Duplicates RAW beside original with `-1` suffix;
  PureRAW names DNG after the copy.

While PureRAW works, a banner reads **Waiting for DxO PureRAW · 1 of 3 back…**
with **Stop waiting**.

## What comes back

Returned DNGs appear in the filmstrip beside their raw and open automatically.
Corrections are switched off on first open and noted in the History card.

Immage stops waiting when all photos return, when you click **Stop waiting**, or
after three hours. TIFF and DNG results appear after their original in local
folders.

<a id="when-edit-in-is-grayed-out"></a>

## When an Edit In action is unavailable

| Reason shown | Why |
| --- | --- |
| **choose its application in Preferences** | Immage couldn't find the editor. Set **Application**. |
| **raw files only** | PureRAW, Macro Studio's **Raws**, and Helicon Focus take RAW files. |
| **select at least 2 photos** | Macro Studio and Helicon Focus stack multiple photos. |
| **select distinct RAW files, not virtual copies** | Helicon Focus requires original RAWs for RAW/Auto DNG modes. |
| **only photos on this computer** | Unopened or un downloaded Immich results. |

## Macro Studio: focus stacking

[Macro Studio](https://macrostudio.pro) merges a focus bracket into one sharp photo.

<span id="setting-it-up-1"></span>

### Set up Macro Studio

1. [Add Macro Studio](#add-a-program).
2. Set **Look** to **Natural**, **Enhanced**, or **Default**.
3. Set **Default action** to **RAWs**, **16-bit TIFFs**, or **Ask every time**.
   Rendered TIFFs are saved beside source photos.

### Stacking

Select at least two frames, right-click, and choose **Edit In › Macro Studio…**.
Hold **⌥ Option** to open the chooser.

- **Raws**: Sends original files without edits.
- **16-bit TIFFs**: Renders Immage edits into **-Edit** TIFFs.

Save the stack in Macro Studio as DNG. It appears in the filmstrip beside the
first frame (`P1010001-stacked.dng`).

## Stack a focus bracket in Helicon Focus

Install Helicon Focus on Windows or macOS. [Download Helicon Focus](https://www.heliconsoft.com/software-downloads/)

1. [Add Helicon Focus](#add-a-program). Use **Other…** if needed.
2. Select at least two photos from a bracket, right-click, and choose
   **Edit In › Helicon Focus…**.
   - **RAWs**: Opens original RAWs; save as DNG.
   - **16-bit TIFFs**: Renders Linear ProPhoto RGB TIFFs; save as TIFF.
   - **Auto DNG**: Background stacking yielding `-Helicon.dng`.
3. Quit the Helicon Focus session when done.

Use **Background Auto DNG** to control background processing. Under
**16-bit TIFFs go**, choose **Temporary folder** or **Beside each photo**.

DNG output requires Helicon Focus Pro, Adobe DNG Converter, and the
Raw-in-DNG-out loader. [Helicon Focus RAW requirements](https://www.heliconsoft.com/focus/help9/english/HeliconFocus.html#processing-of-raw-files)

## Open photos as layers in PhotoCraft

Install PhotoCraft with `photocraft-cli`.
[PhotoCraft downloads](https://github.com/storytold/photocraft/releases)

1. [Add PhotoCraft](#add-a-program) using the **Raster Editor** preset. Use
   **Other…** to locate the app if needed.
2. Select photos and right-click to choose **Edit In › PhotoCraft**.

### Single photo actions
- **Edit a Copy with Immage Adjustments**: Renders adjustments into a new document.
- **Edit a Copy**: Keeps layers and metadata without Immage edits.
- **Edit Original**: Opens the TIFF directly; saving overwrites it.

### Multiple photos
Select multiple photos for **Open as Layers with Immage Adjustments**. Copies
go beside the first source photo (`P1010001-Edit.tif`). Large documents use PSB.
Save in PhotoCraft to update the document in Immage.
