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
| Typography | Install IBM Plex Mono and JetBrains Mono separately for the pictured look. |
| Worker monitors and local usage helpers | Python 3.10+ on `PATH` as `python` on Windows or `python3` on macOS/Linux. Install and sign in to the provider CLI you use. |
| Codex workers | A local Herdr terminal running Codex, the Codex local SQLite history used by current CLI releases, and a valid terminal binding. See the [optional hook setup](examples/README.md). |
| Kiro workers | A local Kiro CLI with a discoverable running session and its native transcript. The live board was built against Kiro on Windows. |
| Skillshare | [Skillshare](https://github.com/runkids/skillshare) installed separately. Windows may need Git for Windows for the panel's shell jobs. |

Luna calls local tools through Herdr. It uses `hc` to read terminals and switch native Codex threads, `codex login status` to check sign-in, and `kiro-cli whoami` for the Kiro account type. The Kiro quota card may briefly start a separate Kiro terminal and run `/usage`. Codex worker and quota helpers read local history and rate-limit fields. The board also reads `~/.codex/auth.json` on your computer to show the signed-in Codex name, email and plan; tokens are never displayed, stored or sent. Account details appear only after you sign in, and none are stored in this repository. Skillshare reads its own inventory and can fetch, install, update, pull, and sync resources when its corresponding controls are used. Kiro needs its normal service connection, and Skillshare can check upstream release information.

Only layout code, assets, and setup instructions live in this repository. Running terminals, provider conversations and credentials, local paths, install records, and the contents managed by Skillshare are not transferred by installing Luna.

## Updates

Installing a layout copies files into the Herdr app home. It does not create a background sync or change the Skillshare source. Pull changes in this repository, then ask your agent to update the installed Luna files after comparing them with any local edits.

See [RECIPE.md](RECIPE.md) for the gallery brief and [NOTICE](NOTICE) for bundled component credits.
