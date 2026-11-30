"""Recognize the foreground agent app and activate a desktop app on request."""

import os
from pathlib import Path
import subprocess
import sys
import time


APP_NAMES = {
    "claude": ("Claude", "Claude Code"),
    "codex": ("Codex", "OpenAI Codex"),
    "agy": ("Antigravity", "Google Antigravity"),
}
WINDOWS_PACKAGES = {"claude": ("Claude", "Claude"), "codex": ("OpenAI.Codex", "App")}
PROVIDER_BY_NAME = {name.casefold(): key for key, names in APP_NAMES.items() for name in names}


def run(command, timeout=4):
    try:
        result = subprocess.run(command, capture_output=True, encoding="utf-8", errors="replace",
                                timeout=timeout, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        return result.stdout.strip() if result.returncode == 0 else None
    except (OSError, subprocess.SubprocessError):
        return None


def provider_for_executable(path):
    if path.name.casefold() == "chatgpt.exe" and any(
        part.casefold().startswith("openai.codex_") for part in path.parts
    ):
        return "codex"
    return PROVIDER_BY_NAME.get(path.stem.casefold())


if os.name == "nt":
    import ctypes
    from ctypes import wintypes as win

    user = ctypes.WinDLL("user32")
    kernel = ctypes.WinDLL("kernel32")
    WindowCallback = ctypes.WINFUNCTYPE(win.BOOL, win.HWND, win.LPARAM)
    user.GetForegroundWindow.restype = win.HWND
    user.GetWindowThreadProcessId.argtypes = (win.HWND, ctypes.POINTER(win.DWORD))
    user.GetWindowThreadProcessId.restype = win.DWORD
    user.EnumWindows.argtypes = (WindowCallback, win.LPARAM)
    user.IsWindowVisible.argtypes = (win.HWND,)
    user.GetWindowTextLengthW.argtypes = (win.HWND,)
    user.IsIconic.argtypes = (win.HWND,)
    user.ShowWindowAsync.argtypes = (win.HWND, ctypes.c_int)
    user.SetForegroundWindow.argtypes = (win.HWND,)
    kernel.OpenProcess.argtypes = (win.DWORD, win.BOOL, win.DWORD)
    kernel.OpenProcess.restype = win.HANDLE
    kernel.QueryFullProcessImageNameW.argtypes = (win.HANDLE, win.DWORD, win.LPWSTR, ctypes.POINTER(win.DWORD))
    kernel.CloseHandle.argtypes = (win.HANDLE,)

    def window_provider(hwnd):
        if not hwnd:
            return None
        pid = win.DWORD()
        user.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        process = kernel.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not process:
            return None
        try:
            buffer = ctypes.create_unicode_buffer(32768)
            length = win.DWORD(len(buffer))
            if kernel.QueryFullProcessImageNameW(process, 0, buffer, ctypes.byref(length)):
                return provider_for_executable(Path(buffer.value))
        finally:
            kernel.CloseHandle(process)
        return None

    def find_window(provider):
        matches = []

        @WindowCallback
        def check(hwnd, _):
            if user.IsWindowVisible(hwnd) and user.GetWindowTextLengthW(hwnd) and window_provider(hwnd) == provider:
                matches.append(hwnd)
                return False
            return True

        user.EnumWindows(check, 0)
        return matches[0] if matches else None


def foreground_provider():
    if os.name == "nt":
        return window_provider(user.GetForegroundWindow())
    if sys.platform == "darwin":
        name = run(["/usr/bin/osascript", "-l", "JavaScript", "-e",
                    'ObjC.import("AppKit"); ObjC.unwrap($.NSWorkspace.sharedWorkspace.frontmostApplication.bundleURL.lastPathComponent)'])
        if name:
            return PROVIDER_BY_NAME.get(Path(name).stem.casefold())
    return None


def windows_app_id(provider):
    names = ",".join(f"'{name}'" for name in APP_NAMES[provider])
    package, app_id = WINDOWS_PACKAGES.get(provider, ("", ""))
    script = (
        "[Console]::OutputEncoding = [Text.Encoding]::UTF8; "
        f"$item = Get-StartApps | Where-Object {{ $_.Name -in @({names}) }} | Select-Object -First 1; "
        "if ($item) { $item.AppID } "
    )
    if package:
        script += (
            f"else {{ $pkg = Get-AppxPackage -Name '{package}' | Select-Object -First 1; "
            f"if ($pkg) {{ $pkg.PackageFamilyName + '!{app_id}' }} }}"
        )
    powershell = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    return run([powershell, "-NoProfile", "-NonInteractive", "-Command", script], timeout=8)


def open_agent(provider):
    if os.name == "nt":
        hwnd = find_window(provider)
        if hwnd:
            if user.IsIconic(hwnd):
                user.ShowWindowAsync(hwnd, 9)  # SW_RESTORE
            user.SetForegroundWindow(hwnd)
            for _ in range(5):
                if foreground_provider() == provider:
                    return "foreground"
                time.sleep(0.08)
        app_id = windows_app_id(provider)
        if app_id:
            try:
                os.startfile(f"shell:AppsFolder\\{app_id}")
                return "requested"
            except OSError:
                return "blocked"
        return "blocked" if hwnd else "missing"
    if sys.platform == "darwin":
        for name in APP_NAMES[provider]:
            if run(["/usr/bin/open", "-a", name]) is not None:
                return "requested"
    return "missing"


if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1] not in APP_NAMES:
        sys.exit(2)
    print(open_agent(sys.argv[1]))
