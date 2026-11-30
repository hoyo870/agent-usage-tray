"""Recognize the foreground agent app and activate a desktop app on request."""

import csv
import os
from pathlib import Path
import subprocess
import sys
import time


APP_NAMES = {
    "claude": ("Claude", "Claude Code"),
    "codex": ("Codex", "OpenAI Codex"),
    "agy": ("Antigravity", "Google Antigravity", "Antigravity IDE", "Google Antigravity IDE"),
}
WINDOWS_APP_NAMES = {**APP_NAMES, "gemini": ("Gemini", "Google Gemini")}
WINDOWS_AVOID_RELAUNCH = {"agy", "gemini"}
MAC_APP_NAMES = {**APP_NAMES, "codex": (*APP_NAMES["codex"], "ChatGPT")}
WINDOWS_PACKAGES = {"claude": ("Claude", "Claude"), "codex": ("OpenAI.Codex", "App")}
WINDOWS_APP_BY_NAME = {name.casefold(): key for key, names in WINDOWS_APP_NAMES.items() for name in names}
MAC_APP_BY_NAME = {name.casefold(): key for key, names in MAC_APP_NAMES.items() for name in names}


def run(command, timeout=4, env=None):
    try:
        result = subprocess.run(command, capture_output=True, encoding="utf-8", errors="replace",
                                timeout=timeout, env=env, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        return result.stdout.strip() if result.returncode == 0 else None
    except (OSError, subprocess.SubprocessError):
        return None


def provider_for_executable(path):
    if path.name.casefold() == "chatgpt.exe" and any(
        part.casefold().startswith("openai.codex_") for part in path.parts
    ):
        return "codex"
    return WINDOWS_APP_BY_NAME.get(path.stem.casefold())


if os.name == "nt":
    import ctypes
    from ctypes import wintypes as win

    user = ctypes.WinDLL("user32")
    kernel = ctypes.WinDLL("kernel32")
    dwm = ctypes.WinDLL("dwmapi")
    shell = ctypes.WinDLL("shlwapi")
    WindowCallback = ctypes.WINFUNCTYPE(win.BOOL, win.HWND, win.LPARAM)
    user.GetForegroundWindow.restype = win.HWND
    user.GetWindow.argtypes = (win.HWND, win.UINT)
    user.GetWindow.restype = win.HWND
    user.MonitorFromWindow.argtypes = (win.HWND, win.DWORD)
    user.MonitorFromWindow.restype = win.HANDLE
    user.GetWindowThreadProcessId.argtypes = (win.HWND, ctypes.POINTER(win.DWORD))
    user.GetWindowThreadProcessId.restype = win.DWORD
    user.EnumWindows.argtypes = (WindowCallback, win.LPARAM)
    user.IsWindowVisible.argtypes = (win.HWND,)
    user.GetWindowTextLengthW.argtypes = (win.HWND,)
    user.IsIconic.argtypes = (win.HWND,)
    user.ShowWindowAsync.argtypes = (win.HWND, ctypes.c_int)
    user.SetForegroundWindow.argtypes = (win.HWND,)
    user.BringWindowToTop.argtypes = (win.HWND,)
    kernel.OpenProcess.argtypes = (win.DWORD, win.BOOL, win.DWORD)
    kernel.OpenProcess.restype = win.HANDLE
    kernel.ProcessIdToSessionId.argtypes = (win.DWORD, ctypes.POINTER(win.DWORD))
    kernel.QueryFullProcessImageNameW.argtypes = (win.HANDLE, win.DWORD, win.LPWSTR, ctypes.POINTER(win.DWORD))
    kernel.CloseHandle.argtypes = (win.HANDLE,)
    dwm.DwmGetWindowAttribute.argtypes = (win.HWND, win.DWORD, ctypes.c_void_p, win.DWORD)
    shell.AssocQueryStringW.argtypes = (win.DWORD, win.DWORD, win.LPCWSTR, win.LPCWSTR, win.LPWSTR,
                                      ctypes.POINTER(win.DWORD))
    shell.AssocQueryStringW.restype = ctypes.c_long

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

    def find_window(provider, source=None):
        monitor = user.MonitorFromWindow(source, 2) if source else None  # MONITOR_DEFAULTTONEAREST
        matches = []
        hidden = []

        @WindowCallback
        def check(hwnd, _):
            visible = bool(user.IsWindowVisible(hwnd))
            if not visible and provider not in WINDOWS_AVOID_RELAUNCH:
                return True
            if not user.GetWindowTextLengthW(hwnd) or user.GetWindow(hwnd, 4):
                return True  # GW_OWNER: skip owned popup windows.
            cloaked = win.DWORD()
            dwm.DwmGetWindowAttribute(hwnd, 14, ctypes.byref(cloaked), ctypes.sizeof(cloaked))  # DWMWA_CLOAKED
            if not cloaked.value and window_provider(hwnd) == provider:
                if not visible:
                    hidden.append(hwnd)
                elif not monitor or user.MonitorFromWindow(hwnd, 2) == monitor:
                    matches.insert(0, hwnd)
                    return False
                else:
                    matches.append(hwnd)
            return True

        user.EnumWindows(check, 0)
        return next(iter(matches or hidden), None)

    def protocol_app_id(protocol):
        flags = 0x1000  # ASSOCF_IS_PROTOCOL
        app_id = 21  # ASSOCSTR_APPID
        size = win.DWORD()
        shell.AssocQueryStringW(flags, app_id, protocol, None, None, ctypes.byref(size))
        if not size.value:
            return None
        buffer = ctypes.create_unicode_buffer(size.value)
        result = shell.AssocQueryStringW(flags, app_id, protocol, None, buffer, ctypes.byref(size))
        return buffer.value if result == 0 else None


def foreground_provider():
    if os.name == "nt":
        app = window_provider(user.GetForegroundWindow())
        return app if app in APP_NAMES else None
    if sys.platform == "darwin":
        name = run(["/usr/bin/osascript", "-l", "JavaScript", "-e",
                    'ObjC.import("AppKit"); ObjC.unwrap($.NSWorkspace.sharedWorkspace.frontmostApplication.bundleURL.lastPathComponent)'])
        if name:
            return MAC_APP_BY_NAME.get(Path(name).stem.casefold())
    return None


def windows_app_id(provider):
    names = ",".join(f"'{name}'" for name in WINDOWS_APP_NAMES[provider])
    package, app_id = WINDOWS_PACKAGES.get(provider, ("", ""))
    script = "[Console]::OutputEncoding = [Text.Encoding]::UTF8; "
    if package:
        script += (
            f"$pkg = Get-AppxPackage -Name '{package}' | Select-Object -First 1; "
            f"if ($pkg) {{ $pkg.PackageFamilyName + '!{app_id}'; exit }}; "
        )
    script += (
        f"$item = Get-StartApps | Where-Object {{ $_.Name -in @({names}) }} | Select-Object -First 1; "
        "if ($item) { $item.AppID }"
    )
    powershell = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    return run([powershell, "-NoProfile", "-NonInteractive", "-Command", script], timeout=8)


def wait_for_windows_foreground(app, seconds):
    deadline = time.monotonic() + seconds
    while True:
        if window_provider(user.GetForegroundWindow()) == app:
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.08)


def activate_existing_window(app, source):
    hwnd = find_window(app, source)
    if not hwnd:
        return None
    if user.IsIconic(hwnd):
        user.ShowWindowAsync(hwnd, 9)  # SW_RESTORE
    elif not user.IsWindowVisible(hwnd):
        user.ShowWindowAsync(hwnd, 5)  # SW_SHOW
    if user.IsIconic(hwnd) or not user.IsWindowVisible(hwnd):
        deadline = time.monotonic() + 0.4
        while time.monotonic() < deadline:
            if user.IsWindowVisible(hwnd) and not user.IsIconic(hwnd):
                break
            time.sleep(0.05)
    user.SetForegroundWindow(hwnd)
    if wait_for_windows_foreground(app, 0.8):
        return "foreground"
    if app in WINDOWS_AVOID_RELAUNCH:
        user.BringWindowToTop(hwnd)
        if wait_for_windows_foreground(app, 1.5):
            return "foreground"
    return "already-open"


def windows_session_processes():
    tasklist = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32/tasklist.exe"
    session = win.DWORD()
    if not kernel.ProcessIdToSessionId(os.getpid(), ctypes.byref(session)):
        return None
    output = run([tasklist, "/fi", f"SESSION eq {session.value}", "/fo", "csv", "/nh"], timeout=3)
    if output is None:
        return None
    return [(Path(row[0]).stem.casefold(), int(row[1])) for row in csv.reader(output.splitlines())
            if len(row) > 1 and row[1].isdigit()]


def windows_app_process(app):
    processes = windows_session_processes()
    return None if processes is None else any(WINDOWS_APP_BY_NAME.get(name) == app for name, _ in processes)


def reuse_windows_app(app, source):
    existing = activate_existing_window(app, source)
    if existing:
        return existing
    running = windows_app_process(app)
    if running is None:
        return "blocked"
    return "already-open" if running else None


def open_windows_app(app, source=None):
    if window_provider(user.GetForegroundWindow()) == app:
        return "foreground"
    protect_against_duplicates = app in WINDOWS_AVOID_RELAUNCH
    existing = activate_existing_window(app, source)
    if existing and (protect_against_duplicates or existing == "foreground"):
        return existing
    app_id = windows_app_id(app)
    if protect_against_duplicates:
        # Resolving a Start-menu entry can take time. Recheck before launching.
        existing = reuse_windows_app(app, source)
        if existing:
            return existing
    if not app_id:
        return "blocked" if existing else "missing"
    destinations = [f"shell:AppsFolder\\{app_id}"]
    if app == "codex" and app_id == protocol_app_id("codex"):
        destinations.insert(0, "codex://")
    for destination in destinations:
        try:
            os.startfile(destination)
        except OSError:
            continue
        return "foreground" if wait_for_windows_foreground(app, 6) else "requested"
    return "blocked"


def open_agent(provider, source=None):
    if os.name == "nt":
        result = open_windows_app(provider, source)
        if provider != "agy" or result != "missing":
            return result
        gemini = open_windows_app("gemini", source)
        if gemini == "foreground":
            return "gemini"
        return "gemini-requested" if gemini == "requested" else gemini
    if sys.platform == "darwin":
        for name in MAC_APP_NAMES[provider]:
            if run(["/usr/bin/open", "-a", name]) is not None:
                return "requested"
    return "missing"


if __name__ == "__main__":
    if len(sys.argv) not in (2, 3) or sys.argv[1] not in APP_NAMES:
        sys.exit(2)
    source = int(sys.argv[2]) if len(sys.argv) == 3 else None
    print(open_agent(sys.argv[1], source))
