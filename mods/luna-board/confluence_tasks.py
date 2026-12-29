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


def known_roles(pages):
    """Name -> BE/FE from pages that label it; older pages without the column say Unknown."""
    roles = {}
    for page in pages:
        for box in [box for feature in page.get("features") or [] for box in feature]:
            if box.get("name") and box.get("role") in ("BE", "FE"):
                roles[box["name"]] = "Unknown" if roles.get(box["name"], box["role"]) != box["role"] else box["role"]
    return roles


def feature_counts(pages, me, roles):
    """My fitur boxes: a fitur is mine to do only while nobody with my role has checked it."""
    counts = {"mine": 0, "open": 0, "byOthers": 0, "duplicate": 0}
    role_of = lambda box: box.get("role") if box.get("role") in ("BE", "FE") else roles.get(box.get("name"), "Unknown")
    for page in pages:
        results = page.get("featureResults") or []
        for index, feature in enumerate(page.get("features") or []):
            # "Tidak ada pengembangan BE": no BE work in this fitur, so no BE box is owed.
            no_backend = index < len(results) and results[index] == "none"
            for box in [box for box in feature if box.get("name") == me]:
                if no_backend and role_of(box) == "BE":
                    continue
                same = [other for other in feature if role_of(other) == role_of(box)]
                checked = sum(1 for other in same if other.get("checked"))
                counts["mine" if box.get("checked") else "byOthers" if checked else "open"] += 1
                if checked > 1:
                    counts["duplicate"] += 1
    return counts


def covered_by_others(page, me, roles):
    """None of my fitur is open: someone with my role checked every fitur that lists me."""
    counts = feature_counts([page], me, roles)
    return bool(page.get("features")) and counts["open"] == 0 and counts["byOthers"] > 0


def nothing_owed(page, me, roles):
    """Every fitur listing me says there is no BE work."""
    counts = feature_counts([page], me, roles)
    return bool(page.get("features")) and not any(counts[key] for key in ("mine", "open", "byOthers"))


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
    roles = known_roles(data["details"].get("pages") or [])
    by_others = sum(1 for page in rest if covered_by_others(page, data.get("me"), roles))
    no_backend = sum(1 for page in rest if nothing_owed(page, data.get("me"), roles))
    # Same rule as the MCP's anomalies: BE result filled, no BE reviewer checked.
    anomalies = {row.get("url") for row in data["details"].get("anomalies") or []}
    be_only = sum(1 for page in mine if page.get("url") in anomalies)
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
        # Still on me: not checked by me and at least one fitur nobody with my role checked.
        "noBackend": no_backend,
        "todo": len(rest) - by_others - no_backend,
        "features": feature_counts(mine, data.get("me"), roles),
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
