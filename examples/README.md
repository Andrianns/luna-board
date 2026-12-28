# Optional Codex worker setup

The Luna layout works without hooks. Codex worker monitoring additionally needs to link each Herdr terminal to its corresponding Codex thread, which a session hook can do automatically.

1. Install Luna and confirm Python is available from Herdr.
2. Review `mods/luna-explorer/subagent_hook.py`. It reads hook events from standard input, stores only the worker identifiers, labels, status, and timestamps in Herdr's local data directory, and exits. It does not make network requests.
3. For automatic bindings, merge the entries from [codex-hooks.example.json](codex-hooks.example.json) into the existing `hooks` object in `$CODEX_HOME/hooks.json` or `~/.codex/hooks.json`. Replace every `<PYTHON>` with `python` (Windows) or `python3` (macOS/Linux); replace `<HERDR_APP_HOME>` with the actual app-home path. Use forward slashes in Windows paths. Do not replace unrelated hooks.
4. Review the hooks in Codex using `/hooks`. Trust only the hooks you choose to run, then open or resume a Codex session in Herdr.

For a one-time binding instead, ask Codex from **inside the terminal you want to monitor** to run its installed helper using `--bind-current`. The helper requires both `HC_TERMINAL_ID` and `CODEX_THREAD_ID` from the active Codex tool environment:

```bash
python3 -B "$HOME/.config/herdr-app/mods/luna-explorer/codex_workers.py" --bind-current
```

```powershell
python -B "$env:USERPROFILE/.config/herdr-app/mods/luna-explorer/codex_workers.py" --bind-current
```

Adjust the app-home path if `HERDR_APP_HOME` is set. If a session moves to another terminal without hooks, bind it again from that terminal.
