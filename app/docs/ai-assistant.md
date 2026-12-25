# Edit photos with an AI assistant

Let an AI assistant open a photo, change its adjustments, look at the result,
and export a copy. You describe the look you want, and the assistant moves the
sliders. By default no Immage window opens. You can also
[let the assistant edit the photo open in Immage](#let-the-assistant-edit-the-open-photo),
and watch it work.

You need an assistant that can start a local MCP server, such as Claude Code,
Claude Desktop, Codex CLI, Gemini CLI or Mistral Vibe. An assistant that runs
only on a website cannot connect to Immage. The assistant works on one photo at
a time, with the same adjustments you see in **Adjustments** and **Advanced
mode**.

## Connect your assistant to Immage

1. Find the command that starts Immage on your system. The list is on the
   [command line page](command-line.md#start-the-command).

   | System | Command |
   | --- | --- |
   | Linux | The path of your AppImage, such as `/home/you/Immage.AppImage` |
   | macOS | `/Applications/Immage.app/Contents/MacOS/immage` |
   | Windows | `immage-cli.exe` in the Immage installation folder |

2. Add Immage to your assistant.

   - In Claude Code, the simplest way is to copy the command from Immage. Open
     Preferences, select **General**, and find **Setup command** in the
     **AI assistant** card. Select **Copy**, then run the command in a terminal.
     If you later move Immage, run `claude mcp remove immage` and add it again.

     To write the command yourself, use this one. Replace `COMMAND` with the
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

   - For Codex CLI, Gemini CLI, Mistral Vibe or another assistant, see
     [Connect another assistant](#connect-another-assistant).

3. Restart the assistant. Ask it to list the Immage tools. You should see tools
   such as **open_photo**, **set_adjustments** and **export**.

### Connect another assistant

Replace `COMMAND` with the command that starts Immage on your system.

- **Codex CLI:** Run this command in a terminal:

  ```sh
  codex mcp add immage -- COMMAND mcp
  ```

- **Mistral Vibe:** Run this command in a terminal:

  ```sh
  vibe mcp add immage --transport stdio --command COMMAND --arg mcp
  ```

- **Gemini CLI:** Open `.gemini/settings.json` in your home folder. Add Immage
  to `mcpServers`, as in the Claude Desktop example above.
- **Other assistants:** Add a local MCP server, also called a stdio server.
  Use `COMMAND` as the command and `mcp` as its argument.

To check its own edits, the assistant must be able to look at images.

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

## Let the assistant edit the open photo

Let the assistant change the photo you have open in the Immage window, so that
you see each change as it happens. Connect your assistant first, as described
above.

1. Open Preferences, select **General**, and find the **AI assistant** card.
2. Turn on **Let an assistant edit the open photo**. The card says **Ready**
   when an assistant can connect.
3. Close Preferences and open a photo in the editor.
4. Ask the assistant for a result, such as "Make this photo warmer and keep the
   highlights."

An assistant icon appears in the toolbar below the photo while the assistant is
connected. A spinner replaces the icon while it works. Select the icon to see the
assistant's name and what it is doing.

The photo changes in the window as the assistant works. Each change is one step
in the [History card](history-and-sync.md#the-history-card), labeled
**Assistant:** and the name of the change. Undo it as you undo your own
edits. Immage saves the edit automatically, as it does for your own edits, so the
assistant does not need to save.

Your own work always comes first:

- When you change the photo, undo, or draw on the photo while the assistant works,
  the assistant stops. What it already did stays as one step labeled
  **(stopped)**, and it tells you what it did.
- While a dialog or Preferences is open, the assistant waits. Close it, then
  ask again.
- While an Auto adjustment is not finished, the assistant waits. The icon's menu
  says so. Finish or undo the Auto adjustment.

To stop the assistant, select its icon in the toolbar, then select
**Turn off**. This disconnects the assistant and turns off the switch in
Preferences. You can also turn the switch off in Preferences.

If Immage cannot save the switch, for example because the disk is full, a
warning appears in Preferences and on the toolbar icon. The assistant is
disconnected now, but can connect again the next time you open Immage. Make room
on the disk, then select **Turn off** again.

In the window, the assistant works on the photo you have open:

- It cannot open another photo. Open the photo you want in Immage yourself.
- It cannot close the photo or start over with **reset_edits**. Use **Reset
  all** or undo in Immage, or ask the assistant to set the values back.
- It cannot export. Export from the window, as usual.
- It can render the photo up to 2048 pixels on the long edge.

If no photo is open in the editor, the assistant asks you to open one. If
another Immage window is already connected to assistants, Preferences says so.
Turn the switch off in that window, then turn it on here.

When the switch is off, the assistant works as before, without a window, on a
copy of the photo in memory. An assistant that opened its own photo that way
keeps working on that photo until it closes it.

## Adjust part of a photo with a mask

Ask the assistant to change one area, such as the sky or a face, and leave the
rest of the photo as it is. It can do this in both ways of working.

1. Describe the area and the change, such as "Darken the sky and make it
   cooler" or "Brighten the person in the middle a little."
2. The assistant adds a mask and sets the mask's own sliders. Ask it to show
   the mask. It looks at the photo with the mask drawn in red.
3. Ask for corrections, such as "The mask reaches into the trees" or "Make the
   effect softer."

In the Immage window, the mask appears in the **Masks** panel. Change it there
as you change your own masks. Each change by the assistant is one step in the
[History card](history-and-sync.md#the-history-card).

The assistant can make these parts of a [mask](masks.md):

- **Radial Gradient**, **Linear Gradient** and **Brush** strokes, which add to
  the mask or take away from it. A **Linear Gradient** can be curved.
- **Luminance Range** and **Color Range**, which narrow the mask to certain
  tones or colors.
- AI selections: **Subject**, **Background**, **People**, **Sky** and the other
  **Landscape** choices, **Object**, **Face** and **Depth Range**.

It can also rename, invert, hide, copy and delete masks, change **Opacity** and
the mask's edge settings, and reset the mask's sliders.

The assistant cannot make **Parametric** parts. It cannot change settings that
a mask has from **Advanced mode**, or custom HSL colors. It can see that they
are there, and it keeps them. It can remove an existing AI part or
**Parametric** part, but not change it. A copy of a mask leaves out masks that
darktable made from pixels.

A shape that the assistant draws is only as exact as its view of the photo.
For a complex outline, ask for an AI selection.

### Set up AI selections first

The assistant never downloads an AI model. Use each tool you want once in the
[Masks panel](masks.md), so that Immage downloads its model. For **Face**, set
up the model in **Preferences › General › AI models**, where you also accept
its terms. If a model is missing, the assistant tells you, and the photo stays
as it was.

An AI selection can take a minute without a fast graphics card. In the Immage
window, a selection that takes too long is given up and no mask is added.
**Subject** and **Background** need about 8 GB of free memory.

Without the Immage window, AI selections have traced edges, which are harder
around hair and fur. In the window, the edges stay soft, as when you make the
selection yourself. **Face** works only with the window.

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
   `claude mcp add immage -- COMMAND mcp --allow-save`. In another assistant,
   add `--allow-save` as a second argument after `mcp`.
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
| `render`, `image_stats` | See the photo as it looks now, with a mask drawn over it if asked, or measure its tones and clipping. |
| `list_controls`, `get_adjustments`, `set_adjustments` | Read and change the sliders and choices in **Adjustments**. |
| `auto` | Run the automatic tone and tuning tools. |
| `list_modules`, `module_schema`, `get_module`, `set_module` | Read and change darktable modules, as in Advanced mode. |
| `list_presets`, `apply_preset`, `list_looks`, `apply_look` | Apply your editing presets and looks. |
| `list_film_simulations`, `apply_film_simulation` | Choose a film, a print paper or a film preset, as in [Film Simulation](film-simulation.md). Download the film data in Immage first. |
| `list_masks`, `add_mask`, `edit_mask`, `delete_mask` | Read, add, change and delete [masks](#adjust-part-of-a-photo-with-a-mask) and their adjustments. |
| `reset_edits` | Start the photo over, as it was when opened. |
| `export` | Save a copy of the photo to a file or folder. |
| `save_edits` | Save the edit to the photo's XMP file. Needs `--allow-save`. |

In the Immage window, the assistant cannot use **open_photo** for another photo,
**reset_edits** or **export**, as
[described above](#let-the-assistant-edit-the-open-photo).

The assistant does not crop by drawing, remove spots,
browse your Library, or change ratings, flags, keywords and other metadata. It has no
undo. It can use **reset_edits** to start over.

You can use the assistant while Immage is open. Both then share the computer's
graphics memory, so renders are slower. Only saving the edits needs Immage
closed.
