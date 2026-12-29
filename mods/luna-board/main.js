// BOARDS: everything about the agent selected in the Explorer.
//
//  - Agent card: name, provider, account name/email/plan.
//  - Usage: Kiro = "session N credits" read from each terminal's screen (hc read);
//           Codex = newest rate_limits in ~/.codex/sessions (5h and weekly windows).
//  - Workers: count / 20 meter.
//  - Reviewer: Confluence review totals and reviewer breakdown.
//
// Reads Codex account metadata and usage from CODEX_HOME (default: ~/.codex).

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, run, exec, hc, appHome, window, layout, checking, shared, setShared, nextCommand, openOverlay } from "herdr";
import { MAX_WORKERS, STATUS, activeSpace, sessionTab, workersOf, tabStatus, leadPane, providerOf } from "./luna.js";
import { pythonCommand, readKiroQuota } from "./quota.js";

const MONO = "IBM Plex Mono";
const ACCOUNT_EVERY = 300_000;
const USAGE_EVERY = 60_000;
const CONFLUENCE_EVERY = 180_000;
const READY_CACHE_MAX_AGE = 15 * 60_000;
const READY_KEY = "luna.review-summary.counts";

function boardVisible(node) {
  if (!node || node.hidden) return false;
  return node.id === "board" || (node.children ?? []).some(boardVisible);
}

function clockScene(hour) {
  if (hour < 5 || hour >= 19) return { art: "night", sky: "#191c2c" };
  if (hour < 11) return { art: "morning", sky: "#302624" };
  if (hour < 16) return { art: "day", sky: "#1b303a" };
  return { art: "evening", sky: "#35232c" };
}

async function readCodex(kind) {
  const result = await exec(pythonCommand(), ["-B", appHome() + "/mods/luna-board/codex.py", kind], { timeout: 20000 });
  if (result.code !== 0) throw new Error("Codex data reader failed.");
  return JSON.parse(result.stdout);
}

function ago(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

function resetIn(unixSeconds) {
  if (!unixSeconds) return "";
  const ms = unixSeconds * 1000 - Date.now();
  return ms > 0 ? `resets in ${ago(ms)}` : "reset";
}

function icon(program, size, color) {
  if (!program?.icon) return null;
  return program.tint ? svg(program.icon).size(size).flex_none().text_color(color) : image(program.icon).size(size).flex_none();
}

export default class LunaBoard extends View {
  init(_props, cx) {
    this.account = {};   // provider id -> { state, name, email, plan, kind }
    this.usage = {};     // provider id -> data
    this.credits = {};   // terminal address -> session credits
    this.quota = null;   // Kiro account quota: { used, limit, resets, plan }
    this.quotaAt = 0;
    try { this.quota = JSON.parse(localStorage.getItem("kiro.quota") ?? "null"); } catch { /* ignore */ }
    if (checking()) return;
    this.refresh(cx, true);
    this.loadConfluenceTasks(cx);
    this.warmReady(cx);
    cx.spawn(async () => {
      for (;;) {
        if (await nextCommand() === "review-summary") this.openReviewSummary();
      }
    });
    cx.timer.every(1000, (cx) => { if (window()?.visible) cx.notify(); });
    cx.timer.every(USAGE_EVERY, (cx) => this.refresh(cx, false));
    cx.timer.every(ACCOUNT_EVERY, (cx) => { this.account = {}; this.refresh(cx, true); });
    cx.timer.every(CONFLUENCE_EVERY, (cx) => {
      if (window()?.visible && boardVisible(layout())) {
        this.loadConfluenceTasks(cx);
        this.warmReady(cx);
      }
    });
  }

  refresh(cx, force) {
    if (!force && !window()?.visible) return;
    const space = activeSpace();
    if (!space) return;
    const provider = providerOf(space);
    if (!this.account[provider.id]) this.loadAccount(cx, provider.id);
    this.loadUsage(cx, provider.id, space);
  }

  loadAccount(cx, id) {
    this.account[id] = { state: "loading" };
    cx.spawn(async (cx) => {
      try {
        if (id === "kiro") {
          const r = await exec("kiro-cli", ["whoami", "-f", "json"], { timeout: 20000 });
          if (r.code !== 0) { this.account[id] = { state: "signed-out" }; cx.notify(); return; }
          const j = JSON.parse(r.stdout.trim());
          this.account[id] = { state: "ok", name: j.accountType === "BuilderId" ? "AWS Builder ID" : j.accountType ?? "Kiro",
            email: j.email ?? "—", plan: j.region ? `${j.accountType} · ${j.region}` : j.accountType ?? "—" };
        } else if (id === "codex") {
          this.account[id] = await readCodex("account");
        } else {
          this.account[id] = { state: "unknown" };
        }
      } catch (e) {
        this.account[id] = { state: "error", error: String(e?.message ?? e) };
      }
      cx.notify();
    });
  }

  loadQuota(cx) {
    if (this.quotaBusy || Date.now() - this.quotaAt < 600_000) return;
    this.quotaBusy = true;
    this.quotaAt = Date.now();
    cx.spawn(async (cx) => {
      try {
        this.quota = await readKiroQuota(cx);
        this.quotaError = null;
        localStorage.setItem("kiro.quota", JSON.stringify(this.quota));
      } catch (e) {
        this.quotaError = String(e?.message ?? e);
      }
      this.quotaBusy = false;
      cx.notify();
    });
  }

  kiroUsage(t) {
    const q = this.quota;
    const card = this.card(t).child(h_flex().justify_between().items_center().gap(6)
      .child(this.label(t, "USAGE"))
      .when(Boolean(q?.resets), (el) => el.child(this.label(t, `reset ${q.resets}`))));
    if (!q) {
      return card.child(div().text_size(11.5).text_color(t.dim).child(
        this.quotaError ? `Could not read quota: ${this.quotaError}` : "Reading Kiro quota…"));
    }
    const percent = q.limit ? (q.used / q.limit) * 100 : 0;
    return card
      .child(div().text_size(24).font_semibold().text_color(t.accent).child(q.used.toFixed(2)))
      .child(div().text_size(11).text_color(t.muted).child(`of ${q.limit} credits (${percent.toFixed(1)}%)`))
      .child(this.bar(t, percent, t.accent))
      .child(this.row(t, "left", (q.limit - q.used).toFixed(2)))
      .child(this.row(t, "plan", q.plan ?? "—"))
      .when(Boolean(this.quotaError), (el) => el.child(div().text_size(10).text_color(t.blocked).child("Refresh failed, last value shown")));
  }

  loadUsage(cx, id, space) {
    if (id === "kiro") this.loadQuota(cx);
    cx.spawn(async (cx) => {
      // Session credits printed by each terminal of this agent (Kiro shows "session N credits").
      for (const tab of space.tabs) {
        const pane = leadPane(tab.id);
        if (!pane?.terminal) continue;
        try {
          const r = await hc(["read", pane.terminal, "--lines", "200"]);
          const hits = [...(r.stdout ?? "").matchAll(/session\s+([\d.,]+)\s+credits/gi)];
          if (hits.length) this.credits[pane.terminal] = parseFloat(hits.at(-1)[1].replace(",", ""));
        } catch { /* terminal gone */ }
      }
      if (id === "codex") {
        try {
          this.usage.codex = await readCodex("usage");
        } catch (e) {
          this.usage.codex = { state: "error", error: String(e?.message ?? e) };
        }
      }
      cx.notify();
    });
  }

  // ---- pieces ----

  card(t) {
    return v_flex().flex_none().bg(t.surface).border(1).border_color(t.border).p(13).gap(8);
  }

  offsetFrame(t, card, fill = false) {
    const offset = 4;
    return v_flex().relative().pr(offset).pb(offset)
      .when(fill, (el) => el.flex_1())
      .when(!fill, (el) => el.flex_none())
      .child(div().absolute().top(offset).right(0).bottom(offset).w(offset).bg(t.accent))
      .child(div().absolute().left(offset).right(0).bottom(0).h(offset).bg(t.accent))
      .child(fill ? card.flex_1() : card);
  }

  clock(t) {
    const jakarta = new Date(Date.now() + 7 * 60 * 60 * 1000);
    const time = jakarta.toISOString().slice(11, 19);
    const scene = clockScene(jakarta.getUTCHours());
    return h_flex().relative().h(56).flex_none().bg(scene.sky).overflow_hidden()
      .child(image(`mods/luna-board/clock-art/${scene.art}.svg`).absolute().right(0).bottom(0).w(102).h(51))
      .child(h_flex().relative().size_full().items_center().px(8).gap(10)
        .child(div().text_size(30).font_semibold().text_color(t.foreground).child(time))
        .child(h_flex().items_center().gap(5)
          .child(div().text_size(11).font_semibold().text_color(t.muted).child("WIB"))
          .child(div().size(5).flex_none().bg(t.accent).opacity(jakarta.getUTCSeconds() % 2 === 0 ? 1 : 0))));
  }

  label(t, text) {
    return div().text_size(10).font_semibold().text_color(t.dim).child(text);
  }

  row(t, key, value, color) {
    return h_flex().justify_between().gap(10).text_size(11.5)
      .child(div().flex_none().text_color(t.dim).child(key))
      .child(div().min_w(0).truncate().text_color(color ?? t.foreground).child(value));
  }

  bar(t, percent, color) {
    const p = Math.max(0, Math.min(100, percent ?? 0));
    return div().h(8).w_full().bg(t.raised).child(div().h(8).bg(color).w(`${p}%`));
  }

  overviewCard(t, space, provider) {
    const acc = this.account[provider.id] ?? { state: "loading" };
    const main = sessionTab(space);
    const pic = icon(provider.program, 18, t.accent);
    // While loading, keep the three rows and pulse only their values so the card keeps its height.
    const skeleton = (width) => div().w(width).h(12).rounded(3).bg(t.raised).loop("opacity", { from: 0.35, to: 0.9, period: 1200 });
    const body = acc.state === "loading"
      ? v_flex().gap(5)
          .child(this.row(t, "account", skeleton(90)))
          .child(this.row(t, "email", skeleton(170)))
          .child(this.row(t, "plan", skeleton(90)))
      : acc.state === "ok"
      ? v_flex().gap(5)
          .child(this.row(t, "account", acc.name))
          .child(this.row(t, "email", acc.email, t.accent))
          .child(this.row(t, "plan", acc.plan))
      : div().text_size(11.5).text_color(t.dim).child(
          acc.state === "signed-out" ? `Not signed in to ${provider.name}.`
            : acc.state === "unknown" ? "No account reader for this provider."
            : `Could not read account: ${acc.error ?? ""}`);
    return this.card(t)
      .child(this.clock(t))
      .child(div().h(1).bg(t.border))
      .child(h_flex().items_center().gap(9)
        .when(Boolean(pic), (el) => el.child(pic))
        .child(v_flex().flex_1().min_w(0)
          .child(div().text_size(17).font_semibold().text_color(t.foreground).truncate().child(space.name.toUpperCase()))
          .child(div().text_size(10.5).text_color(t.dim).child(`provider · ${provider.name}`)))
        .child(this.status(t, tabStatus(main))))
      .child(div().h(1).bg(t.border))
      .child(body);
  }

  status(t, status) {
    const s = STATUS[status] ?? STATUS.idle;
    const c = t[s.color] ?? t.dim;
    return div().flex_none().text_size(9).font_semibold().px(6).h(17).flex().items_center()
      .bg(c + "22").text_color(c).child(s.label);
  }

  usageCard(t, space, provider) {
    const terminals = space.tabs.map((tab) => ({ tab, pane: leadPane(tab.id) })).filter((x) => x.pane?.terminal);
    const withCredits = terminals.filter((x) => this.credits[x.pane.terminal] != null);
    const total = withCredits.reduce((sum, x) => sum + this.credits[x.pane.terminal], 0);
    const card = this.card(t).child(this.label(t, "USAGE"));

    if (provider.id === "codex") {
      const u = this.usage.codex;
      if (!u || u.state !== "ok") {
        return card.child(div().text_size(11.5).text_color(t.dim).child(
          !u ? "Reading Codex usage…" : u.state === "none" ? "No Codex usage recorded yet. Send Codex a message first." : `Could not read usage: ${u.error ?? ""}`));
      }
      const { primary, secondary, credits, plan_type } = u.limits;
      const line = (name, w, color) => w ? v_flex().gap(4)
        .child(h_flex().justify_between().text_size(11.5)
          .child(div().text_color(t.muted).child(name))
          .child(div().text_color(t.foreground).child(`${w.used_percent ?? 0}% used`)))
        .child(this.bar(t, w.used_percent, color))
        .child(div().text_size(10).text_color(t.dim).child(resetIn(w.resets_at))) : null;
      return card
        .when(Boolean(primary), (el) => el.child(line(`${Math.round((primary.window_minutes ?? 300) / 60)}h limit`, primary, t.accent)))
        .when(Boolean(secondary), (el) => el.child(line("weekly limit", secondary, t.done)))
        .child(this.row(t, "plan", plan_type ?? "—"))
        .child(this.row(t, "credits", credits?.unlimited ? "unlimited" : credits?.has_credits ? String(credits.balance ?? "yes") : "none"));
    }

    if (provider.id === "kiro") return this.kiroUsage(t);

    if (withCredits.length === 0) {
      return card.child(div().text_size(11.5).text_color(t.dim).child(
        provider.id === "kiro" ? "No credit line on screen yet. Kiro prints it after a turn." : "No usage source for this provider."));
    }
    return card
      .child(h_flex().items_baseline().gap(6)
        .child(div().text_size(26).font_semibold().text_color(t.accent).child(total.toFixed(2)))
        .child(div().text_size(11).text_color(t.dim).child("credits this session")))
      .children(withCredits.map((x) => this.row(t, x.tab.name, `${this.credits[x.pane.terminal].toFixed(2)} cr`)))
      .child(div().text_size(10).text_color(t.dim).child("from each terminal's \"session N credits\" line"));
  }

  meter(t, count) {
    const cells = [];
    for (let i = 0; i < MAX_WORKERS; i++) cells.push(div().flex_1().h(9).bg(i < count ? t.accent : t.raised));
    return this.card(t)
      .child(this.label(t, "WORKERS"))
      .child(h_flex().items_baseline().gap(5)
        .child(div().text_size(26).font_semibold().text_color(t.accent).child(String(count)))
        .child(div().text_size(12).text_color(t.dim).child(`/ ${MAX_WORKERS}`)))
      .child(h_flex().gap(2).children(cells));
  }

  loadConfluenceTasks(cx) {
    if (this.confluenceLoading) return;
    this.confluenceLoading = true;
    this.confluenceError = null;
    cx.spawn(async (cx) => {
      try {
        const root = appHome();
        const args = ["-B", root + "/mods/luna-board/confluence_tasks.py", root];
        const result = await exec(pythonCommand(), args, { timeout: 45000 });
        if (result.code !== 0) throw new Error("MCP Confluence belum bisa dijalankan.");
        const report = JSON.parse(result.stdout);
        if (report.error) throw new Error(report.error);
        if (!Number.isInteger(report.total)) {
          throw new Error("Ringkasan Confluence tidak valid.");
        }
        this.reviewDashboard = report;
      } catch (failure) {
        this.confluenceError = failure.message;
      } finally {
        this.confluenceLoading = false;
        cx.notify();
      }
    });
  }

  warmReady(cx) {
    const previous = shared(READY_KEY);
    const last = Math.max(this.readyAttempt ?? 0, previous?.coverage ? previous.checkedAt : 0);
    if (Date.now() - last <= READY_CACHE_MAX_AGE) return;
    this.readyAttempt = Date.now();
    cx.spawn(async (cx) => {
      try {
        const root = appHome();
        const result = await exec(pythonCommand(), ["-B", root + "/mods/luna-board/confluence_tasks.py", root, "--warm-details"],
          { timeout: 125000 });
        if (result.code !== 0) return;
        const snapshot = JSON.parse(result.stdout);
        if (snapshot.coverage && snapshot.checkedAt > (shared(READY_KEY)?.checkedAt ?? 0)) {
          setShared(READY_KEY, snapshot);
        }
      } catch { /* Keep the last verified count on a failed background refresh. */ }
      cx.notify();
    });
  }

  reviewStat(t, label, count, description, color) {
    return this.offsetFrame(t, this.card(t).min_w(0).border_color(t.accent)
      .child(div().font_semibold().text_size(11).text_color(t.foreground).child(label))
      .child(div().text_size(25).font_semibold().text_color(color).child(count == null ? "—" : String(count)))
      .child(div().text_size(10.5).text_color(t.muted).child(description)), true);
  }

  openReviewSummary() {
    openOverlay({ mod: "luna-review-summary", kind: "dialog", modal: true, frame: "none", width: 0.90, height: 0.86 });
  }

  reviewerSummary(t) {
    const report = this.reviewDashboard;
    const saved = shared(READY_KEY);
    // Per-NCM numbers from the detailed scan; one checked feature counts as reviewed.
    const board = saved?.board && Date.now() - saved.checkedAt <= READY_CACHE_MAX_AGE ? saved.board : null;
    const total = board?.total ?? report?.total;
    const missing = board && Number.isInteger(board.total) ? board.total - board.read : 0;
    const totalDetail = !board ? "Semua review saya" : missing > 0 ? board.read + " terbaca · " + missing + " belum terbaca"
      : "NCM 2026 yang mencantumkan saya";
    // Short on the board; the per-bucket breakdown lives in the PIC & anomali modal.
    const summary = this.offsetFrame(t, this.card(t).min_w(0).border_color(t.accent)
      .child(div().font_semibold().text_size(11).text_color(t.foreground).child("Summary"))
      // Headline is what is still on me; reviewed by me or by another BE no longer is.
      .child(div().text_size(19).font_semibold().text_color(t.accent)
        .child(board ? (board.todo ?? board.read - board.done) + " NCM tanggungan" : "—"))
      .child(div().text_size(10.5).text_color(t.muted)
        .child(board ? board.done + board.byOthers + (board.noBackend ?? 0) + "/" + board.read + " beres · " + board.done + " saya · "
          + board.byOthers + " orang lain" + (board.noBackend ? " · " + board.noBackend + " tanpa BE" : "")
          : "Menunggu pemindaian Confluence…"))
      .child(h_flex().child(this.action(t, "luna-review-summary-details", "PIC & anomali", () =>
        this.openReviewSummary()))), true);

    return v_flex().flex_none().mt(5).pt(10).gap(10).border_t(1).border_color(t.border)
      .child(h_flex().justify_between().items_center().gap(6)
        .child(this.label(t, board ? "RINGKASAN REVIEWER · 2026" : "RINGKASAN REVIEWER"))
        .child(this.action(t, "luna-board-open-reviewer", "Buka Reviewer →", () => {
          run("layout.show", { id: "reviewer-panel" });
          run("layout.hide", { id: "panel" });
        })))
      .when(this.confluenceLoading && !report, (el) => el.child(div().text_size(11).text_color(t.dim).child("Memuat Confluence…")))
      .when(Boolean(this.confluenceError), (el) => el.child(div().text_size(11).text_color(t.blocked).child(this.confluenceError)))
      .child(h_flex().items_stretch().gap(10)
        .child(summary)
        .child(this.reviewStat(t, "Total Review", total, totalDetail, t.foreground)))
      .child(h_flex().items_stretch().gap(10)
        .child(this.reviewStat(t, "Done Review", board?.done, "NCM sudah saya centang (min. 1 fitur)", t.accent))
        .child(this.reviewStat(t, "Ready to Review", board?.ready, "NCM kosong: tanpa hasil BE & ceklis", t.working)));
  }

  action(t, id, text, fn) {
    return div().id(id).px(9).h(24).flex().items_center().border(1).border_color(t.input)
      .text_size(10.5).font_semibold().text_color(t.foreground).cursor_pointer()
      .hover((s) => s.bg(t.hover).border_color(t.accent)).on_click(fn).child(text);
  }

  render(cx) {
    const t = theme();
    const space = activeSpace();
    if (!space) return v_flex().size_full().bg(t.canvas).font_family(MONO).p(14).child(div().text_color(t.dim).child("No agent selected."));
    const provider = providerOf(space);
    const workers = workersOf(space);

    // Load this agent's account the first time it is shown.
    if (!checking() && !this.account[provider.id]) this.loadAccount(cx, provider.id);
    if (!checking() && this.shownSpace !== space.id) { this.shownSpace = space.id; this.loadUsage(cx, provider.id, space); }

    return v_flex().size_full().min_h(0).bg(t.canvas).font_family(MONO).text_size(12.5)
      .child(h_flex().flex_none().px(14).pt(12).pb(8).gap(8).items_center()
        .child(v_flex().flex_1().min_w(0)
          .child(div().text_size(13).font_semibold().text_color(t.foreground).child("BOARDS"))
          .child(div().truncate().text_size(10.5).text_color(t.dim).child(`${space.name} · ${provider.name}`)))
        .child(h_flex().flex_none().items_center().gap(5)
          .child(div().id("luna-board-refresh").size(26).flex().items_center().justify_center()
            .text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Refresh")
            .on_click((_e, cx) => {
              this.account = {};
              this.quotaAt = 0;
              this.refresh(cx, true);
              this.loadConfluenceTasks(cx);
            })
            .child(svg("mods/luna-board/refresh.svg").size(14)))
          .child(this.offsetFrame(t,
            this.action(t, "luna-board-sync", "Sync to Luna Board", () =>
              openOverlay({ mod: "luna-board-sync", kind: "dialog", frame: "none", width: 480 }))
              .h(26).bg(t.surface).border_color(t.border)))))
      .child(v_flex().id("luna-board-body").flex_1().min_h(0).px(12).pb(12).gap(10).overflow_y_scrollbar()
        .child(v_flex().flex_none().gap(10)
          .child(this.offsetFrame(t, this.overviewCard(t, space, provider)))
          .child(h_flex().items_stretch().gap(10)
            .child(v_flex().flex_1().min_w(0).child(this.offsetFrame(t, this.meter(t, workers.filter((worker) => worker.status === "working").length), true)))
            .child(v_flex().flex_1().min_w(0).child(this.offsetFrame(t, this.usageCard(t, space, provider), true)))))
        .child(this.reviewerSummary(t)));
  }
}
