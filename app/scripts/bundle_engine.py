#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 the Immage authors

# copy an installed darktable engine (cmake --install build --prefix
# build/install) into the app's resources and make it self-contained.
# on macOS every Homebrew library it loads is copied into
# lib/darktable/deps and referenced relative to the file that loads it, then
# everything is signed ad hoc, which Apple silicon requires after
# install_name_tool has edited a binary. on Linux the libraries go to the
# same folder and every file's rpath points there, except the core ones
# every distribution has and must supply itself (SYSTEM_LIBS)
import glob, json, os, re, shutil, subprocess, sys, tarfile

repo = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
src = os.path.join(repo, "build", "install")
dst = os.path.join(repo, "app", "src-tauri", "resources", "darktable")
deps_dir = os.path.join(dst, "lib", "darktable", "deps")
LINUX = sys.platform.startswith("linux")
# Homebrew's prefix: /opt/homebrew on Apple silicon, /usr/local on Intel
BREW = "/usr/local" if LINUX else subprocess.run(["brew", "--prefix"], check=True, capture_output=True,
                                                 text=True).stdout.strip()
EXTERNAL = ("/opt/homebrew/", "/usr/local/")
LICENSE_NAMES = ("LICENSE", "LICENCE", "COPYING", "COPYRIGHT", "NOTICE", "GPL", "LGPL", "MIT", "BSD", "APACHE")

def run(*args):
    return subprocess.run(args, check=True, capture_output=True, text=True).stdout

def is_macho(path):
    with open(path, "rb") as f:
        return f.read(4) in (b"\xcf\xfa\xed\xfe", b"\xca\xfe\xba\xbe")

def links(path):
    # the first line is the file itself; a dylib's next line is its own id
    out = run("otool", "-L", path).splitlines()[1:]
    names = [l.strip().split(" (")[0] for l in out]
    if path.endswith((".dylib", ".so")) and names and os.path.basename(names[0]) == os.path.basename(path):
        names = names[1:]
    return names

def resolve(ref, loader):
    # @rpath and @loader_path references inside Homebrew's own libraries
    if ref.startswith(EXTERNAL):
        return os.path.realpath(ref)
    if ref.startswith(("@rpath/", "@loader_path/")):
        name = ref.split("/", 1)[1]
        for base in (os.path.dirname(os.path.realpath(loader)), os.path.join(BREW, "lib")):
            cand = os.path.normpath(os.path.join(base, name))
            if os.path.exists(cand) and cand.startswith(EXTERNAL):
                return os.path.realpath(cand)
    return None

# Take glibc, graphics drivers, X11 and the font stack from the host.
# The engine needs the build's C++ ABI even on hosts with an older runtime.
CXX_RUNTIMES = ("libstdc++.so.6", "libgcc_s.so.1")
SYSTEM_LIBS = re.compile(r"(ld-linux.*|linux-vdso.*"
                         r"|lib(c|m|mvec|dl|pthread|rt|resolv|util|nsl|anl|BrokenLocale|thread_db|crypt)"
                         r"|lib(GL|GLX|GLdispatch|EGL|OpenGL|GLESv2|gbm|drm|vulkan|OpenCL)"
                         r"|libX11|libX11-xcb|libxcb.*|libfontconfig|libfreetype|libharfbuzz|libexpat)"
                         r"\.so(\.[0-9.]+)?")

def is_elf(path):
    with open(path, "rb") as f:
        return f.read(4) == b"\x7fELF"

def needed(path, prefer_local=False):
    # the libraries the file links against itself (its DT_NEEDED), with where
    # the loader finds each now: (soname, path), the path None when it is not
    # found. ldd also lists what those load in turn, which is left out: what a
    # SYSTEM_LIBS library needs comes from the host along with it, since the
    # loader searches that library's paths, not ours
    direct = run("patchelf", "--print-needed", path).split()
    # prefer_local: collect the libraries the build linked, build_linux_deps.sh's
    # in /usr/local/lib. on ARM64 Ubuntu the loader searches the system's own
    # folder first (aarch64-linux-gnu.conf sorts before libc.conf), so ldd
    # alone found the runner's older libheif 1.12, which lacks heif_init, and
    # the bundled engine could not start. the final check leaves it off:
    # LD_LIBRARY_PATH outranks the bundle's RUNPATH
    env = os.environ | {"LD_LIBRARY_PATH": "/usr/local/lib"} if prefer_local else None
    out = subprocess.run(["ldd", path], capture_output=True, text=True, env=env).stdout
    found = {}
    for line in out.splitlines():
        m = re.match(r"\s*(\S+) => (?:not found|(\S+) \(0x)", line)
        if m:
            found[m.group(1)] = m.group(2)
    for name in direct:
        yield name, found.get(name)

shutil.rmtree(dst, ignore_errors=True)
os.makedirs(os.path.join(dst, "bin"))
shutil.copy2(os.path.join(src, "bin", "darktable-engine"), os.path.join(dst, "bin"))
shutil.copytree(os.path.join(src, "lib", "darktable"), os.path.join(dst, "lib", "darktable"), symlinks=False)
shutil.copytree(os.path.join(src, "share", "darktable"), os.path.join(dst, "share", "darktable"))
# darktable installs libonnxruntime.so with its .so.1 and .so.1.x.y symlinks
# (src/ai/CMakeLists.txt:91), which the copy above turns into three copies of
# the 22 MB library. nothing links it: the engine opens libonnxruntime.so by
# name (ORT_LIBRARY_PATH, backend_onnx.c:1196), so that one is kept
if LINUX:
    for f in glob.glob(os.path.join(dst, "lib", "darktable", "libonnxruntime.so.*")):
        os.remove(f)
# Immage's own modules, AI Denoise and generative removal in place
# (engine/aidenoise, engine/airemove), installed beside darktable's modules in
# a folder of their own. without one, photos with its edits do not open
# (session.c, session_plugin_unreadable)
for name in ("libaidenoise.so", "libairemove.so"):
    module = os.path.join(dst, "lib", "darktable", "plugins", "immage", name)
    if not os.path.isfile(module):
        sys.exit(f"no module at {module}")
# darktable on macOS loads lensfun's database only from share/lensfun beside
# its own data (iop/lens.cc); on Linux that is where it looks when the system
# has no database of its own. the bundle carries the current snapshot from
# lensfun's site, not the package's, which dates from the 0.3.4 release and
# lacks newer cameras. the package (Homebrew keg) still names the license
lensfun_pkg = "/usr/share/lensfun"
lensfun = lensfun_pkg if LINUX else os.path.realpath(os.path.join(BREW, "share/lensfun"))
if not os.path.isdir(os.path.join(lensfun, "version_1")):
    sys.exit(f"no lensfun database at {lensfun}")
lensfun_snapshot = os.path.join(repo, "build", "lensfun-db")
subprocess.run([sys.executable, "-I", os.path.join(os.path.dirname(__file__), "fetch_lensfun_db.py"), lensfun_snapshot], check=True)
shutil.copytree(lensfun_snapshot, os.path.join(dst, "share", "lensfun"))
os.makedirs(deps_dir, exist_ok=True)

if LINUX:
    ours = [os.path.join(root, f) for root, _, files in os.walk(dst) for f in files
            if is_elf(os.path.join(root, f))]
    # by soname, the name the loader looks for: the library it found and its
    # bundled copy. each copy's own links are followed in turn
    copied = {}
    queue = list(ours)
    while queue:
        for name, path in needed(queue.pop(), prefer_local=True):
            if path is None or SYSTEM_LIBS.fullmatch(name) or path.startswith(dst + "/") or name in copied:
                continue
            target = os.path.join(deps_dir, name)
            shutil.copy2(os.path.realpath(path), target)
            os.chmod(target, 0o755)
            copied[name] = (path, target)
            queue.append(target)
    for name in CXX_RUNTIMES:
        if not os.path.isfile(os.path.join(deps_dir, name)):
            sys.exit(f"engine dependency bundle is missing {name}")
    # our files keep their own $ORIGIN entries (the engine's ../lib/darktable)
    for f in ours:
        rel = os.path.relpath(deps_dir, os.path.dirname(f))
        old = run("patchelf", "--print-rpath", f).strip()
        keep = [p for p in old.split(":") if p.startswith("$ORIGIN")]
        run("patchelf", "--set-rpath", ":".join(keep + [f"$ORIGIN/{rel}"]), f)
    for _, target in copied.values():
        run("patchelf", "--set-rpath", "$ORIGIN", target)
else:
    ours = [os.path.join(root, f) for root, _, files in os.walk(dst) for f in files
            if is_macho(os.path.join(root, f))]
    copied = {}  # realpath of a Homebrew library -> its bundled copy
    queue = list(ours)
    while queue:
        f = queue.pop()
        os.chmod(f, 0o755)
        for ref in links(f):
            real = resolve(ref, copied.get(f, f))
            if real is None:
                continue
            if real not in copied:
                target = os.path.join(deps_dir, os.path.basename(real))
                shutil.copy2(real, target)
                os.chmod(target, 0o755)
                copied[real] = target
                queue.append(target)
            rel = os.path.relpath(deps_dir, os.path.dirname(f))
            run("install_name_tool", "-change", ref,
                f"@loader_path/{rel}/{os.path.basename(real)}", f)

    for real, target in copied.items():
        run("install_name_tool", "-id", f"@rpath/{os.path.basename(target)}", target)

    for f in ours + list(copied.values()):
        run("codesign", "--force", "--sign", "-", f)

# the licenses of the packages bundled above, which the GPL and LGPL
# require to travel with the binaries, and an index with every package's
# license and where its source is
lic_dir = os.path.join(dst, "share", "licenses")
os.makedirs(lic_dir, exist_ok=True)
index, bare = [], []

def dpkg_owner(path):
    # merged /usr: dpkg may know a library under /lib or under /usr/lib
    cands = []
    for p in (path, os.path.realpath(path)):
        cands += [p, p[4:] if p.startswith("/usr/") else "/usr" + p]
    for p in cands:
        r = subprocess.run(["dpkg", "-S", p], capture_output=True, text=True)
        if r.returncode == 0:
            return r.stdout.split(":")[0].split(",")[0].strip()
    return None

def pacman_owner(path):
    r = subprocess.run(["pacman", "-Qoq", os.path.realpath(path)], capture_output=True, text=True)
    return r.stdout.strip() if r.returncode == 0 else None


def pacman_notice(pkg):
    version = run("pacman", "-Q", pkg).strip().split(maxsplit=1)[1]
    # pacman's local database keeps the upstream URL and license identifiers
    # without the translated labels of `pacman -Qi`
    with open(f"/var/lib/pacman/local/{pkg}-{version}/desc") as f:
        fields = {lines[0].strip("%"): lines[1:] for stanza in f.read().split("\n\n")
                  if (lines := stanza.splitlines())}
    licenses = fields.get("LICENSE", [])
    texts = []
    source = os.path.join("/usr/share/licenses", pkg)
    if os.path.isdir(source):
        target = os.path.join(lic_dir, pkg)
        shutil.copytree(source, target, dirs_exist_ok=True)
        texts += [os.path.relpath(os.path.join(root, name), lic_dir)
                  for root, _, files in os.walk(target) for name in sorted(files)]
    # Arch keeps common license texts centrally instead of in each package
    for license in re.findall(r"[A-Za-z0-9.+-]+", " ".join(licenses)):
        sources = glob.glob(os.path.join("/usr/share/licenses/spdx", license + ".txt"))
        legacy = re.fullmatch(r"(L?GPL)([23])?", license)
        if legacy:
            family, legacy_version = legacy.groups()
            sources += glob.glob(f"/usr/share/licenses/spdx/{family}-{legacy_version or ''}*.txt")
        for source in sorted(sources):
            os.makedirs(os.path.join(lic_dir, "spdx"), exist_ok=True)
            shutil.copy2(source, os.path.join(lic_dir, "spdx", os.path.basename(source)))
            texts.append(f"spdx/{os.path.basename(source)}")
    if not texts:
        bare.append(pkg)
    homepage = " ".join(fields.get("URL", [])) or "none given"
    return (f"{pkg} {version}\n  license: {', '.join(licenses) or 'unknown'}\n"
            f"  source: {homepage} (pacman package {pkg} {version})\n"
            + (f"  texts: {', '.join(texts)}\n" if texts else ""))


def dep5_license(text):
    # the license of a machine-readable debian/copyright's "Files: *"
    if text.startswith("Format:"):
        for stanza in text.split("\n\n"):
            if re.search(r"^Files:\s*\*\s*$", stanza, re.M):
                m = re.search(r"^License:\s*(.+)$", stanza, re.M)
                if m:
                    return m.group(1).strip()
    return "see the copyright file"

if LINUX:
    # what build_linux_deps.sh built and installed itself, by file
    local = {}
    for meta in glob.glob("/usr/local/share/immage-deps/*/"):
        with open(os.path.join(meta, "files")) as f:
            for line in f:
                local[line.strip()] = meta
    if shutil.which("dpkg"):
        package_owner = dpkg_owner
    elif shutil.which("pacman"):
        package_owner = pacman_owner
    else:
        sys.exit("collecting Linux library licenses requires dpkg or pacman")
    pkgs, local_used = set(), set()
    for name, (path, _) in copied.items():
        meta = local.get(path) or local.get(os.path.realpath(path))
        if meta:
            local_used.add(meta)
            continue
        pkg = package_owner(path)
        if pkg:
            pkgs.add(pkg)
        else:
            bare.append(name)
            index.append(f"{name}\n  license: unknown, from {os.path.realpath(path)}\n")
    lensfun_file = next(iter(sorted(glob.glob(os.path.join(lensfun_pkg, "version_1", "*.xml")))), None)
    lensfun_owner = package_owner(lensfun_file) if lensfun_file else None
    if lensfun_owner:
        pkgs.add(lensfun_owner)
    for meta in sorted(local_used):
        with open(os.path.join(meta, "info")) as f:
            head, license, source = f.read().splitlines()[:3]
        name = head.split()[0]
        texts = [t for t in sorted(os.listdir(meta)) if t not in ("info", "files")]
        os.makedirs(os.path.join(lic_dir, name), exist_ok=True)
        for t in texts:
            shutil.copy2(os.path.join(meta, t), os.path.join(lic_dir, name, t))
        index.append(f"{head}, built from source\n  {license}\n  {source}\n"
                     f"  texts: {', '.join(f'{name}/{t}' for t in texts)}\n")
    for pkg in sorted(pkgs):
        if package_owner is pacman_owner:
            index.append(pacman_notice(pkg))
            continue
        version, homepage, srcpkg = run("dpkg-query", "-W", "-f", "${Version}\t${Homepage}\t${source:Package}",
                                        pkg).split("\t")
        copyright = os.path.join("/usr/share/doc", pkg, "copyright")
        license, texts = "unknown", ""
        if os.path.isfile(copyright):
            with open(copyright, errors="replace") as f:
                license = dep5_license(f.read())
            os.makedirs(os.path.join(lic_dir, pkg), exist_ok=True)
            shutil.copy2(copyright, os.path.join(lic_dir, pkg, "copyright"))
            texts = f"  texts: {pkg}/copyright\n"
        else:
            bare.append(pkg)
        index.append(f"{pkg} {version}\n  license: {license}\n"
                     f"  source: {homepage or 'none given'} (source package {srcpkg} {version})\n" + texts)
    with open("/etc/os-release") as f:
        distro = re.search(r'^PRETTY_NAME="?([^"\n]*)', f.read(), re.M).group(1)
    packages_heading = f"From {distro}'s packages:"
    counted = len(pkgs) + len(local_used)
else:
    CELLAR = os.path.realpath(os.path.join(BREW, "Cellar")) + "/"
    kegs = sorted({"/".join(p[len(CELLAR):].split("/")[:2])
                   for p in list(copied) + [lensfun] if p.startswith(CELLAR)})
    for keg in kegs:
        name, version = keg.split("/")
        root = os.path.join(CELLAR, keg)
        texts = [f for f in sorted(os.listdir(root)) if os.path.isfile(os.path.join(root, f))
                 and f.upper().startswith(LICENSE_NAMES)]
        for f in texts:
            os.makedirs(os.path.join(lic_dir, name), exist_ok=True)
            shutil.copy2(os.path.join(root, f), os.path.join(lic_dir, name, f))
        # texts kept in app/licenses for a keg that ships none (lensfun)
        extra = os.path.join(repo, "app", "licenses", name)
        if os.path.isdir(extra):
            shutil.copytree(extra, os.path.join(lic_dir, name), dirs_exist_ok=True)
            texts += sorted(os.listdir(extra))
        license, source = "unknown", ""
        try:
            with open(os.path.join(root, "sbom.spdx.json")) as f:
                pkg = next(p for p in json.load(f)["packages"] if p["name"] == name)
            license = pkg.get("licenseConcluded") or license
            source = pkg.get("downloadLocation") or ""
        except (OSError, ValueError, StopIteration, KeyError):
            pass
        if not texts:
            bare.append(name)
        index.append(f"{name} {version}\n  license: {license}\n  source: {source}\n"
                     + (f"  texts: {', '.join(f'{name}/{t}' for t in texts)}\n" if texts else ""))
    packages_heading = "From Homebrew:"
    counted = len(kegs)

# libraries that come from elsewhere: those darktable compiles in from
# src/external, and ONNX Runtime, from the archive scripts/fetch_onnxruntime.py
# or darktable's build left (cmake/modules/FindONNXRuntime.cmake keeps only its
# libraries)
EXTERNAL_LIBS = [  # (folder in src/external, license, source)
    ("rawspeed", "LGPL-2.1-or-later", "https://github.com/darktable-org/rawspeed"),
    ("LibRaw", "LGPL-2.1-only OR CDDL-1.0", "https://github.com/LibRaw/LibRaw"),
    ("whereami", "MIT OR WTFPL", "https://github.com/gpakosz/whereami"),
    ("libxcf", "MIT", "https://github.com/houz/libxcf"),
    ("OpenCL", "Apache-2.0", "https://github.com/KhronosGroup/OpenCL-Headers"),
]
own = []
for name, license, source in EXTERNAL_LIBS:
    root = os.path.join(repo, "darktable", "src", "external", name)
    texts = [f for f in sorted(os.listdir(root)) if f.upper().startswith(LICENSE_NAMES)]
    os.makedirs(os.path.join(lic_dir, name), exist_ok=True)
    for f in texts:
        shutil.copy2(os.path.join(root, f), os.path.join(lic_dir, name, f))
    own.append(f"{name}, in darktable's source (src/external/{name})\n  license: {license}\n  source: {source}\n"
               f"  texts: {', '.join(f'{name}/{t}' for t in texts)}\n")
ort = sorted(glob.glob(os.path.join(repo, "build", "_deps", "onnxruntime-*.tgz")))
if glob.glob(os.path.join(dst, "lib", "darktable", "libonnxruntime*")):
    if not ort:
        sys.exit("ONNX Runtime is bundled, but its archive (and license) is not in build/_deps")
    version = re.search(r"-(\d[\d.]*)\.tgz$", ort[-1]).group(1)
    os.makedirs(os.path.join(lic_dir, "onnxruntime"), exist_ok=True)
    texts = []
    with tarfile.open(ort[-1]) as t:
        for m in t.getmembers():
            if m.isfile() and m.name.count("/") == 1 and os.path.basename(m.name) in ("LICENSE", "ThirdPartyNotices.txt"):
                with open(os.path.join(lic_dir, "onnxruntime", os.path.basename(m.name)), "wb") as f:
                    f.write(t.extractfile(m).read())
                texts.append(os.path.basename(m.name))
    own.append(f"onnxruntime {version}\n  license: MIT\n  source: https://github.com/microsoft/onnxruntime\n"
               f"  texts: {', '.join(f'onnxruntime/{t}' for t in sorted(texts))}\n")
# OpenCV, compiled into darktable for HDR Merge's alignment and into the
# engine for Panorama Merge, from the build app/scripts/build_opencv.sh
# makes, with the texts of the parts it includes
cv = os.path.join(repo, "build", "opencv", "install")
with open(os.path.join(repo, "build", "CMakeCache.txt")) as f:
    with_cv = "USE_OPENCV:BOOL=ON" in f.read()
if with_cv and os.path.exists(os.path.join(cv, "info")):
    with open(os.path.join(cv, "info")) as f:
        head, license, source = f.read().splitlines()[:3]
    os.makedirs(os.path.join(lic_dir, "opencv"), exist_ok=True)
    texts = [os.path.join(cv, "LICENSE")] + sorted(glob.glob(os.path.join(cv, "share", "licenses", "opencv4", "*")))
    for t in texts:
        shutil.copy2(t, os.path.join(lic_dir, "opencv", os.path.basename(t)))
    own.append(f"{head}, compiled into darktable and the engine\n  {license}\n  {source}\n"
               f"  texts: {', '.join('opencv/' + os.path.basename(t) for t in texts)}\n")
# the darktable commit built, so its source can be found exactly; a source
# archive has no git, and then the notice says only where darktable is
try:
    dt_rev = run("git", "-C", os.path.join(repo, "darktable"), "rev-parse", "HEAD").strip()
    dt_source = f"https://github.com/darktable-org/darktable/tree/{dt_rev}"
except (OSError, subprocess.CalledProcessError):
    dt_source = "https://github.com/darktable-org/darktable, at the commit in Immage's source"
with open(os.path.join(lic_dir, "INDEX.txt"), "w") as f:
    f.write("Libraries bundled with Immage's engine. Each keeps its own license; texts\n"
            "are in the folder named after it. darktable itself is under the GNU GPL,\n"
            "version 3 or later, as Immage is.\n\n"
            f"darktable\n  license: GPL-3.0-or-later\n  source: {dt_source}\n\n"
            "Compiled into darktable, or bundled beside it:\n\n" + "\n".join(own)
            + f"\n{packages_heading}\n\n" + "\n".join(index))
print(f"licenses for {counted} packages; no license file: {', '.join(bare) or 'none'}")

if LINUX:
    bundled = ours + [t for _, t in copied.values()]
    left = [(f, n + " => " + (p or "not found")) for f in bundled for n, p in needed(f)
            # the system ones first: ldd prints the loader without a "=>"
            if not SYSTEM_LIBS.fullmatch(n) and (p is None or not p.startswith(dst + "/"))]
else:
    left = [(f, r) for f in ours + list(copied.values()) for r in links(f) if r.startswith(EXTERNAL)]
size = sum(os.path.getsize(os.path.join(r, f)) for r, _, fs in os.walk(dst) for f in fs)
print(f"bundled {len(copied)} libraries, {size / 1e6:.0f} MB; unresolved external refs: {len(left)}")
for f, r in left[:10]:
    print("  ", os.path.relpath(f, dst), "->", r)
sys.exit(1 if left else 0)
