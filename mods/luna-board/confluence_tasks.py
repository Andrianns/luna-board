"""Read assigned review tasks from the locally configured Confluence MCP."""
import json
import os
from pathlib import Path
from queue import Empty, Queue
import shutil
import subprocess
import sys
from threading import Thread
import time
import tomllib
from urllib.parse import urlsplit

SERVER = "mcp_confulence_bri"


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


if __name__ == "__main__":
    try:
        print(json.dumps(call(Path(sys.argv[1]), "--details" in sys.argv[2:])))
    except (Empty, TimeoutError):
        print(json.dumps({"error": "MCP Confluence belum merespons. Cek koneksi ke Confluence."}))
    except (KeyError, TypeError, OSError, json.JSONDecodeError):
        print(json.dumps({"error": "MCP Confluence tidak mengembalikan daftar tugas."}))
    except ValueError as error:
        print(json.dumps({"error": str(error)}))
