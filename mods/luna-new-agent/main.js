import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, closeOverlay, knownAgents, props, run, theme } from "herdr";

const PROVIDERS = new Set(["claude", "codex", "gemini", "kiro", "kiro-cli"]);

export default class LunaNewAgent extends View {
  init(_props, cx) {
    this.options = props() ?? {};
    this.handle = cx.focus_handle();
    this.handle.focus();
    if (checking()) return;
    cx.spawn(async (cx) => {
      try {
        const apps = await knownAgents({ on: this.options.machine || null });
        this.apps = apps.filter((app) => app.run?.length && (app.installed || PROVIDERS.has(app.key)));
      } catch {
        this.failed = true;
        this.apps = [];
      }
      cx.notify();
    });
  }

  start(app) {
    run("space.new", { name: app.name, argv: app.run, machine: this.options.machine ?? "" });
    closeOverlay(this.options.overlay);
  }

  row(t, app) {
    const icon = app.icon && (app.tint ? svg(app.icon) : image(app.icon));
    return h_flex().id(`luna-start-${app.key}`).h(32).px(8).gap(8).items_center()
      .text_color(app.installed ? t.foreground : t.dim)
      .when(app.installed, (el) => el.cursor_pointer().hover((s) => s.bg(t.selected))
        .on_click(() => this.start(app)))
      .when(Boolean(icon), (el) => el.child(icon.size(14).flex_none()))
      .child(div().flex_1().min_w(0).truncate().child(app.name))
      .when(!app.installed, (el) => el.child(div().text_size(10).child("Belum terpasang")));
  }

  render() {
    const t = theme();
    return v_flex().id("luna-new-agent").track_focus(this.handle).w_full().p(6).gap(3)
      .bg(t.popover).border(1).border_color(t.border).font_family("IBM Plex Mono").text_size(12)
      .child(div().px(8).py(5).font_semibold().text_color(t.foreground).child("Tambah agent utama"))
      .when(this.apps?.length > 0, (el) => el.child(v_flex().max_h(320).overflow_y_scrollbar()
        .children(this.apps.map((app) => this.row(t, app)))))
      .when(!this.apps?.length, (el) => el.child(div().px(8).py(5).text_color(t.dim)
        .child(this.failed ? "Gagal memeriksa provider." : this.apps ? "Tidak ada provider ditemukan." : "Memeriksa provider…")));
  }
}
