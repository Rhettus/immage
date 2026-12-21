# Back up and restore from the command line

Save and restore the same backups as **Preferences › General › Backup** from a
terminal or a script. No Immage window opens.

## Start the command

| System | Command |
| --- | --- |
| Linux | The path of your AppImage, such as `./Immage.AppImage` |
| macOS | `/Applications/Immage.app/Contents/MacOS/immage` |
| Windows | `immage-cli.exe` in the Immage installation folder |

The examples below use `immage`. Replace it with the command for your system.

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
| `backup create FILE.zip` | Saves a backup. |
| `backup inspect FILE.zip` | Shows the parts in a backup. |
| `backup restore FILE.zip` | Shows what a restore would replace. |
| `backup restore FILE.zip --yes` | Restores the backup. |
| `--help` | Shows all commands and options. |
| `--version` | Shows the Immage version. |

### Options

| Option | Use |
| --- | --- |
| `--only PART,...` | Save or restore only these parts. |
| `--overwrite` | Replace an existing file with `create`. |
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
| 1 | The command failed. The message says why. |
| 2 | An argument is wrong, or `restore` needs `--yes`. |
| 3 | Immage is open, or another backup or restore is running. |

To open a folder named `backup` from a terminal, use `immage ./backup`.
