# Edit photos with an AI assistant

Let an AI assistant open a photo, change its adjustments, look at the result,
and export a copy. You describe the look you want, and the assistant moves the
sliders. No Immage window opens.

You need an assistant that supports MCP servers, such as Claude Code or Claude
Desktop. The assistant works on one photo at a time, with the same adjustments
you see in **Adjustments** and **Advanced mode**.

## Connect your assistant to Immage

1. Find the command that starts Immage on your system. The list is on the
   [command line page](command-line.md#start-the-command).

   | System | Command |
   | --- | --- |
   | Linux | The path of your AppImage, such as `/home/you/Immage.AppImage` |
   | macOS | `/Applications/Immage.app/Contents/MacOS/immage` |
   | Windows | `immage-cli.exe` in the Immage installation folder |

2. Add Immage to your assistant.

   - In Claude Code, run this command in a terminal. Replace `COMMAND` with the
     command from step 1:

     ```sh
     claude mcp add immage -- COMMAND mcp
     ```

   - In Claude Desktop, open the configuration file and add Immage to
     `mcpServers`. On Windows, write each `\` in the path as `\\`:

     ```json
     {
       "mcpServers": {
         "immage": {
           "command": "COMMAND",
           "args": ["mcp"]
         }
       }
     }
     ```

3. Restart the assistant. Ask it to list the Immage tools. You should see tools
   such as **open_photo**, **set_adjustments** and **export**.

## Edit a photo

Ask for a result in your own words. For example: "Open `~/Pictures/Trip/IMG_0412.ORF`.
Make it warmer and brighter, keep the highlights, and export a JPEG to
`~/Exports`."

The assistant opens the photo, looks at it, changes adjustments, looks again,
and exports. By default it changes only its own copy of the edit in memory.
Your photo and its XMP file are not changed. It writes only the copies it
exports, in the folder you choose.

Give the assistant full paths. A path that starts with `~` begins in your home
folder, as in `~/Exports`. A path that does not start at the root folder or
with `~`, such as `Exports/photo.jpg`, is refused, because the assistant does
not run in a folder you know.

A photo you never edited starts with your new-photo settings from
**Preferences**, as when you open it in Immage. Ask the assistant to start
without them if you want the photo as the camera made it.

## Export a copy

Ask the assistant to export the photo. It can use the options of the
[command line](command-line.md#export-photos-with-a-preset): format, quality,
bit depth, color space, size and your export presets.

The assistant never replaces a photo that it did not export. If a file with the
same name exists, the new file gets a number. You can ask it to skip the file,
or to replace it. It refuses to replace a file that is a photo, such as a JPEG,
TIFF or RAW file, and tells you so. You can ask for another name. The
assistant can replace a copy that it exported earlier in the same session, for
example after you change the exposure.

## Save the edits to your photos

By default, an edit made by the assistant is not kept after it ends. To keep
the edit, so that Immage shows it the next time you open the photo, allow
saving when you connect the assistant:

1. Add `--allow-save` after `mcp` in the command, such as
   `claude mcp add immage -- COMMAND mcp --allow-save`.
2. Quit Immage before you ask the assistant to save.
3. Ask the assistant to save the edits.

Immage then writes the edit to the photo's XMP file, as when you edit the photo
in Immage. Keep Immage closed while the assistant saves. If Immage is open,
the assistant tells you to quit it.

Immage does not save over a change you made elsewhere. If the photo's XMP file
changed after the assistant opened the photo, the save is refused. Ask the
assistant to open the photo again and repeat the edit.

## What the assistant can do

| Tool | Result |
| --- | --- |
| `open_photo`, `photo_info`, `close_photo` | Open a photo, describe it, or close it. |
| `render`, `image_stats` | See the photo as it looks now, or measure its tones and clipping. |
| `list_controls`, `get_adjustments`, `set_adjustments` | Read and change the sliders and choices in **Adjustments**. |
| `auto` | Run the automatic tone and tuning tools. |
| `list_modules`, `module_schema`, `get_module`, `set_module` | Read and change darktable modules, as in Advanced mode. |
| `list_presets`, `apply_preset`, `list_looks`, `apply_look` | Apply your editing presets and looks. |
| `reset_edits` | Start the photo over, as it was when opened. |
| `export` | Save a copy of the photo to a file or folder. |
| `save_edits` | Save the edit to the photo's XMP file. Needs `--allow-save`. |

The assistant does not draw masks, crop by drawing, remove spots, browse your
Library, or change ratings, flags, keywords and other metadata. It has no
undo. It can use **reset_edits** to start over.

You can use the assistant while Immage is open. Both then share the computer's
graphics memory, so renders are slower. Only saving the edits needs Immage
closed.
