"""Assemble portable Electron and CPython bundles from verified upstream releases."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import plistlib
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
from urllib.request import Request, urlopen
import zipfile


HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
ASSETS = HERE / "assets"
ELECTRON = "45.5.0"
PYTHON = "3.14.10"
PYTHON_RELEASE = "20261124"
NAME = "AI Usage Tray"
APP_ID = "io.github.hoyo870.ai-usage-tray"
APP_VERSION = json.loads((HERE / "package.json").read_text(encoding="utf-8"))["version"]

TARGETS = {
    "windows-x64": (
        "win32-x64", "20155c8b8aa5b1f575f3757bdf21490e0bac2f19a65a26ce9ba99bcf9f2c69bd",
        "x86_64-pc-windows-msvc", "72d45d2d16c509293999550c684003b0411ab9ec6e473675d1df2af5be050790",
    ),
    "mac-arm64": (
        "darwin-arm64", "00d345b061064de7e6e2c02bec7ffa1adb7ef488fe4b673bd8ad3e059a182245",
        "aarch64-apple-darwin", "81fca81fcc8a715288fd12286b66bbdaaf4a0db6818bc91826ddbcffae2ac2cf",
    ),
    "mac-x64": (
        "darwin-x64", "9ce4b0e25ce95e743b2d8f04ebfbfd76027060ff8b47829de22334fbdbdd4cc4",
        "x86_64-apple-darwin", "8198777467d9d3900417dc1cfd9d512956deaebabe293d08aea5cfa5c70d6957",
    ),
}


def sha256(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def download(cache, url, digest):
    destination = cache / url.rsplit("/", 1)[-1]
    if destination.is_file() and sha256(destination) == digest:
        return destination
    print(f"Downloading {destination.name}", flush=True)
    part = destination.with_suffix(".part")
    request = Request(url, headers={"User-Agent": "ai-usage-tray-build"})
    with urlopen(request, timeout=70) as source, part.open("wb") as output:
        shutil.copyfileobj(source, output)
    if sha256(part) != digest:
        part.unlink()
        raise RuntimeError(f"Checksum mismatch for {destination.name}")
    part.replace(destination)
    return destination


def release_files(cache, target):
    electron_platform, electron_hash, python_platform, python_hash = TARGETS[target]
    electron_archive = f"electron-v{ELECTRON}-{electron_platform}.zip"
    python_archive = f"cpython-{PYTHON}%2B{PYTHON_RELEASE}-{python_platform}-install_only_stripped.tar.gz"
    with ThreadPoolExecutor(max_workers=2) as executor:
        electron = executor.submit(download, cache,
                                   f"https://github.com/electron/electron/releases/download/v{ELECTRON}/{electron_archive}",
                                   electron_hash)
        python = executor.submit(download, cache,
                                 f"https://github.com/astral-sh/python-build-standalone/releases/download/{PYTHON_RELEASE}/{python_archive}",
                                 python_hash)
        return electron.result(), python.result()


def extract_electron(archive, target, windows):
    with zipfile.ZipFile(archive) as source:
        for member in source.infolist():
            out = target / member.filename
            if not out.resolve().is_relative_to(target):
                raise ValueError(f"Invalid archive path: {member.filename}")
            mode = member.external_attr >> 16
            if member.is_dir():
                out.mkdir(parents=True, exist_ok=True)
                continue
            out.parent.mkdir(parents=True, exist_ok=True)
            if stat.S_ISLNK(mode) and not windows:
                out.symlink_to(source.read(member).decode())
            else:
                with source.open(member) as entry, out.open("wb") as destination:
                    shutil.copyfileobj(entry, destination)
                if mode and not windows:
                    out.chmod(stat.S_IMODE(mode))


def write_bundle_archive(root, archive):
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED, compresslevel=4) as destination:
        for path in sorted(root.rglob("*")):
            name = path.relative_to(root.parent).as_posix()
            if path.is_symlink():
                link = zipfile.ZipInfo(name)
                link.create_system = 3
                link.external_attr = (stat.S_IFLNK | 0o777) << 16
                destination.writestr(link, os.readlink(path))
            elif path.is_file() or path.is_dir():
                destination.write(path, name)


def prepare_mac(bundle, signer):
    plist = bundle / "Contents" / "Info.plist"
    info = plistlib.loads(plist.read_bytes())
    info.pop("CFBundleIconName", None)
    info.update(CFBundleName=NAME, CFBundleDisplayName=NAME, CFBundleIdentifier=APP_ID,
                CFBundleShortVersionString=APP_VERSION, CFBundleVersion=APP_VERSION,
                CFBundleIconFile="app-icon.icns", LSUIElement=True)
    shutil.copy2(ASSETS / "app-icon.icns", bundle / "Contents" / "Resources" / "app-icon.icns")
    plist.write_bytes(plistlib.dumps(info))
    for helper in (bundle / "Contents" / "Frameworks").glob("Electron Helper*.app"):
        helper_plist = helper / "Contents" / "Info.plist"
        helper_info = plistlib.loads(helper_plist.read_bytes())
        if "CFBundleExecutable" not in helper_info and (helper / "Contents" / "MacOS" / helper.stem).is_file():
            helper_info["CFBundleExecutable"] = helper.stem
            helper_plist.write_bytes(plistlib.dumps(helper_info))
    if sys.platform == "darwin":
        subprocess.run(["codesign", "--force", "--deep", "--sign", "-", bundle], check=True)
        subprocess.run(["codesign", "--verify", "--deep", "--strict", bundle], check=True)
    elif signer:
        subprocess.run([signer, "sign", bundle], check=True)
    else:
        raise RuntimeError("For a macOS build on Linux, pass an rcodesign executable with --signer.")


def build_windows_installer(compiler, bundle, output, stage):
    manifest = stage / "uninstall-files.nsh"
    paths = sorted(bundle.rglob("*"), key=lambda path: len(path.parts), reverse=True)
    instructions = []
    for path in paths:
        rel = str(path.relative_to(bundle)).replace("$", "$$")
        action = "RMDir" if path.is_dir() else "!insertmacro DeleteOwnedFile"
        instructions.append(f'  {action} "$INSTDIR\\{rel}"')
    manifest.write_text("\n".join(instructions) + "\n", encoding="utf-8-sig")
    out = output.resolve() / "AI-Usage-Tray-Setup-x64.exe"
    temp = out.with_suffix(".tmp.exe")
    script = stage / "setup.nsi"
    script.write_text((HERE / "setup.nsi").read_text(encoding="utf-8"), encoding="utf-8-sig")
    compiler_root = compiler.parent.parent if compiler.parent.name.lower() == "bin" else compiler.parent
    subprocess.run([compiler, f"/DOUTPUT={temp}", f"/DBUNDLE={bundle}", f"/DAPP_VERSION={APP_VERSION}",
                    f"/DAPP_ICON={ASSETS / 'app-icon.ico'}", f"/DFILES_TO_REMOVE={manifest}", script],
                   check=True, env={**os.environ, "NSISDIR": str(compiler_root)})
    temp.replace(out)
    print(f"Built {out}", flush=True)


def build(target, cache, output, collector, signer, resource_editor, installer, mac_pkg, update_signer):
    windows = target.startswith("windows-")
    electron, python = release_files(cache, target)
    with tempfile.TemporaryDirectory(prefix=f"usage-tray-{target}-") as staging:
        stage = Path(staging)
        extract_electron(electron, stage, windows)
        bundle = stage / (NAME if windows else f"{NAME}.app")
        if windows:
            bundle.mkdir()
            for path in stage.iterdir():
                if path != bundle:
                    path.rename(bundle / (f"{NAME}.exe" if path.name == "electron.exe" else path.name))
            if not resource_editor or sys.platform != "win32":
                raise RuntimeError("Build the Windows package on Windows with --resource-editor pointing to rcedit-x64.exe.")
            subprocess.run([resource_editor, bundle / f"{NAME}.exe", "--set-icon", ASSETS / "app-icon.ico",
                            "--set-file-version", APP_VERSION, "--set-product-version", APP_VERSION,
                            "--set-version-string", "ProductName", NAME,
                            "--set-version-string", "FileDescription", NAME], check=True)
            resources = bundle / "resources"
        else:
            (stage / "Electron.app").rename(bundle)
            resources = bundle / "Contents" / "Resources"

        app = resources / "app"
        app.mkdir()
        for name in ("main.js", "package.json", "mini-preload.js", "pet-preload.js", "quota-resets.js", "updates.js"):
            shutil.copy2(HERE / name, app)
        if windows:
            shutil.copy2(HERE / "update-worker.py", app)
            if update_signer:
                (app / "update-signer.txt").write_text(update_signer.lower(), encoding="ascii")
        for name in ("LICENSE", "THIRD_PARTY_NOTICES.md"):
            shutil.copy2(ROOT / name, app)
        (app / "assets").mkdir()
        shutil.copy2(ASSETS / "app-icon.png", app / "assets" / "app-icon.png")

        dashboard = resources / "dashboard"
        dashboard.mkdir()
        for name in ("server.py", "completions.py", "activity.py", "desktop_agents.py", "index.html", "style.css", "app.js",
                     "mini.html", "mini.css", "mini.js", "mini-rabbit.js", "mini-snow.js",
                     "pet.html", "pet.css", "pet.js"):
            shutil.copy2(ROOT / name, dashboard)
        shutil.copytree(ROOT / "icons", dashboard / "icons")
        shutil.copytree(ROOT / "pets", dashboard / "pets")
        (dashboard / "collector").mkdir()
        for name in ("collect.py", "stdio_utf8.py"):
            shutil.copy2(collector / name, dashboard / "collector")
        license_file = collector / "LICENSE"
        if license_file.is_file():
            shutil.copy2(license_file, dashboard / "collector")
        with tarfile.open(python) as archive:
            archive.extractall(resources, filter="data")

        if not windows:
            prepare_mac(bundle, signer)
            if mac_pkg:
                if sys.platform != "darwin":
                    raise RuntimeError("Use --mac-pkg on macOS to build a native installer.")
                subprocess.run(["pkgbuild", "--component", bundle, "--install-location", "/Applications",
                                output / f"AI-Usage-Tray-{target}.pkg"], check=True)
        elif installer:
            build_windows_installer(installer, bundle, output, stage)
        result = output / f"AI-Usage-Tray-{target}.zip"
        temporary = result.with_suffix(".tmp")
        write_bundle_archive(bundle, temporary)
        temporary.replace(result)
        print(f"Built {result}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", choices=TARGETS)
    parser.add_argument("--collectors", type=Path, default=ROOT / "collector")
    parser.add_argument("--output", type=Path, default=HERE / "dist")
    parser.add_argument("--cache", type=Path, default=Path.home() / ".cache" / "ai-usage-tray")
    parser.add_argument("--signer", type=Path)
    parser.add_argument("--resource-editor", type=Path)
    parser.add_argument("--installer", type=Path, help="Windows makensis.exe to build the setup wizard")
    parser.add_argument("--update-signer-sha256", help="SHA-256 fingerprint of the trusted Windows installer certificate")
    parser.add_argument("--mac-pkg", action="store_true", help="Build a native macOS package using pkgbuild")
    parser.add_argument("--download-only", action="store_true")
    args = parser.parse_args()
    fingerprint = args.update_signer_sha256
    if fingerprint is not None and (len(fingerprint) != 64 or any(c not in "0123456789abcdefABCDEF" for c in fingerprint)):
        parser.error("--update-signer-sha256 must be a 64-digit hex fingerprint")
    args.cache.mkdir(parents=True, exist_ok=True)
    if args.download_only:
        release_files(args.cache, args.target)
    else:
        args.output.mkdir(parents=True, exist_ok=True)
        build(args.target, args.cache, args.output, args.collectors, args.signer, args.resource_editor,
              args.installer, args.mac_pkg, fingerprint)


if __name__ == "__main__":
    main()
