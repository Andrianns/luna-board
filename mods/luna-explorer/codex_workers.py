"""Read the native Codex child threads for a bound Herdr terminal."""

from contextlib import closing
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import tempfile


STATE = Path(__file__).resolve().parents[2] / "data" / "luna-workers"
CODEX = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")


def binding_path(terminal):
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", terminal):
        raise ValueError("Invalid terminal ID")
    return STATE / f"{terminal}-codex-thread.json"


def connect_readonly(path):
    return sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=1)


def bind(terminal, thread):
    if not re.fullmatch(r"[0-9a-fA-F-]{36}", thread):
        raise ValueError("Invalid Codex thread ID")
    destination = binding_path(terminal)
    STATE.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=STATE, delete=False) as file:
        temp = Path(file.name)
        json.dump(thread, file)
    try:
        temp.replace(destination)
    finally:
        temp.unlink(missing_ok=True)


def bind_from_child(terminal, child):
    with closing(connect_readonly(CODEX / "state_5.sqlite")) as db:
        root = child
        seen = set()
        while root not in seen:
            seen.add(root)
            edge = db.execute(
                "SELECT parent_thread_id FROM thread_spawn_edges WHERE child_thread_id = ?",
                (root,),
            ).fetchone()
            if not edge:
                if root != child:
                    bind(terminal, root)
                return
            root = edge[0]


def read_workers(terminal):
    path = binding_path(terminal)
    if not path.is_file():
        return None
    parent = json.loads(path.read_text(encoding="utf-8"))
    with closing(connect_readonly(CODEX / "state_5.sqlite")) as db:
        if not db.execute("SELECT 1 FROM threads WHERE id = ?", (parent,)).fetchone():
            return None
        children = db.execute("""
            WITH RECURSIVE family(id) AS (
                SELECT child_thread_id FROM thread_spawn_edges WHERE parent_thread_id = ?
                UNION
                SELECT edges.child_thread_id FROM thread_spawn_edges AS edges
                JOIN family ON family.id = edges.parent_thread_id
            )
            SELECT threads.id, threads.agent_nickname, threads.agent_role, threads.agent_path,
                   COALESCE(threads.created_at_ms, threads.created_at * 1000)
            FROM family JOIN threads ON family.id = threads.id
            WHERE threads.id <> ?
            ORDER BY threads.updated_at DESC
            LIMIT 100
        """, (parent, parent)).fetchall()
    history = CODEX / "thread_history_1.sqlite"
    if not history.is_file():
        return None
    workers = []
    with closing(connect_readonly(history)) as db:
        for child, nickname, role, agent_path, created in children:
            turn = db.execute("""
                SELECT status FROM thread_turns WHERE thread_id = ?
                ORDER BY rollout_ordinal DESC LIMIT 1
            """, (child,)).fetchone()
            status = {
                "inProgress": "working", "in_progress": "working", "running": "working",
                "completed": "done", "failed": "blocked", "interrupted": "idle",
            }.get(turn[0] if turn else "", "idle")
            workers.append({
                "id": child, "name": agent_path or nickname or role or "Subagent",
                "nickname": nickname,
                "status": status, "since": created,
            })
    return workers


def read_activity(terminal, child, workers=None):
    workers = read_workers(terminal) if workers is None else workers
    if workers is None or not any(worker["id"] == child for worker in workers):
        return None
    kinds = {
        "commandExecution": "COMMAND", "fileChange": "FILES", "mcpToolCall": "TOOL",
        "dynamicToolCall": "TOOL", "webSearch": "SEARCH", "agentMessage": "MESSAGE",
        "userMessage": "PROMPT",
    }
    with closing(connect_readonly(CODEX / "thread_history_1.sqlite")) as db:
        rows = db.execute("""
            SELECT item_type, item_json
            FROM thread_items
            WHERE thread_id = ? AND item_type IN
                ('commandExecution','fileChange','mcpToolCall','dynamicToolCall','webSearch','agentMessage','userMessage')
            ORDER BY rollout_ordinal DESC LIMIT 40
        """, (child,)).fetchall()
    activity = []
    for kind, serialized in reversed(rows):
        item = json.loads(serialized)
        state = str(item.get("status") or "")
        label = kinds[kind]
        if kind == "agentMessage":
            label = "RESULT" if item.get("phase") == "final_answer" else "MESSAGE"
            text = str(item.get("text") or "")
        elif kind == "userMessage":
            text = "\n".join(part.get("text", "") for part in item.get("content") or []
                             if part.get("type") in {"text", "input_text"})
        elif kind == "commandExecution":
            text = str(item.get("command") or "")
        elif kind == "fileChange":
            text = ", ".join(str(change.get("path") or "") for change in item.get("changes") or [])
        elif kind == "webSearch":
            text = str(item.get("query") or "")
        else:
            text = str(item.get("tool") or item.get("name") or "")
        if text.strip():
            limit = 2400 if kind in {"agentMessage", "userMessage"} else 260
            if len(text) > limit:
                text = text[:limit].rstrip() + "…"
            activity.append({"label": label, "text": text, "status": state})
    return activity


def read_monitor(terminal, child):
    workers = read_workers(terminal)
    if workers is None:
        return None
    worker = next((item for item in workers if item["id"] == child), None)
    return {"worker": worker, "workers": workers, "activity": read_activity(terminal, child, workers) or []}


def read_usage():
    sessions = CODEX / "sessions"
    # Only inspect recent rollouts, cap I/O per file, and return quota fields
    # instead of the source messages.
    days = sorted((path for path in sessions.glob("*/*/*") if path.is_dir()), reverse=True)[:7]
    files = sorted(
        (path for day in days for path in day.glob("rollout-*.jsonl")),
        key=lambda path: path.stat().st_mtime,
        reverse=True,
    )[:12]
    for path in files:
        with path.open("rb") as file:
            size = file.seek(0, os.SEEK_END)
            file.seek(max(0, size - 2 * 1024 * 1024))
            for line in reversed(file.read().splitlines()):
                if b'"rate_limits"' not in line:
                    continue
                try:
                    record = json.loads(line)
                except ValueError:
                    continue
                payload = record.get("payload") or {}
                if record.get("type") != "event_msg" or payload.get("type") != "token_count":
                    continue
                limits = payload.get("rate_limits")
                if not isinstance(limits, dict):
                    continue
                allowed = ("used_percent", "window_minutes", "resets_at")
                kept = {
                    key: {field: value[field] for field in allowed if field in value}
                    for key in ("primary", "secondary")
                    if isinstance(value := limits.get(key), dict)
                }
                if isinstance(limits.get("credits"), dict):
                    kept["credits"] = {key: limits["credits"][key] for key in ("balance", "unlimited") if key in limits["credits"]}
                if isinstance(limits.get("plan_type"), str):
                    kept["plan_type"] = limits["plan_type"]
                if kept:
                    return {"limits": kept, "timestamp": record.get("timestamp")}
    return None


if __name__ == "__main__":
    if sys.argv[1:2] == ["--bind-current"]:
        bind(os.environ["HC_TERMINAL_ID"], os.environ["CODEX_THREAD_ID"])
    else:
        try:
            if sys.argv[1] == "--usage":
                data = read_usage()
            elif sys.argv[1] == "--activity":
                data = read_activity(sys.argv[2], sys.argv[3])
            elif sys.argv[1] == "--monitor":
                data = read_monitor(sys.argv[2], sys.argv[3])
            else:
                data = read_workers(sys.argv[1])
            print(json.dumps(data))
        except (OSError, sqlite3.Error, ValueError):
            print("null")
