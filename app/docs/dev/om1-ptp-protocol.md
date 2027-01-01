# OM SYSTEM OM-1 Mark II: tethering protocol notes

What Immage learned talking to an **OM SYSTEM OM-1 Mark II** (USB VID
`0x33a2`, PID `0x0136`, firmware 1.00) over USB and Wi-Fi, verified on the
camera unless a line says otherwise. It is written for anyone building
tethering for OM SYSTEM and Olympus bodies. Property names in section 9 are
libgphoto2's (`camlibs/ptp2/ptp.h`), and the value meanings in section 10
come from libgphoto2's `config.c` tables, checked against this camera where
noted.

Status (2027-01-01): Wi-Fi PTP/IP and USB on macOS are verified. USB on Linux
has run on the camera and its findings are below, but the current driver's
session reuse still needs a final retest. USB on Windows is experimental and
not verified on hardware.

---

## 1. Transports

- **USB:** camera USB mode **PC Remote / Tether**.
  - **macOS:** `ImageCaptureCore` (`ICDeviceBrowser`,
    `ICCameraDevice.requestSendPTPCommand(_:outData:...)`) works without
    stopping `ptpcamerad`, with data phases in both directions (about
    0.5–2 ms an operation). It strips the 12-byte PTP data container header
    from `inData` and adds it to `outData`.
  - **Linux:** plain PTP over USB with `nusb` (usbfs, no libusb), on the
    still-image interface (class 6, subclass 1, protocol 1). The host opens
    the PTP session and reads the events itself (section 3). Run on bare
    metal; a virtual machine's USB passthrough failed with `-EPIPE`.
    libgphoto2 did not work for this body (no fresh RAW, broken live view).
  - **Windows:** the same `nusb` driver, with the camera's interface bound to
    WinUSB (for example with Zadig). Experimental: no successful run on
    hardware is recorded.
- **Wi-Fi (station mode):** PTP/IP on TCP port `15740`, command and event
  channels, after USB pairing (section 2).
- **Vendor operations:** `GetDeviceInfo` (`0x1001`) advertises 60 operations
  on firmware 1.00, among them these `0x94xx` ones:

```text
0x9481 0x9482 0x9483 0x9484 0x9485 0x9486 0x9487 0x9488 0x9489 0x948A
0x948B 0x948C 0x948D 0x9493 0x9494 0x9495 0x94A0 0x94B7 0x94BF 0x94C0
0x94C1 0x94C2 0x94C4 0x94CD 0x94CE 0x94CF 0x94D0 0x94D1 0x94D2 0x94D3
0x94D4 0x94D5 0x94D6 0x94D7 0x94D8 0x94D9 0x94DA 0x94DB 0x94DC
```

- **DeviceInfo layout:** after the strings come three u16 arrays:
  operations, events, then **DevicePropertiesSupported**. The third array is
  the list to scan for vendor properties (section 9).

---

## 2. USB Wi-Fi PC Pairing (`0x94BF`, `0x94C0`, `0x94C1`)

The OM-1 Mark II stores **4 PC pairing slots** (`slot = 0..3`, displayed as
Slots 1–4 in the camera's Wi-Fi Connect to PC menu). Pairing over USB does not
require OM Capture and persists immediately to non-volatile memory with no
separate commit command.

### Opcodes

| Opcode | Name | Param1 | Data Phase | Notes |
| --- | --- | --- | --- | --- |
| `0x94C0` | `GetConnectPcInfo` | `slot` (`0..3`) | Camera → Host | Returns slot payload (`6 B` when empty). |
| `0x94BF` | `SetConnectPcInfo` | `slot` (`0..3`) | Host → Camera | Writes slot and persists to flash immediately. |
| `0x94C1` | `ClearConnectPcInfo` | `slot` (`0..3`) | None | Clears slot back to empty (`01 00 00 00 00 00`). |

### Slot Payload Wire Format (`0x94C0` and `0x94BF`)

Variable-length binary struct with no trailing padding:

| Offset | Size | Type | Description |
| --- | --- | --- | --- |
| `0` | `1` | `u8` | `name_len`: byte length of PC name **including** trailing `0x00` NUL. Max `16` (15 ASCII/UTF-8 bytes + `\0`). Empty slot uses `1`. |
| `1` | `name_len` | `[u8]` | NUL-terminated PC name. Empty slot is `[0x00]`. |
| `1 + name_len` | `4` | `u32 LE` | `mac_count`: number of registered MAC entries (`0..5`). |
| `5 + name_len` | `8 × mac_count` | `[u64 LE]` | Each 48-bit MAC stored as a **little-endian `u64`**: 6 MAC bytes in **reversed** order followed by `0x00, 0x00`. |

#### Examples

- **Empty slot (6 bytes):**
  ```text
  01 00 00 00 00 00
  ```
  (`name_len = 1`, `name = "\0"`, `mac_count = 0`)

- **Populated slot (`"Immage"`, MAC `47:41:4D:4D:49:02`, 20 bytes):**
  ```text
  07 49 6D 6D 61 67 65 00  01 00 00 00  02 49 4D 4D 41 47 00 00
  ```
  (`name_len = 7`, `"Immage\0"`, `mac_count = 1`, MAC `47:41:4D:4D:49:02` stored reversed as `02 49 4D 4D 41 47 00 00`)

### Mapping to Wi-Fi PTP/IP `InitCommandRequest`

When connecting over Wi-Fi (TCP port `15740`) with the paired slot selected on
the camera:

- **Initiator GUID (16 bytes):** `10 × 0x00` followed by the 6-byte MAC in **forward** byte order (the reverse of the first 6 bytes stored in `0x94BF`).
  - Example for the slot above: `0000000000000000000047414d4d4902`
- **Friendly Name:** UTF-16LE NUL-terminated string matching the slot's PC name (`"Immage"`).
- **Protocol Version:** `0x00010000` (LE).

**Key property:** The camera verifies `(friendly_name, GUID)` against the
selected slot, **not** the host's physical Ethernet/Wi-Fi NIC MAC. A client can
generate a random locally-administered unicast MAC (`02:xx:xx:xx:xx:xx`), write
it reversed to a free slot via `0x94BF`, and reuse the corresponding GUID across
any network interface on the host.

**Error codes observed:**
- `InitFail` (`packet_type = 5`, `reason = 0x00000001`): initiator rejected (wrong slot selected on camera, name mismatch, or wrong MAC byte order).

---

## 3. Sessions, order and camera behaviour

The findings that matter most when driving the camera; details per area in
the sections after.

- **One conversation at a time.** Open one session and send everything
  through it: setting reads and writes, focus, magnify and the shutter.
  With live view running, a setting change costs about 370 ms; closing live
  view, changing the setting and reopening costs about 5.5 s.
- **Live view needs this order** (section 4): capture target `0xD0DC = 1`
  (SDRAM) first, then PC control `0xD052 = 1`, then describe and set the
  live-view size `0xD06D`. `0xD052 = 1` alone answers `DeviceBusy`
  (`0x2019`); `0xD06D` before PC control times out. `0xD052` can take about
  3 s to answer.
- **Restore on the way out**, in reverse: `0xD06D = 0`, `0xD0DC` back to
  its saved value, then close the session. `0xD052` still reads `1` inside
  that session and returns to `2` only in a fresh one. Save the original
  values before the first write, so a crash or unplug can be undone on the
  next connection.
- **Frames:** `0x9484` often answers `OK` with no data; that means no new
  frame yet (retry after about 10 ms). Treat about 2 s without a frame as a
  stall, not an error.
- **The camera's menu stalls live view.** With the menu open, frames stop
  but the camera answers commands, descriptor reads succeed and `0xC108`
  still reports each setting changed in the menu. Frames resume when the
  menu closes. (Writes during the menu were not tried.)
- **Settings move together.** One change, on the body or from the host,
  is followed by a burst of `0xC108` for the properties that depend on it
  (High Res Shot narrows the drive modes from 13 to 2, then flash, focus
  and others follow over about a second). Re-read after the burst rather
  than per event; ignore `0xD061`, `0xD062` and `0xD084`, which report
  constantly.
- **Only write declared choices.** A value outside the descriptor's list
  is refused, and the list itself changes with the mode (section 7).
- **USB and Wi-Fi differ** for the standard shutter and ISO properties:
  over USB they refuse writes (`0x200A`) and the Olympus twins `0xD01C` and
  `0xD1C0` take them (section 7). Pairing for Wi-Fi is done over USB
  (section 2), and the camera must have the paired slot selected.
- **Capture lands in SDRAM** while `0xD0DC = 1`: wait for `0xC104` and read
  the item with `0x9495` and `0x9493` (section 5). Check `0x9495` before
  shooting so a leftover item is not taken for the new one.
- **Events seen:** `0xC108` property changed (param = code), `0xC104` item
  ready, `0xC111` focus result in live view (`0xC103` while magnified).
  libgphoto2 also aliases `0xC103` to capture complete on some Olympus
  bodies; do not rely on it for captures on this one.

### USB without a system PTP layer (Linux, Windows)

macOS's ImageCaptureCore handles these points itself. A driver that talks to
the endpoints directly must do so. All were learned on Linux.

- **Keep reading the interrupt endpoint.** When `0xC108` events back up, the
  camera holds its bulk responses: live view stopped right after the first
  frame, and a property read timed out. Immage keeps eight interrupt reads
  queued and collects them about every 10 ms while it waits on a bulk
  transfer.
- **`OpenSession` is slow:** 2-5 s on a healthy camera. Do not take a short
  timeout for a hung camera and reset it. Immage keeps an idle session open
  between commands so that the wait is paid once (this reuse is what still
  needs the retest).
- **A USB Device Reset finishes late.** The camera can report OK to Get Device
  Status (class request `0x67`) and still close the next session afterwards,
  so the first operation answers `0x2003` (SessionNotOpen). Reset only a
  broken connection, poll the status after it, and on `0x2003` reopen the
  session and retry once.
- **`0x201E` (SessionAlreadyOpen)** from `OpenSession` means an earlier
  session was left open. Immage closes it and opens a new one.

### PTP/IP framing

- **Property writes (`EndData`):** small outbound values (2 or 4 bytes for
  `SetDevicePropValue`) go inside the `EndData` packet right after
  `StartData`, rather than in a `Data` packet followed by an empty
  `EndData`. This matches OM Capture.
- **Event channel keepalive:** answer an empty PTP/IP `ProbeRequest`
  (`kind = 13`) on the event socket with `ProbeResponse` (`kind = 14`,
  empty body).

---

## 4. Live View (`0xD0DC`, `0xD052`, `0xD06D`, `0x9486`, `0x9484`)

### Required Setup Sequence

Writing `0xD052 = 1` alone fails with `DeviceBusy` (`0x2019`), and writing
`0xD06D` without entering PC control mode times out. The verified order is:

1. Read descriptors (`0x1014`) and record original values of `0xD0DC`, `0xD052`, `0xD06D` (persist a recovery record in case of crash).
2. Set `0xD0DC = 1` (capture target = SDRAM; default is `2` = card).
3. Set `0xD052 = 1` (PC control mode, 16-bit; default is `2`; camera may take ~3 s to reply `OK`).
4. Describe `0xD06D` and set `0xD06D = 0x04000300` (1024 × 768 live view).
5. Poll `0x9486` and describe `0xD121`.
6. Loop `0x9484` (phase 1, zero parameters or `[1]`) to fetch JPEG frames (~73–75 KB baseline 1024 × 768 JPEGs). Empty `0x2001 OK` responses are normal and mean "no new frame yet"; retry after ~10 ms (vs ~25 ms after a delivered frame).

### Cleanup / Restore Sequence

1. Set `0xD06D = 0`.
2. Set `0xD0DC = 2` (original value).
3. Close session (`0xD052` may still read `1` inside the closing session, and returns to `2` in a fresh session).

---

## 5. Capture & Direct-Store RAW Streaming (`0x9481`, `0xC104`, `0x9495`, `0x9493`)

- **Shutter opcode:** `0x9481` (standard `0x100E` `InitiateCapture` is not advertised).
  - Live-view single-shot / High Res: press with `0x9481` param `[3]`, hold about 120 ms, release with `0x9481` param `[6]`.
- **Direct-store item notification (SDRAM mode `0xD0DC = 1`):**
  1. Check `0x9495` (`ITEM_INFO`) before shooting to ensure no stale pending item is mistaken for the new capture.
  2. Wait on the event channel for event `0xC104` (`ITEM_READY`).
  3. Query `0x9495` (`ITEM_INFO`) → returns a **22-byte** `DirectItem` record:
     - `0..4`: `u32 LE` kind (`2` = live-view single-shot RAW, `3` = High Res RAW, `4` = reference, `5` = preview JPEG)
     - `4..8`: 4-byte ASCII tag (`"FRO."` for RAW, `"IRO."` for reference, `"GPJ."` for JPEG preview — reversed `"ORF."`/`"ORI."`/`"JPG."`)
     - `8..12`: `u32 LE` byte size
     - `12..16`: `u32 LE` metadata word (handheld High Res sets `1`)
     - `16..20`: `u32 LE` handle
     - `20..22`: trailing 2 bytes
  4. Stream the item with `0x9493` (`READ_ITEM`) in chunks (e.g. `4 MiB`):
     - Params: `[handle, offset, chunk_size, clear]` where `clear = 1` on the final chunk (`offset + chunk_size == total_size`) and `0` on earlier chunks.
- **The body's own shutter** in SDRAM mode leaves its shot in the camera the same way. Unless the computer reads it the camera
  hangs (seen on the OM-1 Mark II, 2026-12-26). `preview_frames` watches for `0xC104`, and asks `0x9495` when it starts and once
  a second while frames stop. What `0x9484` answers meanwhile, and the item's kind number, are not confirmed: `0x2019`
  (DeviceBusy) is taken as no frame, and the item is told by its tag alone.
- **Fallback through the card:** if the direct-store settings cannot be
  written, Immage takes a single shot (not High Res) with the capture target
  unchanged and reads it from the card. It lists the objects with `0x1007`
  before the shot, waits for an object event, then reads `0x1008`
  (ObjectInfo) and downloads the RAW with `0x1009`. With no event it lists
  the objects again and takes the new one. It accepts `0x4002` (the standard
  ObjectAdded) and the vendor events `0xC002`, `0xC004` and `0xC102`, each
  with the object handle as its parameter. Which of these this body sends is
  not recorded.

---

## 6. Focus and magnification in live view (`0x94C4`, `0xD051`, `0x9483`, `0xD04B`, `0x9487`, `0xD0C4`)

- **AF point grid (`0x94C4`):** the full-frame grid starts with the header
  `[2, 0, 2, 0, 0x80, 0x0C, 0x60, 0x09]` (a 3200 × 2400 coordinate space),
  then 27 × 39 entries of 8 bytes (`height, width, y, x`, u16 LE), then
  `[3, 0]` (a second grid). Selectable AF point ids are the choices of
  `0xD051` (u16, 1-based index into the grid); writing one moves the AF
  point.
- **Magnify:** set the zoom point with `0x9483`, one parameter
  `(x & 0xFFFF) | (y << 16)` in 1024 × 768 live-view pixels, then write
  `0xD04B`: `1` = magnify, `3` = fit.
- **Manual focus drive (`0x9487`):** parameters `[direction, step]`,
  direction `1` = near, `2` = far; steps used: `0x03` small, `0x0E` medium,
  `0x3C` large.
- **AF-On (`0xD0C4`):** write `1` to start autofocus and `2` to release.
  The camera reports focus with event `0xC111` (param `1` = in focus), or
  `0xC103` while magnified.

---

## 7. Exposure and shooting properties (`0x1014` / `0x1015` / `0x1016`)

| Property | Type | Meaning |
| --- | --- | --- |
| `0x500E` | u16 | Exposure mode (read only): 1 M, 2 P, 3 A, 4 S |
| `0x500D` | u32 | Shutter speed, ten-thousandths of a second. **Writes refused over USB** (`0x200A`); use `0xD01C` |
| `0xD01C` | u32 | Shutter speed, `numerator << 16 \| denominator` seconds (1/30 s = `0x0001001E`); 58 choices; numerator `0xFFFF` = Bulb, Time, Composite. Writable over USB |
| `0xD002` | u16 | Aperture, tenths of an f-number |
| `0x500F` | u16 | ISO (`0xFFFF` = Auto). **Writes refused over USB** (`0x200A`); use `0xD1C0` |
| `0xD1C0` | u16 | ISO (libgphoto2 `ISO2`): the same values as `0x500F`, 31 choices to its 25. Writable over USB. libgphoto2's `0xD007` does not exist on this body |
| `0xD008` | u16 | Exposure compensation, signed thousandths of an EV (65236 = −0.3 EV) |
| `0xD01E` | u16 | White balance: 1 Auto, 2 Daylight, 3 Shade, 4 Cloudy, 5 Tungsten, 6 Fluorescent, 7 Underwater, 8 Flash, 9 and up presets (value − 8), 13 Custom |
| `0xD003` | u16 | Focus mode: `0x0001` MF, `0x0002` S-AF, `0x8001` S-AF+MF, `0x8002` C-AF, `0x8003` C-AF+TR, `0x8004` preset MF, `0x8005` C-AF+MF, `0x8006` C-AF+TR+MF, `0x8007` Starry Sky AF, `0x8008` Starry Sky AF+MF |
| `0xD009` | u16 | Drive: `0x01` single, `0x21` silent single, `0x02` sequential H, `0x03` sequential L, `0x07` sequential, `0x27` silent sequential, `0x28` SH1, `0x29` SH2, `0x43` Pro Capture, `0x48` Pro Capture SH1, `0x49` Pro Capture SH2, `0x04` 12 s timer, `0x05` 2 s timer, `0x24` silent 2 s timer, `0x06` custom timer |
| `0xD004` | u16 | Metering: `0x8001` ESP, `0x0002` center-weighted, `0x0004` spot, `0x8011` spot highlight, `0x8012` spot shadow |
| `0xD1B9` | u16 | High Res Shot mode |
| `0xD1C1`, `0xD1C2` | u16 | libgphoto2: movie M-mode Auto ISO upper limit and default (read 6400 and 200) |

- **Why USB refuses `0x500D` and `0x500F`:** their descriptors read fine
  and Wi-Fi accepts the same writes, but over USB `SetDevicePropValue`
  answers `0x200A` (DevicePropNotSupported). The Olympus twins `0xD01C` and
  `0xD1C0` take the write, and the standard properties read the new value
  back.
- **Finding the ISO twin on another body:** scan DevicePropertiesSupported
  for a vendor property with the same current value as `0x500F` and at
  least four in five of its numeric choices in common.
- **Descriptor parsing:** some `GetDevicePropDesc` replies carry extra bytes
  after the declared enumeration; read only `count × width` bytes. Byte 4 of
  the descriptor is get/set (`1` = writable). Vendor properties use u8, i8,
  u16, i16 and u32 datatypes; read each by its own datatype.

`0xC108` arrives within about 100 ms of a change on the body (section 3).

---

## 8. Further settings, verified writes

Writing a choice the descriptor declares, with the descriptor's datatype,
answers `0x2001` and the camera follows, for these tested over USB:
`0xD0AD` (HDR), `0xD0CB` (focus bracketing on/off) and `0xD1D0` (subject
detection). The camera answers each write with a `0xC108` burst for that
property and the ones it depends on.

Do not write `0xD00D` (image quality) in a tethering tool that relies on
RAW: a JPEG-only choice changes what each capture delivers.

---

## 9. Vendor properties on this body

The vendor properties in DevicePropertiesSupported, named as libgphoto2's
`PTP_DPC_OLYMPUS_*` (OM-D group), with `current/choices` where a scan on
2026-12-10 read them (choices 0 = a range or read-only). Meanings beyond
sections 7 and 10 are not verified.

| Code | libgphoto2 name | Current | Choices | Note |
| --- | --- | --- | --- | --- |
| `0xD002` | Aperture |  |  |  |
| `0xD003` | FocusMode |  |  |  |
| `0xD004` | MeteringMode |  |  |  |
| `0xD005` | FlashMode | 2 | 1 |  |
| `0xD006` | ExposureProgramMode | 4 | 0 |  |
| `0xD008` | ExposureCompensation |  |  |  |
| `0xD009` | DriveMode |  |  |  |
| `0xD00C` | AFAreaSetting | 34817 | 6 |  |
| `0xD00D` | ImageFormat | 32 | 9 |  |
| `0xD00E` | ColorTemperature | 5400 | 56 |  |
| `0xD00F` | FlashExposureCompensation | 0 | 19 |  |
| `0xD010` | WhiteBalancePreset | 2 | 9 |  |
| `0xD011` | RCMode | 0 | 1 |  |
| `0xD013` | RCChannel |  |  |  |
| `0xD014` | RCFlashFPMode |  |  |  |
| `0xD018` | RCCommLight |  |  |  |
| `0xD01B` | AspectRatio | 262147 | 5 | 0x40003 = 4:3 |
| `0xD01C` | Shutterspeed |  |  |  |
| `0xD01D` | ImageStabilizer | 4 | 1 |  |
| `0xD01E` | WhiteBalance |  |  |  |
| `0xD01F` | WBKeepWarmColor | 1 | 2 |  |
| `0xD020`–`0xD022` | RCGroupA-C Mode |  |  |  |
| `0xD025`–`0xD027` | RCGroupA-C Compensation | 0 | 31 |  |
| `0xD029`–`0xD02B` | RCGroupA-C ManualPower |  |  |  |
| `0xD02D`–`0xD030` | ImageQualityPreset1-4 |  | 15 |  |
| `0xD031`–`0xD048` | WB compensation A-B and G-M per preset | 0 | 15 |  |
| `0xD04A` | CurrentFocalLength | 30 |  |  |
| `0xD04B` | LVCloseUpMode | 2 | 3 |  |
| `0xD04C` | ManualFlashPower |  | 19 |  |
| `0xD050` | ReleasePrioritySAF | 2 | 1 |  |
| `0xD051` | AFArea |  |  |  |
| `0xD052` | CameraControlMode |  |  |  |
| `0xD053`–`0xD057` | LevelGauge roll/pitch angle, confidence, position |  |  |  |
| `0xD058` | CardSlot1RemainingImages | 498 |  |  |
| `0xD059` | CardSlot1RemainingMovieTime |  |  |  |
| `0xD05C`–`0xD05E` | AFFrame status/x/y |  |  |  |
| `0xD061` | CameraState |  |  |  |
| `0xD062` | ShutterHalfPress |  |  |  |
| `0xD063` | LensCategory |  |  |  |
| `0xD065` / `0xD066` | AperturePreview/status |  |  |  |
| `0xD067` | LensDataValid |  |  |  |
| `0xD068` | StoredFileCount |  |  |  |
| `0xD069` | ReleasePriorityCAF | 2 | 1 |  |
| `0xD06A` | ImageSizeL |  |  |  |
| `0xD06D` | LiveViewModeOM |  |  |  |
| `0xD070` | LiveViewQuality | 3 | 6 |  |
| `0xD073` | CardSlot1MediaStatus |  |  |  |
| `0xD074` / `0xD075` | AFFrame width/height |  |  |  |
| `0xD077` | ProtocolVersion | 784 |  |  |
| `0xD078` | LiveViewModeSetting | 1 | 1 |  |
| `0xD079` | MovieRecordState |  |  |  |
| `0xD07A` | FlashXSyncSpeed |  | 7 |  |
| `0xD07B` | FlashSlowLimit |  | 43 |  |
| `0xD07C` | FlashExpCompLink | 2 | 2 |  |
| `0xD07F` / `0xD080` | Min/Max FNumber | 35 | 220 |  |
| `0xD081` | LensOISMode |  |  |  |
| `0xD082` | AELockStatus |  |  |  |
| `0xD083` | AFOnStatus |  |  |  |
| `0xD084` | ShootingState |  |  |  |
| `0xD085` | LensFocusLimiterMode |  |  |  |
| `0xD086` / `0xD087` | ShutterSpeed short/long limit |  |  |  |
| `0xD08B`–`0xD08E` | Movie frame rate, exposure mode, IS |  |  |  |
| `0xD097` | AELock | 2 | 2 |  |
| `0xD0A2` | LiveBulbSetting | 1 | 9 |  |
| `0xD0A3` | LiveTimeSetting | 2 | 9 |  |
| `0xD0A4` | CompositeSetting | 16 | 22 |  |
| `0xD0A7` | AEBracketing | 1 | 9 |  |
| `0xD0A8` | ISOBracketing | 1 | 4 |  |
| `0xD0A9` / `0xD0AA` | WBBracketing AB/GM | 1 | 4 |  |
| `0xD0AB` | FlashBracketing | 1 | 4 |  |
| `0xD0AC` | ArtBracketingEnable | 2 | 2 |  |
| `0xD0AD` | HDRMode | 1 | 8 |  |
| `0xD0AE` | KeystoneCompensation | 2 | 2 |  |
| `0xD0B2`–`0xD0BE` | Movie sizes, compression, frame rates |  |  |  |
| `0xD0C4` | AFOn |  |  |  |
| `0xD0C5` | MovieFocusMode |  |  |  |
| `0xD0C6` | FocusBracketingStatus |  |  |  |
| `0xD0C7` | HighResResolution | 294 | 4 |  |
| `0xD0C9` | HighResWait | 0 | 5 |  |
| `0xD0CB` | FocusBracketingEnable | 2 | 2 |  |
| `0xD0CC` | FocusBracketingShots | 99 |  |  |
| `0xD0CD` | FocusBracketingDifferential | 5 | 10 |  |
| `0xD0CF` | LiveViewZoomRatio |  |  |  |
| `0xD0D0`–`0xD0DB` | LiveView zoom, keystone and crop frames |  |  |  |
| `0xD0DC` | CaptureTarget |  |  |  |
| `0xD0DD` / `0xD0DE` | Capture destination/busy status |  |  |  |
| `0xD0E1` / `0xD0E2` | Movie time code |  |  |  |

Codes above d0e2 (the d1xx range, including d1b9 HighResShot, d1c0 ISO2,
d1a1-d1b8 sequential and Pro Capture limits, d1bf BalancedFlashMetering,
d1cb-d1d1 AF and subject detection): see libgphoto2's ptp.h.

---

## 10. Value meanings

From libgphoto2's `config.c` tables, checked against this body's current
value and choice count where marked ✓; otherwise not yet verified on the
camera. Booleans are 1 = On, 2 = Off unless noted.

- d00c AF area: 0x8100 All, 0x8801 Single (✓ current), 0x8802 Small,
  0x8803 Cross, 0x8804 Mid, 0x8805 Large, 0x8901-0x8904 C1-C4.
- d00d image quality: 0x020 RAW, 0x101-0x104 JPEG preset 1-4, 0x121-0x124
  preset 1-4 + RAW (bit 0x20 = RAW included; scan current 32 = RAW ✓).
- d00f flash comp: i16 thousandths of EV.
- d01b aspect: num<<16|den (0x40003 = 4:3 ✓).
- d01d stabilizer: 0 Off, 1-3 S-IS 1-3, 4 S-IS Auto (✓ current).
- d01f, d050, d069, d07c, d0ac, d0ae, d0cb, d1cd: 1 On, 2 Off.
  d1cb AF-On in MF: 1 yes, 2 no. d1bf balanced flash metering: 1 Off, 2 On.
- d04c manual flash power: 0xffffffff = 1/1, else num<<16|den (10/13 = 1/1.3).
- d07a X-sync, d07b slow limit: shutter num<<16|den (0x100FA 1/250, 0x1003C 1/60 ✓).
- d0a2 Live Bulb, d0a3 Live Time (update interval): 1 Off, 2 0.5 s, 3 1 s,
  4 2 s, 5 4 s, 6 8 s, 7 15 s, 8 30 s, 9 60 s (9 choices ✓).
- d0a4 Live Composite exposure: 1..22 = 1/2, 1/1.6, 1/1.3, 1, 1.3, 1.6, 2,
  2.5, 3.2, 4, 5, 6, 8, 10, 13, 15, 20, 25, 30, 40, 50, 60 s (22 ✓).
- d0a7 AE BKT: 1 Off, 6/8/9 = 3f 0.3/0.7/1.0, 10/12/13 = 5f 0.3/0.7/1.0,
  14/16 = 7f 0.3/0.7 (9 ✓).
- d0a8 ISO BKT: 1 Off, 2/3/4 = 3f 0.3/0.7/1.0 EV. d0ab flash BKT: 1 Off,
  2/4/5 = 3f 0.3/0.7/1.0 EV. d0a9/d0aa WB BKT: 1 Off, 2/3/4 = 3f 2/4/6 steps.
- d0ad HDR: 1 Off, 2 HDR1, 3 HDR2, 4/5/6 = 3f/5f/7f 2.0 EV, 7/8 = 3f/5f 3.0 EV (8 ✓).
- d0c7 High Res: 294/295/296 = 50M/25M/80M RAW, 262/263/264 = 50M/25M/80M (JPEG).
- d0c9 High Res wait: num<<16|den seconds (0 = 0 s).
- d1d0 subject detection: 1 Off, 2 Motorsports, 3 Airplanes, 4 Trains,
  5 Birds, 6 Dogs & cats, 7 Human.
- d1cc starry sky AF: 1 half-press, 2 AF-ON, 3 AF-ON start/stop.
- Plain numbers: d00e color temperature (K), d0cc focus BKT shots,
  d0cd focus step, d1a1/d1a4/d1ad max fps, d1b0 pre-shutter frames.
- Unknown: d005 flash mode, d031/d032 auto WB A-B / G-M (likely signed
  steps), d1d1 High Res RAW bit depth.

---

## 11. Command reference

Operations this body advertises or that Immage uses. **Used** rows are
verified on the OM-1 Mark II, except the card fallback's, for which no check
on the camera is recorded; the libgphoto2 name is given for the rest
(names only: their parameters and effects here are untested, and some may
change settings or the card).

| Code | Name (libgphoto2) | Params | Data | Notes |
| --- | --- | --- | --- | --- |
| `0x1001` | GetDeviceInfo | none | in | Used. Operations, events, then DevicePropertiesSupported (section 1) |
| `0x1002` | OpenSession | session id | none | Used |
| `0x1003` | CloseSession | none | none | Used; restores `0xD052` in the next session (section 3) |
| `0x1007` | GetObjectHandles | storage (`0xFFFFFFFF` = all), format, parent | in | Used by the card fallback (section 5) |
| `0x1008` | GetObjectInfo | handle | in | Used by the card fallback |
| `0x1009` | GetObject | handle | in | Used by the card fallback |
| `0x1014` | GetDevicePropDesc | property | in | Used. Header, current value, form; byte 4 = writable (section 7) |
| `0x1015` | GetDevicePropValue | property | in | Used |
| `0x1016` | SetDevicePropValue | property | out | Used. Over PTP/IP inside `EndData` (section 3). `0x200A` for `0x500D`/`0x500F` over USB |
| `0x9481` | OMD_Capture | `[3]` press, `[6]` release | none | Used; hold about 120 ms between (section 5) |
| `0x9482` | GetDateTime | | | Not used |
| `0x9483` | OMD_MagnifyLiveViewPoint | `x \| y << 16` (1024 × 768) | none | Used, before `0xD04B = 1` (section 6) |
| `0x9484` | GetLiveViewImage | none or `[1]` | in | Used. A JPEG, or `OK` with no data when there is no new frame (section 4) |
| `0x9485` | OMD_GetImage | | | Not used |
| `0x9486` | OMD_ChangedProperties | none | in | Used once at live-view start (section 4) |
| `0x9487` | OMD_MFDrive | direction (1 near, 2 far), step | none | Used; steps `0x03`, `0x0E`, `0x3C` (section 6) |
| `0x9488` | OMD_MagnifyLiveViewArea | | | Not used |
| `0x9489` | OMD_SetProperties | | | Not used |
| `0x948A` | OMD_PollProperties | | | Not used |
| `0x948B` | OMD_SetProperties2 | | | Not used |
| `0x948C` | OMD_MovieRecButton | | | Not used |
| `0x948D` | OMD_OpticalZoomDrive | | | Not used |
| `0x9493` | OMD_GetPartialDirectStoreImage | handle, offset, size, clear | in | Used; `clear = 1` on the last chunk (section 5) |
| `0x9494` | (no libgphoto2 name) | | | Not used |
| `0x9495` | OMD_GetDirectStoreImageInfo | none | in | Used; 22-byte item record (section 5) |
| `0x94A0` | OMD_GetSaveFolderNumbers | | | Not used |
| `0x94B7` | (no libgphoto2 name) | | | Not used |
| `0x94BF` | OMD_SetConnectPcInfo | slot 0-3 | out | Used; pairing (section 2) |
| `0x94C0` | OMD_GetConnectPcInfo | slot 0-3 | in | Used |
| `0x94C1` | OMD_ClearConnectPcInfo | slot 0-3 | none | Used |
| `0x94C2` | OMD_GetOTWBKelvin | | | Not used |
| `0x94C4` | OMD_GetAFTargetFrames | none | in | Used; the AF point grid (section 6) |
| `0x94CD`-`0x94D8`, `0x94DB` | (no libgphoto2 names) | | | Not used |
| `0x94D9` | OMD_GetObjectInfoEx | | | Not used |
| `0x94DA` | OMD_GetPartialObjectEx | | | Not used |
| `0x94DC` | OMD_GetSaveFolderSuffix | | | Not used |

The standard `InitiateCapture` (`0x100E`) is not advertised. The full list
of the 60 advertised operations and the supported events is not recorded
here yet; Immage writes them from DeviceInfo to `tethering.log`, once per run,
so a log from the camera can fill this in.

---

## 12. Open

- USB on Linux: a final retest of the session kept open between commands.
- USB on Windows: any verification on hardware with WinUSB.
- Which object events the camera sends for a shot saved to the card
  (section 5).
- Meanings of `0xD005` (flash mode), `0xD031`/`0xD032` (auto WB A-B, G-M)
  and `0xD1D1` (High Res RAW bit depth); per-preset WB compensation
  `0xD033`-`0xD048`; picture mode.
- Whether writes are accepted while the camera's menu is open.
- The other `0x94xx` operations (section 11), the full operation list and
  the supported events.
