// A worker tab: what one Kiro subagent was asked, the steps it ran and what it answered.
// Read-only view of the local session files (via luna-explorer/kiro_workers.py).
import { View, div } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { theme, exec, hc, props, window, checking, appHome } from "herdr";

export default class LunaWorker extends View {
  init(_props, cx) {
    this.data = null;
    this.scroll = ScrollHandle.new();
    if (checking()) return;
    this.load(cx);
    cx.timer.every(2000, (cx) => { if (window()?.visible) this.load(cx); });
  }

  load(cx) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const { terminal, name } = props();
        // Removing a label that does not exist changes nothing, and returns the terminal's pid.
        this.pid ??= JSON.parse((await hc(["label", terminal, "luna.probe="])).stdout).pid;
        const script = `${appHome()}/mods/luna-explorer/kiro_workers.py`;
        const result = await exec(window()?.platform === "windows" ? "python" : "python3", ["-B", script, String(this.pid), name], { timeout: 8000 });
        if (result.code === 0) { this.data = JSON.parse(result.stdout); this.error = null; }
        else this.error = "Sesi Kiro induk tidak ditemukan.";
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      this.busy = false;
      cx.notify();
    });
  }

  render() {
    const t = theme();
    const d = this.data;
    const name = props()?.name ?? "worker";
    const agents = d?.agents ?? [];
    const items = d?.items ?? [];
    const running = agents.filter((a) => a.status === "working").length;
    const live = d?.status === "working";
    const note = this.error ?? (!d ? "Membaca aktivitas…" : !d.task ? "Worker ini belum dijalankan di sesi ini." : null);
    // Follow the newest step, like the monitor does.
    const key = `${items.length}/${d?.status}`;
    if (key !== this.key) { this.key = key; this.scroll.scroll_to_item(items.length + 2); }
    const title = (text) => div().font_semibold().text_color(t.foreground).child(text);

    return v_flex().size_full().min_h(0).bg(t.background).font_family("IBM Plex Mono").text_size(12.5)
      .child(v_flex().flex_none().px(16).pt(12).gap(2)
        .child(title("AGENT MONITOR"))
        .child(div().text_color(t.working).child(`◷ ${running}/${agents.length}`)))
      .child(v_flex().flex_none().px(16).py(10).gap(4).border_b(1).border_color(t.border)
        .child(title("SUBAGENTS"))
        .children(agents.map((a, i) => h_flex().gap(10)
          .child(div().text_color(t.dim).child(String(i + 1)))
          .child(div().text_color(a.status === "working" ? t.working : t.dim).child(a.status === "working" ? "◐" : "●"))
          .child(div().text_color(a.name === name ? t.accent : t.foreground).child(a.name))
          .child(div().text_color(t.dim).child(a.status === "working" ? "Thinking..." : "done")))))
      .child(h_flex().flex_none().px(16).py(8).gap(8)
        .child(title("SUBAGENT OUTPUT"))
        .child(div().text_color(t.accent).child(`[${name}]`)))
      .child(v_flex().id("luna-worker-log").flex_1().min_h(0).px(16).pb(16).gap(9).overflow_y_scroll().track_scroll(this.scroll)
        .child(div().flex_none().text_color(t.dim).child(note ?? `● ${name}`))
        .child(div().flex_none().when(Boolean(d?.task), (el) => el.p(10).bg(t.raised).text_color(t.foreground).child(d.task)))
        .children(items.map((item) => div().flex_none()
          .text_color(item.kind === "tool" ? t.muted : t.foreground)
          .child(item.kind === "tool" ? `◦ ${item.text}` : item.text)))
        .child(div().flex_none().text_color(t.working).child(live ? "⌂ Thinking..." : "")));
  }
}
