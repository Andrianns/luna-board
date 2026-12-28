"""Read the Codex account summary and the latest recorded usage."""

import base64
import binascii
import json
import os
from pathlib import Path
import sys


def read_account(codex):
    try:
        auth = json.loads((codex / "auth.json").read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        return {"state": "signed-out"}

    tokens = auth.get("tokens") or {}
    token = tokens.get("id_token")
    if not token:
        if not (auth.get("OPENAI_API_KEY") or tokens.get("access_token")):
            return {"state": "signed-out"}
        return {
            "state": "ok",
            "name": "API key" if auth.get("OPENAI_API_KEY") else "ChatGPT",
            "email": "—",
            "plan": auth.get("auth_mode") or "—",
        }

    try:
        payload = token.split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
        plan = (claims.get("https://api.openai.com/auth") or {}).get("chatgpt_plan_type")
    except (IndexError, AttributeError, TypeError, ValueError, binascii.Error):
        return {"state": "error", "error": "Invalid Codex account metadata."}
    return {
        "state": "ok",
        "name": claims.get("name") or "ChatGPT",
        "email": claims.get("email") or "—",
        "plan": f"ChatGPT {plan or auth.get('auth_mode') or ''}".strip(),
    }


def read_usage(codex):
    sessions = codex / "sessions"
    if not sessions.exists():
        return {"state": "none"}

    files = []
    for path in sessions.rglob("*.jsonl"):
        try:
            files.append((path.stat().st_mtime_ns, path))
        except FileNotFoundError:
            continue

    for _, path in sorted(files, reverse=True):
        latest = None
        try:
            with path.open("r", encoding="utf-8", errors="replace") as stream:
                for line in stream:
                    if '"rate_limits"' not in line:
                        continue
                    try:
                        event = json.loads(line)
                        payload = event.get("payload") or {}
                        limits = payload.get("rate_limits") or (payload.get("info") or {}).get("rate_limits")
                    except (AttributeError, ValueError):
                        continue
                    if isinstance(limits, dict) and limits:
                        latest = {"state": "ok", "limits": limits, "at": event.get("timestamp")}
        except FileNotFoundError:
            continue
        if latest:
            return latest
    return {"state": "none"}


if __name__ == "__main__":
    codex = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex").expanduser()
    reader = {"account": read_account, "usage": read_usage}[sys.argv[1]]
    try:
        print(json.dumps(reader(codex)))
    except (OSError, ValueError, AttributeError):
        print(json.dumps({"state": "error", "error": "Invalid or unreadable Codex data."}))
