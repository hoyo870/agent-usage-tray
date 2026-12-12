"""Watch local completion metadata without returning session IDs or message text."""

from contextlib import closing
from datetime import datetime, timezone
from hashlib import sha256
from itertools import islice
import json
import logging
import os
from pathlib import Path
import sqlite3
from threading import Lock
import time


def epoch(value):
    try:
        return datetime.fromisoformat(value).timestamp()
    except (ValueError, TypeError, OverflowError, OSError):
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
    for path in databases:
        if not path.is_file():
            continue
        try:
            with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=1.0)) as db:
                db.row_factory = sqlite3.Row
                columns = {row[1] for row in db.execute("PRAGMA table_info(conversation_summaries)").fetchall()}
                extra = ", workspace_uris" if "workspace_uris" in columns else ""
                rows = db.execute(f"""
                    SELECT conversation_id, title, status, not_fully_idle, killed, last_modified_time,
                           last_user_input_time, step_count, last_user_input_step_index{extra}
                    FROM conversation_summaries
                    WHERE last_user_input_time IS NOT NULL
                      AND COALESCE(nesting_depth, 0) = 0
                      AND COALESCE(parent_conversation_id, '') = ''
                      AND (last_modified_time >= ? OR not_fully_idle = 1
                           OR status = 'CASCADE_RUN_STATUS_RUNNING' OR status LIKE '%WAIT%')
                """, (since,)).fetchall()
        except sqlite3.Error:
            continue
        for row in rows:
            if (isinstance(row["conversation_id"], str) and row["conversation_id"]
                    and epoch(row["last_modified_time"]) > 0 and epoch(row["last_user_input_time"]) > 0):
                yield {**dict(row), "source_dir": path.parent.name}


def record_id(provider, record):
    if provider == "codex" and record.get("type") == "event_msg":
        payload = object_fields(record.get("payload"))
        if payload.get("type") == "task_complete":
            return payload.get("turn_id") or record.get("timestamp")
    if (provider == "claude" and record.get("type") == "assistant" and not record.get("isSidechain")
            and record.get("isApiErrorMessage") is not True):
        message = object_fields(record.get("message"))
        if message.get("stop_reason") == "end_turn":
            return message.get("id") or record.get("uuid") or record.get("timestamp")
    return None


def transcript_start(source, size, cutoff):
    """Locate the cold-start cutoff in timestamped append logs without relying on mtime."""
    # Include time for records that arrive slightly out of order. Large tool payloads
    # are crossed a block at a time until we find a usable top-level timestamp.
    boundary = cutoff - 600
    block_size = 64 * 1024
    position = line_end = size
    while position:
        start = max(0, position - block_size)
        source.seek(start)
        block = source.read(position - start)
        position = start
        newline = len(block)
        while (newline := block.rfind(b"\n", 0, newline)) >= 0:
            line_start = start + newline + 1
            length = line_end - line_start
            line_end = line_start - 1
            if not 0 < length <= block_size:
                continue
            source.seek(line_start)
            try:
                row = object_fields(json.loads(source.read(length)))
            except ValueError:
                continue
            timestamp = epoch(row.get("timestamp"))
            if 0 < timestamp < boundary:
                return line_start
    return 0


MAX_NOTIFIED = 500


class CompletionWatch:
    def __init__(self, home=None, started=None, checkpoint=None):
        home = Path.home() if home is None else home
        self.started = time.time() if started is None else started
        self.sessions = session_sources(home)
        self.agy_dbs = agy_databases(home)
        self.offsets = {}
        self.notified = {}
        self.pending = {}
        self.agy_active = {}
        self.scanned_paths = {}
        self.lock = Lock()
        self.checkpoint = checkpoint
        self.last_checkpoint = None
        if checkpoint:
            self.restore()

    def restore(self):
        try:
            raw = self.checkpoint.read_text(encoding="utf-8")
            state = json.loads(raw)
            if not isinstance(state, dict) or state.get("started") != self.started:
                return
            offsets = {Path(path): (tuple(identity), offset) for path, identity, offset in state["offsets"]}
            active = {(session, source): turn for session, source, turn in state["agy_active"]}
            notified_list = state["notified"]
            if not isinstance(notified_list, list):
                return
            notified = dict.fromkeys(notified_list[-MAX_NOTIFIED:])
            pending = {row["id"]: row for row in state["pending"]}
            if any(type(offset) is not int or offset < -1 for _, offset in offsets.values()):
                return
            if any(not isinstance(event_id, str) for event_id in set(notified) | set(pending)):
                return
        except (OSError, ValueError, TypeError, KeyError):
            return
        self.offsets, self.agy_active, self.notified, self.pending = offsets, active, notified, pending
        self.last_checkpoint = raw

    def save(self):
        if not self.checkpoint:
            return
        with self.lock:
            pending = list(self.pending.values())
        state = json.dumps({"started": self.started, "notified": list(self.notified), "pending": pending,
                            "offsets": [(str(path), *position) for path, position in self.offsets.items()],
                            "agy_active": [(*key, turn) for key, turn in self.agy_active.items()]})
        if state != self.last_checkpoint:
            temporary = self.checkpoint.with_suffix(".tmp")
            temporary.write_text(state, encoding="utf-8")
            temporary.replace(self.checkpoint)
            self.last_checkpoint = state

    def snapshot_paths(self, provider):
        with self.lock:
            cached = self.scanned_paths.get(provider)
            return list(cached) if cached is not None else None

    def scan(self):
        before = self.agy_active.copy()
        completions = self.agy_completions()
        if completions or before != self.agy_active:
            self.save()
        paths = set()
        by_provider = {}
        for provider, (root, pattern) in self.sessions.items():
            found = list(root.glob(pattern))
            by_provider[provider] = found
            for path in found:
                paths.add(path)
                self.session_completions(provider, path)
        with self.lock:
            self.scanned_paths = by_provider
        self.offsets = {path: position for path, position in self.offsets.items() if path in paths}
        self.save()

    def run(self, stopped):
        while not stopped.is_set():
            try:
                self.scan()
            except Exception as error:
                logging.warning("Completion scan will retry (%s)", type(error).__name__)
            stopped.wait(5)

    def publish(self, key):
        event_id = sha256(json.dumps([str(part) for part in key]).encode("utf-8")).hexdigest()
        if event_id in self.notified:
            return False
        self.notified[event_id] = None
        while len(self.notified) > MAX_NOTIFIED:
            self.notified.pop(next(iter(self.notified)))
        with self.lock:
            self.pending[event_id] = {"id": event_id, "provider": key[0]}
        return True

    def events(self, acknowledged):
        with self.lock:
            for event_id in acknowledged:
                self.pending.pop(event_id, None)
            return list(islice(self.pending.values(), 128))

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
                    offset = transcript_start(source, info.st_size, self.started)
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
                    if isinstance(turn, str) and turn and epoch(record.get("timestamp")) >= self.started:
                        count += self.publish((provider, path, turn))
        except OSError:
            return count
        return count

    def agy_completions(self):
        count = 0
        for row in agy_sessions(self.agy_dbs, self.started):
            session, status, turn = row["conversation_id"], row["status"], epoch(row["last_user_input_time"])
            source = session, row["source_dir"]
            if row["killed"]:
                self.agy_active.pop(source, None)
            elif row["not_fully_idle"] or status == "CASCADE_RUN_STATUS_RUNNING":
                self.agy_active[source] = turn
            elif status == "CASCADE_RUN_STATUS_IDLE":
                steps = row["step_count"]
                input_index = row["last_user_input_step_index"]
                if type(steps) is not int or type(input_index) is not int or input_index < 0:
                    continue
                observed_turn = self.agy_active.get(source)
                if ((turn == observed_turn or turn >= self.started) and steps > input_index + 1
                        and epoch(row["last_modified_time"]) >= self.started):
                    count += self.publish(("agy", session, turn))
                self.agy_active.pop(source, None)
        return count
