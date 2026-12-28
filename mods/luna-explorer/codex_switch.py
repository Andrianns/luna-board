"""Select an existing thread in the visible Codex subagent picker."""

import json
import re
import subprocess
import sys
import time

from codex_workers import binding_path, read_workers


ROW = re.compile(
    r"^\s*([›❯>])?\s*(\d+)\.\s+.*?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\b",
    re.I,
)
EMPTY_PROMPT = re.compile(r"^\s*[›❯>]\s*(?:Ask Codex to do anything)?\s*$")
SUBAGENT_COMMAND = re.compile(r"^\s*[›❯>]\s*/subagents\s*$")


def hc(*args):
    return subprocess.run(
        ["hc", *args], capture_output=True, encoding="utf-8", errors="replace",
        check=True, timeout=2,
    ).stdout


def snapshot(terminal):
    state = json.loads(hc("get", terminal, "--json"))
    # get.screen describes the terminal mode, not the text painted on it.
    visible = json.loads(hc("read", terminal, "--json", "--lines", "0"))
    return state.get("status") or {}, visible.get("text") or ""


def composer_screen(screen):
    if not re.search(r"^\s*Group:\s+[^│\n]+│", screen, re.M):
        return screen
    return "\n".join(line.partition("│")[2] if "│" in line else line for line in screen.splitlines())


def last_prompt(screen):
    return next((line for line in reversed(composer_screen(screen).splitlines())
                 if line.lstrip().startswith(("›", "❯", ">"))), "")


def picker(screen):
    screen = composer_screen(screen)
    if "Select an agent to watch." not in screen or "enter select" not in screen.lower():
        return {}
    return {
        row[3].lower(): (int(row[2]), bool(row[1]), "(current)" in line)
        for line in screen.splitlines()
        if (row := ROW.match(line))
    }


def wait_for_picker(terminal, selected=None):
    until = time.monotonic() + 2
    while time.monotonic() < until:
        _, screen = snapshot(terminal)
        rows = picker(screen)
        if rows and (selected is None or rows.get(selected, (0, False))[1]):
            return rows
        time.sleep(0.09)
    return {}


def open_picker(terminal, status, screen):
    if status.get("state") not in {"idle", "done"} or not EMPTY_PROMPT.fullmatch(last_prompt(screen)):
        return {}
    if "Group:" in screen and re.search(r"^.*esc back.*│", screen, re.M):
        hc("keys", terminal, "esc")
        _, screen = snapshot(terminal)
        if not EMPTY_PROMPT.fullmatch(last_prompt(screen)):
            return {}
    hc("keys", terminal, "/", *"subagents")
    until = time.monotonic() + 1.5
    while time.monotonic() < until:
        _, screen = snapshot(terminal)
        if SUBAGENT_COMMAND.fullmatch(last_prompt(screen)):
            hc("keys", terminal, "enter")
            return wait_for_picker(terminal)
        time.sleep(0.09)
    return {}


def switch(terminal, child):
    if child == "main":
        child = json.loads(binding_path(terminal).read_text(encoding="utf-8"))
    elif not any(worker["id"] == child for worker in (read_workers(terminal) or [])):
        return "Thread worker ini tidak ditemukan di sesi Codex yang dipilih."
    status, screen = snapshot(terminal)
    if status.get("app") != "codex":
        return "Terminal itu belum membuka Codex."

    rows = picker(screen)
    if not rows:
        if status.get("state") not in {"idle", "done"} or not EMPTY_PROMPT.fullmatch(last_prompt(screen)):
            return "Tunggu sampai Codex siap dan kolom input kosong, atau buka /subagents di terminal dulu."
        rows = open_picker(terminal, status, screen)

    target = rows.get(child.lower())
    selected = next((row for row in rows.values() if row[1]), None)
    if target is None or selected is None:
        return "Pilih thread lewat menu /subagents. Luna tidak bisa mengenali pilihannya."
    if target[2]:
        hc("keys", terminal, "esc")
        return None
    difference = target[0] - selected[0]
    if difference:
        hc("keys", terminal, *([("down" if difference > 0 else "up")] * abs(difference)))
        rows = wait_for_picker(terminal, child.lower())
    if not rows.get(child.lower(), (0, False))[1]:
        return "Worker belum tersorot di menu Codex. Pilih thread-nya secara manual."
    hc("keys", terminal, "enter")
    return None


if __name__ == "__main__":
    try:
        error = switch(*sys.argv[1:3])
    except (OSError, ValueError, subprocess.SubprocessError):
        error = "Luna tidak bisa membuka thread Codex di terminal ini."
    print(json.dumps({"error": error}))
