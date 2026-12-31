import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from hmac import compare_digest
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from threading import Event, Lock, Thread, Timer
import time
from urllib.error import URLError
from urllib.request import urlopen
import webbrowser


ROOT = Path(__file__).resolve().parent
_WORKSPACE_ENV = os.environ.get("AI_USAGE_WORKSPACE", "").strip()
WORKSPACE = Path(_WORKSPACE_ENV).expanduser() if _WORKSPACE_ENV else None
CACHE = ROOT / "usage-cache.json"
INITIAL_PATH = os.environ.get("PATH", "")
HOST = "127.0.0.1"
HOST_URL = f"http://{HOST}:8765"
TRAY_FILES = ROOT / "tray"
if not TRAY_FILES.is_dir():
    TRAY_FILES = ROOT.parent / "app"
STATIC = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/icons/claude.png": ("icons/claude.png", "image/png"),
    "/icons/codex.png": ("icons/codex.png", "image/png"),
    "/icons/agy.png": ("icons/agy.png", "image/png"),
    "/icons/chevron.png": ("icons/chevron.png", "image/png"),
    "/icons/open-dashboard.png": ("icons/open-dashboard.png", "image/png"),
    "/mini": ("mini.html", "text/html; charset=utf-8"),
    "/mini.css": ("mini.css", "text/css; charset=utf-8"),
    "/mini.js": ("mini.js", "text/javascript; charset=utf-8"),
    "/mini-rabbit.js": ("mini-rabbit.js", "text/javascript; charset=utf-8"),
    "/mini-snow.js": ("mini-snow.js", "text/javascript; charset=utf-8"),
    "/pet": ("pet.html", "text/html; charset=utf-8"),
    "/pet.css": ("pet.css", "text/css; charset=utf-8"),
    "/pet.js": ("pet.js", "text/javascript; charset=utf-8"),
    "/pets/rabbit-idle.webp": ("pets/rabbit-idle.webp", "image/webp"),
    "/pets/rabbit-walk.webp": ("pets/rabbit-walk.webp", "image/webp"),
    "/pets/rabbit-look.webp": ("pets/rabbit-look.webp", "image/webp"),
    "/pets/rabbit-groom.webp": ("pets/rabbit-groom.webp", "image/webp"),
    "/pets/rabbit-play.webp": ("pets/rabbit-play.webp", "image/webp"),
    "/pets/rabbit-sleep.webp": ("pets/rabbit-sleep.webp", "image/webp"),
    "/pets/cat-idle.webp": ("pets/cat-idle.webp", "image/webp"),
    "/pets/cat-walk.webp": ("pets/cat-walk.webp", "image/webp"),
    "/pets/cat-look.webp": ("pets/cat-look.webp", "image/webp"),
    "/pets/cat-groom.webp": ("pets/cat-groom.webp", "image/webp"),
    "/pets/cat-play.webp": ("pets/cat-play.webp", "image/webp"),
    "/pets/cat-sleep.webp": ("pets/cat-sleep.webp", "image/webp"),
    "/quota-resets.js": (TRAY_FILES / "quota-resets.js", "text/javascript; charset=utf-8"),
    "/mini-icon.png": (TRAY_FILES / "assets" / "app-icon.png", "image/png"),
}
CLAUDE_ROW = re.compile(
    r"^(Current session|Current week(?: \([^\r\n]+\))?):\s*"
    r"(\d+(?:\.\d+)?)% used(?:[^\r\n]*?[·•]\s+resets\s+(.+?))?\s*$",
    re.MULTILINE | re.IGNORECASE,
)
CLAUDE_MODEL = re.compile(r"^Current model: `([^`\r\n]+)`(?: \(effort: ([^()\r\n]+)\))?", re.MULTILINE)
AUTH_ERROR_PATTERN = re.compile(
    r"(not logged in|logged out|login required|sign in|please log in|authentication required|"
    r"unauthenticated|unauthorized|\b401\b|auth[^\n]*expired|token[^\n]*expired|"
    r"invalid[^\n]*token|no[^\n]*credentials|run [^\n]*login)",
    re.IGNORECASE,
)
PROVIDER_ERRORS = (OSError, ValueError, subprocess.SubprocessError, KeyError, TypeError)


class AuthRequiredError(ValueError):
    pass


def is_auth_error_text(text):
    return bool(isinstance(text, str) and AUTH_ERROR_PATTERN.search(text))

# Import the bundled quota readers without running their CLI.
sys.dont_write_bytecode = True
collector = ROOT / "collector"
sys.path.insert(0, str(collector))
try:
    import collect as workspace_usage
except ImportError:
    workspace_usage = None
finally:
    sys.path.pop(0)
if workspace_usage and WORKSPACE and WORKSPACE.is_dir():
    workspace_usage.CLAUDE_FILE = WORKSPACE / "agent-usage" / "claude-statusline.json"


class HiddenCollectorProcess:
    """Keep the reused collector's Windows child processes out of the foreground."""

    PIPE = subprocess.PIPE
    DEVNULL = subprocess.DEVNULL

    @staticmethod
    def Popen(*args, **kwargs):
        kwargs.setdefault("creationflags", subprocess.CREATE_NO_WINDOW)
        return subprocess.Popen(*args, **kwargs)

    @staticmethod
    def run(*args, **kwargs):
        kwargs.setdefault("creationflags", subprocess.CREATE_NO_WINDOW)
        return subprocess.run(*args, **kwargs)


def quota_window(label, window):
    if not isinstance(window, dict):
        return None
    value = window.get("usedPercent")
    if type(value) not in (int, float) or (type(value) is float and not math.isfinite(value)):
        return None
    return {
        "label": label,
        "usedPercent": min(max(value, 0), 100),
        "resetsAt": cached_timestamp(window.get("resetsAt")),
    }


def windows(data):
    return [row for row in (quota_window("5시간", data.get("five")), quota_window("7일", data.get("week"))) if row]


def windows_extra_cli_dirs(home=None, env=None):
    base_home = Path.home() if home is None else Path(home)
    source_env = os.environ if env is None else env
    candidates = [
        base_home / ".local" / "bin",
        base_home / ".volta" / "bin",
        base_home / ".bun" / "bin",
        base_home / ".cargo" / "bin",
        base_home / ".npm-global",
    ]
    appdata = source_env.get("APPDATA")
    if appdata:
        candidates.append(Path(appdata) / "npm")
    local_appdata = source_env.get("LOCALAPPDATA")
    if local_appdata:
        candidates.extend([
            Path(local_appdata) / "Programs" / "Antigravity" / "bin",
            Path(local_appdata) / "Programs" / "claude",
        ])
    found = []
    for folder in candidates:
        try:
            if folder.is_dir():
                found.append(str(folder))
        except OSError:
            continue
    return found


def build_cli_env():
    env = dict(os.environ)
    if os.name != "nt":
        return env
    import winreg
    raw_paths = [INITIAL_PATH]
    for hive, name in (
        (winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"),
        (winreg.HKEY_CURRENT_USER, "Environment"),
    ):
        try:
            with winreg.OpenKey(hive, name) as environment:
                raw_paths.append(os.path.expandvars(winreg.QueryValueEx(environment, "Path")[0]))
        except OSError:
            continue
    raw_paths.extend(windows_extra_cli_dirs(env=env))
    seen = set()
    merged = []
    for chunk in raw_paths:
        for entry in chunk.split(os.pathsep):
            entry = entry.strip()
            key = entry.casefold()
            if entry and key not in seen:
                seen.add(key)
                merged.append(entry)
    env["PATH"] = os.pathsep.join(merged)
    return env


def find_cli(key, env=None):
    search_path = (env or os.environ).get("PATH")
    if os.name == "nt":
        if key in ("claude", "codex"):
            return shutil.which(f"{key}.cmd", path=search_path) or shutil.which(f"{key}.exe", path=search_path)
        return shutil.which(f"{key}.exe", path=search_path)
    return shutil.which(key, path=search_path)


def claude_report(slash, options=(), env=None):
    command = find_cli("claude", env=env)
    if not command:
        raise FileNotFoundError("Claude Code CLI")
    result = subprocess.run(
        [command, "--safe-mode", "--no-session-persistence", "--max-budget-usd", "0.000001",
         *options, "-p", slash, "--output-format", "json"],
        stdin=subprocess.DEVNULL, capture_output=True, encoding="utf-8",
        errors="replace", timeout=45, env=env, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), check=True,
    )
    payload = json.loads(result.stdout)
    if payload.get("is_error") or payload.get("num_turns") != 0 or payload.get("duration_api_ms") != 0:
        raise ValueError("No Claude CLI report")
    return payload["result"]


def claude_auth_logged_in(env=None):
    command = find_cli("claude", env=env)
    if not command:
        return None
    try:
        result = subprocess.run(
            [command, "auth", "status"],
            stdin=subprocess.DEVNULL, capture_output=True, encoding="utf-8",
            errors="replace", timeout=10, env=env, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, subprocess.SubprocessError):
        return None
    output = (result.stdout or "") + "\n" + (result.stderr or "")
    try:
        payload = json.loads(result.stdout)
        if isinstance(payload, dict):
            if payload.get("loggedIn") is False or payload.get("authMethod") == "none":
                return False
            if payload.get("loggedIn") is True:
                return True
    except ValueError:
        pass
    if is_auth_error_text(output):
        return False
    return None


def codex_auth_logged_in(env=None):
    command = find_cli("codex", env=env)
    if not command:
        return None
    cmd = [os.environ.get("COMSPEC", "cmd.exe"), "/d", "/c", command, "login", "status"] if (
        os.name == "nt" and command.lower().endswith((".cmd", ".bat"))
    ) else [command, "login", "status"]
    try:
        result = subprocess.run(
            cmd,
            stdin=subprocess.DEVNULL, capture_output=True, encoding="utf-8",
            errors="replace", timeout=10, env=env, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, subprocess.SubprocessError):
        return None
    output = ((result.stdout or "") + "\n" + (result.stderr or "")).strip()
    if is_auth_error_text(output) or (result.returncode != 0 and "logged in" not in output.lower()):
        return False
    if "logged in" in output.lower():
        return True
    return None


def claude_live(env=None):
    main = {}
    by_model = []
    try:
        report = claude_report("/usage", env=env)
    except PROVIDER_ERRORS as exc:
        if claude_auth_logged_in(env=env) is False:
            raise AuthRequiredError("Claude Code login required") from exc
        raise
    for name, percent, reset in CLAUDE_ROW.findall(report):
        row = {"usedPercent": min(float(percent), 100), "resetText": reset}
        if name.lower() == "current session":
            main["five"] = dict(row, label="5시간")
        elif name.lower() in ("current week", "current week (all models)"):
            main["week"] = dict(row, label="7일")
        else:
            label = name.split("(", 1)[1].rstrip(")")
            by_model.append({"name": label, "windows": [dict(row, label="7일")]})
    limits = [main[key] for key in ("five", "week") if key in main]
    if not (limits or by_model):
        if is_auth_error_text(report) or claude_auth_logged_in(env=env) is False:
            raise AuthRequiredError("Claude Code login required")
        raise ValueError("No Claude usage limits")
    return {"status": "live", "capturedAt": time.time(), "windows": limits, "groups": by_model,
            "source": "Claude Code /usage"}


def claude_selection(config, env=None):
    options = []
    model = config.get("model")
    effort = config.get("effort")
    if model and re.fullmatch(r"[\w./:@\[\]-]+", model, flags=re.ASCII):
        options.extend(["--model", model])
    if effort in ("low", "medium", "high", "xhigh", "max"):
        options.extend(["--effort", effort])
    match = CLAUDE_MODEL.search(claude_report("/model", options, env=env))
    if not match:
        raise ValueError("No Claude model and effort report")
    return {"config": config, "model": match.group(1), "effort": match.group(2)}


def codex_card(data, live):
    limits = data.get("limits")
    readings = []
    if isinstance(limits, list):
        for index, limit in enumerate(limits[:2]):
            if not isinstance(limit, dict):
                continue
            minutes = limit.get("windowMinutes")
            if type(minutes) is not int or not 0 < minutes <= 2**31 - 1:
                label = "기간 미제공"
            elif minutes % 1440 == 0 and minutes != 1440:
                label = f"{minutes // 1440}일"
            elif minutes % 60 == 0:
                label = f"{minutes // 60}시간"
            else:
                label = f"{minutes}분"
            reading = quota_window(label, limit)
            if reading:
                slot = limit.get("slot")
                reading["slot"] = slot if slot in ("primary", "secondary") else ("primary", "secondary")[index]
                readings.append(reading)
    return {"status": "live" if live else "saved", "capturedAt": data.get("capturedAt"),
            "windows": readings if isinstance(limits, list) else windows(data),
            "source": "Codex App Server" if live else "Codex 저장 기록"}


def agy_card(data, live):
    model = data.get("model") if isinstance(data.get("model"), str) else None
    model_name = (model or "").partition(" (")[0].lower()
    labels = {"Gemini Models": "Gemini 모델", "Claude and GPT models": "Claude · GPT 모델"}
    groups = {}
    recorded_groups = data.get("groups")
    for group in recorded_groups if isinstance(recorded_groups, list) else ():
        if not isinstance(group, dict) or not isinstance(group.get("name"), str):
            continue
        name = group["name"]
        limits = windows(group)
        if limits:
            groups[name] = {"name": labels.get(name, name), "windows": limits}
    key = next((key for key in groups if key.lower() == model_name), None)
    if not key and model_name.startswith("gemini "):
        key = "Gemini Models"
    elif not key and model_name.startswith(("claude ", "gpt")):
        key = "Claude and GPT models"
    if key not in groups:
        # Prefer the standard Gemini group, then a group with the most complete meters.
        key = "Gemini Models" if "Gemini Models" in groups else max(
            sorted(groups), key=lambda name: len(groups[name]["windows"]), default=None
        )
    main = groups.get(key, {})
    return {"status": "live" if live else "saved", "capturedAt": data.get("capturedAt"),
            "windows": main.get("windows", []), "groups": list(groups.values()), "model": model,
            "scope": main.get("name"),
            "source": "Agy /quota" if live else "Agy 저장 기록"}


def claude_saved(data):
    return {"status": "saved", "capturedAt": data.get("capturedAt"), "windows": windows(data),
            "source": "Claude Code 상태 줄"}


def has_usage(card):
    return bool(card and (card.get("windows") or card.get("groups")))


def feed(key, env=None):
    if key == "claude":
        return claude_live(env=env)
    if not workspace_usage:
        raise FileNotFoundError("Workspace quota readers")
    if key == "codex":
        data = workspace_usage.collect_codex(env=env)
        if data.get("error") and (is_auth_error_text(data["error"]) or codex_auth_logged_in(env=env) is False):
            raise AuthRequiredError("Codex login required")
        return codex_card(data, live=not data.get("error"))
    data = workspace_usage.collect_antigravity(env=env, include_credits=False)
    if data.get("error"):
        if is_auth_error_text(data["error"]):
            raise AuthRequiredError("Antigravity login required")
        raise ValueError("No Agy usage report")
    return agy_card(data, live=True)


def read_json(path):
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


PROVIDERS = ("claude", "codex", "agy")


def configured_settings():
    if not workspace_usage:
        return {key: {} for key in PROVIDERS}
    try:
        settings = workspace_usage.agent_settings()
    except (OSError, ValueError, TypeError, AttributeError, IndexError):
        return {key: {} for key in PROVIDERS}
    return {
        key: {field: settings[source].get(field) for field in ("model", "effort")}
        for key, source in (("claude", "claude"), ("codex", "codex"), ("agy", "antigravity"))
    }


def newest(*cards):
    valid = [card for card in cards if has_usage(card)]
    if valid:
        card = max(valid, key=lambda entry: cached_timestamp(entry.get("capturedAt")) or 0)
        return dict(card, status="saved", capturedAt=cached_timestamp(card.get("capturedAt")))
    return {"status": "unavailable", "windows": []}


def cached_timestamp(value):
    if isinstance(value, str):
        try:
            date = datetime.fromisoformat(value)
            value = date.timestamp() if date.tzinfo is not None else None
        except (ValueError, OverflowError, OSError):
            return None
    return value if type(value) in (int, float) and 0 < value < 8.64e12 else None


def cached_windows(rows):
    if not isinstance(rows, list):
        return []
    return [
        {"label": row["label"], "usedPercent": row["usedPercent"], "resetsAt": cached_timestamp(row.get("resetsAt")),
         **({"slot": row["slot"]} if row.get("slot") in ("primary", "secondary") else {}),
         "resetText": row["resetText"] if isinstance(row.get("resetText"), str) else None}
        for row in rows
        if isinstance(row, dict) and isinstance(row.get("label"), str) and
        type(row.get("usedPercent")) in (int, float) and 0 <= row["usedPercent"] <= 100
    ]


def cached_card(card):
    if not isinstance(card, dict):
        return None
    groups = []
    source_groups = card.get("groups")
    if isinstance(source_groups, list):
        for group in source_groups:
            if isinstance(group, dict) and isinstance(group.get("name"), str):
                limits = cached_windows(group.get("windows"))
                if limits:
                    groups.append({"name": group["name"], "windows": limits})
    return {
        "windows": cached_windows(card.get("windows")),
        "groups": groups,
        "capturedAt": cached_timestamp(card.get("capturedAt")),
        "source": card["source"] if isinstance(card.get("source"), str) else "",
        "scope": card["scope"] if isinstance(card.get("scope"), str) else None,
    }


def initial_snapshot(cache):
    stored = read_json(cache)
    providers = stored.get("providers")
    if not isinstance(providers, dict):
        providers = {}
    selection = stored.get("claudeSelection")
    if not isinstance(selection, dict):
        selection = None
    sibling = read_json(WORKSPACE / "agent-usage" / "snapshot.json") if WORKSPACE and WORKSPACE.is_dir() else {}
    sibling = {key: value for key, value in sibling.items() if isinstance(value, dict)}
    claude = workspace_usage.collect_claude() if workspace_usage else sibling.get("claude", {})
    old = {
        "claude": claude_saved(claude),
        "codex": codex_card(sibling.get("codex", {}), live=False),
        "agy": agy_card(sibling.get("antigravity", {}), live=False),
    }
    return {"checkedAt": cached_timestamp(stored.get("checkedAt")), "claudeSelection": selection, "providers": {
        key: newest(cached_card(providers.get(key)), old[key]) for key in PROVIDERS
    }}


class UsageState:
    def __init__(self, cache):
        self.cache = cache
        self.cli_env = build_cli_env()
        self.snapshot = initial_snapshot(cache)
        self.refresh_lock = Lock()

    def page_snapshot(self, snapshot=None):
        snapshot = self.snapshot if snapshot is None else snapshot
        env = self.cli_env
        settings = configured_settings()
        selection = snapshot.get("claudeSelection")
        if selection and selection.get("config") == settings["claude"]:
            settings["claude"] = {
                field: selection.get(field) or settings["claude"].get(field) for field in ("model", "effort")
            }
        providers = {
            key: snapshot["providers"][key] if find_cli(key, env=env) else {"status": "missing", "windows": []}
            for key in PROVIDERS
        }
        return {"checkedAt": snapshot["checkedAt"], "providers": providers, "settings": settings}

    def refresh(self):
        if not self.refresh_lock.acquire(blocking=False):
            with self.refresh_lock:
                return self.snapshot
        try:
            env = build_cli_env()
            self.cli_env = env
            previous = self.snapshot["providers"]
            installed = [key for key in PROVIDERS if find_cli(key, env=env)]
            updated = dict(previous)
            selection = self.snapshot.get("claudeSelection")
            with ThreadPoolExecutor(max_workers=len(PROVIDERS) + 1) as executor:
                selection_future = executor.submit(claude_selection, configured_settings()["claude"], env) if "claude" in installed else None
                pending = {key: executor.submit(feed, key, env) for key in installed}
                for key, result in pending.items():
                    auth_required = False
                    try:
                        card = result.result()
                    except AuthRequiredError:
                        auth_required = True
                        card = claude_saved(workspace_usage.collect_claude()) if key == "claude" and workspace_usage else None
                    except PROVIDER_ERRORS as exc:
                        print(f"{key}: {type(exc).__name__}", file=sys.stderr)
                        card = claude_saved(workspace_usage.collect_claude()) if key == "claude" and workspace_usage else None
                    if auth_required:
                        updated[key] = dict(newest(previous[key], card), status="auth")
                    elif has_usage(card) and card["status"] == "live":
                        updated[key] = card
                    else:
                        updated[key] = newest(previous[key], card)
                if selection_future:
                    try:
                        selection = selection_future.result()
                    except PROVIDER_ERRORS as exc:
                        print(f"claude model: {type(exc).__name__}", file=sys.stderr)
            self.snapshot = {"checkedAt": time.time(), "providers": updated, "claudeSelection": selection}
            try:
                pending_cache = self.cache.with_suffix(".tmp")
                pending_cache.write_text(json.dumps(self.snapshot, ensure_ascii=False), encoding="utf-8")
                pending_cache.replace(self.cache)
            except OSError as exc:
                print(f"Usage cache: {exc.strerror}", file=sys.stderr)
            return self.snapshot
        finally:
            self.refresh_lock.release()


class DashboardServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False


class DashboardHandler(BaseHTTPRequestHandler):
    def respond(self, status, content_type, body):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def send_json(self, payload):
        self.respond(200, "application/json; charset=utf-8", json.dumps(payload, ensure_ascii=False).encode())

    def valid_host(self):
        return self.headers.get("Host") == f"{HOST}:{self.server.server_port}"

    def tray_request(self):
        supplied = self.headers.get("X-Usage-Tray-Token", "").encode("utf-8")
        return bool(self.server.tray_token and compare_digest(supplied, self.server.tray_token))

    def usage_authorized(self):
        if not self.server.tray_token:
            return True
        if self.tray_request():
            return True
        if self.headers.get("X-Dashboard-Client") != "1":
            return False
        fetch_site = self.headers.get("Sec-Fetch-Site")
        if fetch_site is not None and fetch_site != "same-origin":
            return False
        origin = self.headers.get("Origin")
        return origin is None or origin == f"http://{HOST}:{self.server.server_port}"

    def do_GET(self):
        if not self.valid_host():
            self.send_error(403)
        elif self.path == "/api/health":
            self.send_json({"app": "agent-usage-dashboard"})
        elif self.path == "/api/usage":
            if not self.usage_authorized():
                self.send_error(403)
            else:
                self.send_json(self.server.usage.page_snapshot())
        elif self.path in ("/api/completions", "/api/activity") and not self.tray_request():
            self.send_error(403)
        elif self.path == "/api/completions" and self.server.completions:
            acknowledged = self.headers.get("X-Dashboard-Ack", "").split(",")[:128]
            events = self.server.completions.events(acknowledged)
            track_foreground = events or self.headers.get("X-Dashboard-Pending") == "1"
            self.send_json({"events": events, "foreground": self.server.foreground() if track_foreground else None,
                            "usageCheckedAt": self.server.usage.snapshot["checkedAt"]})
        elif self.path == "/api/activity" and self.server.activity:
            quota = self.server.usage.page_snapshot()
            self.send_json({"activity": self.server.activity.snapshot(), "usage": quota["providers"],
                            "checkedAt": quota["checkedAt"]})
        elif self.path in STATIC:
            filename, content_type = STATIC[self.path]
            source = ROOT / filename
            if self.path in ("/icons/claude.png", "/icons/codex.png", "/icons/agy.png"):
                local_icon = ROOT / "local-assets" / filename
                if local_icon.is_file():
                    source = local_icon
            self.respond(200, content_type, source.read_bytes())
        else:
            self.send_error(404)

    def do_POST(self):
        origin = f"http://{HOST}:{self.server.server_port}"
        if not self.valid_host():
            self.send_error(403)
        elif self.path == "/api/focus":
            if not self.tray_request() or not self.server.open_agent:
                self.send_error(403)
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 1024:
                    raise ValueError("Invalid body length")
                payload = json.loads(self.rfile.read(length))
                provider = payload.get("provider") if isinstance(payload, dict) else None
                source = payload.get("source") if isinstance(payload, dict) else None
                if provider not in PROVIDERS or (source is not None and type(source) is not int):
                    raise ValueError("Invalid focus parameters")
            except (ValueError, TypeError):
                self.send_error(400)
                return
            self.send_json({"result": self.server.open_agent(provider, source)})
        elif self.path == "/api/refresh":
            same_origin = self.headers.get("Origin") == origin
            if self.headers.get("X-Dashboard-Refresh") != "1" or not (self.tray_request() or same_origin):
                self.send_error(403)
            else:
                self.send_json(self.server.usage.page_snapshot(self.server.usage.refresh()))
        else:
            self.send_error(404)

    def log_message(self, format, *args):
        pass


def stop_when_parent_exits(server):
    sys.stdin.buffer.read()
    server.shutdown()


def main():
    parser = argparse.ArgumentParser(description="Local AI usage dashboard")
    parser.add_argument("--open", action="store_true", help="Open the dashboard in the default browser")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--cache", type=Path, default=CACHE)
    parser.add_argument("--watch-parent", action="store_true")
    parser.add_argument("--completion-since", type=float)
    args = parser.parse_args()
    token = os.environ.pop("AI_USAGE_TRAY_TOKEN", "").encode("utf-8")
    url = HOST_URL if args.port == 8765 else f"http://{HOST}:{args.port}"
    try:
        server = DashboardServer((HOST, args.port), DashboardHandler)
    except OSError as error:
        if args.watch_parent and args.port:
            server = DashboardServer((HOST, 0), DashboardHandler)
        else:
            try:
                with urlopen(f"{url}/api/health", timeout=2) as response:
                    running = json.load(response).get("app") == "agent-usage-dashboard"
            except (OSError, URLError, ValueError):
                running = False
            if not running:
                parser.exit(1, f"Could not start the dashboard at {url}: {error}\n")
            if args.open:
                webbrowser.open(f"{url}/")
            return

    with server:
        server.tray_token = token if args.watch_parent else b""
        server.completions = None
        server.activity = None
        server.open_agent = None
        if args.watch_parent and os.name == "nt" and workspace_usage:
            workspace_usage.subprocess = HiddenCollectorProcess()
        server.usage = UsageState(args.cache)
        url = f"http://{HOST}:{server.server_port}"
        if args.watch_parent:
            sys.path.insert(0, str(ROOT))
            from completions import CompletionWatch
            from activity import ActivityReader
            from desktop_agents import foreground_provider, open_agent
            sys.path.pop(0)
            since = args.completion_since
            server.completions = CompletionWatch(started=cached_timestamp(since),
                                                 checkpoint=args.cache.with_name("completion-state.json"))
            server.activity = ActivityReader(session_scanner=server.completions.snapshot_paths)
            server.foreground = foreground_provider
            server.open_agent = open_agent
            scans_stopped = Event()
            Thread(target=server.completions.run, args=(scans_stopped,), daemon=True).start()
            Thread(target=stop_when_parent_exits, args=(server,), daemon=True).start()
        print(f"AI usage dashboard  {url}/  (Ctrl+C to stop)", flush=True)
        if args.open:
            Timer(0.25, webbrowser.open, args=[f"{url}/"]).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            if server.completions:
                scans_stopped.set()


if __name__ == "__main__":
    main()
