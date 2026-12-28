import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, checking, closeOverlay, exec, pickFolder, props, readTextFile, setShared, shared, theme, window } from "herdr";

const REPO_KEY = "luna-board.sync.repo";

export default class LunaBoardSync extends View {
  init(_props, cx) {
    this.repo = shared(REPO_KEY) ?? "";
    this.result = null;
    if (checking() || this.repo) return;
    cx.spawn(async (cx) => {
      try {
        const saved = await readTextFile(`${appHome()}/data/luna-board-sync/repo.json`);
        if (saved && !this.repo && !this.busy) this.repo = JSON.parse(saved).repo ?? "";
        cx.notify();
      } catch { /* Let the user choose the checkout. */ }
    });
  }

  choose(cx) {
    if (this.busy) return;
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const folder = await pickFolder({ prompt: "Pilih folder repo Luna Board" });
        if (folder) {
          this.repo = folder;
          this.result = null;
          setShared(REPO_KEY, folder);
        }
      } catch {
        this.result = { error: "Folder repo tidak bisa dipilih." };
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  sync(cx, action) {
    if (this.busy || !this.repo) return;
    const digest = action === "retry" ? this.result?.pending : this.result?.digest;
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const root = appHome();
        const python = window()?.platform === "windows" ? "python" : "python3";
        const process = await exec(python, ["-B", `${root}/mods/luna-board-sync/sync.py`,
          action, this.repo, root, digest ?? ""], { timeout: 65000 });
        this.result = process.code === 0 ? JSON.parse(process.stdout) : { error: process.stderr.trim() };
      } catch {
        this.result = { error: "Sync tidak bisa dijalankan. Pastikan Python, Git, dan GitHub CLI tersedia." };
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  button(t, id, title, enabled, click, primary = false) {
    return div().id(id).px(10).h(28).flex().items_center().border(1).border_color(t.border)
      .bg(primary && enabled ? t.accent : t.raised)
      .text_color(!enabled ? t.dim : primary ? t.accent_foreground : t.foreground)
      .when(enabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)).on_click((_e, cx) => click(cx)))
      .child(title);
  }

  render() {
    const t = theme();
    const r = this.result;
    const canPublish = Boolean(!this.busy && r?.digest && r.paths.length && !r.truncated);
    return v_flex().p(15).gap(10).border(1).border_color(t.border).bg(t.surface)
      .font_family("IBM Plex Mono").text_size(11.5).text_color(t.foreground)
      .child(h_flex().items_center().justify_between().gap(10)
        .child(div().text_size(15).font_semibold().child("Sync to Luna Board"))
        .child(this.button(t, "luna-sync-close", "Tutup", !this.busy, () => closeOverlay(props()?.overlay))))
      .child(div().text_color(t.muted).child("Herdr aktif → Andrianns/luna-board · main"))
      .child(h_flex().items_center().gap(8)
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(this.repo || "Belum memilih folder repo"))
        .child(this.button(t, "luna-sync-folder", "Pilih folder", !this.busy, (cx) => this.choose(cx))))
      .when(this.busy, (el) => el.child(div().text_color(t.accent).child("Sedang memproses…")))
      .when(Boolean(r?.initialized), (el) => el.child(div().text_color(t.accent)
        .child("Titik awal dibuat. Perubahan Luna berikutnya bisa ditinjau dari sini.")))
      .when(Boolean(r?.published), (el) => el.child(div().text_color(t.accent).child(`Sudah dipush · ${r.published}`)))
      .when(Boolean(r?.error), (el) => el.child(div().text_color(t.blocked).child(r.error.slice(0, 900))))
      .when(Boolean(r?.pending), (el) => el.child(div().text_color(t.muted)
        .child("Commit tersimpan di repo lokal. Coba push lagi setelah akses GitHub siap.")))
      .when(Boolean(r?.digest), (el) => el.child(div().text_color(t.muted)
        .child(r.paths.length ? `${r.paths.length} file siap ditinjau` : "Tidak ada perubahan sejak titik awal.")))
      .when(Boolean(r?.diff), (el) => el.child(v_flex().max_h(250).gap(2).p(8).bg(t.background).overflow_y_scroll()
        .children(r.diff.split("\n").map((line) => div().flex_none().text_size(10.5)
          .text_color(line.startsWith("+") ? t.accent : line.startsWith("-") ? t.blocked : t.muted).child(line || " ")))))
      .when(Boolean(r?.truncated), (el) => el.child(div().text_color(t.dim)
        .child("Diff terlalu panjang untuk ditinjau di sini. Tinjau perubahan di repo.")))
      .child(h_flex().justify_end().gap(8)
        .child(this.button(t, "luna-sync-preview", "Tinjau perubahan", Boolean(this.repo && !this.busy && !r?.pending), (cx) => this.sync(cx, "preview")))
        .when(Boolean(r?.pending), (el) => el.child(this.button(t, "luna-sync-retry", "Coba push lagi", !this.busy, (cx) => this.sync(cx, "retry"), true)))
        .when(!r?.pending, (el) => el.child(this.button(t, "luna-sync-publish", "Publish ke GitHub", canPublish, (cx) => this.sync(cx, "publish"), true))));
  }
}
