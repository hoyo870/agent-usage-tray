"""Read the current task from local agent metadata for the mini widget."""

from datetime import datetime
import json
import os
from pathlib import Path
from threading import Lock
import time

from completions import agy_databases, agy_sessions, epoch, object_fields, session_sources
import desktop_agents


LOOK_BACK = 30 * 60


def line_title(value):
    if not isinstance(value, str):
        return ""
    short = " ".join(value.split())
    return f"{short[:93]}..." if len(short) > 96 else short


def records(content):
    for line in content.splitlines():
        try:
            record = json.loads(line)
        except (ValueError, UnicodeError):
            continue
        if isinstance(record, dict):
            yield record


def thread_titles(path):
    titles = {}
    try:
        with path.open("rb") as file:
            offset = max(0, file.seek(0, 2) - 524288)
            file.seek(offset)
            if offset:
                file.readline()
            for row in records(file.read()):
                if isinstance(row.get("id"), str) and row.get("thread_name"):
                    titles[row["id"]] = line_title(row["thread_name"])
    except OSError:
        pass
    return titles


def session_activity(path, provider, titles):
    with path.open("rb") as file:
        meta = object_fields(next(records(file.readline()), {}).get("payload"))
        origin = meta.get("source")
        if provider == "codex" and isinstance(origin, dict) and "subagent" in origin:
            return None
        offset = max(0, file.seek(0, 2) - 393216)
        file.seek(offset)
        if offset:
            file.readline()
        tail = file.read()

    session = meta.get("id")
    title = titles.get(session, "") if provider == "codex" and isinstance(session, str) else ""
    prompt = ""
    folder = meta.get("cwd")
    state = None
    changed = 0
    for row in records(tail):
        kind = row.get("type")
        if provider == "codex":
            payload = object_fields(row.get("payload"))
            if kind == "turn_context":
                folder = payload.get("cwd") or folder
            event = payload.get("type")
            if not isinstance(event, str):
                continue
            if kind == "event_msg" and event == "user_message":
                prompt = line_title(payload.get("message")) or prompt
            state_change = None
            if kind == "event_msg":
                state_change = {"task_started": "working", "task_complete": "done",
                                "turn_aborted": "idle", "user_message": "working"}.get(event)
            elif kind == "response_item" and event in ("function_call", "custom_tool_call"):
                state_change = "working"
        else:
            if row.get("isSidechain"):
                continue
            folder = row.get("cwd") or folder
            if kind == "ai-title":
                title = line_title(row.get("aiTitle")) or title
            message = row.get("message")
            if not isinstance(message, dict):
                continue
            state_change = None
            if kind == "user" and not row.get("isMeta"):
                content = message.get("content")
                if isinstance(content, list):
                    content = " ".join(part["text"] for part in content if isinstance(part, dict)
                                       and part.get("type") == "text" and isinstance(part.get("text"), str))
                text = line_title(content)
                if text:
                    prompt, state_change = text, "working"
            elif kind == "assistant":
                if row.get("isApiErrorMessage") is True:
                    state_change = "idle"
                else:
                    state_change = "done" if message.get("stop_reason") == "end_turn" else "working"

        at = epoch(row.get("timestamp"))
        if state_change and at >= changed:
            state, changed = state_change, at
        elif state == "working" and kind in ("event_msg", "progress", "tool_use"):
            changed = max(changed, at)
    if state is None:
        return None
    if provider == "claude" and state == "idle":
        return {"state": state, "title": "", "at": changed}
    folder_label = Path(folder).name if isinstance(folder, str) else ""
    return {"state": state, "title": title or prompt or folder_label, "at": changed}


def agy_title(row):
    title = line_title(row.get("title"))
    if title:
        return title
    raw_uris = row.get("workspace_uris")
    if isinstance(raw_uris, str) and raw_uris:
        try:
            uris = json.loads(raw_uris)
        except ValueError:
            uris = []
        if isinstance(uris, list):
            for uri in uris:
                if not isinstance(uri, str) or not uri:
                    continue
                cleaned = uri.rstrip("/\\")
                name = cleaned.rsplit("/", 1)[-1].rsplit("\\", 1)[-1]
                if name and not name.lower().startswith("ask-gemini-") and "/temp/" not in cleaned.lower():
                    return line_title(name)
    return "Antigravity CLI" if row.get("source_dir") == "antigravity-cli" else ""


def read_agy(databases, cutoff):
    result = {}
    running = None
    for row in agy_sessions(databases, cutoff):
        status = row["status"] if isinstance(row["status"], str) else ""
        state = "idle" if row["killed"] else "waiting" if "WAIT" in status else (
            "working" if row["not_fully_idle"] or status == "CASCADE_RUN_STATUS_RUNNING" else "done"
        )
        modified = epoch(row["last_modified_time"])
        live = state in ("working", "waiting")
        if live:
            if running is None:
                running = agy_process_starts()
            kind = "cli" if row["source_dir"] == "antigravity-cli" else "desktop"
            starts = running.get(kind)
            if starts is None:
                live = False
            elif not any(start <= modified + 5 for start in starts):
                continue
        session = row["conversation_id"]
        previous = result.get(session)
        if previous is None or (modified, live) > (previous["at"], previous["live"]):
            result[session] = {"state": state, "title": agy_title(row), "at": modified, "live": live}
    return list(result.values())


def windows_process_started(pid):
    """Return the FILETIME used by Claude Code to identify a live process."""
    import ctypes
    from ctypes import wintypes

    kernel = ctypes.windll.kernel32
    kernel.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
    filetime_pointer = ctypes.POINTER(wintypes.FILETIME)
    kernel.GetProcessTimes.argtypes = (wintypes.HANDLE, filetime_pointer, filetime_pointer,
                                      filetime_pointer, filetime_pointer)
    handle = kernel.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not handle:
        return None
    try:
        started, exited, system, user = (wintypes.FILETIME() for _ in range(4))
        if kernel.GetProcessTimes(handle, started, exited, system, user):
            if not (exited.dwHighDateTime or exited.dwLowDateTime):
                return (started.dwHighDateTime << 32) | started.dwLowDateTime
    finally:
        kernel.CloseHandle(handle)
    return None


def agy_process_starts():
    desktop = {"antigravity", "antigravity ide", "google antigravity", "google antigravity ide"}
    result = {"cli": [], "desktop": []}
    if os.name == "nt":
        processes = desktop_agents.windows_session_processes()
        if processes is None:
            return {}
        uncertain = set()
        for name, pid in processes:
            if name != "agy" and name not in desktop:
                continue
            kind = "cli" if name == "agy" else "desktop"
            started = windows_process_started(pid)
            if started:
                result[kind].append(started / 10_000_000 - 11_644_473_600)
            else:
                uncertain.add(kind)
        for kind in uncertain:
            if not result[kind]:
                result.pop(kind)
    else:
        output = desktop_agents.run(["/bin/ps", "-ax", "-o", "lstart=,comm="], env={**os.environ, "LC_ALL": "C"})
        if output is None:
            return {}
        for line in output.splitlines():
            parts = line.split(None, 5)
            if len(parts) != 6:
                continue
            name = Path(parts[-1]).name.casefold()
            if name != "agy" and name not in desktop:
                continue
            try:
                started = datetime.strptime(" ".join(parts[:5]), "%a %b %d %H:%M:%S %Y").timestamp()
            except ValueError:
                continue
            result["cli" if name == "agy" else "desktop"].append(started)
    return result


def read_claude_active(sessions, now):
    if os.name != "nt":
        return {}
    states = {"working": "working", "running": "working", "busy": "working", "waiting": "waiting"}
    active = {}
    for path in sessions.glob("*.json"):
        if not path.stem.isdecimal():
            continue
        try:
            record = json.loads(path.read_text(encoding="utf-8"))
            pid = int(path.stem)
            if not 0 < pid <= 0xFFFFFFFF or not isinstance(record, dict):
                continue
            if record.get("pid") != pid or record.get("kind") != "interactive":
                continue
            state = states.get(record.get("status"))
            session = record.get("sessionId")
            if not state or not isinstance(session, str) or not session:
                continue
            if windows_process_started(pid) != int(record.get("procStart")):
                continue
            at = int(record.get("statusUpdatedAt") or record.get("updatedAt") or 0) / 1000
        except (OSError, TypeError, ValueError):
            continue
        # An open terminal can keep its last input-waiting state indefinitely.
        if state == "waiting" and at < now - LOOK_BACK:
            continue
        title = line_title(record.get("name"))
        cwd = record.get("cwd")
        if not title and isinstance(cwd, str):
            title = Path(cwd).name
        if session not in active or active[session]["at"] < at:
            active[session] = {"state": state, "title": title, "at": at, "live": True}
    return active


def pick_activity(entries, now):
    recent = [row for row in entries if row and (row.get("live") or row["at"] >= now - LOOK_BACK)]
    active = [row for row in recent if row["state"] in ("working", "waiting")]
    group = active or recent
    if not group:
        return {"state": "idle", "title": "", "others": 0}
    selected = max(group, key=lambda row: row["at"])
    return {"state": selected["state"], "title": selected["title"], "at": selected["at"],
            "others": max(0, len(active) - 1)}


class ActivityReader:
    def __init__(self, home=None, session_scanner=None):
        home = Path.home() if home is None else home
        self.sources = session_sources(home)
        self.agy_dbs = agy_databases(home)
        self.session_scanner = session_scanner
        self.lock = Lock()
        self.last_scan = 0
        self.data = {}
        self.session_files = {}
        self.codex_titles = {}
        self.codex_index_version = None

    def cached_codex_titles(self, index_path):
        try:
            info = index_path.stat()
            version = (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns)
        except OSError:
            self.codex_index_version = None
            return {}
        if version == self.codex_index_version:
            return self.codex_titles
        self.codex_index_version = version
        return thread_titles(index_path)

    def transcript_activity(self, provider, root, pattern, active):
        titles = {}
        previous = self.session_files.get(provider, {})
        if provider == "codex":
            titles = self.cached_codex_titles(root.parent / "session_index.jsonl")
            if titles != self.codex_titles:
                previous = {}
            self.codex_titles = titles
        current = {}
        scanned = self.session_scanner(provider) if self.session_scanner else None
        candidates = scanned if scanned is not None else root.glob(pattern)
        for path in candidates:
            cached = previous.get(path)
            try:
                info = path.stat()
                # Windows can leave mtime unchanged while an open transcript grows.
                version = (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns)
                current[path] = cached if cached and cached[0] == version else (
                    version, session_activity(path, provider, titles)
                )
            except OSError:
                if cached:
                    current[path] = cached
        self.session_files[provider] = current
        entries = dict(active)
        for path, (_, entry) in current.items():
            live = active.get(path.stem)
            if live is None:
                entries[path] = entry
            elif entry and entry["state"] == "idle" and entry["at"] >= live["at"]:
                entries[path.stem] = entry
        return entries.values()

    def snapshot(self):
        with self.lock:
            now = time.time()
            if now - self.last_scan < 3:
                return self.data
            output = {}
            for provider, (root, pattern) in self.sources.items():
                active = read_claude_active(root.parent / "sessions", now) if provider == "claude" else {}
                rows = self.transcript_activity(provider, root, pattern, active)
                output[provider] = pick_activity(rows, now)
            output["agy"] = pick_activity(read_agy(self.agy_dbs, now - LOOK_BACK), now)
            self.data, self.last_scan = output, now
            return self.data
