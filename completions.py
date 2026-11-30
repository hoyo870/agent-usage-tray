"""Watch local completion metadata without returning session IDs or message text."""

from collections import Counter
from contextlib import closing
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import sqlite3
from threading import Lock
import time


def epoch(value):
    try:
        return datetime.fromisoformat(value).timestamp()
    except (ValueError, TypeError):
        return 0


def session_sources(home):
    return {
        "codex": (Path(os.environ.get("CODEX_HOME", home / ".codex")) / "sessions", "**/rollout-*.jsonl"),
        "claude": (Path(os.environ.get("CLAUDE_CONFIG_DIR", home / ".claude")) / "projects", "*/*.jsonl"),
    }


def record_id(provider, record):
    if provider == "codex" and record.get("type") == "event_msg":
        payload = record.get("payload") or {}
        if payload.get("type") == "task_complete":
            return payload.get("turn_id") or record.get("timestamp")
    if provider == "claude" and record.get("type") == "assistant" and not record.get("isSidechain"):
        message = record.get("message") or {}
        if message.get("stop_reason") == "end_turn":
            return message.get("id") or record.get("uuid") or record.get("timestamp")
    return None


class CompletionWatch:
    def __init__(self, home=None, started=None):
        home = Path.home() if home is None else home
        self.started = time.time() if started is None else started
        self.sessions = session_sources(home)
        self.agy_db = home / ".gemini" / "antigravity-cli" / "conversation_summaries.db"
        self.offsets = {}
        self.notified = set()
        self.agy_active = {}
        self.lock = Lock()

    def poll(self):
        with self.lock:
            counts = Counter()
            for provider, (root, pattern) in self.sessions.items():
                for path in root.glob(pattern):
                    counts[provider] += self.session_completions(provider, path)
            counts["agy"] = self.agy_completions()
            return {provider: count for provider, count in counts.items() if count}

    def session_completions(self, provider, path):
        count = 0
        try:
            info = path.stat()
            if provider != "codex" and info.st_mtime < self.started:
                return 0
            offset = self.offsets.get(path)
            if offset == -1 or offset == info.st_size:
                return 0
            with path.open("rb") as source:
                if offset is None and provider == "codex":
                    try:
                        meta = json.loads(source.readline())
                        origin = (meta.get("payload") or {}).get("source")
                        if isinstance(origin, dict) and "subagent" in origin:
                            self.offsets[path] = -1
                            return 0
                    except (ValueError, AttributeError):
                        pass
                if offset is None or offset > info.st_size:
                    offset = max(0, info.st_size - 1024 * 1024)
                    source.seek(offset)
                    if offset:
                        source.readline()
                else:
                    source.seek(offset)
                marker = b'"task_complete"' if provider == "codex" else b'"end_turn"'
                while line := source.readline():
                    if not line.endswith(b"\n"):
                        break
                    self.offsets[path] = source.tell()
                    if marker not in line:
                        continue
                    try:
                        record = json.loads(line)
                        turn = record_id(provider, record)
                    except (ValueError, AttributeError):
                        continue
                    key = provider, path, turn
                    if turn and key not in self.notified and epoch(record.get("timestamp")) >= self.started:
                        self.notified.add(key)
                        count += 1
        except OSError:
            return count
        return count

    def agy_completions(self):
        if not self.agy_db.is_file():
            return 0
        since = datetime.fromtimestamp(self.started, timezone.utc).isoformat(sep=" ")
        try:
            with closing(sqlite3.connect(self.agy_db.as_uri() + "?mode=ro", uri=True, timeout=0.25)) as db:
                rows = db.execute("""
                    SELECT conversation_id, status, not_fully_idle, killed, last_modified_time,
                           last_user_input_time, step_count, last_user_input_step_index
                    FROM conversation_summaries
                    WHERE last_user_input_time IS NOT NULL
                      AND COALESCE(nesting_depth, 0) = 0 AND COALESCE(parent_conversation_id, '') = ''
                      AND (last_modified_time >= ? OR not_fully_idle = 1)
                """, (since,)).fetchall()
        except sqlite3.Error:
            return 0
        count = 0
        for session, status, busy, killed, modified, turn, steps, user_step in rows:
            if killed:
                self.agy_active.pop(session, None)
            elif busy or status == "CASCADE_RUN_STATUS_RUNNING":
                self.agy_active[session] = turn
            elif status == "CASCADE_RUN_STATUS_IDLE":
                observed_turn = self.agy_active.pop(session, None)
                if turn == observed_turn and epoch(modified) >= self.started and (steps or 0) > (user_step or 0) + 1:
                    count += 1
        return count
