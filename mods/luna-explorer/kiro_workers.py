"""Print the Kiro subagents of the session running in a Herdr terminal, as JSON.

Usage: kiro_workers.py <terminal process id>
Reads only ~/.kiro/sessions/cli (lock files and the tail of that session's transcript),
so it works without hooks. A subagent call with no result yet is "working".
"""

import ctypes
from ctypes import wintypes
import json
from pathlib import Path
import subprocess
import sys

SESSIONS = Path.home() / ".kiro" / "sessions" / "cli"
TOOLS = {"subagent", "use_subagent", "agent_crew"}
TAIL = 4 * 1024 * 1024


class Entry(ctypes.Structure):
    _fields_ = [("size", wintypes.DWORD), ("usage", wintypes.DWORD), ("pid", wintypes.DWORD),
                ("heap", ctypes.c_size_t), ("module", wintypes.DWORD), ("threads", wintypes.DWORD),
                ("parent", wintypes.DWORD), ("priority", wintypes.LONG), ("flags", wintypes.DWORD),
                ("name", ctypes.c_wchar * 260)]


def parents():
    if sys.platform != "win32":
        result = subprocess.run(
            ["ps", "-axo", "pid=,ppid="], capture_output=True, text=True, check=True, timeout=2,
        )
        return dict(tuple(map(int, line.split())) for line in result.stdout.splitlines() if line.strip())
    kernel = ctypes.WinDLL("kernel32")
    kernel.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    kernel.Process32FirstW.argtypes = kernel.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(Entry)]
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    snapshot = kernel.CreateToolhelp32Snapshot(2, 0)
    entry = Entry(size=ctypes.sizeof(Entry))
    found = {}
    ok = kernel.Process32FirstW(snapshot, ctypes.byref(entry))
    while ok:
        found[entry.pid] = entry.parent
        ok = kernel.Process32NextW(snapshot, ctypes.byref(entry))
    kernel.CloseHandle(snapshot)
    return found


def descends(pid, root, tree):
    seen = set()
    while pid and pid not in seen and pid in tree:
        if pid == root:
            return True
        seen.add(pid)
        pid = tree[pid]
    return False


def transcript(root):
    tree = parents()
    found = []
    for lock in SESSIONS.glob("*.lock"):
        try:
            pid = json.loads(lock.read_text(encoding="utf-8"))["pid"]
        except (OSError, ValueError, KeyError):
            continue
        path = lock.with_suffix(".jsonl")
        try:
            meta = json.loads(lock.with_suffix(".json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if meta.get("parent_session_id"):  # a running subagent has its own, newer session
            continue
        if path.is_file() and descends(pid, root, tree):
            found.append(path)
    return max(found, key=lambda p: p.stat().st_mtime, default=None)


def workers(path):
    calls = {}
    for record in records(path):
        kind = record.get("kind")
        if kind == "Prompt":  # a new prompt means an unanswered call was cancelled
            for call in calls.values():
                call["done"] = True
            continue
        data = record.get("data")
        for part in (data.get("content") or []) if isinstance(data, dict) else []:
            value = part.get("data")
            if not isinstance(value, dict):
                continue
            if part.get("kind") == "toolUse" and value.get("name") in TOOLS:
                stages = (value.get("input") or {}).get("stages") or []
                names = [s.get("name") or s.get("role") for s in stages if isinstance(s, dict)]
                calls[value.get("toolUseId")] = {"names": [n for n in names if n], "done": False}
            elif part.get("kind") == "toolResult" and value.get("toolUseId") in calls:
                calls[value["toolUseId"]]["done"] = True
    result = {}
    for call in calls.values():
        for name in call["names"]:
            result[name] = {"id": f"kiro-{name}", "name": name,
                            "status": "done" if call["done"] else "working", "since": None}
    return sorted(result.values(), key=lambda w: w["status"] != "working")


def records(path):
    """Parsed transcript lines. Big lines that cannot matter (images, other results) are skipped unparsed."""
    calls = []
    child = None
    with path.open("rb") as file:
        for line in file:
            head = line[:60]
            if b'"ToolResults"' in head:
                if child is None and not any(call in line for call in calls):
                    continue
            try:
                record = json.loads(line)
            except ValueError:
                continue
            for part in parts(record):
                value = part.get("data")
                if part.get("kind") == "toolUse" and value.get("name") in TOOLS:
                    calls.append(str(value.get("toolUseId")).encode())
            yield record

def parts(record):
    data = record.get("data")
    return (data.get("content") or []) if isinstance(data, dict) else []


def view(parent, name):
    """The newest run of one subagent: its task, tool steps and replies."""
    expected = None
    for record in records(parent):
        for part in parts(record):
            value = part.get("data")
            if part.get("kind") == "toolUse" and value.get("name") in TOOLS:
                args = value.get("input") or {}
                for stage in args.get("stages") or []:
                    if stage.get("name") == name:
                        text = str(stage.get("prompt_template", "")).replace("{task}", str(args.get("task", "")))
                        expected = (" ".join(text.split()), str(args.get("task", "")))
    if expected is None:
        return {"task": None, "items": []}
    children = []
    for meta in SESSIONS.glob("*.json"):
        try:
            data = json.loads(meta.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        title = " ".join(str(data.get("title") or "").split()).rstrip(".")
        if data.get("parent_session_id") == parent.stem and title and expected[0].startswith(title):
            children.append(meta)
    items = []
    if children:
        child = max(children, key=lambda p: p.stat().st_mtime).with_suffix(".jsonl")
        for record in records(child):
            if record.get("kind") != "AssistantMessage":
                continue
            for part in parts(record):
                value = part.get("data")
                if part.get("kind") == "text" and str(value).strip():
                    items.append({"kind": "text", "text": str(value).strip()[:6000]})
                elif part.get("kind") == "toolUse":
                    args = value.get("input") or {}
                    note = args.get("__tool_use_purpose") or args.get("path") or args.get("pattern") or ""
                    items.append({"kind": "tool", "text": (str(value.get("name")) + "  " + str(note)).strip()[:300]})
    return {"task": expected[1][:2000], "items": items[-80:]}


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    path = transcript(int(sys.argv[1]))
    if path is None:
        sys.exit(1)
    if len(sys.argv) > 2:
        result = view(path, sys.argv[2])
        result["agents"] = workers(path)
        states = {w["name"]: w["status"] for w in result["agents"]}
        result["status"] = states.get(sys.argv[2], "idle")
        print(json.dumps(result))
    else:
        print(json.dumps(workers(path)))
