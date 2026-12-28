"""Export reviewed changes to the portable Luna template without copying Herdr state."""

import argparse
import difflib
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import tempfile


ORIGINS = {
    "https://github.com/andrianns/luna-board",
    "git@github.com:andrianns/luna-board",
    "ssh://git@github.com/andrianns/luna-board",
}
TEXT = {".json", ".js", ".py", ".svg"}


def git(repo, *args, code=(0,)):
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "Never"}
    result = subprocess.run(["git", "-C", str(repo), *args], capture_output=True,
                            encoding="utf-8", errors="replace", env=env, timeout=25)
    if result.returncode not in code:
        raise ValueError((result.stderr or result.stdout).strip() or "Git command failed.")
    return result.stdout


def validate(repo):
    if Path(git(repo, "rev-parse", "--show-toplevel").strip()).resolve() != repo:
        raise ValueError("Pilih folder utama repo Luna Board.")
    for push in ((), ("--push",)):
        url = git(repo, "remote", "get-url", *push, "origin").strip().lower().removesuffix(".git")
        if url not in ORIGINS:
            raise ValueError("Remote origin bukan Andrianns/luna-board.")
    if git(repo, "branch", "--show-current").strip() != "main":
        raise ValueError("Checkout branch main terlebih dahulu.")


def source_file(home, name):
    primary = home / name
    aliases = {"layouts/luna-board.json": "layouts/luna.json", "themes/luna-board.json": "themes/luna.json"}
    return primary if primary.is_file() or name not in aliases else home / aliases[name]


def portable_text(source, home, name):
    if not source.exists():
        return None
    if source.is_symlink() or not source.resolve().is_relative_to(home) or not source.is_file():
        raise ValueError(f"Path di luar sumber Luna: {name}")
    text = source.read_text(encoding="utf-8-sig")
    if name == "layouts/luna-board.json":
        obj = json.loads(text)
        obj.pop("cloned_from", None)
        obj.pop("preview", None)
        obj.update(title="Luna Board", theme="luna-board")
        text = json.dumps(obj, indent=2, ensure_ascii=False) + "\n"
    return text


def owned(name):
    path = PurePosixPath(name)
    if name in {"layouts/luna-board.json", "themes/luna-board.json"}:
        return True
    return len(path.parts) >= 3 and path.parts[0] == "mods" and path.parts[1].startswith("luna-") and path.suffix in TEXT


def source_files(repo, home, baseline):
    names = {name for name in git(repo, "ls-files", "-z").split("\0") if owned(name)}
    names |= set(baseline)
    for folder in (home / "mods").glob("luna-*"):
        if folder.is_symlink() or not folder.is_dir():
            continue
        names |= {file.relative_to(home).as_posix() for file in folder.rglob("*")
                  if file.is_file() and owned(file.relative_to(home).as_posix())
                  and file.name not in {"gpui-kit.d.ts", "herdr.d.ts", "jsconfig.json"}}
    return {name: portable_text(source_file(home, name), home, name) for name in sorted(names)}


def baseline_file(home, repo):
    repo_key = hashlib.sha256(str(repo).encode()).hexdigest()[:16]
    return home / "data" / "luna-board-sync" / f"{repo_key}.json"


def atomic_write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", newline="\n",
                                     dir=path.parent, delete=False) as handle:
        temp = Path(handle.name)
        handle.write(text)
    try:
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def merge(repo, name, old, live, template):
    if template == old or template == live:
        return live
    if old is None or live is None or template is None:
        raise ValueError(f"Tinjau perubahan yang bertabrakan: {name}")
    with tempfile.TemporaryDirectory() as folder:
        paths = [Path(folder) / part for part in ("template", "baseline", "live")]
        for path, data in zip(paths, (template, old, live)):
            path.write_text(data, encoding="utf-8", newline="\n")
        patch = subprocess.run(["git", "-C", str(repo), "merge-file", "-p", *map(str, paths)],
                               capture_output=True, encoding="utf-8", timeout=15)
    if patch.returncode:
        raise ValueError(f"Tinjau perubahan yang bertabrakan: {name}")
    return patch.stdout


def check_added_lines(patch, home):
    for line in patch.splitlines():
        if not line.startswith("+") or line.startswith("+++"):
            continue
        normalized = line.casefold().replace("\\", "/")
        if (str(home).casefold().replace("\\", "/") in normalized or
            re.search(r"(?:[a-z]:/users/[^/]+|/users/[^/]+|/home/[^/]+|[\w.+-]+@[\w.-]+\.[a-z]{2,}|"
                      r"gh[pousr]_[a-z0-9]+|sk-[a-z0-9_-]{16,}|begin [a-z ]*private key)", normalized)):
            raise ValueError("Perubahan berisi pola path pribadi, email, atau token. Tinjau file di repo secara manual.")


def plan(repo, home, baseline):
    if git(repo, "status", "--porcelain").strip():
        raise ValueError("Repo masih punya perubahan lokal. Selesaikan perubahan itu sebelum sync.")
    current = source_files(repo, home, baseline)
    changes = {}
    diff = []
    for name, live in current.items():
        old = baseline.get(name)
        if live == old:
            continue
        path = repo / name
        if path.is_symlink() or not path.resolve().is_relative_to(repo):
            raise ValueError(f"Path template tidak aman: {name}")
        before = path.read_text(encoding="utf-8-sig") if path.is_file() else None
        after = merge(repo, name, old, live, before)
        if after == before:
            continue
        patch = "".join(difflib.unified_diff((before or "").splitlines(True), (after or "").splitlines(True),
                                            fromfile="a/" + name, tofile="b/" + name))
        check_added_lines(patch, home)
        changes[name] = after
        diff.append(patch)
    head = git(repo, "rev-parse", "HEAD").strip()
    digest = hashlib.sha256(json.dumps([head, current, changes], sort_keys=True).encode()).hexdigest()
    return current, changes, "".join(diff), digest


def push(repo):
    git(repo, "-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential",
        "push", "origin", "main")


def commit(repo):
    account = subprocess.run(["gh", "api", "user"], capture_output=True, encoding="utf-8", timeout=10)
    if account.returncode:
        raise ValueError("Login GitHub CLI terlebih dahulu: gh auth login.")
    user = json.loads(account.stdout)
    name, uid = user["login"], user["id"]
    git(repo, "-c", f"user.name={name}", "-c", f"user.email={uid}+{name}@users.noreply.github.com",
        "commit", "-m", "Sync Luna Board layout")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["preview", "publish", "retry"])
    parser.add_argument("repo", type=Path)
    parser.add_argument("home", type=Path)
    parser.add_argument("digest", nargs="?")
    args = parser.parse_args()
    repo, home = args.repo.resolve(), args.home.resolve()
    validate(repo)
    manifest = baseline_file(home, repo)
    pending_file = manifest.with_suffix(".pending")
    if args.action == "retry":
        if git(repo, "status", "--porcelain").strip():
            raise ValueError("Repo berubah setelah commit. Tinjau dahulu sebelum push.")
        if not pending_file.is_file() or pending_file.read_text(encoding="utf-8").strip() != args.digest:
            raise ValueError("Tidak ada commit sync yang menunggu untuk dipush.")
        if git(repo, "rev-parse", "HEAD").strip() != args.digest:
            raise ValueError("Commit berubah. Tinjau sync lagi.")
        try:
            push(repo)
        except (ValueError, subprocess.TimeoutExpired) as error:
            return {"pending": args.digest, "error": str(error)}
        pending_file.unlink(missing_ok=True)
        return {"published": args.digest[:7]}
    if pending_file.is_file():
        return {"pending": pending_file.read_text(encoding="utf-8").strip()}
    if not manifest.exists():
        if args.action != "preview":
            raise ValueError("Buat titik awal sync dulu.")
        current = source_files(repo, home, {})
        atomic_write(manifest, json.dumps(current, ensure_ascii=False))
        return {"initialized": True}

    baseline = json.loads(manifest.read_text(encoding="utf-8"))
    current, changes, diff, digest = plan(repo, home, baseline)
    if args.action == "preview":
        return {"paths": list(changes), "diff": diff[:18000], "truncated": len(diff) > 18000, "digest": digest}
    if args.digest != digest or not changes or len(diff) > 18000:
        raise ValueError("Perubahan tidak sama dengan preview atau terlalu besar. Tinjau ulang sebelum push.")
    account = subprocess.run(["gh", "auth", "status"], capture_output=True, encoding="utf-8", timeout=10)
    if account.returncode:
        raise ValueError("Login GitHub CLI terlebih dahulu: gh auth login.")
    for name, text in changes.items():
        destination = repo / name
        if text is None:
            destination.unlink()
        else:
            atomic_write(destination, text)
    git(repo, "add", "--", *changes)
    git(repo, "diff", "--cached", "--check")
    commit(repo)
    new_head = git(repo, "rev-parse", "HEAD").strip()
    atomic_write(manifest, json.dumps(current, ensure_ascii=False))
    atomic_write(pending_file, new_head + "\n")
    try:
        push(repo)
    except (ValueError, subprocess.TimeoutExpired) as error:
        return {"pending": new_head, "error": str(error)}
    pending_file.unlink(missing_ok=True)
    return {"published": new_head[:7]}


if __name__ == "__main__":
    try:
        print(json.dumps(main()))
    except (OSError, ValueError, subprocess.TimeoutExpired) as error:
        print(json.dumps({"error": str(error)}))
