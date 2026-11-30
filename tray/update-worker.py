"""Windows update handoff, run with a copy of the bundled Python runtime."""

import argparse
import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import winreg


NAME = "AI Usage Tray"
UNINSTALL_KEY = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\AIUsageTray"


def wait_for_tray(pid):
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.WaitForSingleObject.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    kernel.WaitForSingleObject.restype = wintypes.DWORD
    kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
    process = kernel.OpenProcess(0x00100000, False, pid)
    if not process:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        print("ready", flush=True)
        if kernel.WaitForSingleObject(process, 30_000) != 0:
            raise TimeoutError("The running tray did not exit in time")
    finally:
        kernel.CloseHandle(process)


def move(source, destination):
    deadline = time.monotonic() + 8
    while True:
        try:
            source.rename(destination)
            return
        except PermissionError:
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.2)


def launch(app, marker, version):
    marker.unlink(missing_ok=True)
    env = {**os.environ, "AI_USAGE_TRAY_UPDATE_READY": str(marker)}
    process = subprocess.Popen([app], cwd=app.parent, env=env, stdin=subprocess.DEVNULL,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    deadline = time.monotonic() + 30
    try:
        while process.poll() is None and time.monotonic() < deadline:
            try:
                if marker.read_text(encoding="ascii") == version:
                    return
            except FileNotFoundError:
                pass
            time.sleep(0.15)
        raise RuntimeError("The updated tray did not report readiness")
    except Exception:
        if process.poll() is None:
            process.kill()
            process.wait(timeout=5)
        raise


def install_update(installer, app, version, previous_version, marker, register):
    folder = app.parent
    recovery = backup = None
    backup_ready = False
    recovered = False
    try:
        recovery = Path(tempfile.mkdtemp(prefix=".ai-usage-tray-recovery-", dir=folder.parent))
        backup = recovery / "previous"
        shutil.copytree(folder, backup, symlinks=True)
        backup_ready = True
        setup = subprocess.run([installer, "/S"], cwd=installer.parent, timeout=240,
                               creationflags=subprocess.CREATE_NO_WINDOW)
        if setup.returncode == 2:
            # The NSIS file-lock check returns before it writes any files.
            backup_ready = False
        setup.check_returncode()
        launch(app, marker, version)
        recovered = True  # The backup can be discarded after confirmed startup.
        return None
    except Exception:
        try:
            if backup_ready:
                if folder.exists():
                    move(folder, recovery / "failed")
                move(backup, folder)
            register()
            launch(app, marker, previous_version)
            recovered = True
            return "restored"
        except Exception:
            return str(backup if backup_ready and backup.is_dir() else folder)
    finally:
        if recovered and recovery:
            shutil.rmtree(recovery, ignore_errors=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("pid", type=int)
    parser.add_argument("installer", type=Path)
    parser.add_argument("app", type=Path)
    parser.add_argument("version")
    parser.add_argument("language", choices=("ko", "en"))
    args = parser.parse_args()
    korean = args.language == "ko"
    message = None
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, UNINSTALL_KEY, 0, winreg.KEY_READ | winreg.KEY_SET_VALUE) as key:
            folder, _ = winreg.QueryValueEx(key, "InstallLocation")
            if Path(folder).resolve() != args.app.resolve().parent:
                raise RuntimeError("The registered installation path changed")
            previous, kind = winreg.QueryValueEx(key, "DisplayVersion")
            wait_for_tray(args.pid)

            def restore_version():
                winreg.SetValueEx(key, "DisplayVersion", 0, kind, previous)

            result = install_update(args.installer, args.app, args.version, previous,
                                    Path(__file__).parent / "app-ready", restore_version)
            if result == "restored":
                message = "업데이트에 실패하여 이전 버전으로 돌아갔습니다." if korean else (
                    "The update failed. The previous version has been reopened.")
            elif result:
                message = ("업데이트 후 앱을 복구하지 못했습니다. 보관된 설치 폴더를 확인해 주세요."
                           if korean else "Could not restore the app after updating. The installation was kept here:")
                message = f"{message}\n\n{result}"
    except Exception:
        message = "업데이트를 시작하지 못했습니다." if korean else "Could not start the update."
    finally:
        for artifact in (args.installer, Path(__file__).parent / "app-ready"):
            try:
                artifact.unlink(missing_ok=True)
            except OSError:
                pass
    if message:
        ctypes.windll.user32.MessageBoxW(None, message, NAME, 0x00010030)
    return 1 if message else 0


if __name__ == "__main__":
    raise SystemExit(main())
