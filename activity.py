"""Read the current task from local agent metadata for the mini widget."""

from contextlib import closing
from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3
from threading import Lock
import time

from completions import epoch, session_sources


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
                if row.get("id") and row.get("thread_name"):
                    titles[row["id"]] = line_title(row["thread_name"])
    except OSError:
        pass
    return titles


def session_activity(path, provider, titles):
    try:
        with path.open("rb") as file:
            meta = next(records(file.readline()), {}).get("payload") or {}
            origin = meta.get("source")
            if provider == "codex" and isinstance(origin, dict) and "subagent" in origin:
                return None
            offset = max(0, file.seek(0, 2) - 393216)
            file.seek(offset)
            if offset:
                file.readline()
            tail = file.read()
    except OSError:
        return None

    title = titles.get(meta.get("id"), "") if provider == "codex" else ""
    prompt = ""
    folder = meta.get("cwd")
    state = None
    changed = 0
    for row in records(tail):
        kind = row.get("type")
        if provider == "codex":
            payload = row.get("payload") or {}
            if kind == "turn_context":
                folder = payload.get("cwd") or folder
            event = payload.get("type")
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
            message = row.get("message") or {}
            state_change = None
            if kind == "user" and not row.get("isMeta"):
                content = message.get("content")
                if isinstance(content, list):
                    content = " ".join(part.get("text", "") for part in content
                                       if isinstance(part, dict) and part.get("type") == "text")
                text = line_title(content)
                if text:
                    prompt, state_change = text, "working"
            elif kind == "assistant":
                state_change = "done" if message.get("stop_reason") == "end_turn" else "working"

        at = epoch(row.get("timestamp"))
        if state_change and at >= changed:
            state, changed = state_change, at
        elif state == "working" and kind in ("event_msg", "progress", "tool_use"):
            changed = max(changed, at)
    if state is None:
        return None
    folder_label = Path(folder).name if isinstance(folder, str) else ""
    return {"state": state, "title": title or prompt or folder_label, "at": changed}


def read_agy(path, cutoff):
    if not path.is_file():
        return []
    since = datetime.fromtimestamp(cutoff, timezone.utc).isoformat(sep=" ")
    try:
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=0.25)) as db:
            rows = db.execute("""
                SELECT title, status, not_fully_idle, killed, last_modified_time
                FROM conversation_summaries
                WHERE last_user_input_time IS NOT NULL AND COALESCE(nesting_depth, 0) = 0
                  AND COALESCE(parent_conversation_id, '') = ''
                  AND (last_modified_time >= ? OR not_fully_idle = 1)
                ORDER BY last_modified_time DESC LIMIT 12
            """, (since,)).fetchall()
    except sqlite3.Error:
        return []
    result = []
    for label, status, busy, killed, modified in rows:
        state = "idle" if killed else "waiting" if "WAIT" in (status or "") else (
            "working" if busy or status == "CASCADE_RUN_STATUS_RUNNING" else "done"
        )
        result.append({"state": state, "title": line_title(label), "at": epoch(modified)})
    return result


def pick_activity(entries, now):
    recent = [row for row in entries if row and row["at"] >= now - LOOK_BACK]
    active = [row for row in recent if row["state"] in ("working", "waiting")]
    group = active or recent
    if not group:
        return {"state": "idle", "title": "", "others": 0}
    return {**max(group, key=lambda row: row["at"]), "others": max(0, len(active) - 1)}


class ActivityReader:
    def __init__(self, home=None):
        home = Path.home() if home is None else home
        self.sources = session_sources(home)
        self.agy = home / ".gemini" / "antigravity-cli" / "conversation_summaries.db"
        self.lock = Lock()
        self.last_scan = 0
        self.data = {}
        self.codex_files = {}
        self.codex_titles = {}

    def codex_activity(self, root, pattern, now):
        titles = thread_titles(root.parent / "session_index.jsonl")
        previous = self.codex_files if titles == self.codex_titles else {}
        current = {}
        for path in root.glob(pattern):
            try:
                info = path.stat()
            except OSError:
                continue
            # Codex can keep an open writer on Windows while the rollout grows
            # and the file's modification time stays at its initial value.
            version = (info.st_ino, info.st_size, info.st_mtime_ns)
            cached = previous.get(path)
            current[path] = cached if cached and cached[0] == version else (
                version, session_activity(path, "codex", titles)
            )
        self.codex_files, self.codex_titles = current, titles
        return pick_activity((entry for _, entry in current.values()), now)

    def snapshot(self):
        with self.lock:
            now = time.time()
            if now - self.last_scan < 3:
                return self.data
            output = {}
            for provider, (root, pattern) in self.sources.items():
                if provider == "codex":
                    output[provider] = self.codex_activity(root, pattern, now)
                    continue
                candidate_files = []
                for path in root.glob(pattern):
                    try:
                        modified = path.stat().st_mtime
                    except OSError:
                        continue
                    if modified >= now - LOOK_BACK:
                        candidate_files.append((modified, path))
                rows = [session_activity(path, provider, {}) for _, path in sorted(candidate_files, reverse=True)[:10]]
                output[provider] = pick_activity(rows, now)
            output["agy"] = pick_activity(read_agy(self.agy, now - LOOK_BACK), now)
            self.data, self.last_scan = output, now
            return self.data
