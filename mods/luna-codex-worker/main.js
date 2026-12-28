import { View, div } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { checking, exec, appHome, notify, props, run, setShared, shared, spaces, theme, window } from "herdr";

const STATUS = { working: "WORKING", done: "DONE", blocked: "FAILED", idle: "IDLE" };

export default class CodexWorkerMonitor extends View {
  init(_props, cx) {
    this.options = props() ?? {};
    this.scroll = ScrollHandle.new();
    if (checking()) return;
    this.load(cx);
    cx.timer.every(2000, (cx) => {
      if (window()?.visible && this.isOwnTabVisible()) this.load(cx);
    });
  }

  isOwnTabVisible() {
    const tab = spaces().find((space) => space.active)?.tabs?.find((item) => item.active);
    const monitor = tab && shared("luna.codex-monitor-tabs")?.[tab.id];
    return monitor?.key === `${this.options.terminal}-codex` && monitor.workerId === this.options.workerId;
  }

  load(cx) {
    if (this.loading || !this.options.terminal || !this.options.workerId) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const script = `${appHome()}/mods/luna-explorer/codex_workers.py`;
        const result = await exec(window()?.platform === "windows" ? "python" : "python3", ["-B", script, "--monitor", this.options.terminal, this.options.workerId], { timeout: 4000 });
        if (result.code !== 0) throw new Error("Monitor unavailable");
        this.data = JSON.parse(result.stdout);
        this.error = this.data ? null : "Riwayat Codex belum tersedia untuk sesi ini.";
        const items = this.data?.activity ?? [];
        const latest = items.at(-1);
        const tail = JSON.stringify([items.length, latest, this.data?.worker?.status]);
        if (tail !== this.tail) {
          this.tail = tail;
          if (this.data?.worker?.status === "working") this.scroll.scroll_to_item(items.length);
        }
      } catch {
        this.error = "Riwayat Codex tidak bisa dibaca.";
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  openNative(cx) {
    if (this.opening) return;
    this.opening = true;
    const { parentTab, terminal, workerId } = this.options;
    cx.spawn(async (cx) => {
      try {
        const script = `${appHome()}/mods/luna-explorer/codex_switch.py`;
        const result = await exec(window()?.platform === "windows" ? "python" : "python3", ["-B", script, terminal, workerId], { timeout: 10000 });
        if (result.code !== 0) throw new Error("Codex switch failed");
        const reply = JSON.parse(result.stdout);
        if (reply.error) notify({ title: "Codex /subagents", body: reply.error, level: "warning" });
        else {
          setShared("luna.codex-open-worker", `${terminal}-codex`);
          run("tab.select", { id: parentTab });
          run("pane.focus", { terminal });
        }
      } catch {
        notify({ title: "Codex /subagents", body: "Aktifkan thread dari /subagents di terminal induk.", level: "warning" });
      } finally {
        this.opening = false;
        cx.notify();
      }
    });
  }

  render() {
    const t = theme();
    const worker = this.data?.worker;
    const agents = this.data?.workers ?? [];
    const items = this.data?.activity ?? [];
    const name = worker?.name ?? this.options.name ?? "Subagent";
    const title = (label) => div().font_semibold().text_color(t.foreground).child(label);
    const color = (status) => status === "working" ? t.working : status === "done" ? t.done : status === "blocked" ? t.blocked : t.dim;
    const running = agents.filter((agent) => agent.status === "working").length;
    return v_flex().size_full().min_h(0).bg(t.background).font_family("IBM Plex Mono").text_size(12.5)
      .child(h_flex().flex_none().px(16).pt(12).gap(12).items_center()
        .child(title("CODEX AGENT MONITOR"))
        .child(div().text_color(t.working).child(`${running}/${agents.length}`)))
      .child(v_flex().flex_none().max_h(160).px(16).py(10).gap(4).border_b(1).border_color(t.border).overflow_y_scroll()
        .child(title("SUBAGENTS"))
        .children(agents.map((agent, i) => h_flex().gap(10)
          .child(div().text_color(t.dim).child(String(i + 1)))
          .child(div().flex_1().min_w(0).truncate().text_color(agent.id === this.options.workerId ? t.accent : t.foreground).child(agent.name))
          .child(div().text_color(color(agent.status)).child(STATUS[agent.status] ?? "IDLE")))))
      .child(h_flex().flex_none().px(16).py(8).items_center().gap(8)
        .child(title("SUBAGENT OUTPUT"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.accent).child(name))
        .when(Boolean(worker), (el) => el.child(div().id("codex-worker-open-chat").flex_none().px(8).py(4)
          .border(1).border_color(t.border).text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_event, cx) => this.openNative(cx)).child("CHAT /subagents"))))
      .child(v_flex().id("codex-worker-activity").flex_1().min_h(0).px(16).pb(16).gap(10)
        .overflow_y_scroll().track_scroll(this.scroll)
        .when(Boolean(this.error) || !items.length, (el) => el.child(div().text_color(t.dim)
          .child(this.error ?? (this.data ? "Belum ada aktivitas tercatat." : "Membaca aktivitas…"))))
        .children(items.map((item) => v_flex().flex_none().min_w(0).gap(4).border_l(1).border_color(t.border).pl(8)
          .child(div().text_size(10).text_color(t.dim).child(item.status ? `${item.label} · ${item.status}` : item.label))
          .child(div().text_color(t.foreground).child(item.text))))
        .when(worker?.status === "working", (el) => el.child(div().text_color(t.working).child("WORKING…"))));
  }
}
