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


def object_fields(value):
    return value if isinstance(value, dict) else {}


def session_sources(home):
    codex = Path(os.environ.get("CODEX_HOME") or home / ".codex").expanduser()
    claude = Path(os.environ.get("CLAUDE_CONFIG_DIR") or home / ".claude").expanduser()
    return {
        "codex": (codex / "sessions", "**/rollout-*.jsonl"),
        "claude": (claude / "projects", "*/*.jsonl"),
    }


def agy_databases(home):
    return tuple(home / ".gemini" / name / "conversation_summaries.db"
                 for name in ("antigravity", "antigravity-cli", "antigravity-ide"))


def agy_sessions(databases, cutoff):
    since = datetime.fromtimestamp(cutoff, timezone.utc).isoformat(sep=" ")
    latest = {}
    for path in databases:
        if not path.is_file():
            continue
        try:
            with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=0.25)) as db:
                db.row_factory = sqlite3.Row
                rows = db.execute("""
                    SELECT conversation_id, title, status, not_fully_idle, killed, last_modified_time,
                           last_user_input_time, step_count, last_user_input_step_index
                    FROM conversation_summaries
                    WHERE last_user_input_time IS NOT NULL
                      AND COALESCE(nesting_depth, 0) = 0
                      AND COALESCE(parent_conversation_id, '') = ''
                      AND (last_modified_time >= ? OR not_fully_idle = 1)
                """, (since,)).fetchall()
        except sqlite3.Error:
            continue
        for row in rows:
            session = row["conversation_id"]
            previous = latest.get(session)
            if previous is None or epoch(row["last_modified_time"]) > epoch(previous["last_modified_time"]):
                latest[session] = row
    return latest.values()


def record_id(provider, record):
    if provider == "codex" and record.get("type") == "event_msg":
        payload = object_fields(record.get("payload"))
        if payload.get("type") == "task_complete":
            return payload.get("turn_id") or record.get("timestamp")
    if provider == "claude" and record.get("type") == "assistant" and not record.get("isSidechain"):
        message = object_fields(record.get("message"))
        if message.get("stop_reason") == "end_turn":
            return message.get("id") or record.get("uuid") or record.get("timestamp")
    return None


class CompletionWatch:
    def __init__(self, home=None, started=None):
        home = Path.home() if home is None else home
        self.started = time.time() if started is None else started
        self.sessions = session_sources(home)
        self.agy_dbs = agy_databases(home)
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
            identity = info.st_dev, info.st_ino
            prior_identity, offset = self.offsets.get(path, (None, None))
            if prior_identity != identity or offset is not None and offset > info.st_size:
                offset = None
            if offset == -1 or offset == info.st_size:
                return 0
            with path.open("rb") as source:
                if offset is None and provider == "codex":
                    try:
                        meta = object_fields(json.loads(source.readline()))
                        origin = object_fields(meta.get("payload")).get("source")
                        if isinstance(origin, dict) and "subagent" in origin:
                            self.offsets[path] = identity, -1
                            return 0
                    except (ValueError, AttributeError):
                        pass
                if offset is None:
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
                    self.offsets[path] = identity, source.tell()
                    if marker not in line:
                        continue
                    try:
                        record = object_fields(json.loads(line))
                        turn = record_id(provider, record)
                    except (ValueError, AttributeError):
                        continue
                    key = provider, path, turn
                    if isinstance(turn, str) and turn and key not in self.notified and epoch(record.get("timestamp")) >= self.started:
                        self.notified.add(key)
                        count += 1
        except OSError:
            return count
        return count

    def agy_completions(self):
        count = 0
        for row in agy_sessions(self.agy_dbs, self.started):
            session, status, turn = row["conversation_id"], row["status"], row["last_user_input_time"]
            if row["killed"]:
                self.agy_active.pop(session, None)
            elif row["not_fully_idle"] or status == "CASCADE_RUN_STATUS_RUNNING":
                self.agy_active[session] = turn
            elif status == "CASCADE_RUN_STATUS_IDLE":
                observed_turn = self.agy_active.pop(session, None)
                progressed = (row["step_count"] or 0) > (row["last_user_input_step_index"] or 0) + 1
                key = "agy", session, turn
                started_during_watch = epoch(turn) >= self.started
                if ((turn == observed_turn or started_during_watch) and key not in self.notified and progressed
                        and epoch(row["last_modified_time"]) >= self.started):
                    self.notified.add(key)
                    count += 1
        return count
