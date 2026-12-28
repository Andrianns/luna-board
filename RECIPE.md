# Luna Board

Luna Board keeps the current coding session at the center of a square-corner charcoal dashboard. Agents and workers sit on the left, while a retro clock and live account, usage, and worker cards sit to the right. Lime edges tie the dashboard together.

![Luna Board](preview.png)

## What you see

- A 268 px left sidebar. The top and foot keep Herdr's familiar workspace controls. The explorer in between lists agent spaces first and the current session's workers second.
- A 46 px top bar with the current space's tabs, followed by **Boards** and **Skillshare**. On Windows, the window controls sit on the far right.
- The selected terminal or worker monitor fills the center. An 8 px gap separates it from the right-hand panel.
- **Boards** starts at 400 px wide. The clock uses Jakarta time and four small day and night illustrations. The account, worker count, usage, and activity sections sit beneath it.
- **Skillshare** replaces Boards on the right when selected. Widths and visibility are handled by Herdr's layout controls.
- Use charcoal canvas `#131415`, panel surface `#1c1d1e`, warm foreground `#f5eedc`, and lime accent `#baff25`. The UI uses IBM Plex Mono at the sizes chosen by each mod. Terminals use JetBrains Mono at 13 px.

## How it behaves

- Clicking an agent space selects it. Clicking a Codex or Kiro worker opens or reuses that worker's own monitor tab. Codex workers omit the common `/root/` prefix in the sidebar and Board cards. Their full native path remains in the tooltip, monitor, and tab title.
- A Codex monitor follows the named thread's latest tools, messages, and results. **CHAT /subagents** switches to that thread in the original Codex CLI when the picker is ready. It does not start a second Codex session.
- A Kiro monitor follows the native worker transcript. Other supported hook-based workers appear in Boards when events are available.
- **WORKING** uses lime. **DONE** uses blue. **NEEDS YOU** uses red. **IDLE** uses muted gray. A local Codex session that Luna has not connected to is shown separately from a connected session with zero workers.
- Click **Boards** or **Skillshare** to switch between the two. Clicking the active button hides that panel. The first agent tab stays in place. Other tabs can be closed with their own close controls.
- The clock advances once per second. Its scene changes for morning, day, evening, and night; the minutes and seconds remain visible as the adjacent status marker blinks.

## Built from

- `layouts/luna-board.json` places the sidebar before the work column. The sidebar uses `luna-sheet-side` for its top and foot and `luna-explorer` for the main list. The work column places `luna-topbar` above the active terminal, `luna-board`, and the initially hidden `skillshare` panel. `luna-sheet-pane` draws terminal headers.
- `themes/luna-board.json` defines the palette. `mods/luna-board/clock-art/` supplies the four clock illustrations.
- `luna-new-agent` opens the agent chooser. `luna-worker` and `luna-codex-worker` draw the provider-specific monitor tabs. `luna-explorer` polls and shares the worker snapshot. Herdr's space, tab, pane, and layout commands handle interaction.
- Herdr's built-in pane, tab, workspace, settings, and other shipped assets remain prerequisites. Skillshare's panel source and license are bundled, but its CLI is a separate install.
- Local helpers use Python, Herdr Core (`hc`), provider CLIs, and `herdr-app`. They read provider-local status or history. Skillshare can reach network sources for package and sync operations.

## Watch out

- The board expects a recent desktop build of Herdr, plus the built-in assets installed with it. Install the two fonts separately for the reference typography.
- A fresh Codex terminal requires association with a Codex thread before its workers are visible. See [examples/README.md](examples/README.md) for optional hook setup or manual binding. Hook trust stays under Codex's control.
- Worker inspection is local. Neither this recipe nor the assets contain provider history, account credentials, SSH settings, or the owner's Skillshare content. Connecting a new computer to shared skill inventory is a separate Skillshare operation.
- Keep a user's existing layout and configuration intact. If renaming to avoid collisions, update the layout, its theme, mod references, and corresponding asset paths together.

## Done when

- Luna Board is selectable next to the user's layouts and draws with the expected sidebar, terminal, and right dashboard.
- Boards and Skillshare exchange places without closing the current terminal.
- With the corresponding provider running, the worker row and its monitor identify the same worker and the status refreshes when it starts or finishes.
- On a connected Codex session, **CHAT /subagents** returns to the correct native thread without creating a new agent.
- Local runtime data stays outside the repository.
