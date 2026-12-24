# Local instructions

Read `AGENTS.local.md` in this directory when it exists. It contains personal,
machine-specific instructions and is intentionally excluded from Git. Keep
shared project instructions in this tracked file so all agents can find them.

# Release notes

Update `RELEASE_NOTES.md` for user-visible changes, including performance work.
Add entries to the current unreleased or experimental section and describe the
final behavior; remove or revise entries when features are changed or removed.

Follow the format of previous releases:

- Keep version titles as Markdown level-two headings.
- Use plain section labels: `Improvements`, `Performance`, and `Bug fixes`.
  Include only sections that have entries.
- Put performance changes under `Performance`, other new features and
  enhancements under `Improvements`, and corrections under `Bug fixes`.
- Order entries in `Improvements` from highest to lowest user impact.
- Credit contributors and bug reporters in the entries for the changes they
  contributed to or the bugs they reported.
- Leave a blank line before each section's bullet list, use contiguous bullets
  without blank lines between entries, and wrap continuation lines with two
  spaces of indentation.
- Release notes and the user guide in `app/docs/` are read by end users: say
  what they see and can do, without internals (event names, thresholds, data
  structures, mechanisms). Technical detail belongs in `app/docs/dev/`.
- Write concise descriptions of what changes for the user. Group related commits
  into one entry where useful; release notes do not need one bullet per commit.
- Commit the release notes in the same commit as the change they describe, not
  in a commit of their own. `darktable/AGENTS.md` asks for a separate
  `RELEASE_NOTES.md` commit; that applies only to darktable's own
  `RELEASE_NOTES.md`, for changes sent upstream to darktable.

# Documentation

Whenever adding or changing a feature, update the user guide in `app/docs/`
as part of the same change. Describe the final behavior, settings and
interactions for users, and revise outdated related guides and the project README.
Documentation updates are required alongside the release notes.

## Write the user guide for photographers

Use [Diátaxis](https://diataxis.fr/) as a writing model. Give each page or
section one job. Keep the guide navigation familiar to photographers, with
Getting started, Library, Editing, Sharing, and Reference.

- **Getting started** teaches one complete first edit. Start with a photo,
  make a visible change, and export a copy. Give the reader one path to follow.
- **How-to guides** start with a photographic result, such as **Straighten a
  horizon**. Put the common path first. Add an alternate path where the choice
  matters, such as straightening a horizon by hand when Auto follows a ridge.
- **Reference** answers lookup questions. Use short lists or small tables for
  options, defaults, shortcuts, and supported formats. Link to the relevant
  entry from the task.
- **Explanation** helps photographers make a choice, such as when to use a
  virtual copy. Give it a named section or page that tasks can link to.

### How-to writing rules

- Open with the outcome in one sentence. Mention a prerequisite only when
  readers need it to begin, such as connecting a camera or selecting photos.
- Use a numbered list for a sequence. Start each step with an action, use
  **bold** for exact Immage labels, and describe controls by what readers can
  see. Name the control before giving an optional shortcut. State what the
  reader should see after a key step or when the task is complete.
- Assume readers know photography. Use terms like RAW, shadows, and aspect
  ratio. Explain Immage-specific terms in plain language where they first
  matter. Describe defaults, limits, and file changes when they affect the
  reader's choices. Keep implementation details in `app/docs/dev/`.
- Write for translation. Use short sentences, common words, and direct
  verbs. Give each sentence one main idea. Use the same term for the same
  tool or action throughout the guide. Repeat the name of a control or photo
  when a pronoun could be unclear. Avoid idioms, slang, and wordplay.
- Use a current Immage screenshot when control placement is hard to describe,
  or a before/after pair when the result is easier to see. Crop to the relevant
  area and write alt text that identifies what to look for. Keep the steps
  usable without the image.
- Move long option lists, uncommon cases, and detailed explanations to their
  own sections. Keep prerequisites and consequences at the step they affect.
  If a longer page covers several tasks, give each a findable task heading.

### Worked example

This is a how-to section for the existing Crop page. A standalone task uses
the same structure with a level-one heading.

> ## Straighten a horizon
>
> Level a tilted horizon by drawing a line along it.
>
> 1. Open your photo and select **Crop** in the tool rail.
> 2. Click the ruler button in the **Crop** panel. Drag along the horizon
>    and release. The photo rotates to make that line level.
> 3. Check the edges of the crop and select **Done** to apply the frame.

### Apply the format as pages change

Start with one common task on an existing page. Move useful details into
reference or explanation as you edit. Keep existing page URLs and linked
section anchors working. When adding a page, update the **Contents** list in
`app/docs/README.md`, which also drives the website sidebar. Check the text
against the current UI, then verify the links, headings, and image paths.

## Developer documentation

Developer documentation in `app/docs/dev/` is updated in the same change too:

- A new source file gets its line in `code-map.md` and its entry in
  `architecture.md`; a renamed, moved or removed file is updated in both.
- A new feature, process, store or data path gets its place in the dev docs:
  a section in `architecture.md`, or its own design page linked from
  `README.md` and the code map when it is large.
- When a change alters what a diagram in `app/docs/dev/diagrams/` shows (a
  block, a data path, a command or a storage location), edit its spec in
  `build_diagrams.py` and rerun
  `python3 -I app/docs/dev/diagrams/build_diagrams.py` in the same change;
  edits made only in an `.excalidraw` file are lost on the next run.
- Before committing a feature, check that every new file is named in
  `code-map.md` and `architecture.md`.

Keep agent implementation notes, status, verification run notes and handoffs in
the gitignored `notes/` directory. Do not add these to `app/docs/`; that directory
is reserved for user-facing documentation.

# Languages in every feature

Immage ships several interface languages (catalogs in `app/src/locales/`; rules in
`app/docs/dev/i18n.md`). Every feature or change that adds or alters user-visible
text must be translated in the same commit:

- Put all interface text through `t()`; no literal strings in components, status
  messages, titles, aria labels or placeholders.
- Add each new key to `en.json` and to every other catalog in `app/src/locales/`,
  with real translations, not English copies. Counts use plural keys
  (`_one`/`_other`); remove keys the change makes dead from every catalog.
- Format dates and numbers with the i18n helpers (`formatDate`, `formatNumber`),
  match shortcuts by `e.code` rather than the typed character, and prefer logical
  CSS properties (`inset-inline-*`, `margin-inline-*`) so right-to-left can mirror.
- Run `node --test verify/locales.test.mjs` before committing. When briefing an
  agent on a feature, include this rule in its brief.

# darktable rendering

Immage renders exactly as its pinned darktable revision does, including
upstream migrations, legacy paths, quirks and bugs. Do not patch upstream
darktable bugs in `patches/darktable-engine.patch` or the submodule; they are
inherited until a pin move brings the fix. Workarounds in Immage's own engine
code are fine. Read the rendering policy in `app/docs/dev/darktable-pin.md`
before moving the pin or changing how a module renders.

# Basic shows part of a module

A Basic control describes only some of its darktable module's settings. The
Advanced card, a preset or an imported edit can hold others. Any feature that
reads an edit from Basic's values and writes it elsewhere (copy, paste,
presets, sync, reset, undo, export of settings) must account for the rest:

- Never treat Basic's values as the whole module, or "Basic has a control for
  it" as "Basic covers it". Compare the module's real settings with what Basic
  would write (`Session.moduleEdit`), and carry the difference.
- Take the list of settings from darktable's schema (`module_schema`), not from
  a list kept by hand, so new modules and settings are included.
- Keep what belongs to one photo with that photo: camera, lens, white balance
  and framing data. Name each such setting in `photoField`
  (`advancedEdits.ts`) with the reason.
- Put every Basic control in a Copy Settings group (`COPY_GROUPS`), including
  one dragged on the photo rather than shown as a slider.
- Never drop a setting silently. If it cannot be carried, tell the user or
  document it in the user guide.
- Test the round trip on the real engine: start from an edit Basic cannot
  describe, and compare the module's settings, not Basic's values. Cover a
  target that already holds such an edit, and undo.

`Session.copyAdvanced` and `copyAgx` are the pattern to follow. When adding or
changing a Basic control, a module or anything that carries edits, run
`node --test verify/copy-advanced.test.mjs verify/batch-paste.test.mjs`. `COPY_SHARD=1/3` (2/3, 3/3) splits the first file's long test between
processes. An exception added to those tests needs a reason beside it. When briefing an agent
on such a change, include this section in its brief.

# External APIs

Before designing or changing code that depends on an external service's API
(Immich, morfPhoto and others), read that API's spec and confirm the fields,
filters and endpoints you rely on exist in the oldest version Immage supports.
Prefer a server-side filter or field to working around its absence in the
client.

# Photo analysis caches and CLIP providers

Reuse Immage's existing photo caches and analysis APIs before decoding,
rendering, measuring or running inference again. Reuse saved measurements
and subject readings before loading pixels. If pixels are needed, check
Immage's local thumbnail and preview caches, including entries synced from
the Accelerator, before fetching a remote preview or reopening the original.
Use a cached image when its source, version, freshness, recipe and resolution
meet the operation's requirements. For Auto Cull, use a compatible local
thumbnail or preview first, then a usable embedded camera preview, then a
fresh analysis render.

Use Smart search's shared CLIP provider resolution for the photo's directory.
Try the Accelerator for directories it serves, then Immich for covered
directories, then local. A provider is eligible only if it supports the
requested operation and can establish compatibility. A ranked search result
does not satisfy a request for a per-photo embedding.

On the local path, check Smart search's embedding cache first, then the
feature's existing cache (for Auto Cull, its embedding cache), then run local
inference. Reuse embeddings only when the photo identity, file freshness,
original or edited version, preview recipe and embedding model revision
match. Validate vector format with the shared checks. Preserve the operation's
existing fallback when no compatible result can be obtained.

# Performance claims

Claim a performance change only from matching native runs: the same build
settings, photos and machine before and after, measured on bare metal with its
GPU. Timings from a virtual machine or a machine without a GPU are not evidence
for or against a change.

# Threads and blocking

The window's event loop runs every non-async Tauri command: those may only
read or set in-memory state. File, network, keyring and SQLite work goes in
`spawn_blocking` or a worker queue. A path that may be on a share is touched
only behind `volumes::answering` or a deadline. Hold no lock across file or
database work, and never two locks without writing their order down. On a
path the user waits on (folder read, photo open, preview, search), send the
visible result first; cache and index afterwards. In the page, paint feedback
before the first `await`. New background work says what it yields to.

Anything with a lock, a queue or a cancellation gets an Opus design note
first (the locks, their order, what the user-facing path waits on) and an
Opus review before it is pushed. One fix per commit; no checkpoint commits.
Run `node --test verify/blocking-commands.test.mjs` before committing, once
that check exists. When briefing an agent on Rust commands, `App.tsx` or
`session.ts`, include this section in its brief.

# UI consistency

Always consult the [design system inventory](design-system/inventory.md) and
the offline catalog at [design-system/index.html](design-system/index.html)
before implementing or changing any GUI control, panel, dialog, or layout.

Reuse the production app’s canonical shared components (`SegmentedControl`,
`useDialogFocus`, `PanelCard`, `GroupHeading`, `RemoveButton`, `PrefsUI`,
`Controls`), styles, and theme tokens instead of writing one-off markup or
hard-coded colors. Follow the production code when it differs from the catalog.
Examples marked as proposed or illustrative are design ideas.

When a UI change adds or alters a documented pattern or resolves a cleanup item,
update the affected catalog example, `design-system/css/tokens.css`,
`design-system/js/themes.js`, and `design-system/inventory.md` in the same
change, and regenerate `design-system/index.html` with
`python3 design-system/tools/build.py`.
