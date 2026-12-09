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
- Leave a blank line before each section's bullet list, use contiguous bullets
  without blank lines between entries, and wrap continuation lines with two
  spaces of indentation.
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

When adding or changing UI, consult the
[design system inventory](design-system/inventory.md) for existing patterns and
their source locations. Open the offline catalog at
[design-system/index.html](design-system/index.html) to compare layouts,
control states, and themes.

Reuse the production app’s components, styles, and theme tokens where possible.
Follow the production code when it differs from the catalog. Examples marked
as proposed or illustrative are design ideas.

When a UI change alters a documented pattern, update the affected catalog
example and inventory entry in the same PR. Regenerate
`design-system/index.html` with `python3 design-system/tools/build.py` after
editing its definitions.
