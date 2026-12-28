"""Read assigned review tasks from the locally configured Confluence MCP."""
import json
import re
import os
from pathlib import Path
from queue import Empty, Queue
import shutil
import subprocess
import sys
import tempfile
from threading import Thread
import time
import tomllib
from hashlib import sha256
from urllib.parse import urlsplit

SERVER = "mcp_confulence_bri"
# ponytail: the MCP sends no created date, so a page's year comes from its Confluence id, which only
# grows. Checked with CQL: the last 2025 "Hasil Code Review" page is 1490465464 and the first 2026
# one is 1519927381. Upgrade path: have the MCP return each page's created date. Keep in sync with
# FIRST_2026_PAGE in mods/luna-review-summary/monitoring.js.
FIRST_2026_PAGE = 1519927381
YEARS = ("2026", "older", "")


def page_year(page):
    match = re.search(r"/pages/(\d+)", page.get("url") or "")
    return "" if not match else "2026" if int(match.group(1)) >= FIRST_2026_PAGE else "older"


def mcp_process(app_home):
    profile_path = app_home / "data" / "skillsku-mcp" / "local.json"
    try:
        profile = json.loads(profile_path.read_text(encoding="utf-8"))["servers"][SERVER]
    except (FileNotFoundError, KeyError):
        profile = {}
    suffix = ".exe" if os.name == "nt" else ""
    native = Path.home() / "BRINDS" / "mcp" / "mcp-confluence-go" / "bin" / ("mcp-confluence-go" + suffix)
    if native.is_file() and profile.get("env"):
        return [str(native)], None, {**os.environ, **profile["env"], "CONFLUENCE_READ_ONLY": "true"}
    codex_home = Path(os.environ.get("CODEX_HOME") or (Path.home() / ".codex"))
    try:
        config = tomllib.loads((codex_home / "config.toml").read_text(encoding="utf-8"))["mcp_servers"][SERVER]
    except (FileNotFoundError, KeyError):
        raise ValueError("MCP Confluence belum dikonfigurasi di PC ini.") from None
    if not config.get("command") or config.get("enabled") is False:
        raise ValueError("MCP Confluence belum aktif di PC ini.")
    command = shutil.which(config["command"])
    if command is None:
        installed = Path.home() / ".local" / "bin" / (config["command"] + suffix)
        if not installed.is_file():
            raise ValueError("Launcher MCP Confluence tidak ditemukan.")
        command = str(installed)
    return [command, *config.get("args", [])], config.get("cwd"), {**os.environ, **config.get("env", {})}


def call(app_home, include_details=False):
    command, cwd, env = mcp_process(app_home)
    with subprocess.Popen(command, cwd=cwd, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, text=True, encoding="utf-8") as child:
        replies = Queue()
        deadline = time.monotonic() + (115 if include_details else 40)

        def read_replies():
            try:
                for line in child.stdout:
                    replies.put(line)
            finally:
                replies.put(None)

        Thread(target=read_replies, daemon=True).start()

        def send(method, params, request_id=None):
            message = {"jsonrpc": "2.0", "method": method, "params": params}
            if request_id is not None:
                message["id"] = request_id
            child.stdin.write(json.dumps(message) + "\n")
            child.stdin.flush()
            if request_id is None:
                return None
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError()
                line = replies.get(timeout=remaining)
                if line is None:
                    raise OSError("MCP exited")
                reply = json.loads(line)
                if reply.get("id") == request_id:
                    return reply

        try:
            ready = send("initialize", {"protocolVersion": "2024-11-05", "capabilities": {},
                                         "clientInfo": {"name": "Luna Boards", "version": "1.0"}}, 1)
            if "result" not in ready:
                raise ValueError("MCP Confluence gagal memulai sesi.")
            send("notifications/initialized", {})
            response = send("tools/call", {
                "name": "confluence_review_summary",
                "arguments": {"include_details": include_details},
            }, 2)
            result = response.get("result", {})
            content = next((item.get("text", "") for item in result.get("content", [])
                            if item.get("type") == "text"), "")
            if not result or result.get("isError"):
                failure = str(response.get("error", {}).get("message", "")) + " " + content
                if any(word in failure.lower() for word in ("not found", "unknown tool", "not registered")):
                    raise ValueError("MCP Confluence perlu versi yang mendukung tugas review.")
                raise ValueError("MCP Confluence gagal membaca tugas. Periksa koneksi dan login Confluence.")
            data = result.get("structuredContent") or json.loads(content)
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    child.kill()

    details = data.get("details")
    if details is not None:
        for key in ("anomalies", "pages"):
            for row in details.get(key) or []:
                link = urlsplit(row.get("url") or "")
                if link.scheme not in ("https", "http") or not link.hostname or link.username or link.password:
                    row["url"] = None
    return data


def summary(app_home, include_details, refresh):
    if not include_details:
        return call(app_home)
    profile = sha256(str(app_home.resolve()).encode()).hexdigest()[:20]
    snapshot = Path(tempfile.gettempdir()) / ("luna-review-" + profile + ".json")
    if not refresh:
        try:
            if time.time() - snapshot.stat().st_mtime < 240:
                return json.loads(snapshot.read_text(encoding="utf-8"))
        except (FileNotFoundError, json.JSONDecodeError):
            pass
    data = call(app_home, True)
    data["checkedAt"] = int(time.time() * 1000)
    # The detailed snapshot stays in the OS temp folder and is replaced atomically.
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=snapshot.parent, delete=False) as temp:
        json.dump(data, temp)
    staged = Path(temp.name)
    try:
        staged.replace(snapshot)
    finally:
        staged.unlink(missing_ok=True)
    return data


def board_counts(data, year=""):
    """Card numbers per NCM page that lists me: one checked feature means I reviewed it."""
    def n(value):
        return value if type(value) is int and value >= 0 else 0
    mine = [page for page in data["details"].get("pages") or []
            if page.get("personal") and (not year or page_year(page) == year)]
    done = [page for page in mine if n(page.get("personalChecked")) > 0]
    rest = [page for page in mine if n(page.get("personalChecked")) == 0]
    quiet = [page for page in rest if page.get("reviewerChecked") == 0]
    ready = sum(1 for page in quiet if page.get("backendResult") == "absent")
    by_others = sum(1 for page in rest if n(page.get("reviewerChecked")) > 0)
    be_only = sum(1 for page in quiet if page.get("backendResult") == "present")
    return {
        # The MCP's own total counts every year; per-year totals are what was read.
        "total": data.get("total") if not year else len(mine),
        "read": len(mine),
        "done": len(done),
        "partial": sum(1 for page in done if n(page.get("personalChecked")) < n(page.get("personalTotal"))),
        # Ready: nobody checked anything and the BE result is still empty.
        "ready": ready,
        "byOthers": by_others,
        "beOnly": be_only,
        # Untouched by me but the page's checkboxes or BE result could not be read.
        "unverified": len(rest) - ready - by_others - be_only,
        "checked": sum(n(page.get("personalChecked")) for page in mine),
        "totalChecks": sum(n(page.get("personalTotal")) for page in mine),
    }


def ready_snapshot(data):
    counts = data["details"].get("statusCounts") or {}
    ready, verified, candidates = (counts.get(key) for key in ("ready", "readyVerified", "readyCandidates"))
    boards = {year: board_counts(data, year) for year in YEARS}
    board = boards["2026"]
    if not all(type(value) is int and value >= 0 for value in (ready, verified, candidates)):
        return {"ready": None, "coverage": None, "checkedAt": data.get("checkedAt"), "board": board, "boards": boards}
    return {
        "ready": ready,
        "checkedAt": data["checkedAt"],
        "coverage": {"complete": verified == candidates, "scannedPages": verified, "totalPages": candidates},
        "board": board,
        "boards": boards,
    }


if __name__ == "__main__":
    try:
        flags = sys.argv[2:]
        warm = "--warm-details" in flags
        data = summary(Path(sys.argv[1]), warm or "--details" in flags, "--refresh" in flags)
        if warm:
            data = ready_snapshot(data)
        elif "--details" in flags:
            data["readySnapshot"] = ready_snapshot(data)
        print(json.dumps(data))
    except (Empty, TimeoutError):
        print(json.dumps({"error": "MCP Confluence belum merespons. Cek koneksi ke Confluence."}))
    except (KeyError, TypeError, OSError, json.JSONDecodeError):
        print(json.dumps({"error": "MCP Confluence tidak mengembalikan daftar tugas."}))
    except ValueError as error:
        print(json.dumps({"error": str(error)}))
