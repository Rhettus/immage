# History, undo and copying settings

Every edit is a step you can undo, and any part of an edit can be copied
to other photos.

**If you've used another editor:** the History card is the usual history
panel, and Copy / Paste / Previous are the usual copy settings, paste
settings and paste settings from the previous photo, with the usual keys.

## Undo and redo

⌘Z undoes the last edit; ⇧⌘Z redoes it. The undo and redo buttons in the
toolbar under the filmstrip do the same, including inside the crop tool. A
continuous slider drag counts as one step.

## The History card

The **History** card in the Library panel lists the edit, newest at the
top. Every step is shown at once; a long history extends the Library
panel, which scrolls as a whole:

- this session's steps, named after what changed, such as
  **Exposure** or **New mask**. Click one to go back to it; steps above it
  turn gray, and redo brings them back. Each jump restores the settings at
  that step, including custom AgX profile values, highlight brilliance, and
  Advanced adjustments.
- below them, what the photo opened with: **original**, any edit from
  darktable or an earlier session, and what Immage started it with (the
  tone mapper, profile, the new-photos preset, Auto).

The eye button hides modules that are in the history but switched off.

Pointing at a row of what the photo opened with shows its buttons at the
end of the row. Long labels are shortened with an ellipsis to fit the
available space.

- for a module Immage has no sliders for, such as one added in
  darktable: a **switch**, which turns it off or on again, and
  **delete**. A deleted module is switched off and gone from the history
  once the photo saves. darktable starts every photo with some modules,
  and those come back if removed, so deleting one of them puts it back to
  darktable's defaults instead.
- for a module behind Immage's sliders, such as exposure: **reset**,
  which puts those sliders back where a new photo starts. Moving the
  sliders is how to change it, so it has no switch of its own.

Modules every photo needs, such as demosaic, and the modules a mask
uses (the Masks panel's) have no buttons. Each of these is one undo step.

The compress button, beside the eye, is darktable's **compress history
stack**: the session's steps fold into the photo's history, which then
lists each module once, as darktable stores it. Steps you have undone are
dropped, and the steps before cannot be undone any more. Immage saves the
history compressed in any case, so the photo's sidecar stays small whether
you press it or not.

Ctrl+click the compress button (⌘-click on a Mac) to drop only the steps
above the current one, as darktable's truncate does: click the step to go
back to, then ctrl+click compress. The steps above it are gone, so redo
cannot bring them back, and the steps below can still be undone.

Immage saves a photo's history compressed, so once a photo is closed its
steps are gone. To go back further than this session, start over.

### Start over

The start over button, first in the History card's title, is darktable's
reset of the history: it throws away the photo's whole history and starts
again as a new photo. The photo gets your **New Photos** defaults again
(the tone mapper, profile, preset and Auto from Preferences). **Photo ›
Discard History** does the same. Unlike **Reset all**, it also removes the
profile, tone mapper and exposure compensation the photo had, its
orientation, and modules added in darktable. It works the same on a
virtual copy, so you can try a different approach on a copy. It is one
step: ⌘Z brings the whole history back, and ⇧⌘Z discards it again.

In Library Grid view, you can also right-click an edited photo (or a selection
containing edited photos) and choose **Reset Photo** (or **Reset N Photos…**)
to discard their edit history and return them to unedited. Immage asks for
confirmation whether you reset one photo or several. Check **Don’t show this
confirmation again** and choose **Reset** to skip future prompts for grid
resets and **Reset all**, including after restarting Immage. **Cancel** leaves
your photos and the confirmation preference as they were. Immage skips
unedited photos in a mixed selection. When a photo is open in the editor,
⌘Z undoes the reset as one step.

![The History card: four slider moves above the steps the photo opened with](images/history.png)
<!-- screenshot: Library panel, History card open, several steps above the opening stack -->

## Reset all

Choose **Reset all** at the top of Adjustments, then confirm with **Reset**.
Check **Don’t show this confirmation again** to skip future prompts here
and in the Library grid.

**Reset all**, in the Adjustments panel's head, takes the photo back to its
defaults: sliders, crop, look, masks and spots. It also takes off what the
New Photos preset gave it (a raw's lens corrections, with the Default
preset), and turns Capture Sharpening off. Each tool goes back to the
module **Preferences › Modules** picks, even one the photo used a
different module for. It is one step, so ⌘Z brings everything back.
Reset all keeps the profile, tone mapper, exposure compensation,
orientation, and modules added in darktable. To remove those too, use
[Start over](#start-over) in the History card.

## Copying settings to other photos

The buttons at the bottom of the right panel stay available in both the editor
and Grid view (below Find's filter footer):

- **Copy…** (⇧⌘C) opens **Copy Settings**: tick what to copy, then copy
  it from the open photo (or the selected photo in Grid view).
- **Paste** (⇧⌘V) pastes those settings onto the selected photos in the
  grid or filmstrip. A single selection is also the target, even if another
  photo is open. Without a selection, Paste uses the open photo. The open
  photo and selection stay in place.
- **Previous** (⌥⌘V) pastes the previous photo's settings, the parts ticked
  in Copy Settings, onto the open photo or the selected photo in Grid view.

**Copy Settings** groups: **Profile**, **Treatment**, **White Balance**,
**Tone**, **Presence**, **Tone Curve**, **HSL / Color**, **B&W Mix**, **Color
Grading**, **Sharpening**, **Profiled Denoise**, **Lens
Corrections**, **Transform**, **Post-Crop Vignetting**, **Grain**,
**Crop**, **Look**, **Masks** and **Advanced modules**. **Crop** and **Masks**
start unticked. Your choice is remembered.

**Profile**, the first checkbox, copies the Basic profile and its tone
mapper setting to photos that support RAW tone mapping. For AgX, it also
copies the source photo’s black and white relative exposure, including the
range set by a custom AgX preset. JPEGs and other already tone-mapped photos
accept Color Balance RGB profiles.

Under **White Balance**, check **Auto on Paste** to calculate
temperature and tint from each destination photo before applying the copied
edits. This works with **Paste** and **Previous**. It skips destinations
already set to black and white, and keeps the existing white balance when the
photo has no usable colors. Leave the option unchecked to copy the source
photo’s temperature and tint.

With **Negative** ticked on a converted negative, the same checkbox balances
each destination's Temp and Tint of the converted picture instead of copying
the source's. Each photo is balanced after the paste, on its cropped result, so
paste a crop with it or crop the frames first: an uncropped negative is left as
it is, and the status line says how many were skipped.

Only the groups ticked in Copy Settings change; other edits stay as they
were. **Look**, ticked by default, includes the film style's own module
settings and **Look amount**. It reapplies the saved style definition, rather
than copying manual changes to its individual History instances. The style
file must remain available. **Masks**, when ticked, replaces the target's
masks, recalculating AI selections for each destination (see
[Copying AI masks](masks.md#copying-ai-masks-between-photos)); **Crop** and
**Negative** also need to be explicitly ticked.

**Advanced modules** copies the module instances you changed in
[Advanced mode](advanced-mode.md) that Simple's sliders cannot show, such as a
second exposure instance or a module Simple has no sliders for. Each one comes
with all of its settings and its on/off state. On each target, it replaces the
instance with the same name, or else an unnamed instance with the same number.
Otherwise it is added as a new instance, so pasting twice does not add the
same instances again. As in darktable, modules tied to one camera or photo,
such as white balance, raw black and white points and orientation, are not
copied. Neither is an instance with a drawn mask.

A photo that has never been edited first gets the new-photo defaults from
Preferences, as if you had opened it, and then the pasted settings. Each photo
is opened once, and the progress count runs through the selection once.

Pasting onto photos that already have an edit is quicker: Immage writes the
settings into their edit without reading the raw file. Tone, color, detail and
effects settings always paste this way. White balance, profile, lens, crop and
transform settings do too once Immage has read the photo's raw earlier in the
session, for example when you viewed it or pasted onto it; on DNG files, so do
all settings. Pastes that include **Masks**, **Advanced modules**, a negative
conversion or white balance **Auto on Paste** open each photo fully, as do
photos with no edit yet and photos changed by another program since Immage
read them.

Virtual copies are independent targets. Paste does not automatically include
an unselected RAW/JPEG partner. Remote results that have not been opened into
the local library are skipped and counted in the status message.

Each paste is one step: ⌘Z undoes it, and ⇧⌘Z redoes it. A batch step restores
all of its targets, including their native look and mask settings. Browsing
preset previews leaves the paste step available for undo and redo. Undo is
part of the current photo's editing history; switching photos or compressing
history clears it, as with other editing steps. Previous remains a single-photo
action. Paste requires an open photo and is unavailable while cropping.

During a batch, a progress bar at the bottom left of the photo or grid counts
the photos done, and the window takes no clicks or keys until it finishes; a
reset, Discard History and undoing or redoing a paste show theirs there too.
Immage saves
each target's XMP sidecar and refreshes its thumbnail. If a target fails, the
batch attempts to restore all targets. If recovery cannot write a sidecar,
the status reports it and Undo can retry recovery once the problem is fixed.
Undo/redo refuses a batch if a target's saved edit has since changed outside
that step; it does not overwrite the newer edit.
