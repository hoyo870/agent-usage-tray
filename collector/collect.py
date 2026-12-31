#!/usr/bin/env python3
"""Codex·Claude Code·OpenCode(GitHub Copilot)·Antigravity의 사용량 한도를 한곳에 모은다.

  python collector/collect.py            # 수집해서 snapshot.json 갱신
  python collector/collect.py --print    # 결과를 화면에도 출력

읽기 전용이다. 대화 내용은 읽지 않고 한도·토큰 메타데이터만 읽는다.
  - Codex: `codex app-server`에 JSON-RPC로 `account/rateLimits/read`를 묻는다(실시간). 실패하면 가장 최근 세션 기록의
    token_count 이벤트에서 마지막 값을 쓴다(마지막으로 Codex를 쓴 시각 기준이라 오래됐을 수 있다).
  - Claude Code: 상태 줄 스크립트가 남긴 `claude-statusline.json`을 읽는다(설치된 경우).
  - OpenCode: `opencode stats`의 토큰 사용량. Copilot 프리미엄 요청의 남은 양은 이 PC에서 조회할 수 없다(GitHub 설정 페이지).
  - Antigravity: `agy -p /quota --output-format json`(모델을 부르지 않는 슬래시 명령, 토큰 0). 모델 묶음(Gemini·Claude/GPT·Gemini 4 Argon)마다
    5시간·주간 남은 비율과 초기화 시각, 기본 모델(settings.json의 model)도 함께 적는다.
"""
import argparse
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path
import stdio_utf8  # noqa: F401  (파이프 출력도 UTF-8)

OUT_DIR = Path(os.environ.get("AI_USAGE_DATA_DIR") or (Path.home() / ".cache" / "ai-usage-tray")).expanduser()
SNAPSHOT = OUT_DIR / "snapshot.json"
HISTORY = OUT_DIR / "history.jsonl"
CLAUDE_FILE = OUT_DIR / "claude-statusline.json"
NO_CONSOLE = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def resolve_executable(name, env=None):
    search_path = (env or os.environ).get("PATH")
    if os.name == "nt":
        for candidate in (f"{name}.cmd", f"{name}.exe", name):
            found = shutil.which(candidate, path=search_path)
            if found:
                return found
        return None
    return shutil.which(name, path=search_path)


def now():
    return int(time.time())


def window(used, minutes, resets_at):
    return {"usedPercent": used, "windowMinutes": minutes, "resetsAt": resets_at}


# ------------------------------------------------------------------ Codex
def codex_live(timeout=20, env=None):
    """codex app-server에 stdio JSON-RPC로 연결해 한도만 읽는다."""
    executable = resolve_executable("codex", env=env)
    if not executable:
        raise FileNotFoundError("Codex CLI")
    command = [executable, "app-server", "--listen", "stdio://"]
    if os.name == "nt" and executable.lower().endswith((".cmd", ".bat")):
        command = [os.environ.get("COMSPEC", "cmd.exe"), "/d", "/c", *command]
    proc = subprocess.Popen(
        command,
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        text=True, encoding="utf-8", env=env, creationflags=NO_CONSOLE,
    )
    got = {}

    def reader():
        for line in proc.stdout:
            try:
                o = json.loads(line)
            except Exception:
                continue
            if o.get("id") in (1, 2):
                got[o["id"]] = o

    threading.Thread(target=reader, daemon=True).start()

    def send(obj):
        proc.stdin.write(json.dumps(obj) + "\n")
        proc.stdin.flush()

    try:
        send({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"clientInfo": {"name": "agent-usage", "title": "agent usage", "version": "0.1.0"}}})
        t0 = time.time()
        while 1 not in got and time.time() - t0 < timeout:
            time.sleep(0.2)
        if 1 not in got:
            raise RuntimeError("initialize 응답 없음")
        send({"jsonrpc": "2.0", "method": "initialized"})
        send({"jsonrpc": "2.0", "id": 2, "method": "account/rateLimits/read"})
        while 2 not in got and time.time() - t0 < timeout:
            time.sleep(0.2)
        if 2 not in got or "result" not in got[2]:
            raise RuntimeError("rateLimits 응답 없음: " + json.dumps(got.get(2), ensure_ascii=False)[:200])
        return got[2]["result"]
    finally:
        try:
            if proc.stdin:
                proc.stdin.close()
        except Exception:
            pass
        try:
            proc.terminate()
            proc.wait(timeout=2)
        except Exception:
            if os.name == "nt" and proc.poll() is None:
                try:
                    subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                                   capture_output=True, creationflags=NO_CONSOLE, timeout=5)
                except Exception:
                    pass
            elif proc.poll() is None:
                try:
                    proc.kill()
                except Exception:
                    pass


def codex_from_sessions():
    root = str(Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex").expanduser() / "sessions")
    files = sorted(glob.glob(root + "/**/rollout-*.jsonl", recursive=True), key=os.path.getmtime, reverse=True)[:6]
    best = None
    for f in files:
        size = os.path.getsize(f)
        with open(f, "rb") as fh:
            fh.seek(max(0, size - 400000))
            tail = fh.read().decode("utf-8", "ignore").splitlines()
        for line in reversed(tail):
            if '"rate_limits"' not in line:
                continue
            try:
                o = json.loads(line)
            except Exception:
                continue
            p = o.get("payload", {})
            if p.get("type") == "token_count" and p.get("rate_limits"):
                ts = o.get("timestamp", "")
                if best is None or ts > best[0]:
                    best = (ts, p["rate_limits"])
                break
    return best


def codex_windows(limits, live):
    if not isinstance(limits, dict):
        return []
    used, duration, reset = ("usedPercent", "windowDurationMins", "resetsAt") if live else (
        "used_percent", "window_minutes", "resets_at"
    )
    return [{**window(row[used], row.get(duration), row.get(reset)), "slot": key}
            for key in ("primary", "secondary") if isinstance(row := limits.get(key), dict)
            and type(row.get(used)) in (int, float)]


def codex_legacy_windows(out):
    for key, minutes in (("five", 300), ("week", 10080)):
        out[key] = next((row for row in out["limits"] if row["windowMinutes"] == minutes), None)


def collect_codex(live=True, env=None):
    out = {"tool": "Codex", "source": None, "error": None}
    if live:
        try:
            res = codex_live(env=env)
            rl = res["rateLimits"]
            limits = codex_windows(rl, live=True)
            if not limits:
                raise ValueError("No Codex usage windows")
            out.update(source="app-server(실시간)", capturedAt=now(), plan=rl.get("planType"), limits=limits,
                       credits=rl.get("credits"), limitReached=rl.get("rateLimitReachedType"), ordinaryUsageAllowed=res.get("ordinaryUsageAllowed"))
            codex_legacy_windows(out)
            return out
        except Exception as e:
            out["error"] = f"실시간 조회 실패: {e}"
    try:
        best = codex_from_sessions()
        if best:
            ts, rl = best
            import datetime
            captured = int(datetime.datetime.fromisoformat(ts.replace("Z", "+00:00")).timestamp())
            out.update(source="세션 기록(마지막 사용 시점)", capturedAt=captured, plan=rl.get("plan_type"),
                       limits=codex_windows(rl, live=False),
                       credits=rl.get("credits"), limitReached=rl.get("rate_limit_reached_type"))
            codex_legacy_windows(out)
    except Exception as e:
        out["error"] = (out["error"] or "") + f" / 세션 기록 읽기 실패: {e}"
    return out


# ------------------------------------------------------------------ Claude Code
def collect_claude():
    out = {"tool": "Claude Code", "source": None, "error": None}
    if not CLAUDE_FILE.exists():
        out["error"] = "아직 상태 줄 스냅샷이 없다. Claude Code를 이 저장소에서 한 번 실행해 응답을 받으면 생긴다."
        return out
    try:
        d = json.loads(CLAUDE_FILE.read_text(encoding="utf-8"))
        rl = d.get("rate_limits") or {}
        five, week = rl.get("five_hour"), rl.get("seven_day")
        out.update(source="상태 줄 스냅샷", capturedAt=d.get("capturedAt"), model=(d.get("model") or {}).get("display_name"),
                   five=window(five["used_percentage"], 300, five["resets_at"]) if five else None,
                   week=window(week["used_percentage"], 10080, week["resets_at"]) if week else None)
        if not (five or week):
            out["error"] = "스냅샷에 rate_limits가 없다(claude.ai Pro·Max 구독자이고 첫 응답 뒤에만 나온다)."
    except Exception as e:
        out["error"] = f"스냅샷 읽기 실패: {e}"
    return out


# ------------------------------------------------------------------ OpenCode / Copilot
def collect_opencode(env=None):
    out = {"tool": "OpenCode (GitHub Copilot)", "source": "opencode stats", "error": None, "models": [], "capturedAt": now()}
    executable = resolve_executable("opencode", env=env)
    if not executable:
        out["error"] = "opencode CLI를 찾을 수 없음"
        return out
    prefix = [os.environ.get("COMSPEC", "cmd.exe"), "/d", "/c", executable] if (
        os.name == "nt" and executable.lower().endswith((".cmd", ".bat"))
    ) else [executable]
    try:
        r = subprocess.run([*prefix, "stats", "--days", "30", "--models"], capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=30, env=env, creationflags=NO_CONSOLE)
        text = r.stdout
        out["raw"] = text.strip()[:1500]
        out["noUsage"] = "no model usage" in text.lower()
    except Exception as e:
        out["error"] = f"opencode stats 실패: {e}"
    try:
        r = subprocess.run([*prefix, "models"], capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=30, env=env, creationflags=NO_CONSOLE)
        out["models"] = [m for m in r.stdout.split() if m.startswith("github-copilot/claude")]
    except Exception:
        pass
    out["note"] = "Copilot 프리미엄 요청의 남은 양은 이 PC에서 조회할 수 없다. GitHub 설정의 Copilot 사용량 페이지를 본다."
    out["link"] = "https://github.com/settings/billing/premium_requests_usage"
    return out


# ------------------------------------------------------------------ Antigravity (agy)
AGY_GROUPS = {"Gemini Models": "Gemini 모델(Flash·Pro)", "Claude and GPT models": "Claude·GPT 모델(Opus·Sonnet·GPT-OSS)",
              "Gemini 4 Argon": "Gemini 4 Argon(따로 세는 주간 한도)"}


def iso_epoch(s):
    import datetime
    return int(datetime.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp())


def agy_settings_path():
    return Path.home() / ".gemini" / "antigravity-cli" / "settings.json"


def agy_command(slash, timeout=60, env=None):
    """`agy -p /quota`처럼 슬래시 명령을 비대화식으로 돌린다. 모델을 부르지 않아 토큰을 쓰지 않는다(약 5초)."""
    try:
        settings = json.loads(agy_settings_path().read_text(encoding="utf-8"))
    except FileNotFoundError:
        settings = {}
    if not isinstance(settings, dict) or settings.get("disableSlashCommands", False) is not False:
        raise ValueError("Antigravity usage requires slash commands")
    search_path = (env or os.environ).get("PATH")
    executable = shutil.which("agy.exe", path=search_path) if os.name == "nt" else shutil.which("agy", path=search_path)
    if not executable:
        raise FileNotFoundError("Antigravity CLI (agy.exe)")
    # The Windows self-updater can open a terminal even during a headless query.
    base_env = env if env is not None else os.environ
    run_env = dict(base_env, AGY_CLI_DISABLE_AUTO_UPDATE="true") if os.name == "nt" else (dict(base_env) if env is not None else None)
    r = subprocess.run([executable, "--disable-slash-commands=false", "-p", slash, "--output-format", "json"],
                       stdin=subprocess.DEVNULL, capture_output=True, encoding="utf-8",
                       errors="replace", timeout=timeout, creationflags=NO_CONSOLE, env=run_env)
    if r.returncode != 0:
        detail = (r.stderr or r.stdout or "").strip()[:300]
        raise RuntimeError(f"exit {r.returncode}: {detail}")
    return json.loads(r.stdout)


def collect_antigravity(env=None, include_credits=False):
    """Antigravity CLI(agy)의 `/quota`: 모델 묶음마다 5시간·주간 한도의 남은 비율과 초기화 시각(실시간).
    five/week에는 기본 모델(Gemini 4 Argon)이 쓰는 한도를 넣는다: 5시간 = Gemini 묶음, 주간 = Gemini 묶음과 Argon 주간 중 더 많이 쓴 쪽."""
    out = {"tool": "Antigravity", "source": "agy /quota(실시간, 토큰 안 씀)", "error": None, "capturedAt": now(), "groups": []}
    try:
        data = agy_command("/quota", env=env)["command"]["data"]
        for g in data.get("groups", []):
            row = {"name": g["name"], "label": AGY_GROUPS.get(g["name"], g["name"]), "five": None, "week": None}
            for b in g.get("buckets", []):
                reset_at = iso_epoch(b["reset_time"]) if b.get("reset_time") else None
                w = window(round((1 - float(b["remaining_fraction"])) * 100, 1), 300 if b["window"] == "5h" else 10080, reset_at)
                row["five" if b["window"] == "5h" else "week"] = w
            out["groups"].append(row)
        gem = next((g for g in out["groups"] if g["name"] == "Gemini Models"), None)
        argon = next((g for g in out["groups"] if g["name"] == "Gemini 4 Argon"), None)
        if gem:
            out["five"] = gem["five"]
            weeks = [w for w in (gem["week"], argon and argon["week"]) if w]
            out["week"] = max(weeks, key=lambda w: w["usedPercent"]) if weeks else None
    except Exception as e:
        out["error"] = f"agy /quota 실패: {e}"
    if include_credits:
        try:
            cr = agy_command("/credits", env=env)
            text = cr.get("response", "")
            m = re.search(r"Remaining credits\s+(\S+)", text)
            out["credits"] = m.group(1) if m else None
        except Exception:
            pass
    try:
        settings = json.loads(agy_settings_path().read_text(encoding="utf-8"))
        out["model"] = settings.get("model")
    except Exception:
        pass
    return out


# ------------------------------------------------------------------ 기본 모델·effort 설정
def read_json(path):
    try:
        value = json.loads(Path(path).read_text(encoding="utf-8"))
        return value if isinstance(value, dict) else None
    except Exception:
        return None


def agent_settings():
    """각 AI가 새 세션을 열 때 쓰는 기본 모델과 effort(추론 강도). 설정 파일에서 그 키만 읽는다(로그인 정보는 읽지 않는다).
    세션마다 --model·--effort로 바꿀 수 있어 실제 값은 '지금 돌아가는 것'의 세션 줄(명령줄)에 따로 보인다."""
    home = Path.home()
    out = {}
    # Claude Code: ~/.claude/settings.json의 model·effortLevel(/effort가 저장), 환경 변수 CLAUDE_CODE_EFFORT_LEVEL이 우선
    claude_path = Path(os.environ.get("CLAUDE_CONFIG_DIR") or home / ".claude").expanduser() / "settings.json"
    s = read_json(claude_path) or {}
    env_effort = os.environ.get("CLAUDE_CODE_EFFORT_LEVEL")
    out["claude"] = {"model": s.get("model") or "기본값", "effort": env_effort or s.get("effortLevel") or "기본값(설정 없음)",
                     "source": str(claude_path) + (" · CLAUDE_CODE_EFFORT_LEVEL" if env_effort else "")}
    # Codex: ~/.codex/config.toml의 model·model_reasoning_effort(프로필을 쓰면 그 값이 우선)
    try:
        import tomllib
        codex_path = Path(os.environ.get("CODEX_HOME") or home / ".codex").expanduser() / "config.toml"
        c = tomllib.loads(codex_path.read_text(encoding="utf-8"))
        prof = (c.get("profiles") or {}).get(c.get("profile") or "", {})
        out["codex"] = {"model": prof.get("model") or c.get("model") or "기본값", "effort": prof.get("model_reasoning_effort") or c.get("model_reasoning_effort") or "기본값",
                        "source": str(codex_path) + (f" · 프로필 {c['profile']}" if c.get("profile") else "")}
    except Exception as e:
        out["codex"] = {"model": None, "effort": None, "source": f"config.toml 읽기 실패: {e}"}
    # Antigravity: ~/.gemini/antigravity-cli/settings.json의 model. effort는 모델 이름의 괄호(Low·Medium·High)
    a = read_json(agy_settings_path()) or {}
    agy_model = a.get("model") if isinstance(a.get("model"), str) else ""
    m = re.match(r"^(.*?)\s*\((\w+)\)\s*$", agy_model)
    out["antigravity"] = {"model": m.group(1) if m else (agy_model or "기본값"), "effort": m.group(2) if m else "기본값",
                          "source": "~/.gemini/antigravity-cli/settings.json"}
    # OpenCode: 마지막으로 고른 모델과 그 모델의 variant(추론 강도)
    o = read_json(home / ".local" / "state" / "opencode" / "model.json") or {}
    recent = (o.get("recent") or [{}])[0]
    key = f"{recent.get('providerID')}/{recent.get('modelID')}" if recent.get("modelID") else None
    out["opencode"] = {"model": key or "기본값", "effort": (o.get("variant") or {}).get(key) or "기본값", "source": "~/.local/state/opencode/model.json(최근 선택)"}
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--print", action="store_true")
    ap.add_argument("--skip-codex", action="store_true", help="Codex 앱 서버 조회를 건너뛴다(세션 기록만)")
    args = ap.parse_args()
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    snap = {"generatedAt": now(), "codex": collect_codex(live=not args.skip_codex), "claude": collect_claude(), "opencode": collect_opencode(),
            "antigravity": collect_antigravity()}
    try:
        for k, v in agent_settings().items():
            snap[k]["config"] = v
        # Claude 설정은 별칭(opus)이라 상태 줄이 본 실제 모델 이름을 덧붙인다
        shown = snap["claude"].get("model")
        if shown and snap["claude"]["config"].get("model") not in (None, shown):
            snap["claude"]["config"]["model"] = f'{snap["claude"]["config"]["model"]} → {shown}'
    except Exception as e:
        snap["configError"] = str(e)
    SNAPSHOT.write_text(json.dumps(snap, ensure_ascii=False, indent=2), encoding="utf-8")
    with HISTORY.open("a", encoding="utf-8") as h:
        compact = {"t": snap["generatedAt"]}
        for k in ("codex", "claude", "antigravity"):
            v = snap[k]
            compact[k] = {"five": (v.get("five") or {}).get("usedPercent"), "week": (v.get("week") or {}).get("usedPercent")}
        h.write(json.dumps(compact) + "\n")
    if args.print:
        print(json.dumps(snap, ensure_ascii=False, indent=2))
    else:
        for k in ("codex", "claude", "antigravity"):
            v = snap[k]
            f, w = v.get("five"), v.get("week")
            print(f"{v['tool']:12} 5시간 {f['usedPercent'] if f else '-'}% · 주간 {w['usedPercent'] if w else '-'}% · {v.get('source')}" + (f" · {v['error']}" if v.get("error") else ""))
        print(f"OpenCode     {'사용 기록 없음' if snap['opencode'].get('noUsage') else '사용 기록 있음'} · 모델 {len(snap['opencode']['models'])}개")


if __name__ == "__main__":
    main()
