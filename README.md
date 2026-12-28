# Luna Board for Herdr

Luna is a terminal-first dashboard with a workspace explorer, live subagent monitors, a Jakarta clock, provider usage, and a Skillshare panel.

![Luna Board in Herdr](preview.png)

The preview uses sample agents and tasks.

## Install on another computer

1. Install [Herdr](https://herdr.dev/) and open it once to create its app home.
2. Paste this into an agent running in Herdr:

   ```text
   Read ~/.config/herdr-app/AGENTS.md, then add this layout: https://github.com/Andrianns/luna-board
   ```

3. To switch later, run `herdr-app do layout.switch --name luna-board` or pick **Luna Board** in the layout picker.

## Full setup on a new computer (agent instructions)

When asked to add this layout, also do the following, in order. Skip anything already installed. Before installing software, list what will be installed and get the user's go-ahead.

1. **Tools.** On Windows use `winget install --id Git.Git -e` and `winget install --id Python.Python.3.12 -e`. Open a new terminal afterwards and confirm `python --version`.
2. **Skillshare.** Windows: `irm https://raw.githubusercontent.com/runkids/skillshare/main/install.ps1 | iex`. Other systems: follow https://github.com/runkids/skillshare.
3. **Fonts.** Nothing to install: IBM Plex Mono ships in `mods/luna-board/fonts/` and JetBrains Mono ships with Herdr. Copy the `fonts/` folder with the mod.
4. **Layout.** Copy, check and switch as described in the installation notes below.
5. **Provider CLIs.** Ask which of Kiro, Codex and Claude Code the user wants and install them using each vendor's official instructions. The user signs in themselves (`kiro-cli login`, `codex login`, `claude`). Never ask for or copy credentials.
6. **Skills** from https://github.com/Andrianns/skillsku. That repository is private, so first have the user sign in to GitHub with access to it (`winget install --id GitHub.cli -e`, then the user runs `gh auth login` and `gh auth setup-git`). Name only the targets the user chose:
   `skillshare init --remote https://github.com/Andrianns/skillsku.git -t "kiro,codex,claude" --no-copy --no-skill`
   then `skillshare sync --dry-run`, review it, and `skillshare sync`. If Skillshare is already configured, stop and ask before changing its source or remote; existing skills with the same name can be replaced.
7. **Agents.** For each installed CLI create one agent if it does not exist, for example:
   `herdr-app do space.new --name Kiro --argv '["kiro-cli"]' --focus false`
   `herdr-app do space.new --name Codex --argv '["codex"]' --focus false`
   Leave any sign-in or workspace-trust prompt for the user to answer.
8. **Workers.** Luna lists a session's subagents. To add a saved Kiro worker, ask for a name and project folder, then create `~/.kiro/agents/<name>.json` with `name`, `description`, a `prompt` naming that folder, `"tools": ["*"]` and `"allowedTools": ["read", "grep", "glob"]`. Do not overwrite an existing file.
9. Report what was installed, what was skipped and what still needs the user.

### Installation notes for the agent

Follow the installed Herdr app's `AGENTS.md` and review this package before copying. Use the current Herdr app home, which defaults to `~/.config/herdr-app` and can be overridden with `HERDR_APP_HOME`.

- Copy `layouts/luna-board.json`, `themes/luna-board.json`, and the required `mods/` folders into the matching app home locations. Keep all installed layouts, keys, settings, and state. On a name collision, follow Herdr's naming guidance and update references together. Reuse an existing compatible `mods/skillshare` rather than replacing it.
- Leave the repository's documentation, preview image, licenses, and optional examples in the checkout. Report the provider commands, file reads, and network-capable behavior listed below before installing.
- Check the layout's mods with `herdr-app check <mod folder>`. Switch to `luna-board` after the checks pass. No global keybinding changes are needed.
- If the user wants Codex tracking on new sessions, offer the separate hook setup in [examples/README.md](examples/README.md). Herdr can show the dashboard without modifying any provider hooks.

## Requirements and data

| Feature | Requirement |
| --- | --- |
| Main layout | Herdr desktop with its installed built-in mods, checked on 0.1.21. |
| Typography | IBM Plex Mono is bundled (OFL, see `mods/luna-board/fonts/OFL.txt`); JetBrains Mono ships with Herdr. |
| Worker monitors and local usage helpers | Python 3.10+ on `PATH` as `python` on Windows or `python3` on macOS/Linux. Install and sign in to the provider CLI you use. |
| Codex workers | A local Herdr terminal running Codex, the Codex local SQLite history used by current CLI releases, and a valid terminal binding. See the [optional hook setup](examples/README.md). |
| Kiro workers | A local Kiro CLI with a discoverable running session and its native transcript. The live board was built against Kiro on Windows. |
| Skillshare | [Skillshare](https://github.com/runkids/skillshare) installed separately. Windows may need Git for Windows for the panel's shell jobs. |

Luna calls local tools through Herdr. It uses `hc` to read terminals and switch native Codex threads, `codex login status` to check sign-in, and `kiro-cli whoami` for the Kiro account type. The Kiro quota card may briefly start a separate Kiro terminal and run `/usage`. Codex worker and quota helpers read local history and rate-limit fields. The board also reads `~/.codex/auth.json` on your computer to show the signed-in Codex name, email and plan; tokens are never displayed, stored or sent. Account details appear only after you sign in, and none are stored in this repository. Skillshare reads its own inventory and can fetch, install, update, pull, and sync resources when its corresponding controls are used. Kiro needs its normal service connection, and Skillshare can check upstream release information.

Only layout code, assets, and setup instructions live in this repository. Running terminals, provider conversations and credentials, local paths, install records, and the contents managed by Skillshare are not transferred by installing Luna.

## Updates

Installing a layout copies files into the Herdr app home. It does not create a background sync or change the Skillshare source. Pull changes in this repository, then ask your agent to update the installed Luna files after comparing them with any local edits.

See [RECIPE.md](RECIPE.md) for the gallery brief and [NOTICE](NOTICE) for bundled component credits.
