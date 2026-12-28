import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, Popup } from "gpui-base";
import { appHome, checking, closeOverlay, exec, props, setShared, theme, window } from "herdr";
import { DEFAULT_YEAR, monitoringFilters, renderMonitoring, renderMonitoringDetail } from "./monitoring.js";

const COUNTS_KEY = "luna.review-summary.counts";
const REFRESH_INTERVAL = 5 * 60 * 1000;
const EMPTY_FILTERS = { query: "", year: DEFAULT_YEAR, role: "", pic: "", status: "", evidence: "", page: 0 };
const SELECTORS = [
  ["year", "Tahun", "Semua tahun", "years"],
  ["role", "Role", "Semua role", "roles"],
  ["pic", "PIC", "Semua PIC", "pics"],
  ["status", "Status", "Semua status", "statuses"],
  ["evidence", "Hasil BE", "Semua kondisi", "evidence"],
];

function action(t, id, label, fn, { active = false, disabled = false } = {}) {
  return div().id(id).min_h(28).px(10).flex().items_center().flex_none().rounded(7).border(1)
    .border_color(active ? t.accent : t.border).bg(active ? t.accent : t.surface)
    .font_semibold().text_color(disabled ? t.dim : active ? t.accent_foreground : t.foreground)
    .when(!disabled, (el) => el.cursor_pointer().hover((style) => active ? style.border_color(t.accent) : style.border_color(t.accent).bg(t.hover)).on_click(fn))
    .child(label);
}

function skeleton(t) {
  const row = (count, h) => h_flex().gap(12).children(Array.from({ length: count }, () =>
    div().flex_1().h(h).rounded(11).border(1).border_color(t.border).bg(t.surface)
      .loop("opacity", { from: 0.35, to: 0.9, period: 1400 })));
  return v_flex().gap(12).child(row(4, 70)).child(row(2, 150)).child(row(3, 200))
    .child(div().text_color(t.muted).child("Memuat ceklis, PIC, dan hasil review BE dari Confluence."));
}

function inputBox(t, state) {
  return div().min_w(0).px(8).rounded(7).border(1).border_color(t.border).bg(t.surface)
    .child(Input.new(state).h(28).w_full());
}

function utcLocalTime(epoch) {
  return new Date(epoch).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });
}

export default class LunaReviewSummary extends View {
  init(_props, cx) {
    this.entered = checking();
    this.filters = { ...EMPTY_FILTERS };
    this.query = InputState.new({ placeholder: "Cari halaman atau NCM…" });
    this.detailQuery = InputState.new({ placeholder: "Cari di rincian…" });
    this.findPic = InputState.new({ placeholder: "Cari nama PIC…" });
    this.query.on("change", (_e, ctx) => this.setFilter(ctx, "query", this.query.value()));
    this.detailQuery.on("change", (_e, ctx) => {
      if (this.detail) this.detail = { ...this.detail, query: this.detailQuery.value(), page: 0 };
      ctx.notify();
    });
    this.findPic.on("change", (_e, ctx) => ctx.notify());
    if (!checking()) {
      this.refresh(cx);
      cx.timer.every(REFRESH_INTERVAL, (ctx) => this.refresh(ctx));
    }
  }

  enter(cx) {
    if (this.entered || this.enterQueued) return;
    this.enterQueued = true;
    // Let GPUI paint the initial values before setting the two native targets.
    cx.timer.after(24, (ctx) => {
      this.entered = true;
      ctx.notify();
      ctx.timer.after(24, (c) => { this.bodyShown = true; c.notify(); });
    });
  }

  refresh(cx, force = false) {
    if (this.loading) return;
    this.loading = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (ctx) => {
      try {
        const root = appHome();
        const python = window()?.platform === "windows" ? "python" : "python3";
        const args = ["-B", root + "/mods/luna-board/confluence_tasks.py", root, "--details"];
        if (force) args.push("--refresh");
        const result = await exec(python, args, { timeout: 125000 });
        if (result.code !== 0) throw new Error("MCP Confluence tidak bisa dijalankan.");
        const report = JSON.parse(result.stdout);
        if (report.error) throw new Error(report.error);
        if (!Number.isInteger(report.total) || !report.details) throw new Error("Ringkasan Confluence tidak valid.");
        this.report = report;
        this.checkedAt = report.checkedAt;
        if (report.readySnapshot?.coverage || report.readySnapshot?.board) setShared(COUNTS_KEY, report.readySnapshot);
      } catch (failure) {
        this.error = failure.message;
      } finally {
        this.loading = false;
        ctx.notify();
      }
    });
  }

  setFilter(cx, key, value) {
    this.filters = { ...this.filters, [key]: value, page: 0 };
    this.openFilter = null;
    cx.notify();
  }

  resetFilters(cx) {
    this.filters = { ...EMPTY_FILTERS };
    this.openFilter = null;
    this.query.set_value("");
    this.findPic.set_value("");
    cx.notify();
  }

  swapBody(cx, apply) {
    if (this.swapping) return;
    this.swapping = true;
    this.bodyShown = false;
    cx.notify();
    cx.spawn(async (ctx) => {
      await ctx.sleep(140);
      apply();
      ctx.notify();
      await ctx.sleep(24);
      this.bodyShown = true;
      this.swapping = false;
      ctx.notify();
    });
  }

  showDetail(cx, detail) {
    this.swapBody(cx, () => {
      this.openFilter = null;
      this.detailQuery.set_value("");
      this.detail = { ...detail, query: "", page: 0 };
    });
  }

  close(cx) {
    if (this.leaving) return;
    this.leaving = true;
    cx.notify();
    cx.spawn(async (ctx) => {
      await ctx.sleep(180);
      closeOverlay(props()?.overlay);
    });
  }

  open(cx, url) {
    if (typeof url !== "string" || !/^https?:\/\/[^\s]+$/i.test(url)) return;
    cx.spawn(async (ctx) => {
      try {
        const platform = window()?.platform;
        const result = platform === "windows" ? await exec("rundll32.exe", ["url.dll,FileProtocolHandler", url])
          : await exec(platform === "macos" ? "open" : "xdg-open", [url]);
        if (result.code !== 0) throw new Error();
      } catch {
        this.error = "Tautan Confluence tidak bisa dibuka.";
        ctx.notify();
      }
    });
  }

  filter(t, key, label, all, options) {
    const selected = this.filters[key];
    const open = this.openFilter === key;
    const valueLabel = options.find((option) => option.value === selected)?.label ?? all;
    const trigger = action(t, "review-summary-filter-" + key, label + ": " + valueLabel + " ▾", (_e, cx) => {
      this.openFilter = this.openFilter === key ? null : key;
      if (key === "pic") this.findPic.set_value("");
      cx.notify();
    }, { active: Boolean(selected) });
    if (!open) return trigger;

    const search = key === "pic" ? this.findPic.value().trim().toLocaleLowerCase() : "";
    const matching = options.filter((item) => item.value && item.label.toLocaleLowerCase().includes(search));
    const entries = [{ value: "", label: all }, ...matching.slice(0, 50)];
    return Popup.new("review-summary-options-" + key, trigger).anchor("bottom_left")
      .content(v_flex().w(key === "pic" ? 250 : 210).max_h(290).rounded(9).border(1).border_color(t.accent)
        .bg(t.surface).p(6).gap(5)
        .when(key === "pic", (el) => el.child(inputBox(t, this.findPic)))
        .child(v_flex().id("review-summary-option-list-" + key).min_h(0).gap(2).overflow_y_scrollbar()
          .children(entries.map((entry, index) => action(t, "review-summary-" + key + "-option-" + index,
            entry.label, (_e, cx) => this.setFilter(cx, key, entry.value), { active: entry.value === selected }))))
        .when(matching.length > 50, (el) => el.child(div().text_color(t.dim).child("Persempit pencarian nama PIC."))));
  }

  render() {
    const t = theme();
    const up = this.entered && !this.leaving;
    const motion = { duration: this.leaving ? 180 : 480, easing: "ease-out" };
    const report = this.report;
    const detail = this.detail;
    const options = report && !detail ? monitoringFilters(report) : {};
    const filtered = SELECTORS.some(([key]) => this.filters[key] !== EMPTY_FILTERS[key]) || Boolean(this.filters.query);
    return v_flex().id("review-summary-surface").size_full().min_h(0).relative()
      .top(up ? 0 : this.leaving ? 18 : 44).opacity(up ? 1 : this.leaving ? 0 : 0.08)
      .transition("top", motion).transition("opacity", motion)
      .on_size_change((size, cx) => { if (size.width > 0 && size.height > 0) this.enter(cx); })
      .rounded(14).overflow_hidden().border(1).border_color(t.accent).bg(t.canvas ?? t.background)
      .text_color(t.foreground).font_family("IBM Plex Mono").text_size(12)
      .child(h_flex().justify_between().items_center().gap(10).px(18).py(12).border_b(1).border_color(t.border)
        .child(v_flex().min_w(0).flex_1().gap(2)
          .child(div().font_semibold().text_size(17).child("Ringkasan Reviewer"))
          .child(div().text_color(t.muted).text_size(10.5).child(
            this.loading ? h_flex().gap(6).items_center()
              .child(svg("mods/luna-review-summary/spinner.svg").size(12).text_color(t.accent).spin(900))
              .child("Memeriksa Confluence…") : this.checkedAt ? "Confluence · Diperbarui " + utcLocalTime(this.checkedAt) : "Confluence")))
        .child(h_flex().gap(6)
          .child(action(t, "review-summary-refresh", "Muat ulang", (_e, cx) => this.refresh(cx, true), { disabled: this.loading }))
          .child(action(t, "review-summary-close", "Tutup", (_e, cx) => this.close(cx)))))
      .when(Boolean(this.error), (el) => el.child(div().px(18).py(8).text_color(t.blocked).child(this.error)))
      .when(Boolean(detail), (el) => el.child(h_flex().px(18).py(10).gap(8).items_center().border_b(1).border_color(t.border)
        .child(action(t, "review-summary-back", "← Ringkasan", (_e, cx) => this.swapBody(cx, () => { this.detail = null; })))
        .child(div().min_w(0).flex_1().child(inputBox(t, this.detailQuery)))))
      .when(Boolean(report && !detail), (el) => el.child(h_flex().px(18).py(10).gap(8).flex_wrap().items_center().border_b(1).border_color(t.border)
        .child(div().min_w(180).flex_1().child(inputBox(t, this.query)))
        .children(SELECTORS.map(([key, label, all, group]) => this.filter(t, key, label, all, options[group] ?? [])))
        .when(filtered, (row) => row.child(action(t, "review-summary-reset", "Reset", (_e, cx) => this.resetFilters(cx))))))
      .child(v_flex().id(detail ? "review-summary-detail-body" : "review-summary-body").min_h(0).flex_1().overflow_y_scrollbar()
        .child(v_flex().p(18).gap(12)
          .opacity(this.bodyShown ? (this.loading && this.report ? 0.6 : 1) : 0).transition("opacity", { duration: 200, easing: "ease-out" })
          .when(Boolean(report && !detail), (el) => el.child(renderMonitoring(t, report, this.filters, {
            open: (cx, url) => this.open(cx, url),
            changePage: (cx, page) => { this.filters = { ...this.filters, page }; cx.notify(); },
            showDetail: (cx, selection) => this.showDetail(cx, selection),
            shown: this.bodyShown,
          })))
          .when(Boolean(report && detail), (el) => el.child(renderMonitoringDetail(t, report, this.filters, detail, {
            open: (cx, url) => this.open(cx, url),
            changePage: (cx, page) => { this.detail = { ...this.detail, page }; cx.notify(); },
            update: (cx, patch) => { this.detail = { ...this.detail, ...patch }; cx.notify(); },
            shown: this.bodyShown,
          })))
          .when(!report && this.loading, (el) => el.child(skeleton(t)))));
  }
}
