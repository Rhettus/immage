#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 the Immage authors

# make sure the SD card importer Immage builds against is in immporter/ at
# the commit app/immporter.rev pins: cloned when missing, checked out when
# it is elsewhere. immporter/ is gitignored (its own repo), so the pin is
# what keeps an older Immage commit buildable. its node packages are
# installed too, as type checking reads them
set -eu

root=$(cd "$(dirname "$0")/../.." && pwd)
repo=https://github.com/Rhettus/immporter
dir="$root/immporter"
rev=$(head -n 1 "$root/app/immporter.rev" | tr -cd '0-9a-f')
if [ -z "$rev" ]; then
  echo "app/immporter.rev names no commit" >&2
  exit 1
fi

if [ ! -d "$dir/.git" ] && [ ! -f "$dir/package.json" ]; then
  git clone "$repo" "$dir"
fi
if [ -d "$dir/.git" ] &&
   [ "$(git -C "$dir" rev-parse HEAD)" != "$(git -C "$dir" rev-parse --verify "$rev^{commit}" 2>/dev/null || true)" ]; then
  # up to 0.53.0 this script patched the importer at this commit, and those
  # edits would keep the checkout there; they are in the pinned commit now
  if [ "$(git -C "$dir" rev-parse HEAD)" = 44cd501403f153d9245cf01aa85a363b8032d683 ] &&
     [ -n "$(git -C "$dir" status --porcelain)" ]; then
    git -C "$dir" stash push --include-untracked --message "Immage's old importer patches"
    echo "immporter/ had Immage's old patches applied: kept them in its git stash" >&2
  fi
  if [ -n "$(git -C "$dir" status --porcelain --untracked-files=no)" ]; then
    echo "immporter/ has uncommitted changes: leaving the revision as it is" >&2
  else
    git -C "$dir" cat-file -e "$rev^{commit}" 2>/dev/null || git -C "$dir" fetch origin
    git -C "$dir" checkout --detach "$rev"
  fi
fi
# MSYS2's shell on Windows does not see Windows' Node; the npm step is then
# run from PowerShell (app/WINDOWS.md)
if [ ! -d "$dir/node_modules" ]; then
  if command -v npm >/dev/null 2>&1; then
    (cd "$dir" && npm ci)
  else
    echo "npm not found: run 'npm ci' in immporter/ before building the app" >&2
  fi
fi
