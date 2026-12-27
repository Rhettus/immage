# Use Immage from the command line

Export photos with your presets, and save and restore the same backups as
**Preferences › General › Backup**, from a terminal or a script. No Immage
window opens. The same command also connects an
[AI assistant](ai-assistant.md) that edits photos for you.

## Start the command

| System | Command |
| --- | --- |
| Linux | The path of your AppImage, such as `./Immage.AppImage` |
| macOS | `/Applications/Immage.app/Contents/MacOS/immage` |
| Windows | `immage-cli.exe` in the Immage installation folder |

The examples below use `immage`. Replace it with the command for your system.

## Export photos with a preset

Export a folder of photos as JPEG files with one of your editing presets.

1. Find the name of the preset:

   ```sh
   immage presets list
   ```

   Each line shows a preset's group and name, then its ID.
2. Run `immage process` with the photos, a folder for the files, and the preset:

   ```sh
   immage process ~/Pictures/Trip --out ~/Exports/Trip --preset "B&W Contrast"
   ```

3. Check the reply. It shows each file that was saved, then a count of the
   photos saved, skipped and failed.

Your photos, and the edits saved with them, stay as they are. Immage starts
from the edit a photo already has. A photo that you never edited first gets the
new-photo settings from **Preferences**, as when you open it in Immage. Then the
preset is applied. Add `--no-defaults` to leave out the new-photo settings.

A preset is applied as **Editing Presets** applies it to photos in the grid. Its
lens and metadata settings are not applied. A preset made for raw files only
does not change JPEG or other non-raw photos. Immage still saves those photos,
and shows a warning for each one.

The files are JPEG, quality 90, sRGB, at full size, unless you choose otherwise.
For example, `--format tiff --bpp 16` saves 16-bit TIFF files, and
`--long-edge 2048` makes the long edge 2048 pixels. To export one photo to a
file name of your own, give the name with `--out`, such as
`--out ~/Exports/cover.jpg`.

## Export with an export preset

Use the format, size, frame and file names of a preset from the **Export**
dialog.

1. Find the name of the export preset:

   ```sh
   immage presets list --export
   ```

   Each line shows a preset's name, then its ID.
2. Run `immage process` with `--export-preset`:

   ```sh
   immage process ~/Pictures/Trip --out ~/Exports/Trip --export-preset "Web 2048"
   ```

The files get the preset's format, quality, bit depth, color space, size,
borders, lines and text, file names and metadata choices. The options you type
replace the preset's settings. For example, `--long-edge 1024` makes smaller
files than the preset. `--out` always decides where the files go, so the
preset's folder and Immich album are not used. A file name given with `--out`
replaces the preset's file names.

The command line does not upscale photos. A preset that upscales exports the
photos at their own size, and Immage shows a warning. Keywords in the preset
are added to the exported files only, not to your original photos.

You can use `--preset` and `--export-preset` together: one sets the edit, the
other sets the exported file.

You can export while Immage is open. The export is then slower, because Immage
and the export share the computer's graphics memory.

## Save the edit with the photos

Usually `process` changes only the exported files. To keep the edit, so that
Immage shows it the next time you open the photo:

1. Quit Immage.
2. Add `--save-edits`:

   ```sh
   immage process ~/Pictures/Trip --out ~/Exports/Trip --preset "B&W Contrast" --save-edits
   ```

Immage writes the edit to the photo's XMP file, as when you edit the photo in
Immage. Keep Immage closed until the command has finished.

## Use the edit of another photo

To export photos with the edit saved for another photo, give that photo's XMP
file with `--xmp`. The edit replaces the photos' own edits in the exported
files. Each photo keeps its own rating, title and keywords:

```sh
immage process ~/Pictures/Trip --out ~/Exports/Trip --xmp ~/Pictures/Best.ORF.xmp
```

To also save this edit to the photos' XMP files, add `--save-edits`. Their own
edits are then replaced.

A photo with [AI Denoise in place](adjustments.md#denoise-in-place) on is denoised
in the file. If Immage has not prepared that photo yet, `process` prepares it
first, which can take several minutes a photo. A preset that turns the edit on
is refused until you select **In place** in Immage's
Preferences. Immage and `process` share prepared photos, so
a photo prepared in either is not prepared again.

## Save a backup

1. Create the folder for your backups, if you do not have one.
2. Run `immage backup create` with a name for the ZIP file:

   ```sh
   immage backup create ~/Backups/immage.zip
   ```

3. Check the reply. It lists the parts in the backup.

You can save a backup while Immage is open. A setting that you changed in the
last few seconds may not be included. Immage keeps an existing file. Add
`--overwrite` to replace it.

## Restore a backup

A restore replaces your current settings and data with the parts in the backup.

1. Quit Immage.
2. See what the restore would replace:

   ```sh
   immage backup restore ~/Backups/immage.zip
   ```

3. Add `--yes` to restore:

   ```sh
   immage backup restore ~/Backups/immage.zip --yes
   ```

The reply shows the folder that holds your previous settings and data. Immage
keeps the three newest of these copies. Enter your API keys again after you
restore on another computer.

To restore without keeping a copy, such as in a script that syncs two computers,
use `--overwrite` in place of `--yes`:

```sh
immage backup restore ~/Backups/immage.zip --overwrite
```

You cannot undo this restore. Copies from earlier restores stay. If the restore
fails after it starts to replace your data, Immage keeps the copy.

## Back up every night

This Linux and macOS script keeps one backup for each day of the week:

```sh
#!/bin/sh
mkdir -p "$HOME/Backups"
immage backup create "$HOME/Backups/immage-$(date +%a).zip" --overwrite
```

Run the script from `cron` or another scheduler.

## Reference

### Commands

| Command | Result |
| --- | --- |
| `process PHOTO-OR-FOLDER... --out FOLDER-OR-FILE` | Exports photos. |
| `presets list` | Shows your editing presets and the built-in ones. |
| `presets list --export` | Shows your export presets and the built-in ones. |
| `backup create FILE.zip` | Saves a backup. |
| `backup inspect FILE.zip` | Shows the parts in a backup. |
| `backup restore FILE.zip` | Shows what a restore would replace. |
| `backup restore FILE.zip --yes` | Restores the backup and keeps a copy of the previous data. |
| `backup restore FILE.zip --overwrite` | Restores the backup without keeping a copy. |
| `mcp` | Serves an [AI assistant](ai-assistant.md) that opens, edits and exports photos. |
| `mcp --allow-save` | The same, and the assistant can save its edit to the photo's XMP file. Quit Immage before the assistant saves. |
| `--help` | Shows all commands and options. |
| `--version` | Shows the Immage version. |

### Options for `process`

| Option | Use |
| --- | --- |
| `--out FOLDER` or `--out FILE` | Where the exported files go. A file name works for one photo. |
| `--preset NAME` | Apply an editing preset: its name, `Group/Name`, or its ID. |
| `--export-preset NAME` | Use an export preset: its name or its ID. The options you type replace its settings. |
| `--look NAME` | Apply a look: its name, `Group/Name`, or a `.dtstyle` file. |
| `--xmp FILE` | Use the edit in this XMP file instead of each photo's own. |
| `--no-defaults` | Do not give unedited photos the new-photo settings. |
| `--save-edits` | Save the edit to the photos' XMP files. Quit Immage first. |
| `--format FORMAT` | `jpeg` (default), `tiff`, `png`, `webp`, `jxl`, `avif`, `heif`, `exr` or `dng`. |
| `--quality N` | Quality from 1 to 100 for JPEG, WebP, JPEG XL, AVIF and HEIF. The default is 90. |
| `--bpp N` | Bits per channel, as the **Export** dialog offers for the format. |
| `--color-space SPACE` | `srgb` (default), `adobergb`, `displayp3` or `prophoto`. For HDR with `avif`, `heif`, `jxl` or `png`: `pq_rec2020`, `hlg_rec2020`, `pq_p3` or `hlg_p3`. HDR files have at least 10 bits, or 16 for PNG. |
| `--pq-peak NITS` | The brightest highlight of a PQ color space, from 203 to 10000 nits. The default is 1000. |
| `--long-edge N` | Make the long edge N pixels. |
| `--conflict MODE` | When a file exists: `unique` (default) adds a number, `overwrite` replaces it, `skip` leaves it. With `overwrite`, see the note below. |
| `--recursive` | Include the photos in subfolders. |
| `--json` | Print one JSON line for each photo, then a summary. |

Immage applies the edits in this order: the photo's own edit or `--xmp`, the
new-photo settings, `--preset`, then `--look`. A preset name that two groups
use needs its group or ID.

`--conflict overwrite` replaces any file with the same name, except the photos
you are exporting. If your camera saves RAW and JPEG, exporting `IMG_1.ORF` as a
JPEG into its own folder replaces the camera's `IMG_1.JPG`. Export to another
folder to keep it.

### Options for `backup`

| Option | Use |
| --- | --- |
| `--only PART,...` | Save or restore only these parts. |
| `--overwrite` | With `create`, replace an existing file. With `restore`, replace your data without keeping a copy. |
| `--yes` | Allow `restore` to replace your data. |
| `--json` | Print the result as JSON for a script. |

### Parts

| Part | Contents |
| --- | --- |
| `settings` | Preferences and library folders |
| `presets` | Editing presets |
| `export_presets` | Export presets |
| `looks` | Looks that you imported |
| `plugins` | **Edit In** plugins |
| `darktable` | Keywords and darktable data |
| `cull_learning` | Auto Cull learning |

Backups do not hold photos, photo edits, or API keys. Photo edits are in the XMP
files beside your photos.

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Done |
| 1 | The command failed, or one or more photos failed. The message says why. |
| 2 | An argument is wrong, or `restore` needs `--yes` or `--overwrite`. |
| 3 | Immage is open, or another backup, restore or `--save-edits` export is running. |

To open a folder named `backup` from a terminal, use `immage ./backup`.
