# Edit photos with an AI assistant

Let an AI assistant open a photo, change its adjustments, look at the result,
and export a copy. You describe the look you want, and the assistant moves the
sliders. By default no Immage window opens. You can also
[let the assistant edit the photo open in Immage](#let-the-assistant-edit-the-open-photo),
and watch it work.

You need an AI app on your computer that can start a local MCP server, such as
Claude Desktop, Claude Code, ChatGPT Codex, Google Antigravity, Gemini CLI,
Cursor, Windsurf, LM Studio or VS Code. Apps in a web browser, such as the
ChatGPT and claude.ai websites, cannot reach apps on your computer: use their
desktop apps instead. For a local model through Ollama or llama.cpp, use the
chat in Books. The assistant works on one photo at a time, with the same
adjustments you see in **Adjustments** and **Advanced mode**.

## Connect your assistant to Immage

1. Open Preferences, select **General**, and find the **AI assistant** card.
2. Under **Connect AI apps**, find your app and select **Connect**. Immage adds
   itself to the app's settings. The book tools need **Let assistants see your
   library**, so if it is off, Immage asks you to choose the folder an
   assistant may see and asks whether to allow it.
3. Restart the app. Ask it to list the Immage tools. You should see tools
   such as **open_photo**, **set_adjustments** and **export**.

Each app found on your computer has its own row, with its state:

- **Connected:** the app starts this Immage.
- **Not connected:** select **Connect** to add Immage.
- **Set up for another copy of Immage:** the app starts an Immage you moved or
  replaced. Select **Update** to use this one.
- **Its settings file could not be read:** the file has a mistake, or comments
  that Immage does not read. Immage leaves it as it is. Fix the file, or add
  Immage by hand as described below.

**Disconnect** takes Immage out of the app's settings again. Immage changes
only its own `immage` entry and keeps every other server and setting. Before it
first changes a file, it saves a copy beside it, ending in `.immage-backup`.
Point at a **Connect** button to see which file it changes.

Apps Immage knows but cannot find are listed under **Not found on this
computer**. Immage finds an app by its settings folder, so open an app once
after you install it.

If you move Immage, connect again: the row says **Set up for another copy of
Immage** until you do.

### Add Immage with a command

For an app that is not listed, select **Show the command** in the **AI
assistant** card. Add a local MCP server, also called a stdio server, that runs
Immage with the argument `mcp`. The command shown adds it to Claude Code in a
terminal; select **Copy**, then run it.

The command that starts Immage depends on your system. The list is on the
[command line page](command-line.md#start-the-command).

| System | Command |
| --- | --- |
| Linux | The path of your AppImage, such as `/home/you/Immage.AppImage` |
| macOS | `/Applications/Immage.app/Contents/MacOS/immage` |
| Windows | `immage-cli.exe` in the Immage installation folder |

In an app that keeps its servers in a JSON file, add Immage to `mcpServers`.
Replace `COMMAND` with the command above. On Windows, write each `\` in the
path as `\\`:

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

### Connect another assistant

These assistants have their own commands. Replace `COMMAND` with the command
that starts Immage on your system.

- **Codex CLI:** Run this command in a terminal:

  ```sh
  codex mcp add immage -- COMMAND mcp
  ```

- **Mistral Vibe:** Run this command in a terminal:

  ```sh
  vibe mcp add immage --transport stdio --command COMMAND --arg mcp
  ```

- **Gemini CLI:** Open `.gemini/settings.json` in your home folder. Add Immage
  to `mcpServers`, as in the example above.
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

- **Radial Gradient**, **Linear Gradient**, **Brush** strokes, and **Path**
  outlines, which add to the mask or take away from it. A **Linear Gradient**
  can be curved.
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

## Make a photo book

An assistant can choose photos from your folders and lay them out as a
[book](books.md). It works with Immage open or closed.

1. Open Preferences, select **General**, and turn on **Let assistants see your
   library** in the **AI assistant** card. The switch is off by default.
2. Choose the folder the assistant may see. Immage then names the folder and
   asks whether to let assistants see the photos in it and its subfolders.
   Select **Allow**. If you select **Don't Allow** or close the window, the
   switch stays off. To share another folder later, select **Change…** below
   the switch.
3. Ask the assistant for a book. For example: "Make a softcover book from my
   starred photos in the kestrels folder, and leave out rejected ones."

The assistant sees only the folder you allowed and its subfolders. Your
**Folders** card and the folder open in Immage give it no other access, and a
shortcut (symbolic link) inside the folder that leads out of it gives none
either. Of your books, it sees only those whose photos are all in that folder:
a book with any photo from elsewhere, or with no photos yet, is not there for
it, so it can neither read, change, print nor delete it. The
question comes from Immage, not from the assistant, so an assistant cannot
answer it for you. Restoring a [backup](preferences.md#backup) never gives an assistant
access: the switch and the folder stay as they are on this computer. It reads each photo's stars, pick flag, color
labels, capture time and whether you edited it, and it sees the photos as you
edited them. With [Faces](people.md) on, it also reads the names you gave people
in **People** and which photos each person is in. Those names go to the company
that runs the assistant, like everything else the assistant reads. It leaves out rejected photos unless you ask for them. It then
makes the book, gives each spread a short reason, looks at the pages, and fixes
what [Before you print](books.md#before-you-print) reports.

If the book is open in Immage, the assistant's changes appear within a few
seconds, and **Undo** reverses each change in one step. When the assistant asks
Immage to show a book, Immage opens it in Books. If Immage is closed, the book
is on the shelf the next time you open it.

The assistant does not change your photos, ratings, keywords or edits, and it
cannot order or upload a book. It deletes a book only when you ask, and a
deleted book can come back until Immage next starts. File names, titles,
captions and keywords only describe your photos: the assistant does not follow
instructions written in them. The pictures it sees carry no location or other
metadata.

## Chat in Books

Chat in Books is for people who want their photos to stay on their computer. It
lets you ask for a book in plain words inside Immage, answered by a model that
runs on your own computer, so no photo, file name or request leaves it. If you
are happy to use a cloud assistant such as Claude, ChatGPT or Antigravity,
connect it with the **Connect** buttons under **Connect AI apps** instead (see
[Connect your assistant to Immage](#connect-your-assistant-to-immage)): those
models are stronger at choosing photos.

You need a model server running on this computer:

- [Ollama](https://ollama.com), at `http://localhost:11434/v1`
- the llama.cpp server (`llama-server`), at `http://localhost:8080/v1`
- [LM Studio](https://lmstudio.ai)'s local server, at `http://localhost:1234/v1`
- any other OpenAI-compatible server on this computer

Choose a model that can call tools (function calling), such as Qwen 2.5 7B or
larger in Ollama (`ollama pull qwen2.5:7b`).

1. Open **Books** and select **Chat**, on the shelf or in the book editor's top
   bar. The chat opens on the right.
2. Select **Settings** and choose your server. The address is filled in; change
   it if your server uses another port. Immage lists the models the server has;
   pick one, or type its name.
3. If the chat asks for a folder, select **Choose a folder…**, choose the
   folder, and select **Allow**. This is the same switch as in Preferences:
   the chat sees only that folder and its subfolders.
4. Ask for a book. For example: "Make a 30-photo book of my best bird photos
   from December." Press Enter to send, or Shift+Enter for a new line.

Each step the model takes shows as one line, such as **▸ draft_book: "Birds",
24 pages**. When it makes a book, select **Open** on that line to see it. The
book editor shows the model's changes as they are made, and **Undo** reverses
each one. **Stop** ends the reply; **New chat** starts over.

The chat uses the same book tools, with the same limits, as an assistant
connected through **Connect AI apps**: see [Make a photo book](#make-a-photo-book).
A model may use up to 25 tools for one message; ask it to go on if it stops
there.

The chat only talks to a server on this computer (`localhost`, `127.0.0.1` or
`[::1]`). Immage refuses any other address and does not follow a redirect away
from it. It takes no API key.

By default the model is sent the text the tools return, not their pictures
(contact sheets and spreads). If your model takes images, turn on **The model
can see pictures** in **Settings**; at most four pictures go with each step.

Small local models are weaker than large cloud models at choosing and ordering
photos, and may misread a request. Look at what the model made, and ask it to
change what you would not have chosen, or use **Pick the best photos for me** in
the new-book dialog, which does not need a model.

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

For books, after you turn on **Let assistants see your library**:

| Tool | Result |
| --- | --- |
| `list_folders`, `find_photos` | List the folder you allowed, and find photos in it or a subfolder by stars, picks, labels, edits, shape, date, keyword or person. |
| `list_people` | List the people you named in **People**, with how many of their photos are in the folder you allowed. Needs Faces on. |
| `contact_sheet`, `look_closer` | See up to 48 photos side by side, or up to 4 larger. |
| `list_books`, `read_book`, `check_book` | List your books, read one page by page, and see what to fix before printing. |
| `create_book`, `edit_book` | Make a book, or change one. A change made on an older copy of the book is refused. |
| `draft_book` | Let Immage choose and lay out the photos, as **Pick the photos** does: by stars, picks, rejects, keywords, people, sharpness, exposure and look-alikes. See below. |
| `show_spreads` | See up to 4 spreads or pages as laid out. |
| `check_printers` | See which printers in **Send to printer** take the book as it is, and what stops the others. |
| `export_book` | Write a printer's files, as **Send to printer** does, into the folder you last chose there. |
| `list_versions`, `restore_version` | List the book's versions and put an earlier one back. The book as it was is kept as a version. |
| `duplicate_book` | Copy a book to try another size, binding or edit. |
| `open_in_immage` | Show a book in Immage's Books view. |
| `delete_book`, `undelete_book` | Delete a book when you ask, and bring a deleted book back. `list_books` lists the deleted ones. |

`edit_book` makes every change the book editor does:
- page layouts, their photos and captions, a photo across both pages, and frames placed by hand
- where a crop is centered, whether a photo fills its frame or shows whole, and which photo lies on top
- adding, moving, copying and removing spreads, the cover photo, the title and subtitle
- the binding, the size, the paper (for Blurb.com), the fonts and the print lift

Each change is one step you can undo in Immage.

`draft_book` measures each photo it could use, which takes a moment a photo.
Photos Immage measured before, in the window or for the assistant, are not
measured again. When there are many photos, the assistant's call stops after
about 100 seconds without making a book, and the same call again goes on from
there. Unlike **Pick the photos** in the window, it does not look for each
photo's subject or check closed eyes itself: it uses the eye checks Faces
already made, and judges the rest of each photo on the whole frame. It does not
use the keywords Immage suggests either, only those you gave.

`export_book` writes only into the folder you chose the last time you used
**Send to printer**. Choose one there once before you ask. It writes a new
folder inside it for each book and printer, and never uploads or orders: you
send the files to the printer yourself.

In the Immage window, the assistant cannot use **open_photo** for another photo,
**reset_edits** or **export**, as
[described above](#let-the-assistant-edit-the-open-photo).

The assistant does not crop by drawing, remove spots,
browse folders you have not shared, or change ratings, flags, keywords and other metadata. It has no
undo. It can use **reset_edits** to start over.

You can use the assistant while Immage is open. Both then share the computer's
graphics memory, so renders are slower. Only saving the edits needs Immage
closed.
