# Immich

Connect a self-hosted [Immich](https://immich.app) library to find photos,
check imports for duplicates, and upload exports to albums. Immage does not
copy imported photos to Immich.

## Recommended workflow

Use an Immich external library and open the same originals in Immage so you
can return to your edits later.

1. Add your originals folder as an external library in Immich and scan it.
2. Mount that same folder on your computer. Immage needs write permission
   to save XMP sidecars.
3. [Connect Immage to Immich](#setting-it-up). In **Preferences › Immich ›
   Opening search results**, [match the two folder paths](#open-results-from-an-external-library).
4. Click **Test** and check the example. A check mark confirms the file on this
   computer; a cross explains why it would download.
5. Open an Immich search result. Immage opens the original in place and saves
   adjustments in an XMP sidecar, AI Denoise included. In DNG mode, **Denoise to DNG…** saves its DNG beside the original.

### Edit and export without a shared folder

If Immage cannot reach the original or the photo was uploaded directly,
Immage downloads a temporary copy for editing. You can
[export the finished photo to an Immich album](#exporting-to-an-album).
Exports save finished appearances as new photos; editable adjustments and
sidecars stay with the temporary copy. The status message
“downloading the original from Immich…” indicates a temporary copy.

### Save an Immich RAW with its edits

Save a downloaded RAW and its adjustments locally:

1. Open the RAW and select **Detail** in **Adjustments**.
2. Select **Save local copy…** under **Detail** and choose a folder.
3. Confirm the copy (choose keep both if needed). Immage opens the saved
   RAW with its edits and shows **AI Denoise**.
4. Use **AI Denoise**: in place, or in DNG mode with **Denoise to DNG…** to save a DNG beside the local RAW.

Immage works with Immich 3.2 or newer, supporting videos with local or sidecar
markup.

## Setting it up

<a id="1-make-an-api-key-in-immich"></a>
### Create an API key in Immich

In Immich's web page, open **Account Settings › API Keys** and create a
key with required permissions:

| Permission | Needed for |
| --- | --- |
| `asset.read` | checking imports and searching |
| `asset.view` | thumbnails |
| `asset.download` | downloading originals |
| `asset.upload` | exporting |
| `album.read` | listing albums |
| `album.create` | creating albums |
| `albumAsset.create` | adding exported photos to albums |
| `person.read`, `tag.read` | People and Tags filters (optional) |
| `library.read` | listing external libraries (optional; admin keys only) |

Only `asset.read` is needed to check imports. Copy the key immediately; Immich
shows it only once.

<a id="2-enter-it-in-immage"></a>
### Enter the key in Immage

Open **Preferences** (⌘,) and select the **Immich** tab.

- **Use Immich**: enable Immich integration, import checks, search, and menus.
- **Server URL**: your server address (`https://photos.example.com`).
- **API key**: paste your key. Stored securely in your system keychain. Shows
  **stored**, **Replace**, and **Forget**.
- **Self-signed certificate**: turn on for untrusted certificates.

Click **Test** beside **Connection** to verify. Settings save as you type.
Changing the server URL or certificate setting requires entering the key again.

![Preferences, Immich tab, with the path settings filled in](images/immich-prefs.png)

<a id="3-duplicates-during-import-optional"></a>
### Check for duplicates during import (optional)

- **Match the folder path**: check duplicates only when Immich has the photo at
  the imported path. Leave off to match anywhere.
- **Destination as Immich sees it**: the import destination path inside Immich
  (e.g., `/mnt/photos`). A **Use …** button fills it in after testing.

```
This computer                          Immich server
─────────────                          ─────────────
Import destination                     Destination as Immich sees it
/Volumes/photos            ── scanned as an external library ──>  /mnt/photos
  └ 2026/November/IMG_0412.CR3           └ 2026/November/IMG_0412.CR3
                                            already there: duplicate
```

<a id="4-opening-search-results-for-external-libraries"></a>
### Open results from an external library

Map external library folders to open files directly instead of downloading:

- **External library path**: the library folder as Immich sees it (e.g., `/mnt/photos`).
- **Folder on this computer**: the local or network folder containing the same
  photos. Unmounted shares show as offline in **Library**.

For example, mapping `/mnt/photos` to `/Volumes/photos` opens matching files
directly; outside paths or direct uploads download automatically.

Blank fields borrow importer values. An example line below the fields shows
how results open. Downloaded RAWs can be saved via [save a local copy](#save-an-immich-raw-with-its-edits).

## Searching

Immich search is part of **Find**. Choose **Immich** or **Both** under **Search in**.

- **Immich library**: choose **External libraries**, **All photos**, or a specific library.
- **Smart**: search by content using Immich's machine learning (`dog on a beach`).
- **Filename**: search names and descriptions.
- **Filters**: narrow by date, rating, **Favorites**, **RAW only**, camera,
  lens, keywords, **People**, **Albums**, and **Place**.
- **Both search**: local-only filters (exposure, flags) hide remote results.
- **Saved filters**: [saved filters](library.md#saved-filters) can search Immich.

Results load up to 250 per page. Mapped local files merge with primary results;
virtual copies remain separate. Smart searches in folders route to Immich when mapped,
falling back to local CLIP. **Show more like this** ranks by the photo.

## Opening a result

Double-click a result to open and edit it. 

- Mapped files open in place with sidecars.
- Unmapped files download a temporary copy.

Find edited photos via `Pick` tag in Immich or **Keywords** in Immage. Set
**Keywords for edited photos** in Preferences › New Photos to sync ratings and
labels. Right-click a result for **Show in Immich** or **Show Results in Immich**.
Choose **Import Parent Folder** to add the containing folder to **Folders**.

## Copying results into a folder

Drag a result onto a folder in the **Folders** card to copy it with its sidecar.
Unmapped results download the original (checksum verified).

## Exporting to an album

Set **Save to** to **Immich album** in Export, choose an album or create a new
one. See [Export](export.md).

## When something goes wrong

| Message | What to do |
| --- | --- |
| **could not connect: …** | Check server address and status; check **Self-signed certificate** if needed. |
| **the key lacks asset.read** | Add permission in Immich. |
| **Enter the API key for this server…** | Enter the key for the new server address. |
| **Enter the API key again to change the certificate setting** | Enter key, then toggle certificate setting. |
| **The server redirected the request…** | Enter the final URL (`https://`). |
| **the API key lacks… (thumbnails, downloads)** | Add `asset.view` or `asset.download`. |
| **the API key lacks… (exporting)** | Add export permissions (`asset.upload`, `album.read`, etc.). |
| **no photos in Immich match the search** | Loosen search or select **All photos**. |

Mapped local files must remain inside the configured local folder.
