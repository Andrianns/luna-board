"""Two-way sync between this Herdr home and the Luna Board repository.

sync.py preview|apply <herdr home> [digest] [remote|local]

Each file is compared three ways: the last synced version (base), this computer and GitHub.
Only one side changed: that side wins. Both changed: merged, or reported as a conflict.
A private clone lives in <home>/data/luna-board-sync/checkout.
"""

from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

ORIGIN = "https://github.com/Andrianns/luna-board.git"
TEXT = {".json", ".js", ".py", ".svg", ".txt"}
BINARY = {".ttf", ".otf", ".png"}
SKIP_FILES = {"gpui-kit.d.ts", "herdr.d.ts", "jsconfig.json"}
SKIP_MODS = {"luna-panel", "luna-delegate"}  # old local leftovers
LAYOUT, THEME = "layouts/luna-board.json", "themes/luna-board.json"
ALIASES = {LAYOUT: "layouts/luna.json", THEME: "themes/luna.json"}
LOCAL_KEYS = ("title", "theme", "preview", "cloned_from")  # differ per computer


def run(args, cwd=None, code=(0,), binary=False, timeout=60):
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "Never"}
    result = subprocess.run(args, cwd=cwd, capture_output=True, env=env, timeout=timeout)
    if result.returncode not in code:
        message = (result.stderr or result.stdout).decode("utf-8", "replace").strip()
        raise ValueError(message or f"{args[0]} gagal.")
    return result.stdout if binary else result.stdout.decode("utf-8", "replace")


def git(repo, *args, **options):
    return run(["git", "-C", str(repo), "-c", "core.autocrlf=false", *args], **options)


def is_text(name):
    return Path(name).suffix in TEXT


def canon(name, data):
    """The form two versions are compared in."""
    if data is None or not is_text(name):
        return data
    text = data.decode("utf-8-sig").replace("\r\n", "\n").rstrip()
    if name in ALIASES:
        value = json.loads(text)
        if name == LAYOUT:
            for key in LOCAL_KEYS:
                value.pop(key, None)
        text = json.dumps(value, sort_keys=True)
    return text.encode()


def owned(name):
    if name in ALIASES:
        return True
    parts = name.split("/")
    return (len(parts) >= 3 and parts[0] == "mods" and parts[1].startswith("luna-")
            and parts[1] not in SKIP_MODS and parts[-1] not in SKIP_FILES
            and "__pycache__" not in parts and ".." not in parts
            and Path(name).suffix in TEXT | BINARY)


def home_path(home, name):
    primary = home / name
    if name in ALIASES and not primary.is_file() and (home / ALIASES[name]).is_file():
        return home / ALIASES[name]
    return primary


def read(path):
    return path.read_bytes() if path.is_file() else None


def checkout(home):
    repo = home / "data" / "luna-board-sync" / "checkout"
    if not (repo / ".git").is_dir():
        repo.parent.mkdir(parents=True, exist_ok=True)
        run(["git", "-c", "core.autocrlf=false", "clone", "--quiet", ORIGIN, str(repo)], timeout=120)
    # This clone belongs to the sync alone, so it simply follows GitHub.
    git(repo, "fetch", "--quiet", "origin", "main")
    git(repo, "checkout", "--quiet", "-f", "-B", "main", "FETCH_HEAD")
    git(repo, "clean", "-fdq")
    return repo


def at_commit(repo, commit, name):
    if not git(repo, "ls-tree", commit, "--", name).strip():
        return None
    return git(repo, "show", f"{commit}:{name}", binary=True)


def base_of(repo, state, name, local):
    """Return (known, canonical base). Without a saved state, search the history."""
    if state:
        return True, canon(name, at_commit(repo, state, name))
    history = git(repo, "log", "--format=%H", "--", name).split()
    if local is None or not history:
        return True, None
    for commit in history:
        if canon(name, at_commit(repo, commit, name)) == local:
            return True, local  # an older published version: just behind
    return False, None


def merged(repo, name, base_commit, local, remote):
    if name in ALIASES or not is_text(name) or not base_commit or local is None or remote is None:
        return None
    base = at_commit(repo, base_commit, name)
    if base is None:
        return None
    with tempfile.TemporaryDirectory() as folder:
        paths = [Path(folder) / part for part in ("local", "base", "remote")]
        for path, data in zip(paths, (local, base, remote)):
            path.write_bytes(data.replace(b"\r\n", b"\n"))
        result = subprocess.run(["git", "merge-file", "-p", *map(str, paths)],
                                capture_output=True, timeout=20)
    return result.stdout if result.returncode == 0 else None


def plan(repo, home, state, prefer):
    names = {n for n in git(repo, "ls-files", "-z").split("\0") if n and owned(n)}
    if state:
        names |= {n for n in git(repo, "ls-tree", "-r", "--name-only", "-z", state).split("\0") if n and owned(n)}
    for folder in (home / "mods").glob("luna-*"):
        names |= {f.relative_to(home).as_posix() for f in folder.rglob("*")
                  if f.is_file() and owned(f.relative_to(home).as_posix())}
    names |= set(ALIASES)

    changes = []  # (name, direction, new content)
    for name in sorted(names):
        local = read(home_path(home, name))
        remote = read(repo / name)
        mine, theirs = canon(name, local), canon(name, remote)
        if mine == theirs:
            continue
        known, base = base_of(repo, state, name, mine)
        if known and mine == base:
            changes.append((name, "pull", remote))
        elif known and theirs == base:
            changes.append((name, "push", local))
        elif (text := merged(repo, name, state, local, remote)) is not None:
            changes.append((name, "merge", text))
        elif prefer in ("remote", "local"):
            changes.append((name, "pull" if prefer == "remote" else "push",
                            remote if prefer == "remote" else local))
        else:
            changes.append((name, "conflict", None))
    return changes


def for_repo(name, data):
    if data is None:
        return None
    if name == LAYOUT:
        value = json.loads(data.decode("utf-8-sig"))
        value.pop("cloned_from", None)
        value.update(title="Luna Board", theme="luna-board", preview="layouts/luna-board.png")
        return (json.dumps(value, indent=2, ensure_ascii=False) + "\n").encode()
    return data.replace(b"\r\n", b"\n") if is_text(name) else data


def for_home(name, data, current):
    if data is None or name != LAYOUT or current is None:
        return data
    value = json.loads(data.decode("utf-8-sig"))
    mine = json.loads(current.decode("utf-8-sig"))
    for key in LOCAL_KEYS:
        value.pop(key, None)
        if key in mine:
            value[key] = mine[key]
    return (json.dumps(value, indent=2, ensure_ascii=False) + "\n").encode()


def check_private(home, name, before, after):
    """Refuse to publish a new line that carries a personal path, an email or a token."""
    if after is None or not is_text(name):
        return
    old = set((before or b"").decode("utf-8-sig").splitlines())
    own = str(home.parent.parent).casefold().replace("\\", "/")
    for line in after.decode("utf-8-sig").splitlines():
        if line in old:
            continue
        flat = line.casefold().replace("\\", "/")
        if own in flat or re.search(
                r"[a-z]:/+users/+[a-z0-9]|[\w.+-]+@[\w-]+\.[a-z]{2,}|gh[pousr]_[a-z0-9]{20}|sk-[a-z0-9_-]{20}", flat):
            raise ValueError(f"{name}: ada path pribadi, email, atau token. Tidak dipush.")


def write(path, data):
    if data is None:
        path.unlink(missing_ok=True)
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + ".sync-tmp")
    temp.write_bytes(data)
    temp.replace(path)


def apply_to_home(home, changes, check):
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    backup = home / "data" / "luna-board-sync" / "backup" / stamp
    saved = []
    try:
        for name, direction, data in changes:
            if direction not in ("pull", "merge"):
                continue
            path = home_path(home, name)
            current = read(path)
            if current is not None:
                write(backup / name, current)
            saved.append((path, current))
            write(path, for_home(name, data, current))
        mods = sorted({n.split("/")[1] for n, d, _ in changes if d in ("pull", "merge") and n.startswith("mods/")})
        for mod in mods:
            if (home / "mods" / mod / "mod.json").is_file():
                check(home / "mods" / mod)
    except Exception:
        for path, current in saved:
            write(path, current)
        raise


def herdr_check(folder):
    run(["herdr-app", "check", str(folder)], timeout=40)


def publish(repo, home, changes):
    outgoing = [(n, d, c) for n, d, c in changes if d in ("push", "merge")]
    if not outgoing:
        return
    for name, _, data in outgoing:
        new = for_repo(name, data)
        check_private(home, name, read(repo / name), new)
        write(repo / name, new)
    git(repo, "add", "-A", "--", *[n for n, _, _ in outgoing])
    if not git(repo, "status", "--porcelain").strip():
        return
    account = json.loads(run(["gh", "api", "user"], timeout=20))
    login, uid = account["login"], account["id"]
    git(repo, "-c", f"user.name={login}", "-c", f"user.email={uid}+{login}@users.noreply.github.com",
        "commit", "--quiet", "-m", "Sync Luna Board")
    git(repo, "-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential",
        "push", "--quiet", "origin", "main", timeout=60)


def sync(action, home, digest="", prefer="", check=herdr_check):
    repo = checkout(home)
    state_file = home / "data" / "luna-board-sync" / "state.json"
    state = None
    if state_file.is_file():
        state = json.loads(state_file.read_text(encoding="utf-8")).get("commit")
        if state and subprocess.run(["git", "-C", str(repo), "cat-file", "-e", f"{state}^{{commit}}"],
                                    capture_output=True, timeout=20).returncode:
            state = None  # history was rewritten
    changes = plan(repo, home, state, prefer)
    head = git(repo, "rev-parse", "HEAD").strip()
    fingerprint = hashlib.sha256(json.dumps(
        [head, [(n, d, hashlib.sha256(c or b"").hexdigest()) for n, d, c in changes]]).encode()).hexdigest()

    def remember(commit):
        write(state_file, json.dumps({"commit": commit}).encode())

    if action == "preview":
        if not changes:
            remember(head)
        return {"changes": [{"path": n, "direction": d} for n, d, _ in changes],
                "digest": fingerprint, "commit": head[:7]}
    if digest != fingerprint:
        raise ValueError("Ada perubahan baru sejak dicek. Cek ulang dulu.")
    if any(d == "conflict" for _, d, _ in changes):
        raise ValueError("Pilih dulu versi untuk file yang bentrok.")
    # Publish first: if that fails, this computer stays untouched.
    publish(repo, home, changes)
    apply_to_home(home, changes, check)
    remember(git(repo, "rev-parse", "HEAD").strip())
    return {"done": True, "pulled": sum(d in ("pull", "merge") for _, d, _ in changes),
            "pushed": sum(d in ("push", "merge") for _, d, _ in changes)}


def main():
    action, home = sys.argv[1], Path(sys.argv[2]).resolve()
    if action not in ("preview", "apply"):
        raise ValueError("Aksi tidak dikenal.")
    digest = sys.argv[3] if len(sys.argv) > 3 else ""
    prefer = sys.argv[4] if len(sys.argv) > 4 else ""
    return sync(action, home, digest, prefer)


if __name__ == "__main__":
    try:
        print(json.dumps(main()))
    except (OSError, ValueError, KeyError, subprocess.TimeoutExpired) as error:
        print(json.dumps({"error": str(error)[:600]}))
