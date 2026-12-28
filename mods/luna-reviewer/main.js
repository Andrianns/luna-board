import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { agents, checking, exec, hc, home, layout, props, run, setShared, shared, spaces, theme, window } from "herdr";

const PANEL = "reviewer-panel";
const PAGE_SIZE = 16;
const AGENT_REVIEWS = "luna.reviewer.agent-requests";
const STATUS = {
  waiting: "Menunggu review",
  reviewing: "Sedang direview",
  changes: "Perlu revisi",
  approved: "Disetujui",
};
const stop = (_event, cx) => cx.stop_propagation();
const pause = (cx, ms) => new Promise((resolve) => cx.timer.after(ms, resolve));

function hidden(node, id) {
  if (node?.id === id) return Boolean(node.hidden);
  return (node?.children ?? []).some((child) => hidden(child, id));
}

function webURL(value) {
  if (typeof value !== "string" || !/^https?:\/\/[^/?#@\s]+(?:[/?#][^\s]*)?$/i.test(value)) return null;
  return value;
}

async function http(url, options = {}) {
  const timeout = options.timeout ?? 8;
  const args = ["--silent", "--show-error", "--max-time", String(timeout), "--noproxy", "localhost,127.0.0.1,::1",
    "--write-out", "\n%{http_code}"];
  if (options.method) args.push("--request", options.method);
  if (options.body) args.push("--header", "Content-Type: application/json", "--data-binary", options.body);
  const result = await exec(window()?.platform === "windows" ? "curl.exe" : "curl", [...args, "--", url], { timeout: (timeout + 2) * 1000 });
  if (result.code !== 0) throw new Error("Layanan lokal tidak dapat dijangkau.");
  const separator = result.stdout.lastIndexOf("\n");
  return { status: Number(result.stdout.slice(separator + 1)), text: result.stdout.slice(0, separator) };
}

function action(t, id, label, click, active = false) {
  return div().id(id).flex_none().h(26).px(8).flex().items_center().text_size(11).font_semibold()
    .bg(active ? t.accent : t.surface).text_color(active ? t.accent_foreground : t.foreground)
    .border(1).border_color(active ? t.accent : t.border).cursor_pointer()
    .hover((s) => s.border_color(t.accent)).on_mouse_down("left", stop).on_click(click).child(label);
}

function openAgents() {
  const roster = new Map();
  for (const agent of agents()) {
    const key = agent.pane ?? agent.tab;
    if (roster.has(key)) continue;
    const label = agent.program?.name || agent.space_name;
    roster.set(key, { space: agent.space, tab: agent.tab, ...(agent.pane ? { pane: agent.pane } : {}),
      label: agent.pane_name ? label + " · " + agent.pane_name : label, focused: Boolean(agent.focused) });
  }
  return [...roster.values()];
}

function activeAgent(roster = openAgents()) {
  const space = spaces().find((item) => item.active);
  if (!space) return null;
  const tab = space.tabs.find((item) => item.active);
  const running = roster.filter((agent) => agent.space === space.id && agent.tab === tab?.id);
  return running.find((agent) => agent.focused) ?? (running.length === 1 ? running[0] : null);
}

function inputField(t, label, state) {
  return v_flex().gap(3)
    .child(div().text_size(11).text_color(t.muted).child(label))
    .child(div().px(8).border(1).border_color(t.border).bg(t.canvas ?? t.background).child(Input.new(state).h(28).w_full()));
}

export default class LunaReviewer extends View {
  init(_props, cx) {
    const config = props() ?? {};
    this.folder = config.moonveilFolder ?? home() + "/Personal/moonveil";
    this.apiBase = (config.apiUrl ?? "http://127.0.0.1:8081").replace(/\/+$/, "");
    this.webBase = (config.webUrl ?? "http://127.0.0.1:5173").replace(/\/+$/, "");
    this.search = InputState.new({ placeholder: "Cari repo, NCM, atau PIC" });
    this.rows = [];
    this.offset = 0;
    this.agentOnly = false;
    this.query = "";
    this.queueVersion = 0;
    this.detailVersion = 0;
    this.search.on("change", (_event, cx) => {
      const version = ++this.queueVersion;
      this.query = this.search.value().trim();
      this.loading = true;
      this.rows = [];
      this.openCard = null;
      this.more = false;
      this.queueError = null;
      cx.notify();
      cx.timer.after(250, (cx) => { if (version === this.queueVersion) this.loadQueue(cx); });
    });
    if (checking()) return;
    this.loadQueue(cx);
    cx.timer.every(30_000, (cx) => {
      if (!this.openCard && !this.saving && !this.loading && !this.starting && !this.queueError && this.offset <= PAGE_SIZE
        && window()?.visible && !hidden(layout(), PANEL)) this.loadQueue(cx);
    });
  }

  async request(path, options = {}) {
    const base = webURL(this.apiBase);
    if (!base) throw new Error("Alamat API Moonveil tidak valid.");
    let response;
    try {
      response = await http(base + "/api/v1/review-queue" + path, options);
    } catch {
      const error = new Error("API Moonveil tidak dapat dijangkau.");
      error.offline = true;
      throw error;
    }
    if (response.status === 404) throw new Error("Permintaan review tidak ditemukan.");
    if (response.status === 409 && path === "/requests" && options.method === "POST") throw new Error("Kode NCM ini sudah ada di Moonveil.");
    if (response.status < 200 || response.status >= 300) throw new Error("Moonveil gagal memproses permintaan (" + response.status + ").");
    try { return JSON.parse(response.text); }
    catch { throw new Error("Moonveil mengembalikan data yang tidak valid."); }
  }

  loadQueue(cx, append = false) {
    const version = ++this.queueVersion;
    const offset = append ? this.offset : 0;
    const query = this.query;
    this.loading = true;
    this.queueError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const page = await this.request("/requests?limit=" + PAGE_SIZE + "&offset=" + offset + "&q=" + encodeURIComponent(query));
        if (!Array.isArray(page)) throw new Error("Antrean review tidak valid.");
        if (version !== this.queueVersion) return;
        const merged = new Map((append ? this.rows : []).map((row) => [row.id, row]));
        for (const row of page) merged.set(row.id, row);
        this.rows = [...merged.values()];
        this.offset = offset + page.length;
        this.more = page.length === PAGE_SIZE;
      } catch (error) {
        if (version === this.queueVersion) this.queueError = error;
      } finally {
        if (version === this.queueVersion) { this.loading = false; cx.notify(); }
      }
    });
  }

  toggleReview(cx, id, force = false) {
    const version = ++this.detailVersion;
    const wasOpen = this.openCard === id;
    this.openCard = wasOpen && !force ? null : id;
    this.detail = null;
    this.detailError = null;
    this.editing = null;
    cx.notify();
    if (this.openCard == null) return;
    cx.spawn(async (cx) => {
      try {
        const detail = await this.request("/requests/" + encodeURIComponent(id));
        if (version === this.detailVersion) this.detail = detail;
      } catch (error) { if (version === this.detailVersion) this.detailError = error.message; }
      if (version === this.detailVersion) cx.notify();
    });
  }

  setStatus(cx, change, status) {
    if (this.saving || change.status === status) return;
    this.saving = change.id;
    this.actionError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const result = await this.request("/changes/" + encodeURIComponent(change.id) + "/status", {
          method: "PATCH", body: JSON.stringify({ status }),
        });
        change.status = result.status ?? status;
        this.editing = null;
        this.loadQueue(cx);
      } catch (error) { this.actionError = error.message; }
      finally { this.saving = null; cx.notify(); }
    });
  }

  startCreate(cx) {
    if (this.form) return;
    const field = (placeholder) => InputState.new({ placeholder });
    const roster = openAgents();
    this.form = {
      roster, agent: activeAgent(roster), ncm: field("Kode NCM"), title: field("Judul permintaan"),
      lead: field("Nama squad lead"), pic: field("Nama PIC fitur pertama"), feature: field("Nama fitur (opsional)"),
      mig: field("URL MIG (opsional)"), result: field("URL hasil review (opsional)"), priority: "normal",
    };
    this.formError = null;
    cx.notify();
    this.form.ncm.focus();
  }

  createReview(cx) {
    const form = this.form;
    if (!form || this.creating) return;
    const code = form.ncm.value().trim().toUpperCase();
    const title = form.title.value().trim();
    const pic = form.pic.value().trim();
    const documents = [["mig", form.mig], ["review_result", form.result]]
      .map(([kind, input]) => ({ kind, url: input.value().trim() })).filter((doc) => doc.url);
    const samePrefix = title.toUpperCase().startsWith(code + "-") || title.toUpperCase().startsWith(code + " -");
    const defaultFeature = ((samePrefix ? title.slice(code.length).replace(/^\s*-\s*/, "").trim() : title) || title).slice(0, 300);
    const feature = form.feature.value().trim() || defaultFeature;
    const lead = form.lead.value().trim();
    this.formError = !/^[A-Z0-9][A-Z0-9._-]{0,71}$/.test(code) ? "Isi kode NCM yang valid."
      : !title || !pic ? "Isi judul dan PIC fitur pertama."
      : title.length > 1750 || pic.length > 100 || lead.length > 100 || feature.length > 300 ? "Ada isian yang terlalu panjang."
      : documents.some((doc) => !webURL(doc.url)) ? "Tautan dokumen harus memakai HTTP atau HTTPS." : null;
    if (this.formError) { cx.notify(); return; }
    this.creating = true;
    this.actionError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const created = await this.request("/requests", {
          method: "POST", body: JSON.stringify({
            ncm_code: code, title, squad_lead: lead, priority: form.priority, documents,
            first_feature: { title: feature, pic, assigned_to_me: true },
          }),
        });
        if (!created?.id) throw new Error("Moonveil tidak mengembalikan ID permintaan.");
        this.form = null;
        if (form.agent) {
          const key = this.apiBase + "/" + created.id;
          const { focused, ...link } = form.agent;
          try { setShared(AGENT_REVIEWS, { ...(shared(AGENT_REVIEWS) ?? {}), [key]: link }); }
          catch { this.actionError = "Review sudah dibuat di Moonveil. Tautan agent gagal disimpan."; }
        }
        if (this.query) this.search.set_value("");
        this.query = "";
        this.agentOnly = false;
        this.loadQueue(cx);
      } catch (error) { this.formError = error.message; }
      finally { this.creating = false; cx.notify(); }
    });
  }

  launchAPI(cx) {
    if (this.starting) return;
    this.starting = true;
    this.actionError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const result = await hc(["run", "--json", "--bg", "--no-parent", "--no-notify", "--name", "luna-moonveil-api",
          "--cwd", this.folder + "/Backend", "--", "go", "run", "."]);
        if (result.code !== 0) throw new Error("API Moonveil tidak bisa dimulai dari folder yang dikonfigurasi.");
        for (let i = 0; i < 24; i++) {
          try {
            await this.request("/requests?limit=1");
            this.loadQueue(cx);
            return;
          } catch {
            await pause(cx, 500);
          }
        }
        this.actionError = "API belum siap. Cek proses luna-moonveil-api.";
      } catch (error) { this.actionError = error.message; }
      finally { this.starting = false; cx.notify(); }
    });
  }

  open(cx, url) {
    if (!webURL(url)) return;
    this.actionError = null;
    cx.spawn(async (cx) => {
      try {
        const os = window()?.platform;
        const result = os === "windows" ? await exec("rundll32.exe", ["url.dll,FileProtocolHandler", url])
          : await exec(os === "macos" ? "open" : "xdg-open", [url]);
        if (result.code !== 0) throw new Error();
      } catch {
        this.actionError = "Tautan tidak bisa dibuka.";
        cx.notify();
      }
    });
  }

  openMoonveil(cx, id) {
    const base = webURL(this.webBase);
    if (!base || this.webStarting) return;
    this.webStarting = true;
    this.actionError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      const available = async () => {
        try {
          const response = await http(base, { timeout: 2 });
          return response.status >= 200 && response.status < 300;
        } catch { return false; }
      };
      try {
        if (!await available() && base === "http://127.0.0.1:5173") {
          const result = await hc(["run", "--json", "--bg", "--no-parent", "--no-notify", "--name", "luna-moonveil-web",
            "--cwd", this.folder, "--", "node", "node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", "5173", "--strictPort"]);
          if (result.code !== 0) throw new Error("Frontend Moonveil gagal dimulai.");
          for (let i = 0; i < 16 && !await available(); i++) await pause(cx, 500);
        }
        if (!await available()) throw new Error("Frontend Moonveil belum bisa dijangkau.");
        this.open(cx, base + "/#reviews" + (id == null ? "" : "/" + encodeURIComponent(id)));
      } catch (error) { this.actionError = error.message; }
      finally { this.webStarting = false; cx.notify(); }
    });
  }

  agentLink(row) {
    return (shared(AGENT_REVIEWS) ?? {})[this.apiBase + "/" + row.id];
  }

  focusAgent(link) {
    const space = spaces().find((item) => item.id === link.space);
    if (!space) return;
    run("space.select", { id: space.id });
    if (space.tabs.some((tab) => tab.id === link.tab)) run("tab.select", { id: link.tab });
    if (link.pane && agents().some((agent) => agent.pane === link.pane && agent.space === link.space)) run("pane.focus", { pane: link.pane });
  }

  requestCard(t, row) {
    const id = "ncm-" + row.id;
    const approved = row.my_approved_count ?? 0;
    const count = row.my_change_count ?? 0;
    const progress = count ? Math.max(0, Math.min(100, approved * 100 / count)) : 0;
    const open = this.openCard === row.id;
    const link = this.agentLink(row);
    const priority = row.priority === "expedited";
    const title = row.title || row.ncm_code || "Permintaan review";
    const fullTitle = row.ncm_code && !title.toUpperCase().startsWith(row.ncm_code.toUpperCase()) ? row.ncm_code + " · " + title : title;
    const displayTitle = fullTitle.length > 100 ? fullTitle.slice(0, 97).trimEnd() + "…" : fullTitle;
    return v_flex().id(id).flex_basis("48%").min_w(270).flex_grow(1).max_w_full()
      .rounded(8).overflow_hidden().border(1).border_color(open ? t.accent : t.border).bg(t.surface)
      .child(v_flex().p(11).gap(9)
        .child(h_flex().justify_between().items_center()
          .child(div().size(24).rounded(5).bg(t.raised).flex().items_center().justify_center()
            .child(svg("mods/luna-reviewer/review.svg").size(14).text_color(t.accent)))
          .child(div().px(7).py(2).rounded(8).border(1).border_color(priority ? t.accent : t.border)
            .text_size(10).text_color(priority ? t.accent : t.muted).child(priority ? "Percepatan" : "Normal")))
        .child(div().max_h(46).overflow_hidden().text_size(15).font_semibold().tooltip(fullTitle).child(displayTitle))
        .child(h_flex().flex_wrap().gap(12)
          .child(v_flex().gap(2).child(div().text_size(10).text_color(t.dim).child("Fitur review saya"))
            .child(div().font_semibold().child(String(row.my_feature_count ?? 0))))
          .child(v_flex().gap(2).child(div().text_size(10).text_color(t.dim).child("Squad lead"))
            .child(div().font_semibold().child(row.squad_lead || "—"))))
        .child(v_flex().gap(4)
          .child(div().text_size(11).text_color(t.muted).child(approved + "/" + count + " service disetujui"))
          .child(div().w_full().h(4).rounded(2).bg(t.raised).child(div().h(4).w(progress + "%").bg(t.accent)))))
      .child(h_flex().px(10).py(7).gap(5).flex_wrap().items_center().border_t(1).border_color(t.border).bg(t.chrome ?? t.surface)
        .when(Boolean(link), (el) => el.child(action(t, id + "-agent", link.label, () => this.focusAgent(link))))
        .child(div().flex_1())
        .child(action(t, id + "-open", open ? "Tutup review" : "Buka review →", (_event, cx) => this.toggleReview(cx, row.id), open)))
      .when(open, (el) => el.child(this.reviewDetail(t, row.id)));
  }

  reviewDetail(t, id) {
    if (this.detailError) return v_flex().p(10).gap(5).child(div().text_color(t.blocked).child(this.detailError))
      .child(action(t, "retry-ncm-" + id, "Coba lagi", (_event, cx) => this.toggleReview(cx, id, true)));
    if (!this.detail) return div().p(10).text_color(t.muted).child("Memuat detail…");
    const features = this.detail.features?.filter((feature) => feature.assigned_to_me !== false) ?? [];
    return v_flex().gap(8).p(10).border_t(1).border_color(t.border)
      .child(h_flex().flex_wrap().gap(5)
        .child(action(t, "ncm-open-moonveil-" + id, "Moonveil", (_event, cx) => this.openMoonveil(cx, id)))
        .children((this.detail.documents ?? []).filter((doc) => webURL(doc.url)).map((doc, index) =>
          action(t, "ncm-doc-" + id + "-" + index, doc.kind === "review_result" ? "Hasil review" : "MIG", (_event, cx) => this.open(cx, doc.url)))))
      .when(!features.length, (el) => el.child(div().text_color(t.muted).child("Belum ada fitur review saya.")))
      .children(features.map((feature) => v_flex().gap(6).pt(8).border_t(1).border_color(t.border)
        .child(div().font_semibold().child(feature.title))
        .when(Boolean(feature.pic), (el) => el.child(div().text_size(11).text_color(t.dim).child("PIC · " + feature.pic)))
        .children((feature.changes ?? []).map((change) => this.changeRow(t, change)))));
  }

  changeRow(t, change) {
    const id = "change-" + change.id;
    const status = STATUS[change.status] ?? STATUS.waiting;
    const tone = { approved: t.accent, changes: t.blocked, reviewing: t.done }[change.status] ?? t.dim;
    return v_flex().id(id).gap(5).p(7).bg(t.canvas ?? t.background)
      .child(div().text_size(12).font_semibold().child(change.repository || "Perubahan"))
      .child(h_flex().items_center().flex_wrap().gap(5)
        .child(div().flex_1().min_w(0).text_size(10).text_color(tone).child(status))
        .child(action(t, id + "-status", "Status", (_event, cx) => { this.editing = this.editing === change.id ? null : change.id; cx.notify(); }))
        .when(Boolean(webURL(change.url)), (el) => el.child(action(t, id + "-source", change.scope === "pull_request" ? "Buka PR" : "Bitbucket",
          (_event, cx) => this.open(cx, change.url)))))
      .when(this.editing === change.id, (el) => el.child(h_flex().flex_wrap().gap(5).children(Object.entries(STATUS)
        .map(([key, label]) => action(t, id + "-" + key, label, (_event, cx) => this.setStatus(cx, change, key), change.status === key)))));
  }

  createForm(t) {
    const form = this.form;
    return v_flex().gap(9).p(11).border(1).border_color(t.accent).bg(t.surface)
      .child(div().text_size(14).font_semibold().child("Tambah review"))
      .when(form.roster.length > 0, (el) => el.child(h_flex().gap(5).flex_wrap()
          .children(form.roster.map((agent) => action(t, "create-agent-" + (agent.pane ?? agent.tab), agent.label, (_event, cx) => {
          form.agent = agent; cx.notify();
        }, (form.agent?.pane ?? form.agent?.tab) === (agent.pane ?? agent.tab))))))
      .child(inputField(t, "Kode NCM", form.ncm))
      .child(inputField(t, "Judul", form.title))
      .child(inputField(t, "Squad lead", form.lead))
      .child(inputField(t, "PIC fitur pertama", form.pic))
      .child(inputField(t, "Fitur pertama", form.feature))
      .child(inputField(t, "Tautan MIG", form.mig))
      .child(inputField(t, "Tautan hasil review", form.result))
      .child(h_flex().gap(5).children([["normal", "Normal"], ["expedited", "Percepatan"]].map(([key, label]) =>
        action(t, "priority-" + key, label, (_event, cx) => { form.priority = key; cx.notify(); }, form.priority === key))))
      .when(Boolean(this.formError), (el) => el.child(div().text_color(t.blocked).child(this.formError)))
      .child(h_flex().justify_end().gap(6)
        .child(action(t, "cancel-create", "Batal", (_event, cx) => { if (!this.creating) { this.form = null; cx.notify(); } }))
        .child(action(t, "save-create", this.creating ? "Menyimpan…" : "Simpan ke Moonveil", (_event, cx) => this.createReview(cx), true)));
  }

  render() {
    const t = theme();
    const agent = activeAgent();
    const visible = this.agentOnly && agent ? this.rows.filter((row) => {
      const link = this.agentLink(row);
      return link?.space === agent.space && (!link.tab || link.tab === agent.tab) && (!link.pane || link.pane === agent.pane);
    }) : this.rows;
    const intent = v_flex().gap(10)
      .when(Boolean(this.form), (el) => el.child(this.createForm(t)))
      .when(Boolean(this.queueError), (el) => el.child(div().text_color(t.blocked).child(this.queueError.message))
        .when(Boolean(this.queueError.offline), (el) => el.child(action(t, "start-api", this.starting ? "Memulai…" : "Mulai API Moonveil", (_event, cx) => this.launchAPI(cx)))))
      .when(this.loading && !this.rows.length, (el) => el.child(div().text_color(t.muted).child("Memuat permintaan…")))
      .when(!this.loading && !this.queueError, (el) => el.child(div().text_size(11).text_color(t.dim)
        .child(visible.length ? String(visible.length) + (this.more ? "+" : "") + " permintaan review" : "Belum ada permintaan review.")))
      .child(h_flex().flex_wrap().gap(9).items_start().children(visible.map((row) => this.requestCard(t, row))))
      .when(this.more && !this.loading, (el) => el.child(action(t, "more-reviews", "Muat lagi", (_event, cx) => this.loadQueue(cx, true))));
    return v_flex().size_full().min_h(0).bg(t.canvas ?? t.background).text_color(t.foreground).text_size(12).font_family("IBM Plex Mono")
      .child(h_flex().h(46).flex_none().px(10).gap(6).items_center().border_b(1).border_color(t.border)
        .child(svg("mods/luna-reviewer/review.svg").size(15).text_color(t.accent))
        .child(div().flex_1().min_w(0).truncate().text_size(14).font_semibold().child("Reviewer"))
        .child(action(t, "add-reviewer", "+ Tambah", (_event, cx) => this.startCreate(cx), true))
        .child(action(t, "open-moonveil", this.webStarting ? "Memulai…" : "Moonveil", (_event, cx) => this.openMoonveil(cx)))
        .child(action(t, "close-reviewer", "×", () => run("layout.hide", { id: PANEL }))))
      .child(v_flex().flex_none().p(10).gap(6).border_b(1).border_color(t.border)
        .child(h_flex().gap(6).items_center()
          .child(div().flex_1().min_w(0).px(8).border(1).border_color(t.border).bg(t.surface).child(Input.new(this.search).h(28).w_full()))
          .child(action(t, "refresh-reviewer", "Muat ulang", (_event, cx) => this.loadQueue(cx))))
        .when(Boolean(agent), (el) => el.child(h_flex().gap(5).flex_wrap()
          .child(action(t, "all-agents", "Semua", (_event, cx) => { this.agentOnly = false; cx.notify(); }, !this.agentOnly))
          .child(action(t, "active-agent", agent.label, (_event, cx) => { this.agentOnly = true; cx.notify(); }, this.agentOnly)))))
      .when(Boolean(this.actionError), (el) => el.child(div().px(10).py(6).text_color(t.blocked).child(this.actionError)))
      .child(div().id("reviewer-scroll").flex_1().min_h(0).overflow_y_scrollbar().child(v_flex().p(10).child(intent)));
  }
}
