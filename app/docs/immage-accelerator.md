# Immage Accelerator (Experimental)

Immage Accelerator is for browsing large photo libraries and getting to the
photo you want to edit faster when the originals live on a network share or
slower disks. It can make a substantial difference on a low-powered NAS such
as a Raspberry Pi, where repeatedly opening originals over the network to read
metadata or generate grid thumbnails adds up. Reusing that work can make
browsing and editing over Wi‑Fi comfortably usable. Opening an original still
depends on the speed of your connection. Expect a smaller gain when your
photos already live on fast local NVMe storage.

Run Immage Accelerator once on the NAS and connect as many Immage clients as you need to
the same library. The server indexes metadata once and, with thumbnail caching
enabled, builds a shared cache that every client can reuse. If you clear
Immage’s local caches, the server still has its metadata index and cached
previews. Immage can use them again as you browse, without regenerating those
thumbnails from the originals.

The shared cache covers embedded camera previews for unedited originals.
Immage still opens originals through the mounted share for editing and
exporting, and renders thumbnails for edits and virtual copies locally.
Optional server-side CLIP lets clients share an analysis index for Smart
Search, too.

## Get started

Setup takes three steps: install the server on the NAS, paste its connection
code into Immage, and choose the matching folder on this computer.

### 1. Install the server on the NAS

Pick the route for your NAS below. On every route, the first start downloads
about 608 MB of CLIP model files in the background. Smart Search starts once
they're in, and everything else works at once. Anyone who can read the
container log or the installer output can see the API key, so keep them
private.

#### On any NAS with Docker

On the NAS, run the installer:

```bash
curl -fsSLO https://github.com/Rhettus/immage-accelerator/releases/latest/download/install.sh && sh install.sh
```

Shortcut: `curl -fsSL https://github.com/Rhettus/immage-accelerator/releases/latest/download/install.sh | sh`

The installer asks a few questions, each with a default you can accept: the
photo folder, the NAS account that reads it, the port (8793), whether to keep
the thumbnail cache (on), whether to turn on CLIP Smart Search (on), and
whether to use HTTPS (off). It generates the API key, starts the server and
prints a connection code. Paste that code in step 2, or see
[Connect the server](#connect-the-server) to enter the details by hand.

To upgrade later, run `sh install.sh upgrade` in the same directory. Docker
with Compose is required; [Manual install](#manual-install) lists the
prerequisites.

#### Synology

1. In Container Manager, select **Project**, then **Create**.
2. Paste the contents of `docker-compose.yml` from the
   [latest Immage Accelerator release](https://github.com/Rhettus/immage-accelerator/releases/latest) (also in the repository's
   `templates/synology` folder).
3. Change the photo folder (`/volume1/photo` by default) and set `PUID` and
   `PGID` to an account that can read it. Find the IDs with `id <user>` in an
   SSH session, or ask your NAS admin. The template's defaults are a common
   starting point.
4. Set `MORFPHOTO_PUBLIC_URL` to the NAS address, such as
   `http://192.168.1.20:8793`.
5. Start the project. Then open the container's log and copy the line that
   starts `Immage Accelerator connection code:`.

#### Unraid

1. Download `immage-accelerator.xml` from the
   [latest Immage Accelerator release](https://github.com/Rhettus/immage-accelerator/releases/latest) and copy it to
   `/boot/config/plugins/dockerMan/templates-user/` on the Unraid server.
2. On the **Docker** tab, select **Add Container** and choose
   **immage-accelerator** under **Template**.
3. Set the photo share (default `/mnt/user/photos/`) and `MORFPHOTO_PUBLIC_URL`
   (for example `http://tower.local:8793`), then select **Apply**.
4. Open the container's log and copy the line that starts
   `Immage Accelerator connection code:`.

### 2. Connect Immage

In **Preferences → Immage Accelerator**, select **Paste connection** and paste
the connection code. Immage fills in the server URL, the API key and **Server
folder**, stores the key in the OS keychain, and runs **Test**. If you didn't
set `MORFPHOTO_PUBLIC_URL`, the log shows only the key: type the server URL
yourself and paste the key into **API key**. See [Connect the
server](#connect-the-server) for the details.

### 3. Choose the folder on this computer

Set **Folder on this computer** to the mounted share with the same contents,
for example `/Volumes/photos`. A file listed as `/photos/2026/example.raw`
then opens from `/Volumes/photos/2026/example.raw`. Folders inside that folder
are always treated as network shares: when the share isn't mounted, Library
shows them as offline (a red dot on the drive heading) and they can't be
opened until it is mounted again. Then turn on **Enable Immage Accelerator**
and add the mounted folder to your [Library](library.md).

## Connect the server

Paste connection in [Get started](#get-started) fills these in for you. To enter the
details yourself instead, type the server URL and API key in the fields. For
example, use `http://nas-hostname:8793` on your local network,
`https://photos.example.net:8793` with the TLS Compose override, or your HTTPS
URL if you have set up a reverse proxy. Set **Server folder** to the path as
Immage Accelerator sees it, usually `/photos`.

If you entered the details yourself, select **Test** before turning on
**Enable Immage Accelerator**.

Settings are saved as you change them: switches and the folder picker at
once, text fields when you leave them, and anything left when you close
Preferences. The switch stays off in the saved settings until the URL,
key and both folders are filled in.

Video catalog entries require an Immage Accelerator server build with video catalog
support. Mount the matching share to play videos. Immage saves culling marks
in `<filename>.<ext>.xmp` beside the video on writable shares. On read-only
or unmounted shares, marks stay in Immage's local catalog.

Use **Replace** to enter a new key. **Forget** removes the stored key and
disables the integration. To keep the key while using file-based browsing,
turn off **Enable Immage Accelerator**. Refresh the Library folders to apply the
change to the current view.

## Offline thumbnail browsing

In **Preferences → Immage Accelerator**, turn on **Sync
thumbnails for offline browsing** to keep the server's thumbnails for the
photos in the mapped catalog on this computer. The switch is off by default
and is saved automatically when you change it.
Thumbnails are downloaded and refreshed in the background as the catalog syncs; this can use
additional disk space and network bandwidth. The cache's usage bar marks this
thumbnail data separately from other library thumbnails. Immage uses the JPEGs
the server has available, so some catalog items may not have a synced preview.
Downloads pause when the thumbnail cache's disk runs low on free space.
Use **Clear** in Cache preferences or **Forget** in the Accelerator preferences
to remove the offline copies. Clearing them while the switch remains on lets
background sync refill the cache. Changing servers or the mapped server folder
starts syncing thumbnails for the new mapping.

When the mapped share is disconnected, Immage can still show the catalog and
the thumbnails already synced for offline browsing. The originals still require
the mapped photo source to be mounted, and edits or virtual copies need that
source unless their rendered thumbnail is already cached locally. Selecting an
offline photo does not open it. Reconnect the share to open or edit the photo.
Turning the switch off stops future thumbnail syncing; it does not remove
thumbnails until the relevant cache is cleared.

## Browse and search

Immage requests subfolders from Immage Accelerator as you expand the folder tree.
The tree shows folders that contain indexed photos or lead to them.
Empty and unindexed folders stay out of the tree. Library filters and Find
prefer the metadata from the current server index for mapped network shares.
Photos, edits, and file moves can take until the next Immage Accelerator index update
to appear.

With morfPhoto v0.15.9+ or Immage Accelerator v0.16.0+, Immage optimizes catalog
and thumbnail loading while staying compatible with older morfPhoto and Immage
Accelerator servers:

- **Progressive loading:** Immage shows the first page of photos immediately
  while remaining pages load in the background.
- **Compressed persistent connections:** API requests use gzip compression and
  persistent Keep-Alive connections for smaller, faster syncs.
- **Local catalog and subfolder caching:** Immage caches folder catalogs on
  disk (up to 32 folders / 64 MiB) and subfolder listings in memory, validating
  both with `ETag` / `304 Not Modified` checks so unchanged folders open with
  zero catalog re-download. The catalog cache clears automatically when you
  change the server URL or folder mapping, or when you select **Forget**. The
  [local catalog](#local-catalog) opens folders first when it has them.
- **Local thumbnail caching:** Thumbnails of unedited originals, on screen
  or not, come from Immage Accelerator: Immage keeps them in a local thumbnail
  cache (up to 256 MiB) and revalidates them via `ETag` / `304 Not Modified`
  before downloading a new preview. Nothing is read from the share for them.
  If the server isn't answering, the cached preview is shown; only a photo
  with no server preview at all is rendered from the mounted file. Edited
  photos and virtual copies always use Immage's rendered thumbnails. Clearing
  **Library thumbnails** in **Preferences → Performance** or selecting
  **Forget** in **Preferences → Immage Accelerator** also clears
  the local Immage Accelerator thumbnail cache.

While Immage Accelerator is turned on, Immage never reads a mapped folder's files from
the share to list them. If the server isn't answering, the folder is shown from
Immage's local copy of the catalog. If it has no local copy of that folder yet,
the folder is shown as unavailable, with a message in the status bar, until the
server can be reached; refresh to try again. With Immage Accelerator turned off in
**Preferences**, its folder is read like any other folder.
**Show more like this** on a photo in a mapped folder is answered by the server
too, from the photo's stored analysis, and merges with the results from Immich and
from Immage's local index; it needs an updated Accelerator server. A photo not
yet analyzed there, or an older server, leaves the server out of the results, and
a message says so when no other source could answer.

## Smart Search on the NAS

Enable the CLIP Compose override on the Immage Accelerator server and install its pinned
model on NAS storage. In Immage, open a mapped folder and choose **Smart** with
**This folder** or **All folders** in Find. Enter a description such as “a dog
on a beach”. Immage Accelerator ranks indexed, unedited originals, including photos
Immage has never opened. The desktop CLIP model is optional for these searches.

CLIP provider precedence per folder is **Immage Accelerator**, then **Immich**, then
**local CLIP**. While Immage Accelerator answers with active CLIP indexing, Immage skips
local CLIP analysis for all photos (originals, edited photos, and virtual
copies) inside the mapped folder, and excludes them from Find's local analysis
backlog. In **All folders** searches, Immage combines Immage Accelerator results for the
mapped share with Immich or local CLIP results for other folders. A minimum
star rating is applied by Immage Accelerator on its mapped share, even when
Immich also covers the same photos.

While the NAS builds its index, Immage shows how many matching originals are
indexed. On the NAS, inspect the `clip` section of the authenticated index
status to see progress and preview failures. The worker can reuse thumbnails
already cached by Immage Accelerator.

Immage waits up to 22 seconds for NAS Smart Search responses so cold NAS disks
have time to spin up and respond without falling back prematurely. Image queries
and searches filtered to edited photos use the desktop index. If the server does
not answer, has CLIP disabled, or cannot handle an active filter, Immage falls
through immediately to the next available provider (Immich if mapped for that
folder, otherwise local CLIP) and shows a notice.

## Local catalog

With Immage Accelerator on, Immage keeps a copy of the server's catalog on
this computer: each photo and version under the mapped server folder, with the
fields Find's filters use (file type, camera, lens, exposure, rating, labels,
keywords and dates). It updates in the background, a few seconds after launch,
after you change the settings and about every minute while Immage is open. With
an Immage Accelerator server that offers the change feed, only what changed is
downloaded. Older servers are read in full at most every ten minutes. The sync
pauses while you open, edit or browse photos, so it never slows your work.

Open **Preferences → Immage Accelerator** and look at **Local
catalog**:

- **Last synced** is when the copy last matched the server.
- **Photos in the local copy** is how many photos it holds.
- **Syncing** shows progress while a sync runs.
- **Last error** appears when a sync fails, for example when the disk is full.
  Immage keeps what it has and tries again, waiting longer after each failure.
- **Resync now** discards the local copy and downloads the catalog again.

Selecting **Forget**, or saving a different server URL or server folder, also
empties the local copy. The copy is disposable: deleting it loses nothing.
If the file cannot be opened, Immage works without it. Folders and Find then
read the server as described above.

### Folders open from the local copy

A folder under the mapped folder shows its photos from the local copy at once,
before the server is asked anything. Immage then asks the server whether its
catalog has changed since the last sync. If it has not, the copy is the final
list and no catalog is downloaded. If it has, the folder is read from the
server as before while the sync catches up, and the folder refreshes by itself
when the sync has changed photos in it.

When the server does not answer within about a second and a half, the copy
stands and the status bar says **Showing the local catalog, synced** with the
time of the last sync. Rating, label and keyword changes made on the server
since then are missing until it answers again. A folder the copy knows nothing
about is read from the server, and then from the files, as before.

The folder tree reads the server's subfolders first, then the local copy when
the server does not answer, then the files.

### Finding picked photos

With XMP indexing enabled, Immage Accelerator indexes the `Pick` keyword from the
photo’s sidecar. In Immage, choose **Find → Keywords → Picked** when searching
folders indexed by Immage Accelerator. When using the Immage Accelerator Library API directly,
use the `keyword=Pick` filter.

### Your changes show at once

The server learns of a change made in Immage only when it next indexes the
photo's sidecar, which can be minutes later. Until then Immage shows your
change itself, in folders, the folder tree and Find, so nothing seems to revert:

- A pick, rating, reject, color label, keyword, capture time or edit you save shows at
  once in the folder and in Find's results and filter lists.
- A photo you move, copy, rename, delete or move to the Trash in a folder under
  the mapped folder leaves or appears in its folders and in Find at once. A
  photo arrives with the information the local copy had of the original, so a
  photo from outside the mapped folder shows once the server has indexed it.
- A virtual copy you make or remove shows at once.

Each change is forgotten when the server reports the same values for the photo.
If the server reports a change of the photo more than a minute after yours (for
example another computer changed it), the server's values show, and nothing is
kept longer than half an hour. These changes are not saved: after you quit and
start Immage again the server's values show until it has indexed your changes.
Forget, Resync and a changed server drop them too. Semantic (Smart) searches
and folders read from the server because the copy is out of date show the
server's values.

While the mapped share is not mounted or is not answering, its photos still
show from the local copy, each with a small red dot (the red of the drive's
offline dot) and the tooltip **Photo's drive is offline**. Their thumbnails
come from the offline-browsing cache when that option is enabled and a synced
thumbnail exists; otherwise they come from Immage's or Immage Accelerator's existing
caches, or stay empty. Clicking such a photo selects it but does not open it,
and the status bar says the photo is on an offline drive. Open it once the
share is connected again.

### Find reads the local copy

With **All folders** and a metadata search (filters, or a file name search),
Find reads the local copy by database queries and loads only the photos that
match, so a narrow filter over a library of 150,000 photos answers in a few
hundredths of a second and the filter lists count the whole library. This
needs the copy to be complete; until the first sync finishes Find lists the
server's folders as before, and the filter lists hold the photos Immage has
already read. Smart (photo content) searches are unchanged.

Camera and lens names from the server are shown as Immage shows the ones it
reads itself, using darktable's camera names (**Nikon Z 6**, **Canon EOS R5**,
**Sony ILCE-7M3**). A lens keeps the server's name except for Canon RF and RF-S,
and Nikkor, Tamron and Viltrox names, which are spelled as darktable spells them.

## Monitor NAS activity

With Immage Accelerator enabled and saved, select **Rescan library now** in its
Preferences tab to ask Immage Accelerator to recheck files and reread metadata across
its configured library. The scan runs on the NAS in the background. If a scan
is already running, wait for it to finish before requesting a full rescan.

Expand **NAS activity** to see **Photos indexed** and **Videos indexed**, scan
progress, thumbnail counts, and CLIP coverage and failures. The indexed counts
cover files still present across the whole server library and require an updated
Immage Accelerator server.
Scan progress covers the files visited in the current or most recent pass,
which can be a subset of the library. The panel refreshes about every 10 seconds
while expanded. The on-disk thumbnail count
is measured about every 30 seconds while thumbnail warming is available and
includes files written before the last restart. The generated and checked counts
reset on restart. Older servers may omit some counters.

## Advanced setup

These sections cover storage planning, manual deployments, upgrades, and the
optional HTTPS, thumbnail and CLIP features. Most NAS setups need only
[Get started](#get-started).

### Where your photo data lives

Your original photos stay on the photo share, and their XMP sidecars remain
the system of record for edits and other sidecar metadata. Accelerator stores
only data it can rebuild from the photos and sidecars: the metadata index,
cached thumbnails, and optional CLIP embeddings. If its stored data is lost,
Immage Accelerator rebuilds it from the photos. While the server isn't answering,
Immage shows mapped folders from its local copy of the catalog and the
thumbnails it already has, rather than reading the share (see
[Local catalog](#local-catalog)); Find
leaves out mapped folders it can't list. Turn Immage Accelerator off in Preferences to
read the share as an ordinary folder instead.

Immage Accelerator grew out of [morfPhoto](https://github.com/morfredus/morfPhoto),
created by Frédéric Biron (morfredus). The project is licensed GPL-3.0-only.
The Docker image and Compose files below come from [Rhettus/immage-accelerator](https://github.com/Rhettus/immage-accelerator).

### How much NAS storage to reserve

The figures below are planning estimates in GiB. They cover Accelerator data
only. Your original photos and XMP sidecars stay on the photo share.

| Photos | Metadata catalog (`/data`) | Optional thumbnail cache | Optional CLIP model and index |
| ---: | ---: | ---: | ---: |
| 10,000 | 0.08–0.31 GiB | 0.2–0.6 GiB | About 0.6 GiB |
| 100,000 | 0.8–3.1 GiB | 1.9–5.7 GiB | About 1 GiB |
| 500,000 | 3.8–15.3 GiB | Up to about 8 GiB | About 2.5 GiB |

- **Metadata catalog:** The estimate assumes 8–32 KiB per photo for SQLite
  records and indexes. Large EXIF records, lots of keywords, and virtual
  copies can increase that. The supplied Compose file puts the catalog in the
  Docker volume `morfphoto-data`, so check free space on the disk that holds
  Docker's volumes. Leave room for SQLite's temporary growth during indexing.
- **Thumbnails:** The examples assume cached JPEGs average 20–60 KiB. Camera
  previews vary in size, and some photos have no eligible embedded preview.
  The cache has an approximately 8 GiB JPEG budget across its shards. A
  500,000-photo library at the example sizes would need about 10–29 GiB for
  every preview, so expect partial coverage at that scale. Filesystem
  overhead adds to actual disk usage. The cache skips new writes when its
  filesystem has less than 512 MiB free.
- **CLIP:** The model is a one-time download of about 608 MB per server.
  Each photo adds a 2 KiB embedding before SQLite overhead. The table
  allows for storage on roughly one 4 KiB database page per indexed photo.
  Keep extra space for database writes and model updates.

For a starting budget with both options enabled, reserve roughly **5 GB**
for 10,000 photos, **20 GB** for 100,000, or **50 GB** for 500,000, spread
across the catalog and cache volumes. Measure your actual usage after
indexing a representative folder before sizing a larger deployment.

### Manual install

Immage Accelerator is published from
[Rhettus/immage-accelerator](https://github.com/Rhettus/immage-accelerator).
Download the Compose files from the
[latest published release](https://github.com/Rhettus/immage-accelerator/releases/latest).
The base Compose file defaults to the image tag for that release. To follow
future releases with `docker compose pull`, set
`MORFPHOTO_IMAGE=ghcr.io/rhettus/immage-accelerator:latest` in `.env`.

You need Docker with Compose, a directory of photos the container can read,
and a network share that exposes those same photos to the Immage computer.
Use NAS storage for the optional caches. The image supports AMD64 and ARM64.

1. Create and enter a new deployment directory, then download the release files.

   ```bash
   (
     mkdir -p /storage/immage-accelerator || exit 1
     cd /storage/immage-accelerator || exit 1
     release=$(curl -fsSL -o /dev/null -w '%{url_effective}' \
       https://github.com/Rhettus/immage-accelerator/releases/latest) || exit 1
     case "$release" in
       https://github.com/Rhettus/immage-accelerator/releases/tag/v*) ;;
       *) echo "Could not resolve the latest Immage Accelerator release" >&2; exit 1 ;;
     esac
     base="https://raw.githubusercontent.com/Rhettus/immage-accelerator/${release##*/}"
     for file in docker-compose.yml docker-compose.thumbnails.yml docker-compose.clip.yml docker-compose.tls.yml .env.example; do
       curl -fSLo "$file" "$base/$file" || exit 1
     done
     cp -n .env.example .env
   ) && cd /storage/immage-accelerator
   ```

2. Set `PHOTOS_DIR` in `.env` to the absolute path of the photo folder on the
   NAS. Set `PUID` and `PGID` to a NAS account that can read it. The container
   mounts this folder read-only as `/photos`. Generate a bearer key with
   `openssl rand -hex 32` and put it in `MORFPHOTO_API_KEY`. The default port is
   8793. Keep the key for the Immage connection setup.
3. For metadata-only browsing, run `docker compose pull && docker compose up -d`.
   The first start registers `/photos` and starts the catalog scan. Use
   `sudo` if your NAS requires it for Docker. For optional features, add the
   corresponding Compose overrides below.

### Upgrade or roll back an existing deployment

If you used the installer, upgrade by running `sh install.sh upgrade` in the same
directory. For Compose deployments, follow the steps below.

Keep the existing deployment directory, Compose project name, `.env` and
override files. Back up the catalog volume and record the previous image.
Set `MORFPHOTO_IMAGE=ghcr.io/rhettus/immage-accelerator:0.16.1` in `.env` if
your Compose file uses that variable. Otherwise, change its `image:` field.
Pull and recreate with the same Compose options for both commands. For
example, for a deployment with thumbnail caching and HTTPS:

```bash
docker compose -f docker-compose.yml -f docker-compose.thumbnails.yml -f docker-compose.tls.yml pull &&
docker compose -f docker-compose.yml -f docker-compose.thumbnails.yml -f docker-compose.tls.yml up -d
```

Use your existing override list, including CLIP if enabled. This keeps your
catalog volume, caches and API key. To roll back, restore your previous image
and Compose options and repeat the pull and startup. Avoid
`docker compose down -v`, which removes the catalog volume.

### Optional HTTPS

Use the `docker-compose.tls.yml` file from the same release as the image.
Obtain a PEM certificate chain and matching unencrypted
PEM private key for the hostname Immage will use. Set these values in `.env`:

```dotenv
MORFPHOTO_TLS_HOSTNAME=photos.example.net
MORFPHOTO_TLS_CERT_FILE=/storage/certs/photos.example.net-chain.pem
MORFPHOTO_TLS_KEY_FILE=/storage/certs/photos.example.net-key.pem
```

The certificate and key paths refer to files on the NAS. The override mounts
them read-only. Grant the configured `PUID` and `PGID` read access while keeping
the private key restricted. For a private CA, set `MORFPHOTO_TLS_CA_FILE` to
the absolute NAS path of its PEM CA bundle so the container health check can
verify the certificate. Install the private CA in the system trust store on
each computer running Immage.

```bash
docker compose -f docker-compose.yml -f docker-compose.tls.yml pull
docker compose -f docker-compose.yml -f docker-compose.tls.yml up -d
```

Include any thumbnail and CLIP overrides you already use in each Compose
command. Enter `https://photos.example.net:8793` in Immage using your hostname
and published port, and keep your existing API key. The published port serves
HTTPS and the API backend is accessible on container loopback.

You manage certificate renewal. After replacing the files, run
`docker compose -f docker-compose.yml -f docker-compose.tls.yml up -d --force-recreate`,
including any other deployment overrides. Recreating the container refreshes
the mounts when renewal replaces the files by atomic rename.

#### Use a Let’s Encrypt certificate on a private NAS

Use a hostname under a domain you control, such as `photos.example.net`.
Configure local or VPN DNS so that Immage computers resolve that hostname to
the NAS. The DNS-01 challenge verifies a public TXT record, so you can keep
the NAS private without forwarding any ports. [Let’s Encrypt DNS-01 documentation](https://letsencrypt.org/docs/challenge-types/#dns-01-challenge)

1. Install [Certbot](https://certbot.eff.org/) on the NAS or on an admin computer.
   Request the certificate, substituting your own hostname.

   ```sh
   sudo certbot certonly --manual --preferred-challenges dns -d photos.example.net
   ```

2. Add the TXT record Certbot displays at `_acme-challenge.photos.example.net`
   in your public DNS zone. Wait until the record is visible in public DNS
   before continuing in Certbot. Remove the challenge record after issuance.
3. Copy the contents of the issued `fullchain.pem` and `privkey.pem` to
   restricted files on the NAS. Certbot prints their paths after issuance.
   Set `MORFPHOTO_TLS_CERT_FILE` to the NAS path of `fullchain.pem` and
   `MORFPHOTO_TLS_KEY_FILE` to the NAS path of `privkey.pem`. Give the
   configured container user read access to both files. Leave
   `MORFPHOTO_TLS_CA_FILE` unset for Let’s Encrypt.
4. Start with the TLS override above. From an Immage computer, check
   `curl https://photos.example.net:8793/healthz` using your hostname and
   published port. Enter the same HTTPS URL, without `/healthz`, in Immage
   and keep your existing API key.

Certbot runs outside Immage Accelerator. To renew a manual certificate, repeat the
Certbot command and complete the new TXT challenge when prompted. Replace both
PEM files and recreate the container with the same Compose overrides. For
unattended renewal, use a Certbot DNS plugin for your provider and a deploy
hook that updates the NAS files and recreates the container after a successful
renewal. [Certbot DNS plugins and renewal hooks](https://eff-certbot.readthedocs.io/en/stable/using.html#renewing-certificates)

### Optional thumbnail cache

Set `MORFPHOTO_THUMBNAIL_DIR` in `.env` to a directory on NAS storage, such as
`/storage/morfphoto/thumbnail-cache`. Create it and give the configured
`PUID` and `PGID` write access. Apply it with
`docker compose -f docker-compose.yml -f docker-compose.thumbnails.yml up -d`.

With an Immage Accelerator server that supports grid-sized thumbnails, each JPEG fits
within 400 × 400 pixels. The server uses a larger embedded camera preview when
the thumbnail is too small, preserves the aspect ratio, and keeps smaller
previews at their original size. After a server upgrade, background warming
revisits indexed photos and replaces older cached thumbnails within the existing
cache budget.
Use the same Compose files on future upgrades to keep the cache attached.

### Optional CLIP Smart Search

Set `MORFPHOTO_CLIP_DIR` to a writable directory on NAS storage, such as
`/storage/morfphoto/clip`. It holds the model and persistent embedding database.
With the default `MORFPHOTO_CLIP_THREADS=1`, inference uses one CPU thread.

Create the `model/onnx` subdirectory, then download these files into your CLIP
directory. The worker checks their hashes when it starts.

```bash
clip_dir=/storage/morfphoto/clip
mkdir -p "$clip_dir/model/onnx"
model_url='https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/6b7c523703ae26e39be4b03774966f8571c7f523'
for asset in tokenizer.json onnx/text_model.onnx onnx/vision_model.onnx; do
  curl -fL --retry 3 "$model_url/$asset" -o "$clip_dir/model/$asset" || break
done
```

The download is about 608 MB. Instead of this manual download, you can set
`MORFPHOTO_CLIP_DOWNLOAD=1` in `.env` and let the container fetch the model files
on first start when they are missing.
Once the model files are present, however they got there, include
`-f docker-compose.clip.yml` along with the base and any thumbnail override.
For example, to enable both:

```bash
docker compose -f docker-compose.yml -f docker-compose.thumbnails.yml -f docker-compose.clip.yml pull
docker compose -f docker-compose.yml -f docker-compose.thumbnails.yml -f docker-compose.clip.yml up -d
```

The worker starts from the saved catalog and reuses thumbnails when available.
