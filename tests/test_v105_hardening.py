"""Regression & fixture tests for AI Usage Tray v1.0.5 hardening."""

import http.client
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import activity
import completions
import server


class HygieneTests(unittest.TestCase):
    def test_no_hardcoded_personal_identifiers(self):
        forbidden = ("mr-mak-workspace", ".mrmak", "GameDesignHarness", "gamedesignharness")
        for rel in ("server.py", "collector/collect.py", "tray/build.py"):
            content = (ROOT / rel).read_text(encoding="utf-8")
            for token in forbidden:
                self.assertNotIn(token, content, f"Found {token!r} in {rel}")


class ParserFixtureTests(unittest.TestCase):
    def test_claude_usage_and_model_regex(self):
        usage_output = (
            "Current session: 42.5% used · resets Dec 1, 11am (Asia/Seoul)\n"
            "Current week (all models): 18% used · resets Dec 7, 9:30pm (Asia/Seoul)\n"
            "Current week (Sonnet): 12.3% used · resets Dec 7, 9:30pm (Asia/Seoul)\n"
        )
        rows = server.CLAUDE_ROW.findall(usage_output)
        self.assertEqual(len(rows), 3)
        self.assertEqual(rows[0][0], "Current session")
        self.assertEqual(rows[0][1], "42.5")
        self.assertEqual(rows[2][0], "Current week (Sonnet)")

        model_output = "Current model: `claude-opus-4-5` (effort: high)\n"
        match = server.CLAUDE_MODEL.search(model_output)
        self.assertIsNotNone(match)
        self.assertEqual(match.group(1), "claude-opus-4-5")
        self.assertEqual(match.group(2), "high")

    def test_codex_nonstandard_and_standard_windows(self):
        card = server.codex_card({
            "capturedAt": 1764550000,
            "limits": [
                {"usedPercent": 25, "windowMinutes": 300, "resetsAt": 1764560000, "slot": "primary"},
                {"usedPercent": 60, "windowMinutes": 4320, "resetsAt": 1764800000, "slot": "secondary"},
            ],
        }, live=True)
        self.assertEqual(card["status"], "live")
        self.assertEqual([w["label"] for w in card["windows"]], ["5시간", "3일"])

    def test_agy_card_group_selection(self):
        card = server.agy_card({
            "capturedAt": 1764550000,
            "model": "Claude Sonnet 4 (High)",
            "groups": [
                {"name": "Gemini Models", "five": {"usedPercent": 10}, "week": {"usedPercent": 20}},
                {"name": "Claude and GPT models", "five": {"usedPercent": 55}, "week": {"usedPercent": 80}},
            ],
        }, live=True)
        self.assertEqual(card["scope"], "Claude · GPT 모델")
        self.assertEqual(card["windows"][0]["usedPercent"], 55)

    def test_hidden_collector_popen_accepts_explicit_creationflags(self):
        proc = server.HiddenCollectorProcess.Popen(
            [sys.executable, "-c", "print('ok')"],
            stdout=server.HiddenCollectorProcess.PIPE,
            text=True,
            creationflags=getattr(server.subprocess, "CREATE_NO_WINDOW", 0),
        )
        out, _ = proc.communicate(timeout=5)
        self.assertEqual(out.strip(), "ok")

    def test_windows_extra_cli_dirs_includes_local_bin(self):
        with tempfile.TemporaryDirectory() as tmp:
            local_bin = Path(tmp) / ".local" / "bin"
            local_bin.mkdir(parents=True)
            dirs = server.windows_extra_cli_dirs(home=Path(tmp), env={})
            self.assertIn(str(local_bin), dirs)

    def test_claude_usage_with_elapsed_window_segment(self):
        sample = (
            "Current session: 62% used · 4h of 5h · resets Dec 31, 4:50pm (Asia/Seoul)\n"
            "Current week (all models): 53% used · day 2 of 7 · resets Jan 5, 2027, 8pm (Asia/Seoul)\n"
            "Current week (Fable): 0% used · resets Jan 5, 2027, 8pm (Asia/Seoul)\n"
        )
        rows = server.CLAUDE_ROW.findall(sample)
        self.assertEqual(len(rows), 3)
        self.assertEqual(rows[0], ("Current session", "62", "Dec 31, 4:50pm (Asia/Seoul)"))
        self.assertEqual(rows[1], ("Current week (all models)", "53", "Jan 5, 2027, 8pm (Asia/Seoul)"))
        self.assertEqual(rows[2], ("Current week (Fable)", "0", "Jan 5, 2027, 8pm (Asia/Seoul)"))

    def test_agy_collect_handles_missing_reset_time(self):
        orig_agy_cmd = server.workspace_usage.agy_command
        try:
            server.workspace_usage.agy_command = lambda slash, env=None: {
                "command": {
                    "data": {
                        "groups": [
                            {
                                "name": "Gemini Models",
                                "buckets": [
                                    {"window": "5h", "remaining_fraction": 0.46, "reset_time": "2026-12-31T06:52:39Z"},
                                    {"window": "weekly", "remaining_fraction": 0.62, "reset_time": "2027-01-04T05:00:59Z"},
                                ],
                            },
                            {
                                "name": "Claude and GPT models",
                                "buckets": [
                                    {"window": "5h", "remaining_fraction": 1},
                                    {"window": "weekly", "remaining_fraction": 1},
                                ],
                            },
                        ]
                    }
                }
            }
            data = server.workspace_usage.collect_antigravity(include_credits=False)
            self.assertIsNone(data["error"])
            self.assertEqual(len(data["groups"]), 2)
            self.assertEqual(data["groups"][1]["five"]["usedPercent"], 0.0)
            self.assertIsNone(data["groups"][1]["five"]["resetsAt"])
        finally:
            server.workspace_usage.agy_command = orig_agy_cmd


class CompletionAndActivityTests(unittest.TestCase):
    def test_notified_fifo_cap_and_checkpoint_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            checkpoint = Path(tmp) / "completion-state.json"
            watch = completions.CompletionWatch(home=Path(tmp), started=1000.0, checkpoint=checkpoint)
            for idx in range(completions.MAX_NOTIFIED + 25):
                self.assertTrue(watch.publish(("codex", f"session-{idx}", f"turn-{idx}")))
            self.assertEqual(len(watch.notified), completions.MAX_NOTIFIED)
            watch.save()

            restored = completions.CompletionWatch(home=Path(tmp), started=1000.0, checkpoint=checkpoint)
            self.assertEqual(len(restored.notified), completions.MAX_NOTIFIED)
            self.assertEqual(list(restored.notified), list(watch.notified))

    def test_activity_reader_uses_shared_session_scanner(self):
        with tempfile.TemporaryDirectory() as tmp:
            calls = []

            def fake_scanner(provider):
                calls.append(provider)
                return []

            reader = activity.ActivityReader(home=Path(tmp), session_scanner=fake_scanner)
            snap = reader.snapshot()
            self.assertIn("codex", calls)
            self.assertIn("claude", calls)
            self.assertEqual(snap["codex"]["state"], "idle")


class LocalhostSecurityTests(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.srv = server.DashboardServer(("127.0.0.1", 0), server.DashboardHandler)
        self.srv.tray_token = b"test-secret-token"
        self.srv.completions = None
        self.srv.activity = None
        self.focus_calls = []
        self.srv.open_agent = lambda provider, source=None: (self.focus_calls.append((provider, source)), "foreground")[1]
        self.srv.usage = server.UsageState(Path(self.tmpdir.name) / "usage-cache.json")
        self.thread = threading.Thread(target=self.srv.serve_forever, daemon=True)
        self.thread.start()
        self.port = self.srv.server_port

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        self.tmpdir.cleanup()

    def request(self, method, path, headers=None, body=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request(method, path, body=body, headers=headers or {})
            resp = conn.getresponse()
            data = resp.read()
            return resp.status, data
        finally:
            conn.close()

    def test_usage_requires_token_or_same_origin_browser(self):
        status, _ = self.request("GET", "/api/usage")
        self.assertEqual(status, 403)

        status, _ = self.request("GET", "/api/usage", headers={"X-Usage-Tray-Token": "test-secret-token"})
        self.assertEqual(status, 200)

        status, _ = self.request("GET", "/api/usage", headers={
            "X-Dashboard-Client": "1", "Sec-Fetch-Site": "same-origin",
        })
        self.assertEqual(status, 200)

    def test_refresh_rejects_missing_origin_without_token(self):
        status, _ = self.request("POST", "/api/refresh", headers={"X-Dashboard-Refresh": "1"})
        self.assertEqual(status, 403)

    def test_focus_endpoint_requires_tray_token_and_validates_payload(self):
        body = json.dumps({"provider": "claude", "source": 12345}).encode("utf-8")
        status, _ = self.request("POST", "/api/focus", headers={"Content-Type": "application/json"}, body=body)
        self.assertEqual(status, 403)

        status, data = self.request("POST", "/api/focus", headers={
            "Content-Type": "application/json",
            "X-Usage-Tray-Token": "test-secret-token",
        }, body=body)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(data)["result"], "foreground")
        self.assertEqual(self.focus_calls, [("claude", 12345)])

        bad_body = json.dumps({"provider": "unknown"}).encode("utf-8")
        status, _ = self.request("POST", "/api/focus", headers={
            "Content-Type": "application/json",
            "X-Usage-Tray-Token": "test-secret-token",
        }, body=bad_body)
        self.assertEqual(status, 400)

    def test_pet_static_assets_served(self):
        routes = [
            "/pet", "/pet.css", "/pet.js",
            *(f"/pets/{kind}-{action}.webp"
              for kind in ("rabbit", "cat")
              for action in ("idle", "walk", "look", "groom", "play", "sleep")),
        ]
        for route in routes:
            status, body = self.request("GET", route)
            self.assertEqual(status, 200, f"Failed route {route}")
            self.assertGreater(len(body), 20)

    def test_auth_required_detection_for_all_providers(self):
        self.assertTrue(server.is_auth_error_text("Error: 401 Unauthorized - not logged in"))
        self.assertTrue(server.is_auth_error_text("Please run `codex login` to continue"))
        self.assertFalse(server.is_auth_error_text("Temporary network timeout"))

        with tempfile.TemporaryDirectory() as tmp:
            cache = Path(tmp) / "usage-cache.json"
            state = server.UsageState(cache)
            state.snapshot["providers"]["claude"] = {
                "status": "saved",
                "capturedAt": 1700000000,
                "windows": [{"label": "5시간", "usedPercent": 20.0, "resetsAt": None, "resetText": ""}],
                "groups": [],
                "source": "Claude Code /usage",
            }

            orig_find = server.find_cli
            orig_feed = server.feed
            orig_sel = server.claude_selection
            try:
                server.find_cli = lambda key, env=None: f"/bin/{key}"
                def fake_feed(key, env=None):
                    raise server.AuthRequiredError(f"{key} login required")
                server.feed = fake_feed
                server.claude_selection = lambda cfg, env=None: None
                snap = state.refresh()
                for key in server.PROVIDERS:
                    self.assertEqual(snap["providers"][key]["status"], "auth")
                # Cached windows preserved for claude
                self.assertEqual(len(snap["providers"]["claude"]["windows"]), 1)
            finally:
                server.find_cli = orig_find
                server.feed = orig_feed
                server.claude_selection = orig_sel

    def test_agy_cli_empty_title_falls_back_to_workspace_or_cli_label(self):
        row = {
            "title": "",
            "workspace_uris": json.dumps([
                "file:///C:/Users/example/AppData/Local/Temp/ask-gemini-1234",
                "file:///C:/Users/example/Projects/MyWorld",
            ]),
            "source_dir": "antigravity-cli",
        }
        self.assertEqual(activity.agy_title(row), "MyWorld")
        self.assertEqual(activity.agy_title({"title": "", "workspace_uris": "[]", "source_dir": "antigravity-cli"}), "Antigravity CLI")
        self.assertEqual(activity.agy_title({"title": "Explicit Title", "source_dir": "antigravity-cli"}), "Explicit Title")


if __name__ == "__main__":
    unittest.main()
