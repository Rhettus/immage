# Immage Accelerator

Browse a large network library (NAS or network share) faster. Immage Accelerator indexes photo details on the server and caches previews, so Immage does less work while browsing. Opening and editing originals still uses the network connection. Local storage libraries need no setup.

Install one server on your NAS and connect each Immage computer. The server indexes photo details once. Its optional thumbnail cache is shared across clients. Clearing a computer's local cache leaves the server index intact.

The server makes previews of unedited originals. Immage renders your edits and virtual copies, and can [share their thumbnails](#share-edited-thumbnails) through the server. Exports are always rendered on your computer. Optional server-side CLIP powers Smart Search across the NAS, and optional server-side Face detection feeds [People](people.md) without reading NAS originals over the network.

## Get started

Set up the NAS server, connect it in Immage, then map the matching folder on this computer.

### 1. Install the server on the NAS

Pick your NAS route below. The first start downloads about 608 MB of CLIP model files in the background. Smart Search starts when ready. Keep API keys private.

#### On any NAS with Docker

Run the installer:

```bash
curl -fsSLO https://github.com/Rhettus/immage-accelerator/releases/latest/download/install.sh && sh install.sh
```

Shortcut: `curl -fsSL https://github.com/Rhettus/immage-accelerator/releases/latest/download/install.sh | sh`

The installer sets defaults for the photo folder, NAS account, port (8793), thumbnail cache (on), CLIP Smart Search (on), and HTTPS (off). It generates an API key, starts the server, and prints a connection code. Paste the code in step 2, or see [Connect the server](#connect-the-server).

Upgrade with `sh install.sh upgrade` in the same directory. [Manual install](#manual-install) lists Docker Compose prerequisites.

#### Synology

1. In Container Manager, select **Project**, then **Create**.
2. Paste `docker-compose.yml` from the [latest Immage Accelerator release](https://github.com/Rhettus/immage-accelerator/releases/latest) (or `templates/synology` in the repository).
3. Set the photo folder (`/volume1/photo` default) and `PUID`/`PGID` to an account with read access.
4. Set `MORFPHOTO_PUBLIC_URL` to your NAS address, such as `http://192.168.1.20:8793`.
5. Start the project, open the container log, and copy the line starting with `Immage Accelerator connection code:`.

#### Unraid

1. Download `immage-accelerator.xml` from the [latest Immage Accelerator release](https://github.com/Rhettus/immage-accelerator/releases/latest) to `/boot/config/plugins/dockerMan/templates-user/`.
2. On the **Docker** tab, select **Add Container** and choose **immage-accelerator**.
3. Set the photo share (default `/mnt/user/photos/`) and `MORFPHOTO_PUBLIC_URL` (`http://tower.local:8793`), then select **Apply**.
4. Open the container log and copy the line starting with `Immage Accelerator connection code:`.

### 2. Connect Immage

In **Preferences → Immage Accelerator**, select **Paste connection** and paste the code. Immage fills in the server URL, API key, and **Server folder**, stores the key in your OS keychain, and runs **Test**. Without `MORFPHOTO_PUBLIC_URL`, type the URL and paste the key into **API key** (see [Connect the server](#connect-the-server)).

### 3. Choose the folder on this computer

Set **Folder on this computer** to your mounted share (e.g., `/Volumes/photos`). Subfolders are treated as network shares (offline with a red dot when unmounted). Turn on **Enable Immage Accelerator** and add the mounted folder to your [Library](library.md).

<a id="connect-the-server"></a>
## Connect Immage to the server

To enter details manually, type the server URL (e.g., `http://nas-hostname:8793`, `https://photos.example.net:8793`, or a reverse proxy URL) and API key. Set **Server folder** to the server path (usually `/photos`). Select **Test** before turning on **Enable Immage Accelerator**.

Settings save automatically. Video catalog entries require video support on the server. Culling marks save to `<filename>.<ext>.xmp` on writable shares or the local catalog otherwise.

Use **Replace** to update the key, **Forget** to remove it and disable the integration, or turn off **Enable Immage Accelerator** to keep the key while using file browsing. Changes apply to your **Folders** list automatically.

<a id="offline-thumbnail-browsing"></a>
## Browse with offline thumbnails

In **Preferences → Immage Accelerator**, turn on **Sync thumbnails for offline browsing** to cache server thumbnails locally. 

- Thumbnails download and refresh in the background.
- Folders and searches show the synced thumbnail of an unedited photo, also when Immich answers a Smart search. With **Share thumbnails of edited photos** on, the thumbnails of edited photos and virtual copies on the server download too. This needs an updated Immage Accelerator.
- In large tiles, Immage downloads a sharper thumbnail as you browse. It stays on your computer within the limit in **Preferences → Cache**. Next time, Immage shows the saved thumbnail first, then checks the server for a newer one.
- Downloads pause when free disk space runs low.
- Use **Clear** in Cache preferences or **Forget** in Accelerator preferences to remove offline copies.
- Disconnected shares show cached thumbnails and catalog data; opening originals requires reconnection.

<a id="share-edited-thumbnails"></a>
## Share thumbnails of edited photos

See your edits in the grid on every computer, without waiting for each one to render them.

1. Update Immage Accelerator to a version that supports shared edited thumbnails.
2. On each computer, open **Preferences → Immage Accelerator** and check that **Share thumbnails of edited photos** is on. It is on by default.
3. Browse your edited photos. Immage renders a thumbnail once and uploads it in the background. Your other computers then show that thumbnail.

- **Always current:** The server compares the photo and its sidecar file with the ones the thumbnail was made from. After a change, the old thumbnail is not used and Immage makes a new one. A new rating or keyword also counts as a change.
- **Thumbnails from before the update:** Immage uploads the thumbnails it makes from now on. The first computer that needs a new thumbnail of an older edit renders it and shares it. To make them all, see [Fill in missing thumbnails](#fill-edited-thumbnails).
- **What the server needs:** An API key and the thumbnail cache. The installer sets up both. Without an API key, the server accepts no uploads.
- **Edits that use your own files:** Immage does not upload a thumbnail when the edit uses a watermark, an overlay image, a mask from an image file, your own color profile, or a LUT or film pack that is missing on this computer. Each computer renders those photos.
- **Photos without a sidecar file:** The server needs the sidecar file beside the photo. Edits on a share that Immage cannot write to are not shared.
- **Turn it off:** Turn off **Share thumbnails of edited photos**. This computer then uploads no thumbnails and does not use shared ones.

<a id="fill-edited-thumbnails"></a>
### Fill in missing thumbnails

Let one computer make the thumbnails that the server does not have yet, such as those of photos you edited before the update.

1. On a computer that can open your photos, open **Preferences → Immage Accelerator**.
2. Turn on **Render missing thumbnails while idle**. It is off by default.
3. Leave Immage open. After two minutes without photo work, Immage renders the edited photos one at a time and uploads their thumbnails.

Immage pauses when you work with photos again. It also stops when the server's space for these thumbnails is nearly full.

<a id="browse-and-search"></a>
## Browse and search the NAS library

Immage requests subfolders as you expand the folder tree. Folders with indexed photos appear; empty or unindexed folders do not. 

- **Progressive loading:** Shows the first page immediately while remaining pages load in the background.
- **Compressed persistent connections:** Uses gzip and Keep-Alive for fast syncs.
- **Local catalog caching:** Caches folder catalogs on disk (up to 32 folders / 64 MiB) and subfolder listings in memory, validated with `ETag` / `304 Not Modified`.
- **Local thumbnail caching:** Keeps unedited thumbnails locally (up to 256 MiB) with `ETag` validation. Edited photos and virtual copies use [shared thumbnails](#share-edited-thumbnails) or local renders.

If the server is unreachable, Immage uses local cached copies or shows folders as unavailable. **Show more like this** merges server analysis with local and Immich results.

<a id="smart-search-on-the-nas"></a>
## Search photo contents on the NAS

Enable CLIP on the server and install the model. In a mapped folder, choose **Smart** with **This folder** or **All folders** in Find and enter a description (e.g., “a dog on a beach”).

- **Precedence:** **Immage Accelerator**, then **Immich**, then **local CLIP**.
- **Range filters:** With an Accelerator that supports them, Smart search applies the Find ranges for ISO, aperture, shutter speed, focal length and megapixels on the server. With an older Accelerator, a search with a range set falls back to Immich or local search. Update the server to use it.
- **Skipping local analysis:** Active Accelerator CLIP skips local analysis for photos in the mapped folder.
- **Timeouts:** Waits up to 22 seconds for cold disks to spin up before falling back.

<a id="local-catalog"></a>
## Browse from a local catalog copy

Immage keeps a local copy of the server catalog (metadata, ratings, labels, keywords, dates) for fast searching and filtering. It updates in the background.

- **Status in Preferences:** View last sync time, photo count, progress, and errors.
- **Resync now:** Discards and re-downloads the catalog.

### Folders open from the local copy

Folders open instantly from the local copy before querying the server. If the server is unchanged, no catalog downloads. If offline or unresponsive, local catalogs display with the time of the last sync.

### Finding picked photos

Search **Find → Keywords → Picked** when XMP sidecar indexing is enabled.

### Your changes show at once

Picks, ratings, labels, keywords, edits, and file operations show instantly in folders and Find before server indexing catches up. Virtual copies show immediately.

### Find reads the local copy

Metadata searches query the local database instantly across large libraries (e.g., 150,000 photos). Camera and lens names map to darktable standards (**Nikon Z 6**, **Canon EOS R5**, **Sony ILCE-7M3**, etc.).

<a id="monitor-nas-activity"></a>
## Check NAS indexing activity

With Immage Accelerator enabled, select **Rescan library now** in Preferences to recheck files and metadata on the server. Expand **NAS activity** to view indexed counts, scan progress, thumbnail counts, CLIP coverage, and Face detection counts.

## Advanced setup

### Where your photo data lives

Originals stay on the share, and XMP sidecars remain the system of record. Accelerator stores only rebuildable data (metadata index, cached thumbnails, CLIP embeddings). Turn off Immage Accelerator to read shares as ordinary folders.

Immage Accelerator is created by Frédéric Biron ([morfPhoto](https://github.com/morfredus/morfPhoto)), licensed GPL-3.0-only, with Docker images from [Rhettus/immage-accelerator](https://github.com/Rhettus/immage-accelerator).

### How much NAS storage to reserve

| Photos | Metadata catalog (`/data`) | Optional thumbnail cache | Optional CLIP model and index |
| ---: | ---: | ---: | ---: |
| 10,000 | 0.08–0.31 GiB | 0.2–0.6 GiB | About 0.6 GiB |
| 100,000 | 0.8–3.1 GiB | 1.9–5.7 GiB | About 1 GiB |
| 500,000 | 3.8–15.3 GiB | Up to about 8 GiB | About 2.5 GiB |

- **Metadata catalog:** Assumes 8–32 KiB per photo. Stored in Docker volume `morfphoto-data`.
- **Thumbnails:** Assumes 20–60 KiB per JPEG. Skips writes when free space drops below 512 MiB.
- **CLIP:** One-time ~608 MB download plus ~2 KiB per photo.

Starting budget: ~5 GB for 10,000 photos, ~20 GB for 100,000, or ~50 GB for 500,000.

### Manual install

Download Compose files from the [latest release](https://github.com/Rhettus/immage-accelerator/releases/latest).

1. Create a deployment directory and download release files:
   ```bash
   (
     mkdir -p /storage/immage-accelerator || exit 1
     cd /storage/immage-accelerator || exit 1
     release=$(curl -fsSL -o /dev/null -w '%{url_effective}' \
       https://github.com/Rhettus/immage-accelerator/releases/latest) || exit 1
     case "$release" in
       https://github.com/Rhettus/immage-accelerator/releases/tag/v*) ;;
       *) echo "Could not resolve release" >&2; exit 1 ;;
     esac
     base="https://raw.githubusercontent.com/Rhettus/immage-accelerator/${release##*/}"
     for file in docker-compose.yml docker-compose.thumbnails.yml docker-compose.clip.yml docker-compose.tls.yml .env.example; do
       curl -fSLo "$file" "$base/$file" || exit 1
     done
     cp -n .env.example .env
   ) && cd /storage/immage-accelerator
   ```
2. Set `PHOTOS_DIR`, `PUID`, `PGID`, and `MORFPHOTO_API_KEY` (generated with `openssl rand -hex 32`) in `.env`.
3. Run `docker compose pull && docker compose up -d`.

### Upgrade or roll back an existing deployment

Run `sh install.sh upgrade` for installer setups. For Compose, update `MORFPHOTO_IMAGE` in `.env` (or the image tag in Compose files), then pull and restart with your overrides:
```bash
docker compose -f docker-compose.yml -f docker-compose.thumbnails.yml pull &&
docker compose -f docker-compose.yml -f docker-compose.thumbnails.yml up -d
```
Avoid `docker compose down -v` to protect the catalog volume.

### Optional HTTPS

Use `docker-compose.tls.yml` with a PEM certificate chain and unencrypted private key. Set values in `.env`:
```dotenv
MORFPHOTO_TLS_HOSTNAME=photos.example.net
MORFPHOTO_TLS_CERT_FILE=/storage/certs/photos.example.net-chain.pem
MORFPHOTO_TLS_KEY_FILE=/storage/certs/photos.example.net-key.pem
```
Restart with:
```bash
docker compose -f docker-compose.yml -f docker-compose.tls.yml pull
docker compose -f docker-compose.yml -f docker-compose.tls.yml up -d
```

#### Use a Let’s Encrypt certificate on a private NAS

1. Request a certificate using Certbot DNS challenge:
   ```sh
   sudo certbot certonly --manual --preferred-challenges dns -d photos.example.net
   ```
2. Add the TXT record to public DNS.
3. Set `MORFPHOTO_TLS_CERT_FILE` and `MORFPHOTO_TLS_KEY_FILE` paths in `.env`.
4. Start with the TLS override and verify via `https://photos.example.net:8793/healthz`.

See [Let’s Encrypt DNS-01 documentation](https://letsencrypt.org/docs/challenge-types/#dns-01-challenge) and [Certbot DNS plugins and renewal hooks](https://eff-certbot.readthedocs.io/en/stable/using.html#renewing-certificates).

### Optional thumbnail cache

Set `MORFPHOTO_THUMBNAIL_DIR` in `.env` to a writable NAS directory. Start with:
```bash
docker compose -f docker-compose.yml -f docker-compose.thumbnails.yml up -d
```
Thumbnails fit within 400×400 pixels while preserving aspect ratios.

### Optional CLIP Smart Search

Set `MORFPHOTO_CLIP_DIR` in `.env`. Download model files or set `MORFPHOTO_CLIP_DOWNLOAD=1`. Start with:
```bash
docker compose -f docker-compose.yml -f docker-compose.thumbnails.yml -f docker-compose.clip.yml up -d
```

### Optional Face detection

Set `MORFPHOTO_FACES_DIR` in `.env` and start with `docker-compose.faces.yml`:
```bash
docker compose -f docker-compose.yml -f docker-compose.thumbnails.yml -f docker-compose.clip.yml -f docker-compose.faces.yml up -d
```
When CLIP is also enabled, CLIP runs first so face detection can use it to set aside unlikely faces. When People is turned on in Immage, NAS faces and face pictures sync from the Accelerator into your local People database; names, groups, and review decisions stay on your computer. Both sides must use the same face recognition model (**SFace** by default).
