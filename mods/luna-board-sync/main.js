// Two-way sync with GitHub: checks on open, lists what comes in and what goes out, then applies.
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, checking, closeOverlay, exec, props, theme, window } from "herdr";

const LABEL = { pull: "↓ masuk", push: "↑ keluar", merge: "⇅ gabung", conflict: "! bentrok" };

export default class LunaBoardSync extends View {
  init(_props, cx) {
    this.result = null;
    this.done = null;
    this.prefer = "";
    if (!checking()) this.run(cx, "preview");
  }

  run(cx, action) {
    if (this.busy) return;
    this.busy = action;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const root = appHome();
        const python = window()?.platform === "windows" ? "python" : "python3";
        const out = await exec(python, ["-B", `${root}/mods/luna-board-sync/sync.py`,
          action, root, this.result?.digest ?? "", this.prefer], { timeout: 180000 });
        const reply = out.code === 0 ? JSON.parse(out.stdout) : { error: out.stderr.trim() };
        if (reply.error) this.error = reply.error;
        else if (reply.done) { this.done = reply; this.result = null; }
        else { this.result = reply; this.done = null; }
      } catch {
        this.error = "Sync tidak bisa dijalankan. Pastikan Python dan Git terpasang.";
      }
      this.busy = null;
      cx.notify();
    });
  }

  button(t, id, title, enabled, click, primary = false) {
    return div().id(id).px(10).h(28).flex().flex_none().items_center().border(1).border_color(t.border)
      .bg(primary && enabled ? t.accent : t.raised)
      .text_color(!enabled ? t.dim : primary ? t.accent_foreground : t.foreground)
      .when(enabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)).on_click((_e, cx) => click(cx)))
      .child(title);
  }

  render() {
    const t = theme();
    const changes = this.result?.changes ?? [];
    const conflicts = changes.filter((c) => c.direction === "conflict").length;
    const status = this.busy ? (this.busy === "apply" ? "Menerapkan…" : "Mengecek GitHub…")
      : this.error ? this.error
      : this.done ? `Selesai: ${this.done.pulled} file masuk, ${this.done.pushed} file keluar.`
      : this.result && !changes.length ? "Sudah sama dengan GitHub."
      : conflicts ? `${conflicts} file berubah di dua tempat. Pilih versi yang dipakai.`
      : `${changes.length} file berbeda.`;

    return v_flex().p(15).gap(10).border(1).border_color(t.border).bg(t.surface)
      .font_family("IBM Plex Mono").text_size(11.5).text_color(t.foreground)
      .child(h_flex().items_center().justify_between().gap(10)
        .child(div().text_size(15).font_semibold().child("Sync Luna Board"))
        .child(this.button(t, "luna-sync-close", "Tutup", !this.busy, () => closeOverlay(props()?.overlay))))
      .child(div().text_color(this.error ? t.blocked : t.muted).child(status))
      .when(changes.length > 0, (el) => el.child(v_flex().id("luna-sync-list").max_h(280).gap(4).overflow_y_scrollbar()
        .children(changes.map((c) => h_flex().gap(10)
          .child(div().w(80).flex_none().text_color(c.direction === "conflict" ? t.blocked : t.accent).child(LABEL[c.direction]))
          .child(div().flex_1().min_w(0).truncate().child(c.path))))))
      .child(h_flex().gap(8)
        .when(conflicts > 0, (el) => el
          .child(this.button(t, "luna-sync-remote", "Pakai versi GitHub", !this.busy,
            (cx) => { this.prefer = "remote"; this.run(cx, "preview"); }))
          .child(this.button(t, "luna-sync-local", "Pakai versi PC ini", !this.busy,
            (cx) => { this.prefer = "local"; this.run(cx, "preview"); })))
        .child(div().flex_1())
        .child(this.button(t, "luna-sync-check", "Cek ulang", !this.busy,
          (cx) => { this.prefer = ""; this.run(cx, "preview"); }))
        .child(this.button(t, "luna-sync-apply", "Sync sekarang",
          !this.busy && changes.length > 0 && !conflicts, (cx) => this.run(cx, "apply"), true)));
  }
}
