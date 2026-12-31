# Credits

Immage uses work from the projects and contributors listed below. For
license terms and full notices, see [License](#license).

- [**darktable**](https://github.com/darktable-org/darktable): the
  raw processing engine, every image module, masks, styles and the AI
  segmentation code. GPL-3.0, which Immage inherits.
- [**Tauri**](https://tauri.app/): the application shell.
  MIT / Apache-2.0.
- [**React**](https://react.dev/) and [**Vite**](https://vite.dev/): the
  interface and its build. MIT.
- [**t3mujinpack**](https://github.com/t3mujinpack/t3mujinpack) by João
  Almeida: the film emulation styles shipped as looks
  (`app/looks/t3mujinpack/`). MIT.
- [**Segment Anything 2.1**](https://github.com/facebookresearch/sam2) by
  Meta: the AI object selection model, as packaged for darktable by
  [darktable-ai](https://github.com/darktable-org/darktable-ai).
  Apache-2.0 weights.
- [**BiRefNet**](https://github.com/ZhengPeng7/BiRefNet) by Peng Zheng
  et al.: the Select Subject and Background model, in the ONNX export by
  [onnx-community](https://huggingface.co/onnx-community/BiRefNet_lite-ONNX).
  MIT. Auto Cull's Subject focus uses it too.
- [**LaMa**](https://github.com/advimman/lama) by the LaMa authors: the
  optional generative-removal model, in the ONNX export by
  [Carve](https://huggingface.co/Carve/LaMa-ONNX). Code Apache-2.0. The
  big-lama weights were trained on
  [Places2](https://sites.google.com/view/places2dataset) and are limited
  to non-commercial research and educational use.
- [**YuNet**](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet)
  by Shiqi Yu and
  [**SFace**](https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface)
  from the [OpenCV model zoo](https://github.com/opencv/opencv_zoo): the
  optional Faces model, whose detector Auto Cull's face and closed-eyes checks
  use. MIT and Apache-2.0.
- [**face-parsing**](https://github.com/yakhyo/face-parsing) by Yakhyokhuja
  Valikhujaev: the optional Face masks model, SegFormer-B1 trained on
  [CelebAMask-HQ](https://github.com/switchablenorms/CelebAMask-HQ). Code MIT.
  The weights are limited to non-commercial use: CelebAMask-HQ is for
  non-commercial research, and the training starts from NVIDIA's MiT weights
  (NVIDIA Source Code License). It downloads with the YuNet detector above.
- [**OCEC**](https://github.com/PINTO0309/OCEC) by Katsuya Hyodo: the optional
  eye state model behind Auto Cull's Closed eyes check. MIT.
- [**SegFormer**](https://github.com/NVlabs/SegFormer) by NVIDIA,
  trained on [ADE20K](https://groups.csail.mit.edu/vision/datasets/ADE20K/):
  the Select Sky model, in the ONNX export by
  [Xenova](https://huggingface.co/Xenova/segformer-b2-finetuned-ade-512-512).
  NVIDIA Source Code License, for non-commercial use, which is how Immage
  is used.
- [**Depth Anything V2**](https://github.com/DepthAnything/Depth-Anything-V2)
  (Small): the Depth Range model, in the ONNX export by
  [onnx-community](https://huggingface.co/onnx-community/depth-anything-v2-small).
  Apache-2.0.
- [**RawForge**](https://github.com/rymuelle/RawForge) by rymuelle: the
  X-Trans model AI Denoise uses for Fujifilm raws, trained on the
  RawNIND dataset. MIT.
- [**Immporter**](https://github.com/Rhettus/immporter): the import
  screen. Its interface uses [Tailwind CSS](https://tailwindcss.com/),
  [Zustand](https://github.com/pmndrs/zustand) and
  [TanStack Virtual](https://tanstack.com/virtual) (MIT) and
  [Lucide](https://lucide.dev/) icons (ISC); its Rust side uses
  [rawler](https://github.com/dnglab/dnglab), [SQLite](https://sqlite.org/)
  via rusqlite, [keyring](https://github.com/open-source-cooperative/keyring-rs)
  and [reqwest](https://github.com/seanmonstar/reqwest), each under its
  own license.
- [**ONNX Runtime**](https://github.com/microsoft/onnxruntime): runs the
  AI models. MIT.
- [**OpenCV**](https://opencv.org/): aligns the brackets of an HDR Merge,
  in darktable's HDR merge, and stitches Panorama Merge's photos; built
  from source with only the parts they need
  (`app/scripts/build_opencv.sh`). Apache-2.0.
- [**Hugin**](https://hugin.sourceforge.io/): Panorama Merge matches
  exposure, color and vignetting between photos with the method of
  Hugin's photometric optimizer, reimplemented on OpenCV; no Hugin code is
  included. GPL-2.0-or-later.
- [**lensfun**](https://lensfun.github.io/): the lens correction
  database, bundled with the app. LGPL-3.0 library, CC BY-SA 3.0 data.
- [**Stairs to mountain**](https://commons.wikimedia.org/wiki/File:Stairs_to_mountain.jpg)
  by kinkate (from Pixabay): the sample photo Immage opens on its first
  start (`app/sample/`). CC0.
- [**Poppins**](https://fonts.google.com/specimen/Poppins) via
  [Fontsource](https://fontsource.org/): the interface typeface. OFL-1.1.
- [**Instrument Serif**](https://fonts.google.com/specimen/Instrument+Serif) and
  [**JetBrains Mono**](https://www.jetbrains.com/lp/mono/) via Fontsource: the
  headings and figures of Statistics. OFL-1.1.
- [**Immich Insights**](https://github.com/laurinml/Immich-Insights) by
  laurinml: the idea for two of Statistics' charts, the hours of the week and
  every week of every year, and for naming charts by the question they answer.
  None of its code is used. MIT.
- [**MapLibre GL JS**](https://maplibre.org/): draws the map of the Map panel
  and of trip videos. BSD-3-Clause.
- [**OpenFreeMap**](https://openfreemap.org/) and
  [**OpenMapTiles**](https://openmaptiles.org/): the map itself, made from
  OpenStreetMap data. Its design is CC BY 4.0.
- [**Sentinel-2 cloudless**](https://s2maps.eu) by
  [EOX IT Services GmbH](https://eox.at) (contains modified Copernicus Sentinel
  data 2016 & 2017): the Satellite map. CC BY 4.0.
- [**GeoNames**](https://www.geonames.org/): the names of the places in the Map
  panel. Immage includes a shortened copy of its list of towns. CC BY 4.0.
- [**OpenH264**](https://www.openh264.org/) by Cisco Systems, through
  [openh264-rs](https://github.com/ralfbiedert/openh264-rs): encodes trip
  videos, built from source. BSD-2-Clause.
- [**Homebrew**](https://brew.sh/) on the Mac,
  [**MSYS2**](https://www.msys2.org/) on Windows and
  [**Ubuntu**](https://ubuntu.com/) on Linux: the libraries darktable
  links against, which the app bundles with their license texts
  (`app/scripts/bundle_engine.py`, `app/scripts/bundle_engine_windows.sh`).

## License

Immage uses the GPL-3.0-or-later license. Each bundled project keeps its own
license. Open **Preferences › About** for the full notices.

Each release includes the source used to build Immage, darktable, and
Immporter. **Preferences › About** lists the versions and source locations
of bundled libraries. For at least three years after a release, you can
[request the complete source](https://github.com/Rhettus/immage/issues) for
any GPL or LGPL library in that release at no charge.

## Location metadata and map attribution

See [Location in the Library guide](library.md#location) for map controls.

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright),
available under the [Open Database License (ODbL)](https://opendatacommons.org/licenses/odbl/).
Map tiles are provided by the OpenStreetMap Foundation and are subject to its
[tile usage policy](https://operations.osmfoundation.org/policies/tiles/).
Immage identifies its requests, caches viewed tiles for seven days, and does not
prefetch areas for offline use. Opening the map sends the viewed area and your
IP address to the tile service.

Optional place-name search, for a photo's location and in **Map**, is provided by [Geoapify](https://www.geoapify.com/)
and requires a user-supplied API key. Searching sends the entered place name and
the key to Geoapify; Immage stores the key in the operating system keyring.

Interactive maps use [Leaflet](https://leafletjs.com/), Copyright © 2010–2023
Volodymyr Agafonkin and © 2010–2011 CloudMade, under the
[BSD 2-Clause license](https://github.com/Leaflet/Leaflet/blob/main/LICENSE).
