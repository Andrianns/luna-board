// EXPLORER
//  - AGENTS (top): one row per agent. An agent is a space (Kiro, Codex, ...).
//    Clicking selects that space, so the top bar only ever shows that agent.
//  - WORKERS (bottom): the selected session's native subagents.
//    Selecting a native subagent shows its information in Boards.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, theme, run, setShared, shared, setAgentOrder, agents, checking, window, readTextFile, home, appHome, hc, openOverlay, exec, notify, settings } from "herdr";
import { MAX_WORKERS, STATUS, activeSpace, mainTab, sessionTab, workersOf, tabStatus, providerOf, workerSession } from "./luna.js";
import * as fs from "fs/promises";

function appIcon(program, size, color) {
  if (!program?.icon) return null;
  return program.tint
    ? svg(program.icon).size(size).flex_none().text_color(color)
    : image(program.icon).size(size).flex_none();
}

export default class LunaExplorer extends View {
  init(_props, cx) {
    // Height of the agents list, set by dragging the divider above WORKERS (null: fit content).
    this.agentsHeight = Number(localStorage.getItem("explorer.agentsHeight")) || null;
    this.drag = null;
    if (checking()) return;
    this.refreshWorkers(cx);
    cx.timer.every(2200, (cx) => this.refreshWorkers(cx));
  }

  // Drag up for more workers, down for fewer; a double click goes back to automatic.
  splitter(t, count) {
    const zoom = () => settings().zoom || 1;
    const stop = () => {
      if (!this.drag) return;
      this.drag = null;
      if (this.agentsHeight) localStorage.setItem("explorer.agentsHeight", String(this.agentsHeight));
    };
    return h_flex().id("luna-explorer-split").h(17).flex_none().px(10).items_center().cursor_row_resize()
      .tooltip("Geser untuk mengatur tinggi Workers")
      .on_mouse_down("left", (e, cx) => {
        cx.stop_propagation();
        if (e.click_count === 2) {
          this.drag = null;
          this.agentsHeight = null;
          localStorage.removeItem("explorer.agentsHeight");
          cx.notify();
          return;
        }
        this.drag = { y: e.position.y, height: this.agentsHeight ?? Math.min(260, count * 44) };
      })
      .on_window_mouse_move((e, cx) => {
        if (!this.drag) return;
        if (e.pressed_button !== "left") return stop();
        const max = Math.max(44, (this.height ?? 600) - 150);
        const next = this.drag.height + (e.position.y - this.drag.y) / zoom();
        this.agentsHeight = Math.round(Math.max(0, Math.min(max, next)));
        cx.notify();
      })
      .on_window_mouse_up("left", stop)
      .child(div().h(1).flex_1().bg(this.drag ? t.accent : t.border))
      .child(div().h(5).w(34).mx(6).flex_none().bg(this.drag ? t.accent : t.input))
      .child(div().h(1).flex_1().bg(this.drag ? t.accent : t.border));
  }

  refreshWorkers(cx) {
    if (!window()?.visible || this.readingWorkers) return;
    const session = workerSession(activeSpace());
    if (!session) return;
    this.readingWorkers = true;
    cx.spawn(async (cx) => {
      try {
        const base = appHome();
        let workers = null;
        if (session.provider === "codex") {
          try {
            const result = await exec(window()?.platform === "windows" ? "python" : "python3", ["-B", `${base}/mods/luna-explorer/codex_workers.py`, session.terminal], { timeout: 4000 });
            if (result.code === 0) workers = JSON.parse(result.stdout);
          } catch {
            // Use provider hook data if the local Codex store is unavailable.
          }
        }
        if (session.provider === "kiro") {
          try {
            // Removing a label that does not exist changes nothing, and returns the terminal with its pid.
            this.pids ??= {};
            this.pids[session.terminal] ??= JSON.parse((await hc(["label", session.terminal, "luna.probe="])).stdout).pid;
            const pid = this.pids[session.terminal];
            if (pid) {
              const result = await exec(window()?.platform === "windows" ? "python" : "python3", ["-B", `${base}/mods/luna-explorer/kiro_workers.py`, String(pid)], { timeout: 4000 });
              if (result.code === 0) workers = JSON.parse(result.stdout);
            }
          } catch {
            // Fall back to the hook data below.
          }
        }
        let linked = Array.isArray(workers);
        if (!linked) {
          const raw = await readTextFile(`${base}/data/luna-workers/${session.key}.json`);
          workers = raw ? JSON.parse(raw) : [];
          linked = Boolean(raw);
        }
        if (session.provider === "kiro") {
          // Saved Kiro agents are listed too; a running or finished one keeps its live status.
          let files = [];
          try { files = await fs.readdir(`${home()}/.kiro/agents`); } catch { /* none saved */ }
          const seen = new Set(workers.map((w) => w.name));
          const saved = files.map((f) => (typeof f === "string" ? f : f.name))
            .filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5))
            .filter((name) => !seen.has(name)).sort()
            .map((name) => ({ id: `saved-${name}`, name, status: "idle", since: null }));
          workers = [...workers, ...saved];
        }
        // One entry per session, so switching agents shows the last known list at once.
        const all = shared("luna.workers-by-session") ?? {};
        const current = all[session.key];
        if (!current || current.linked !== linked || JSON.stringify(current.workers) !== JSON.stringify(workers)) {
          setShared("luna.workers-by-session", { ...all, [session.key]: { workers, linked } });
          cx.notify();
        }
      } catch {
        // Keep the last snapshot if the file cannot be read.
      } finally {
        this.readingWorkers = false;
        if (workerSession(activeSpace())?.key !== session.key) this.refreshWorkers(cx);
      }
    });
  }

  badge(t, status, strong) {
    const s = STATUS[status] ?? STATUS.idle;
    const color = strong ? t.accent : t[s.color] ?? t.dim;
    return div().flex_none().text_size(9).font_semibold().px(5).h(16).flex().items_center()
      .bg(color + "22").text_color(color).child(s.label);
  }

  heading(t, label, right) {
    return h_flex().h(30).flex_none().px(10).items_center().justify_between()
      .child(div().text_size(11).font_semibold().text_color(t.dim).child(label))
      .when(Boolean(right), (el) => el.child(right));
  }

  openCodexThread(session, thread, cx) {
    if (this.switchingThread) return;
    this.switchingThread = true;
    run("pane.focus", { terminal: session.terminal });
    cx.spawn(async (cx) => {
      try {
        const script = `${appHome()}/mods/luna-explorer/codex_switch.py`;
        const result = await exec(window()?.platform === "windows" ? "python" : "python3", ["-B", script, session.terminal, thread], { timeout: 10000 });
        if (result.code !== 0) throw new Error("Could not switch Codex thread");
        const reply = JSON.parse(result.stdout);
        if (reply.error) {
          const now = Date.now();
          if (this.lastSwitchWarning?.text !== reply.error || now - this.lastSwitchWarning.at > 5000) {
            notify({ title: "Codex worker", body: reply.error, level: "warning" });
            this.lastSwitchWarning = { text: reply.error, at: now };
          }
        }
        else {
          setShared("luna.codex-open-worker", thread === "main" ? null : session.key);
          run("pane.focus", { terminal: session.terminal });
        }
      } catch {
        notify({ title: "Codex worker", body: "Buka /subagents di terminal Codex.", level: "warning" });
      } finally {
        this.switchingThread = false;
        cx.notify();
      }
    });
  }

  agentRow(t, space) {
    const provider = providerOf(space);
    const on = space.active;
    const pic = appIcon(provider.program, 16, on ? t.accent : t.foreground);
    return h_flex().id(`luna-agent-${space.id}`).h(42).px(10).gap(9).flex_none().items_center()
      .cursor_pointer()
      .when(on, (el) => el.bg(t.accent + "1f").border_l(3).border_color(t.accent))
      .hover((s) => s.bg(on ? t.accent + "2b" : t.hover))
      // Herdr's own space menu: Rename, Close and so on.
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: space.id } } });
      })
      .on_click((_e, cx) => {
        setShared("luna.worker", null);
        const monitor = provider.id === "codex" && shared("luna.codex-monitor-tabs")?.[space.tabs.find((tab) => tab.active)?.id];
        const main = monitor ? sessionTab(space) : mainTab(space);
        run("space.select", { id: space.id });
        if (main) run("tab.select", { id: main.id });
        const session = workerSession(activeSpace());
        if (session?.provider === "codex" && shared("luna.codex-open-worker") === session.key) {
          this.openCodexThread(session, "main", cx);
        }
        cx.notify();
      })
      .when(Boolean(pic), (el) => el.child(pic))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().truncate().text_size(12.5).font_semibold().text_color(on ? t.accent : t.foreground).child(space.name))
        .child(div().truncate().text_size(10.5).text_color(t.dim).child(provider.name)))
      .child(this.badge(t, tabStatus(mainTab(space)), on));
  }

  // One tab per worker, inside its own agent's space, so other agents never show it.
  openWorkerTab(session, worker) {
    const space = activeSpace();
    const open = space.tabs.find((tab) => tab !== mainTab(space) && tab.name === worker.name);
    if (open) run("tab.select", { id: open.id });
    else run("tab.new", { space: space.id, name: worker.name, mod: "luna-worker", props: { terminal: session.terminal, name: worker.name } });
  }

  openCodexMonitor(session, worker, cx) {
    const space = activeSpace();
    const parentId = sessionTab(space)?.id;
    if (!space || !parentId || this.openingCodexMonitor) return;
    const existing = shared("luna.codex-monitor-tabs") ?? {};
    const name = worker.name.replace(/^\/root\//, "") || worker.name;
    const tab = space.tabs.find((entry) =>
      existing[entry.id]?.key === session.key && existing[entry.id]?.workerId === worker.id);
    if (tab) {
      if (tab.name !== name) run("tab.rename", { id: tab.id, name });
      run("tab.select", { id: tab.id });
      return;
    }
    this.openingCodexMonitor = true;
    cx.spawn(async (cx) => {
      try {
        const args = { space: space.id, name, mod: "luna-codex-worker", focus: false,
          props: { terminal: session.terminal, parentTab: parentId, workerId: worker.id, name: worker.name } };
        const result = await exec("herdr-app", ["do", "tab.new", JSON.stringify(args)], { timeout: 4000 });
        if (result.code !== 0) throw new Error("Unable to open worker tab");
        const opened = JSON.parse(result.stdout);
        if (!opened.tab) throw new Error("Missing worker tab ID");
        setShared("luna.codex-monitor-tabs", { ...shared("luna.codex-monitor-tabs"),
          [opened.tab]: { key: session.key, workerId: worker.id, parentTab: parentId } });
        run("tab.select", { id: opened.tab });
      } catch {
        notify({ title: "Codex worker", body: "Tab monitor tidak bisa dibuka.", level: "warning" });
      } finally {
        this.openingCodexMonitor = false;
        cx.notify();
      }
    });
  }

  workerRow(t, worker, provider, session) {
    const selected = shared("luna.worker") === worker.id;
    const label = provider.id === "codex" ? worker.name.replace(/^\/root\//, "") : worker.name;
    return h_flex().id(`luna-worker-${worker.id}`).h(38).pl(16).pr(10).gap(8).flex_none().items_center()
      .cursor_pointer()
      .tooltip(worker.name)
      .when(selected, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => {
        setShared("luna.worker", worker.id);
        if (session?.provider === "codex") this.openCodexMonitor(session, worker, cx);
        else {
          if (session?.provider === "kiro") this.openWorkerTab(session, worker);
          run("layout.hide", { id: "skillshare-panel" });
          run("layout.show", { id: "panel" });
        }
        cx.notify();
      })
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().truncate().text_size(12.5).text_color(t.foreground).child(label))
        .child(div().truncate().text_size(10.5).text_color(t.dim).child(provider.name)))
      .child(this.badge(t, worker.status, false));
  }

  render(cx) {
    const t = theme();
    const all = spaces();
    const space = activeSpace();
    const workers = workersOf(space);
    const provider = providerOf(space);
    const session = workerSession(space);
    if (!checking() && session && session.key !== this.shownKey) {
      this.shownKey = session.key;
      this.refreshWorkers(cx);
    }
    const running = workers.filter((worker) => worker.status === "working").length;
    const snapshot = session ? (shared("luna.workers-by-session") ?? {})[session.key] : null;
    const unlinked = provider.id === "codex" && session && (!snapshot || snapshot.linked === false);
    const count = unlinked ? "–" : provider.id === "codex" ? `${running}/${MAX_WORKERS}` : String(running);

    // Preserve navigation through existing terminal sessions.
    const order = [];
    const reported = agents();
    for (const s of all) for (const tab of s.tabs) {
      const a = reported.find((x) => x.tab === tab.id);
      if (a) order.push(a.address);
    }
    setAgentOrder(order);

    return v_flex().id("luna-explorer").size_full().min_h(0).bg(t.chrome).font_family("IBM Plex Mono").text_size(13)
      .on_size_change((size) => { this.height = size.height / (settings().zoom || 1); })
      .child(this.heading(t, "AGENTS",
        h_flex().gap(6).items_center()
          .child(div().text_size(11).text_color(t.dim).child(String(all.length)))
          .child(div().id("luna-add-agent").size(22).flex_none().flex().items_center().justify_center()
            .border(1).border_color(t.border).text_color(t.accent).cursor_pointer()
            .hover((s) => s.bg(t.selected)).tooltip("Tambah agent utama")
            .on_click(() => openOverlay({
              mod: "luna-new-agent", kind: "popup", frame: "none", width: 250,
              props: { machine: space?.machine ?? "" },
            }))
            .child(svg("mods/workspace-chrome/plus.svg").size(13)))))
      .child(v_flex().id("luna-agents").flex_none().px(6).gap(2).overflow_y_scrollbar()
        .when(this.agentsHeight === null, (el) => el.max_h(260))
        .when(this.agentsHeight !== null, (el) => el.h(Math.min(this.agentsHeight, Math.max(44, (this.height ?? 600) - 150))))
        .children(all.map((s) => this.agentRow(t, s))))
      .child(this.splitter(t, all.length))
      .child(this.heading(t, `WORKERS · ${space?.name ?? "—"}`,
        h_flex().gap(6).items_center()
          .child(div().text_size(11).text_color(t.dim).child(count))
          .child(div().id("luna-add-worker").size(22).flex_none().flex().items_center().justify_center()
            .border(1).border_color(t.border).text_color(t.dim)
            .tooltip("Subagents are created by the parent session. Luna displays them here.")
            .child(svg("mods/workspace-chrome/plus.svg").size(13)))))
      .child(workers.length === 0
        ? div().px(16).py(10).text_size(11.5).text_color(t.dim).child(unlinked
          ? "Monitoring is not connected to this Codex session."
          : "Native subagents appear here when the selected session delegates work.")
        : v_flex().id("luna-workers").flex_1().min_h(0).px(6).pb(8).gap(2).overflow_y_scrollbar()
            .children(workers.map((worker) => this.workerRow(t, worker, provider, session))));
  }
}
