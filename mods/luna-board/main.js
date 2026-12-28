// BOARDS: everything about the agent selected in the Explorer.
//
//  - Agent card: name, provider, account name/email/plan.
//  - Usage: Kiro = "session N credits" read from each terminal's screen (hc read);
//           Codex = newest rate_limits in ~/.codex/sessions (5h and weekly windows).
//  - Workers: count / 20 meter and the list; clicking one shows its detail card.
//
// Programs: kiro-cli whoami, powershell (to read the newest Codex session line), hc read.
// Files read: ~/.codex/auth.json (only name, email and plan claims; tokens are never shown).
// Network: none of its own. Writes nothing.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, run, exec, hc, home, readTextFile, window, checking, shared, setShared, openOverlay } from "herdr";
import { MAX_WORKERS, STATUS, activeSpace, sessionTab, workersOf, tabStatus, leadPane, providerOf, workerSession } from "./luna.js";
import { readKiroQuota } from "./quota.js";

const MONO = "IBM Plex Mono";
const ACCOUNT_EVERY = 300_000;
const USAGE_EVERY = 60_000;

function clockScene(hour) {
  if (hour < 5 || hour >= 19) return { art: "night", sky: "#191c2c" };
  if (hour < 11) return { art: "morning", sky: "#302624" };
  if (hour < 16) return { art: "day", sky: "#1b303a" };
  return { art: "evening", sky: "#35232c" };
}

function b64url(s) {
  const map = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const clean = s.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  let bits = 0, value = 0;
  const bytes = [];
  for (const ch of clean) {
    const v = map.indexOf(ch);
    if (v < 0) continue;
    value = (value << 6) | v;
    bits += 6;
    if (bits >= 8) { bits -= 8; bytes.push((value >> bits) & 0xff); }
  }
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (c < 0x80) out += String.fromCharCode(c);
    else if (c < 0xe0) out += String.fromCharCode(((c & 0x1f) << 6) | (bytes[++i] & 0x3f));
    else out += String.fromCharCode(((c & 0x0f) << 12) | ((bytes[++i] & 0x3f) << 6) | (bytes[++i] & 0x3f));
  }
  return out;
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
    cx.timer.every(1000, (cx) => { if (window()?.visible) cx.notify(); });
    cx.timer.every(USAGE_EVERY, (cx) => this.refresh(cx, false));
    cx.timer.every(ACCOUNT_EVERY, (cx) => { this.account = {}; this.refresh(cx, true); });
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
          const raw = await readTextFile(`${home()}\\.codex\\auth.json`);
          if (!raw) { this.account[id] = { state: "signed-out" }; cx.notify(); return; }
          const auth = JSON.parse(raw);
          const token = auth?.tokens?.id_token;
          if (!token) {
            this.account[id] = { state: "ok", name: auth?.OPENAI_API_KEY ? "API key" : "—", email: "—", plan: auth?.auth_mode ?? "—" };
          } else {
            const claims = JSON.parse(b64url(token.split(".")[1] ?? ""));
            const openai = claims["https://api.openai.com/auth"] ?? {};
            this.account[id] = { state: "ok", name: claims.name ?? "ChatGPT", email: claims.email ?? "—",
              plan: `ChatGPT ${openai.chatgpt_plan_type ?? auth.auth_mode ?? ""}`.trim() };
          }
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
          const script = "$f = Get-ChildItem \"$env:USERPROFILE\\.codex\\sessions\" -Recurse -Filter *.jsonl | Sort-Object LastWriteTime -Descending | Select-Object -First 1; " +
            "if ($f) { (Select-String -Path $f.FullName -Pattern '\"rate_limits\"' | Select-Object -Last 1).Line }";
          const r = await exec("powershell", ["-NoProfile", "-Command", script], { timeout: 20000 });
          const line = r.stdout.trim();
          const j = line ? JSON.parse(line) : null;
          const limits = j?.payload?.rate_limits ?? j?.payload?.info?.rate_limits ?? null;
          this.usage.codex = limits ? { state: "ok", limits, at: j.timestamp ?? null } : { state: "none" };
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
    const body = acc.state === "ok"
      ? v_flex().gap(5)
          .child(this.row(t, "account", acc.name))
          .child(this.row(t, "email", acc.email, t.accent))
          .child(this.row(t, "plan", acc.plan))
      : div().text_size(11.5).text_color(t.dim).child(
          acc.state === "loading" ? "Reading account…"
            : acc.state === "signed-out" ? `Not signed in to ${provider.name}.`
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

  meter(t, count, provider) {
    const cells = [];
    for (let i = 0; i < MAX_WORKERS; i++) cells.push(div().flex_1().h(9).bg(i < count ? t.accent : t.raised));
    return this.card(t)
      .child(this.label(t, "WORKERS"))
      .child(h_flex().items_baseline().gap(5)
        .child(div().text_size(26).font_semibold().text_color(t.accent).child(String(count)))
        .child(div().text_size(12).text_color(t.dim).child(`/ ${MAX_WORKERS}`)))
      .child(h_flex().gap(2).children(cells));
  }

  workerList(t, space, selectedId) {
    const workers = workersOf(space);
    if (!workers.length) return this.card(t)
      .child(div().text_size(11.5).text_color(t.dim).child("No native subagents reported for this session."));

    const codex = providerOf(space).id === "codex";
    const grid = v_flex().gap(8);
    for (let index = 0; index < workers.length; index += 2) {
      const row = h_flex().gap(8);
      for (const tab of workers.slice(index, index + 2)) {
        row.child(this.workerTile(t, tab, tab.id === selectedId, codex));
      }
      if (index + 1 === workers.length) row.child(div().flex_1().min_w(0));
      grid.child(row);
    }
    return grid;
  }

  workerTile(t, worker, selected, codex) {
    const label = codex ? worker.name.replace(/^\/root\//, "") : worker.name;
    return v_flex().id(`luna-board-w-${worker.id}`).flex_1().min_w(0).gap(8).p(9)
      .bg(selected ? t.selected : t.surface).border(1).border_color(selected ? t.accent : t.border)
      .cursor_pointer().hover((s) => s.bg(selected ? t.selected : t.hover))
      .tooltip(worker.name)
      .on_click((_e, cx) => { setShared("luna.worker", worker.id); cx.notify(); })
      .child(div().min_w(0).truncate().text_size(12).text_color(t.foreground).child(label))
      .child(h_flex().child(this.status(t, worker.status)));
  }

  refreshWorkerActivity(cx, session, worker) {
    const key = `${session.key}/${worker.id}/${worker.status}`;
    const now = Date.now();
    if (this.activity?.key === key &&
        (this.activity.pending || (this.activity.loaded && worker.status === "done") || now - this.activity.started < 3000)) return;
    const previous = this.activity?.worker === worker.id ? this.activity.items : null;
    const current = { key, worker: worker.id, items: previous, started: now, pending: true, loaded: false };
    this.activity = current;
    cx.spawn(async (cx) => {
      try {
        const script = `${home()}/.config/herdr-app/mods/luna-explorer/codex_workers.py`;
        const result = await exec("python", ["-B", script, "--activity", session.terminal, worker.id], { timeout: 4000 });
        if (result.code === 0) {
          const items = JSON.parse(result.stdout);
          if (Array.isArray(items)) {
            current.items = items;
            current.loaded = true;
          }
        }
      } catch { /* Keep the last available activity. */ }
      finally {
        current.pending = false;
        if (this.activity === current) cx.notify();
      }
    });
  }

  workerActivity(t, worker) {
    const current = this.activity?.worker === worker.id ? this.activity : null;
    const items = current?.items;
    const pane = v_flex().gap(7).min_w(0)
      .child(div().h(1).bg(t.border))
      .child(this.label(t, "ACTIVITY"));
    if (!items?.length) return pane.child(div().text_size(11.5).text_color(t.dim)
      .child(current?.pending ? "Reading activity…" : "No activity recorded yet."));
    return pane.children(items.map((item) =>
      v_flex().min_w(0).gap(4).px(8).py(6).bg(t.background)
        .child(h_flex().justify_between()
          .child(this.label(t, item.label))
          .when(Boolean(item.status), (el) => el.child(this.label(t, item.status))))
        .child(div().min_w(0).text_size(11.5).text_color(t.foreground).child(item.text))));
  }

  workerDetail(t, space, worker, provider) {
    return this.card(t)
      .child(h_flex().items_center().gap(8)
        .child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().text_color(t.foreground).child(worker.name))
        .child(this.status(t, worker.status)))
      .child(div().h(1).bg(t.border))
      .child(this.row(t, "provider", provider.name))
      .child(this.row(t, "parent", sessionTab(space)?.name ?? space.name))
      .when(Boolean(worker.since), (el) => el.child(this.row(t, "started", `${ago(Date.now() - worker.since)} ago`)))
      .when(provider.id === "codex", (el) => el.child(this.workerActivity(t, worker)))
      .child(h_flex().pt(2)
        .child(this.action(t, `luna-back-${worker.id}`, "BACK TO LIST", () => setShared("luna.worker", null))));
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
    const picked = shared("luna.worker");
    const selected = workers.find((x) => x.id === picked) ?? null;
    const session = workerSession(space);
    if (!checking() && selected && session?.provider === "codex") this.refreshWorkerActivity(cx, session, selected);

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
            .on_click((_e, cx) => { this.account = {}; this.quotaAt = 0; this.refresh(cx, true); })
            .child(svg("mods/luna-board/refresh.svg").size(14)))
          .child(this.offsetFrame(t,
            this.action(t, "luna-board-sync", "Sync to Luna Board", () =>
              openOverlay({ mod: "luna-board-sync", kind: "dialog", frame: "none", width: 480 }))
              .h(26).bg(t.surface).border_color(t.border)))))
      .child(v_flex().id("luna-board-body").flex_1().min_h(0).px(12).pb(12).gap(10).overflow_y_scrollbar()
        .child(v_flex().flex_none().gap(10)
          .child(this.offsetFrame(t, this.overviewCard(t, space, provider)))
          .child(h_flex().items_stretch().gap(10)
            .child(v_flex().flex_1().min_w(0).child(this.offsetFrame(t, this.meter(t, workers.filter((worker) => worker.status === "working").length, provider), true)))
            .child(v_flex().flex_1().min_w(0).child(this.offsetFrame(t, this.usageCard(t, space, provider), true)))))
        .child(v_flex().flex_none().mt(5).pt(10).gap(10).border_t(1).border_color(t.border)
          .child(this.label(t, "WORKER LIST"))
          .when(Boolean(selected), (el) => el.child(this.offsetFrame(t, this.workerDetail(t, space, selected, provider))))
          .child(this.workerList(t, space, selected?.id))));
  }
}
