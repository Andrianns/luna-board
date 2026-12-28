"""Record local provider subagent status for the Herdr terminal that launched it."""

from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import tempfile
import time
import uuid

from codex_workers import bind, bind_from_child, binding_path


STATE = Path(__file__).resolve().parents[2] / "data" / "luna-workers"
GEMINI_BUILTINS = {
    "codebase_investigator", "cli_help", "generalist", "browser_agent", "visual_agent",
}


def is_gemini_agent(name, cwd):
    if name in GEMINI_BUILTINS:
        return True
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", name):
        return False
    workspace = Path(cwd or os.getcwd())
    roots = [Path.home() / ".gemini", *(p / ".gemini" for p in (workspace, *workspace.parents))]
    roots.extend((Path.home() / ".gemini" / "extensions").glob("*"))
    for root in roots:
        for definition in (root / "agents").glob("*.md"):
            if definition.stem == name:
                return True
            with definition.open(encoding="utf-8", errors="replace") as file:
                header = file.read(4096).split("---", 2)
            if len(header) == 3 and not header[0].strip():
                match = re.search(r"^name:\s*['\"]?([\w-]+)", header[1], re.M)
                if match and match[1] == name:
                    return True
    return False


def tool_event(provider, payload):
    details = payload.get("tool") or {}
    details = details if isinstance(details, dict) else {}
    tool = payload.get("tool_name") or payload.get("toolName") or details.get("name") or ""
    if provider == "kiro":
        if tool not in {"subagent", "use_subagent"}:
            return None
    elif not is_gemini_agent(tool, payload.get("cwd")):
        return None

    args = payload.get("tool_input") or payload.get("toolInput") or details.get("input") or {}
    args = args if isinstance(args, dict) else {}
    fingerprint = hashlib.sha256(
        json.dumps([tool, args], sort_keys=True).encode()
    ).hexdigest()
    call = payload.get("tool_call_id") or payload.get("tool_use_id") or payload.get("toolUseId") or details.get("id") or fingerprint
    tasks = args.get("stages") or args.get("tasks") or args.get("agents") or [args]
    if not isinstance(tasks, list) or not tasks:
        tasks = [args]
    names = [
        task.get("agent_name") or task.get("agentName") or task.get("agent") or task.get("name") or tool
        for task in tasks if isinstance(task, dict)
    ] or [tool]
    return str(call), names


def update(provider, event, terminal, payload):
    session = payload.get("session_id") or payload.get("sessionId") or ""
    if provider == "codex" and event == "SessionStart" and session:
        bind(terminal, session)
    elif provider == "codex" and event == "SessionEnd":
        path = binding_path(terminal)
        if path.is_file() and json.loads(path.read_text(encoding="utf-8")) == session:
            path.unlink(missing_ok=True)
    now = int(time.time() * 1000)
    native = event in {"SubagentStart", "SubagentStop"}
    tool = event in {"BeforeTool", "AfterTool", "PreToolUse", "PostToolUse"}
    call = tool_event(provider, payload) if tool else None
    if tool and not call:
        return
    if native and not payload.get("agent_id"):
        return
    if provider == "codex" and native:
        try:
            bind_from_child(terminal, str(payload["agent_id"]))
        except (OSError, ValueError, sqlite3.Error):
            pass  # Keep hook monitoring if the native store is unavailable.

    STATE.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(STATE / "events.sqlite3", timeout=2, isolation_level="IMMEDIATE")) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS snapshots (
            terminal TEXT, provider TEXT, session TEXT, workers TEXT,
            PRIMARY KEY (terminal, provider))""")
        db.execute("BEGIN IMMEDIATE")
        saved = db.execute(
            "SELECT session, workers FROM snapshots WHERE terminal=? AND provider=?",
            (terminal, provider),
        ).fetchone()
        workers = json.loads(saved[1]) if saved else {}
        new_session = bool(session and saved and saved[0] != session and
                           (event == "SessionStart" or provider != "codex"))
        if new_session:
            workers = {}
        if native:
            agent_id = str(payload["agent_id"])
            prev = workers.get(agent_id, {})
            workers[agent_id] = {
                "id": agent_id, "name": str(payload.get("agent_type") or "Subagent"),
                "status": "working" if event == "SubagentStart" else "done",
                "since": prev.get("since", now), "changed": now,
            }
        elif call:
            call_id, names = call
            if event in {"BeforeTool", "PreToolUse"}:
                batch = uuid.uuid4().hex
                for index, name in enumerate(names):
                    agent_id = f"{batch}-{index}"
                    workers[agent_id] = {
                        "id": agent_id, "name": str(name), "status": "working",
                        "since": now, "changed": now, "call": call_id, "batch": batch,
                    }
            else:
                active = [w for w in workers.values() if w.get("call") == call_id and w["status"] == "working"]
                if active:
                    batch = min(active, key=lambda w: w["since"])["batch"]
                    for worker in active:
                        if worker["batch"] == batch:
                            worker.update(status="done", changed=now)
        elif event == "SessionEnd":
            workers = {}
        elif event == "Interrupt":
            for worker in workers.values():
                if worker["status"] == "working":
                    worker.update(status="idle", changed=now)

        recent = sorted(workers.values(), key=lambda w: (w["status"] != "working", -w["changed"]))
        workers = {w["id"]: w for w in recent[:100]}
        db.execute("INSERT OR REPLACE INTO snapshots VALUES (?, ?, ?, ?)",
                   (terminal, provider, session if new_session or not saved else saved[0],
                    json.dumps(workers)))
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=STATE, delete=False) as file:
            snapshot = Path(file.name)
            json.dump([{key: worker[key] for key in ("id", "name", "status", "since")}
                       for worker in workers.values()], file)
        try:
            snapshot.replace(STATE / f"{terminal}-{provider}.json")
        finally:
            snapshot.unlink(missing_ok=True)


if __name__ == "__main__":
    provider, event = sys.argv[1:3]
    terminal = os.environ.get("HC_TERMINAL_ID", "")
    if provider in {"codex", "claude", "gemini", "kiro"} and re.fullmatch(r"[a-zA-Z0-9_-]+", terminal):
        try:
            update(provider, event, terminal, json.load(sys.stdin))
        except (OSError, ValueError, sqlite3.Error, TypeError, AttributeError):
            print("Luna could not record this subagent event.", file=sys.stderr)
    if provider in {"codex", "claude", "gemini"}:
        print("{}")
