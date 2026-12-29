import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";

const STATUS = {
  ready: "Ready to Review",
  done: "Done Review",
  inProgress: "Ada aktivitas",
  unknown: "Belum terverifikasi",
};
const EVIDENCE = { present: "Hasil BE terisi", absent: "Hasil BE kosong", unknown: "Hasil BE belum terverifikasi" };
const ROLE = { BE: "BE", FE: "FE", Unknown: "Role belum diketahui" };
// A reviewer's own progress on one NCM page: one checked feature counts as reviewed.
const MINE = { done: "Sudah direview", byOthers: "Direview orang lain", todo: "Belum direview", none: "Tanpa pekerjaan BE" };
const PALETTE = {
  blue: { ink: "#bbddff", fill: "#27486a" },
  sage: { ink: "#b2f0c6", fill: "#254d3e" },
  amber: { ink: "#ffe0a3", fill: "#634927" },
  lilac: { ink: "#e8c9ff", fill: "#523865" },
  slate: { ink: "#c8dcf1", fill: "#35465b" },
  teal: { ink: "#a8efe7", fill: "#245050" },
  rose: { ink: "#ffd0da", fill: "#603847" },
  periwinkle: { ink: "#d3d8ff", fill: "#383f68" },
  stone: { ink: "#e4d6c5", fill: "#4f473f" },
};
const STATUS_COLOR = { ready: PALETTE.amber, done: PALETTE.sage, inProgress: PALETTE.blue, unknown: PALETTE.stone };
const EVIDENCE_COLOR = { present: PALETTE.teal, absent: PALETTE.rose, unknown: PALETTE.stone };
const ROLE_COLOR = { BE: PALETTE.periwinkle, FE: PALETTE.rose, Unknown: PALETTE.stone };
const MINE_COLOR = { todo: PALETTE.amber, byOthers: PALETTE.blue, done: PALETTE.sage, none: PALETTE.stone };
const CLEAR = "#00000000";
const GROW = { duration: 720, easing: "ease-out" };
const PAGE_SIZE = 12;
// Same cut as FIRST_2026_PAGE in mods/luna-board/confluence_tasks.py: Confluence ids only grow, and
// CQL shows the first 2026 "Hasil Code Review" page is 1519927381 (the MCP sends no created date).
const FIRST_2026_PAGE = 1519927381;
const YEAR = { "2026": "2026", older: "2025 & sebelumnya" };
export const DEFAULT_YEAR = "2026";
function yearOf(page) {
  const id = Number(/\/pages\/(\d+)/.exec(page.url ?? "")?.[1]);
  return !id ? "" : id >= FIRST_2026_PAGE ? "2026" : "older";
}
const normalize = (value) => String(value ?? "").toLocaleLowerCase().trim();
const number = (value) => Number.isFinite(value) && value >= 0 ? value : null;
const roleOf = (reviewer) => ["BE", "FE"].includes(reviewer.role) ? reviewer.role : "Unknown";
const active = (value) => Boolean(value && value !== "all");
const options = (labels) => Object.entries(labels).map(([value, label]) => ({ value, label }));
const sum = (rows, key) => rows.reduce((total, row) => total + (number(row[key]) ?? 0), 0);

// ponytail: one render flag instead of threading it through every helper. Bars and rows draw
// collapsed while it is false and slide to their value when the body flips it to true.
let shown = true;

// Older pages have no BE/FE column, so the same person shows up as "Unknown" there. Borrow the
// role they have on other pages; names with no role anywhere (or two roles) stay Unknown.
const knownRoles = new WeakMap();
function mergeReviewers(rows) {
  const merged = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row.name, row.role]);
    const into = merged.get(key);
    merged.set(key, into ? { ...into, checked: (into.checked ?? 0) + (row.checked ?? 0),
      total: (into.total ?? 0) + (row.total ?? 0) } : { ...row });
  }
  return [...merged.values()];
}

export function withKnownRoles(report) {
  const details = report?.details;
  if (!details) return report;
  if (knownRoles.has(report)) return knownRoles.get(report);
  const pages = details.pages ?? [];
  const roles = new Map();
  for (const reviewer of [...(details.reviewers ?? []), ...pages.flatMap((page) => page.reviewers ?? [])]) {
    if (!reviewer.name || roleOf(reviewer) === "Unknown") continue;
    const seen = roles.get(reviewer.name);
    roles.set(reviewer.name, seen && seen !== reviewer.role ? "Unknown" : reviewer.role);
  }
  const fill = (reviewer) => roleOf(reviewer) !== "Unknown" ? reviewer
    : { ...reviewer, role: roles.get(reviewer.name) ?? reviewer.role };
  const fixed = { ...report, details: { ...details,
    reviewers: mergeReviewers((details.reviewers ?? []).map(fill)),
    pages: Array.isArray(details.pages) ? pages.map((page) => ({ ...page, reviewers: mergeReviewers((page.reviewers ?? []).map(fill)),
      features: (page.features ?? []).map((feature) => feature.map(fill)) })) : details.pages,
  } };
  knownRoles.set(report, fixed);
  return fixed;
}

function evidenceOf(page) {
  return Object.hasOwn(EVIDENCE, page.backendResult) ? page.backendResult : "unknown";
}

function statusOf(page) {
  if (page.status === "done") return "done";
  if (page.status === "ready" && evidenceOf(page) === "absent" && page.reviewerChecked === 0) return "ready";
  if (evidenceOf(page) === "present" || page.reviewerChecked > 0) return "inProgress";
  return "unknown";
}

function reviewerMatches(reviewer, filters) {
  return (!active(filters.role) || roleOf(reviewer) === filters.role)
    && (!active(filters.pic) || reviewer.name === filters.pic);
}

export function monitoringFilters(source) {
  const details = withKnownRoles(source)?.details;
  const reviewers = [...(details?.reviewers ?? []), ...(details?.pages ?? []).flatMap((page) => page.reviewers ?? [])];
  const names = [...new Set(reviewers.map((item) => item.name).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  return {
    roles: options(ROLE),
    pics: names.map((name) => ({ value: name, label: name })),
    years: options(YEAR),
    statuses: options({ ...STATUS, anomaly: "Anomali" }),
    evidence: options(EVIDENCE),
  };
}

export function filteredMonitoringPages(source, filters = {}) {
  const details = withKnownRoles(source)?.details;
  const anomalies = new Set((details?.anomalies ?? []).map((item) => item.url).filter(Boolean));
  const query = normalize(filters.query);
  return (details?.pages ?? []).flatMap((page) => {
    const status = statusOf(page);
    const evidence = evidenceOf(page);
    const anomaly = anomalies.has(page.url);
    const reviewers = page.reviewers ?? [];
    if (active(filters.year) && yearOf(page) !== filters.year) return [];
    if (active(filters.status) && (filters.status === "anomaly" ? !anomaly : filters.status !== status)) return [];
    if (active(filters.evidence) && filters.evidence !== evidence) return [];
    if ((active(filters.role) || active(filters.pic)) && !reviewers.some((reviewer) => reviewerMatches(reviewer, filters))) return [];
    if (query && !normalize(page.title).includes(query) && !reviewers.some((reviewer) => normalize(reviewer.name).includes(query))) return [];
    return [{ ...page, status, evidence, anomaly }];
  });
}

// One person's fitur boxes on a page. A fitur stays someone's to do only while nobody with the same
// role has checked it; once any of them has, it belongs to whoever checked it.
function featureTally(page, name, role) {
  const tally = { mine: 0, open: 0, byOthers: 0, duplicate: 0 };
  for (const [index, feature] of (page.features ?? []).entries()) {
    // "Tidak ada pengembangan BE": no BE work in this fitur, so no BE box is owed.
    if (role === "BE" && page.featureResults?.[index] === "none") continue;
    const same = feature.filter((box) => roleOf(box) === role);
    const checked = same.filter((box) => box.checked).length;
    for (const box of same) {
      if (box.name !== name) continue;
      tally[box.checked ? "mine" : checked ? "byOthers" : "open"]++;
      if (checked > 1) tally.duplicate++;
    }
  }
  return tally;
}

const fiturLabel = (f) => f.mine + "/" + (f.mine + f.open) + " fitur · " + f.byOthers + " dicentang orang lain";

function reviewerStats(pages, filters, details) {
  const stats = new Map();
  for (const page of pages) {
    for (const reviewer of page.reviewers ?? []) {
      if (!reviewer.name || !reviewerMatches(reviewer, filters)) continue;
      const key = JSON.stringify([reviewer.name, roleOf(reviewer)]);
      const row = stats.get(key) ?? { name: reviewer.name, role: roleOf(reviewer), reviewed: 0, checked: 0, total: 0,
        mine: 0, open: 0, byOthers: 0 };
      if ((number(reviewer.checked) ?? 0) > 0) row.reviewed++;
      row.checked += number(reviewer.checked) ?? 0;
      row.total += number(reviewer.total) ?? 0;
      const features = featureTally(page, reviewer.name, roleOf(reviewer));
      row.mine += features.mine;
      row.open += features.open;
      row.byOthers += features.byOthers;
      stats.set(key, row);
    }
  }
  const noPageFilters = !normalize(filters.query) && !active(filters.status) && !active(filters.evidence);
  const values = !Array.isArray(details?.pages) && noPageFilters
    ? (details?.reviewers ?? []).filter((reviewer) => reviewerMatches(reviewer, filters)).map((reviewer) => ({ ...reviewer, reviewed: null }))
    : [...stats.values()];
  return values.sort((a, b) => (b.reviewed ?? 0) - (a.reviewed ?? 0) || a.name.localeCompare(b.name));
}

function box(t, tone) {
  return v_flex().min_w(0).gap(8).p(11).rounded(11).border(1)
    .border_color(t.accent).bg(tone?.fill ?? t.surface);
}

function title(t, label) {
  return div().font_semibold().text_size(11).text_color(t.foreground).child(label);
}

function dim(t, label) {
  return div().text_size(10.5).text_color(t.muted).child(label);
}

// Rises and fades in after the body is shown; `order` staggers siblings.
function reveal(el, order = 0) {
  const policy = { duration: 320, delay: Math.min(order, 12) * 28, easing: "ease-out" };
  return el.relative().top(shown ? 0 : 8).opacity(shown ? 1 : 0)
    .transition("top", policy).transition("opacity", policy);
}

// A hoverable row: transparent edge at rest, tinted with its tone under the pointer.
function hoverRow(t, el, tone) {
  return el.px(8).py(6).rounded(8).border(1).border_color(CLEAR).cursor_pointer()
    .hover((style) => style.bg(t.hover).border_color(tone?.ink ?? t.accent));
}

function metric(t, key, label, value, tone, showDetail, order) {
  return reveal(box(t, tone).id("review-metric-" + key).flex_1().cursor_pointer()
    .hover((el) => el.border_color(tone.ink).bg(t.hover))
    .on_click((_e, cx) => showDetail(cx, { kind: "personal", key, label }))
    .child(title(t, label))
    .child(h_flex().justify_between().items_center().gap(6)
      .child(div().text_size(22).font_semibold().text_color(tone.ink).child(value == null ? "—" : String(value)))
      .child(dim(t, "Rincian →"))), order);
}

function bar(t, amount, total, color, height = 8) {
  const percent = total > 0 ? Math.min(100, Math.round(amount / total * 100)) : 0;
  return div().w_full().h(height).rounded(height / 2).overflow_hidden().bg(t.raised)
    .child(div().w(shown ? percent + "%" : "0%").h_full().rounded(height / 2).bg(color).transition("width", GROW));
}

function detailHeader(t, id, label, click, tone) {
  return h_flex().id(id).justify_between().items_center().gap(8).px(6).py(3).rounded(7).cursor_pointer()
    .hover((el) => el.bg(t.hover).text_color(tone?.ink ?? t.accent)).on_click(click)
    .child(title(t, label)).child(dim(t, "Rincian →"));
}

function breakdown(t, kind, label, rows, total, tone, showDetail, order) {
  return reveal(box(t, tone).flex_1().child(detailHeader(t, "review-detail-" + kind, label, (_e, cx) => showDetail(cx, { kind, label }), tone))
    .children(rows.map(([key, text, size, color]) => hoverRow(t, v_flex().id("review-" + kind + "-" + key).gap(4), tone)
      .on_click((_e, cx) => showDetail(cx, { kind, key, label: text }))
      .child(h_flex().justify_between().gap(6).child(dim(t, text)).child(div().child(String(size))))
      .child(bar(t, size, total, color)))), order);
}

function button(t, id, label, click) {
  return div().id(id).px(8).h(25).flex_none().flex().items_center().rounded(6).border(1).border_color(t.border)
    .text_color(t.foreground).cursor_pointer().hover((el) => el.bg(t.raised).border_color(t.accent).text_color(t.accent))
    .on_click(click).child(label);
}

function roleChart(t, role, rows, ncm, showDetail, order) {
  const tone = ROLE_COLOR[role];
  const label = role === "Unknown" ? ROLE.Unknown : "Reviewer " + role;
  return reveal(box(t, tone).flex_1().child(detailHeader(t, "review-role-" + role, label,
    (_e, cx) => showDetail(cx, { kind: "role", key: role, label }), tone))
    .child(dim(t, "Total NCM: " + ncm))
    .when(!rows.length, (el) => el.child(dim(t, "Kosong untuk filter ini.")))
    .when(rows.length > 0, (el) => el.child(v_flex().id("monitoring-pic-" + role).max_h(220).gap(2).overflow_y_scrollbar()
      .children(rows.map((item, index) => hoverRow(t, v_flex().id("review-pic-" + role + "-" + index).gap(4), tone)
        .on_click((_e, cx) => showDetail(cx, { kind: "role", key: role, pic: item.name, label: item.name }))
        .child(h_flex().justify_between().items_center().gap(7)
          .child(div().flex_1().min_w(0).truncate().tooltip(item.name).child(item.name))
          .child(div().text_color(tone.ink).child(item.reviewed == null ? "—" : item.reviewed + "/" + ncm + " NCM")))
        .child(bar(t, item.reviewed ?? 0, ncm, tone.ink))
        .when(item.mine != null, (row) => row.child(dim(t, fiturLabel(item)))))))), order);
}

function checkLabel(page) {
  const checked = number(page.reviewerChecked);
  const total = number(page.reviewerTotal);
  return checked == null || total == null ? "Ceklis reviewer belum terverifikasi" : checked + "/" + total + " ceklis reviewer";
}

function pageRow(t, item, index, open, filters, detailed = false) {
  const reviewers = (item.reviewers ?? []).filter((reviewer) => reviewerMatches(reviewer, filters));
  const picNames = [...new Set(reviewers.map((reviewer) => {
    const role = ROLE[roleOf(reviewer)];
    return detailed ? reviewer.name + " · " + role + " " + reviewer.checked + "/" + reviewer.total :
      reviewer.name + " (" + role + ")";
  }))].join(", ");
  return reveal(hoverRow(t, h_flex().id("monitoring-row-" + index).gap(12).items_center(), STATUS_COLOR[item.status])
    .when(Boolean(item.url), (el) => el.on_click((_e, cx) => open(cx, item.url)))
    .child(div().w(8).h(8).flex_none().rounded(4).bg(STATUS_COLOR[item.status].ink))
    .child(v_flex().flex_1().min_w(0).gap(4)
      .child(div().font_semibold().min_w(0).truncate().tooltip(item.title).child(item.title))
      .child(h_flex().gap(8).flex_wrap()
        .child(div().text_size(10.5).text_color(STATUS_COLOR[item.status].ink).child(STATUS[item.status]))
        .child(dim(t, EVIDENCE[item.evidence]))
        .child(dim(t, checkLabel(item)))
        .when(detailed && item.personal, (el) => el.child(dim(t, "Ceklis saya " + item.personalChecked + "/" + item.personalTotal)))
        .when(item.anomaly, (el) => el.child(div().text_size(10.5).text_color(t.blocked).child("Anomali"))))
      .when(Boolean(picNames), (el) => el.child(div().min_w(0).truncate().tooltip(picNames).text_size(10.5).text_color(t.muted).child(picNames))))
    .when(Boolean(item.url), (el) => el.child(dim(t, "Buka ↗"))), index);
}

function pager(t, id, current, lastPage, changePage) {
  return h_flex().gap(8).items_center().justify_center().pt(4)
    .when(current > 0, (row) => row.child(button(t, id + "-prev", "← Sebelumnya", (_e, cx) => changePage(cx, current - 1))))
    .child(dim(t, "Halaman " + (current + 1) + "/" + (lastPage + 1)))
    .when(current < lastPage, (row) => row.child(button(t, id + "-next", "Berikutnya →", (_e, cx) => changePage(cx, current + 1))));
}

function pageWindow(rows, page) {
  const lastPage = Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1);
  const current = Math.min(lastPage, Math.max(0, Number(page) || 0));
  return { current, lastPage, rows: rows.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE) };
}

function pageList(t, pages, page, filters, { open, changePage }, detailed = false) {
  const { current, lastPage, rows } = pageWindow(pages, page);
  const anomalies = pages.filter((item) => item.anomaly).length;
  return box(t)
    .child(h_flex().gap(8).justify_between()
      .child(title(t, "Halaman review · " + pages.length))
      .child(dim(t, anomalies + " anomali")))
    .when(!pages.length, (el) => el.child(dim(t, "Tidak ada halaman untuk kondisi ini.")))
    .children(rows.map((item, index) => pageRow(t, item, index, open, filters, detailed)))
    .when(lastPage > 0, (el) => el.child(pager(t, "monitoring", current, lastPage, changePage)));
}

// An NCM is a review page that lists at least one reviewer; parent/template pages have none.
export const ncmTotal = (pages) => pages.filter((page) => (page.reviewers ?? []).length > 0).length;

// One reviewer's pages, with only their own checkboxes counted.
export function personDetailPages(source, filters, detail) {
  const query = normalize(detail.query);
  return filteredMonitoringPages(source, { ...filters, role: detail.key, pic: detail.pic }).flatMap((page) => {
    const mine = (page.reviewers ?? []).filter((reviewer) => reviewer.name === detail.pic && roleOf(reviewer) === detail.key);
    const checked = sum(mine, "checked");
    const total = sum(mine, "total");
    if (!total || (query && !normalize(page.title).includes(query))) return [];
    const features = featureTally(page, detail.pic, detail.key);
    // Nothing of mine left open: every fitur listing me was checked by someone with my role.
    const coveredByOthers = (page.features ?? []).length > 0 && features.open === 0 && features.byOthers > 0;
    const nothingOwed = (page.features ?? []).length > 0 && !features.mine && !features.open && !features.byOthers;
    const state = checked > 0 ? "done" : coveredByOthers ? "byOthers" : nothingOwed ? "none" : "todo";
    return [{ ...page, mine: { checked, total, state, features } }];
  });
}

function tile(t, id, label, value, tone, selected, click, order) {
  return reveal(v_flex().id(id).flex_1().min_w(0).gap(4).p(10).rounded(10).border(1)
    .border_color(selected ? tone.ink : t.border).bg(selected ? tone.fill : t.surface).cursor_pointer()
    .hover((el) => el.border_color(tone.ink).bg(tone.fill)).on_click(click)
    .child(dim(t, label))
    .child(div().text_size(20).font_semibold().text_color(tone.ink).child(String(value))), order);
}

function personRow(t, item, index, open, name) {
  const tone = MINE_COLOR[item.mine.state];
  return reveal(hoverRow(t, h_flex().id("person-row-" + index).gap(10).items_center(), tone)
    .when(Boolean(item.url), (el) => el.on_click((_e, cx) => open(cx, item.url)))
    .child(div().w(8).h(8).flex_none().rounded(4).bg(tone.ink))
    .child(v_flex().flex_1().min_w(0).gap(3)
      .child(div().font_semibold().min_w(0).truncate().tooltip(item.title).child(item.title))
      .child(h_flex().gap(8).flex_wrap()
        .child(div().text_size(10.5).text_color(tone.ink).child(MINE[item.mine.state]))
        .child(dim(t, EVIDENCE[item.evidence]))
        .when(item.anomaly, (el) => el.child(div().text_size(10.5).text_color(t.blocked).child("Anomali")))))
    .child(v_flex().w(120).flex_none().gap(4)
      .child(div().text_size(10.5).text_color(tone.ink).child(item.mine.features.mine + "/" +
        (item.mine.features.mine + item.mine.features.open) + " fitur"))
      .child(bar(t, item.mine.features.mine, item.mine.features.mine + item.mine.features.open, tone.ink, 6)))
    .when(Boolean(item.url), (el) => el.child(dim(t, "↗"))), index);
}

function renderPersonDetail(t, source, filters, detail, { open, changePage, update }) {
  const pages = personDetailPages(source, filters, detail);
  const tone = ROLE_COLOR[detail.key];
  const counts = Object.fromEntries(Object.keys(MINE).map((state) => [state, pages.filter((item) => item.mine.state === state).length]));
  // Opens on what this person already reviewed.
  const segment = detail.segment ?? "done";
  const shownPages = segment === "all" ? pages : pages.filter((item) => item.mine.state === segment);
  // NCMs still to review first.
  const order = { todo: 0, byOthers: 1, done: 2, none: 3 };
  shownPages.sort((a, b) => order[a.mine.state] - order[b.mine.state]);
  const features = ["mine", "open", "byOthers", "duplicate"].reduce((all, key) =>
    ({ ...all, [key]: sum(pages.map((item) => item.mine.features), key) }), {});
  const ncm = ncmTotal(filteredMonitoringPages(source, filters));
  const percent = ncm ? Math.round(counts.done / ncm * 100) : 0;
  const { current, lastPage, rows } = pageWindow(shownPages, detail.page);
  const pick = (value) => (_e, cx) => update(cx, { segment: value, page: 0 });
  return v_flex().gap(12)
    .child(reveal(box(t, tone).gap(10)
      .child(h_flex().gap(10).items_center()
        .child(div().w(36).h(36).flex_none().rounded(18).bg(tone.ink).text_color(tone.fill).font_semibold()
          .text_size(14).flex().items_center().justify_center()
          .child(detail.pic.split(/\s+/).slice(0, 2).map((word) => word[0] ?? "").join("").toUpperCase()))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().text_size(16).font_semibold().truncate().child(detail.pic))
          .child(dim(t, "Reviewer " + ROLE[detail.key] + " · fitur yang sudah dicentang reviewer lain bukan tanggungan lagi")))
        .child(div().text_size(24).font_semibold().text_color(tone.ink).child(percent + "%")))
      .child(bar(t, counts.done, ncm, tone.ink, 10))
      .child(dim(t, counts.done + " dari " + ncm + " NCM sudah direview · " + fiturLabel(features)
        + (features.duplicate ? " · " + features.duplicate + " fitur dicentang lebih dari 1 orang" : ""))), 0))
    .child(h_flex().gap(8)
      .children(Object.keys(MINE).map((state, index) => tile(t, "person-tile-" + state, MINE[state], counts[state],
        MINE_COLOR[state], segment === state, pick(state), index + 1)))
      .child(tile(t, "person-tile-all", "NCM tercantum", pages.length, PALETTE.slate, segment === "all", pick("all"), 5)))
    .child(box(t).gap(4)
      .child(h_flex().justify_between().px(8).pb(4)
        .child(title(t, (segment === "all" ? "NCM tercantum" : MINE[segment]) + " · " + shownPages.length))
        .child(dim(t, "Klik baris untuk buka Confluence")))
      .when(!shownPages.length, (el) => el.child(div().px(8).py(10).text_color(t.muted).child("Tidak ada halaman di sini.")))
      .children(rows.map((item, index) => personRow(t, item, index, open, detail.pic)))
      .when(lastPage > 0, (el) => el.child(pager(t, "person", current, lastPage, changePage))));
}

export function monitoringDetailPages(source, filters, detail) {
  const personal = detail.kind === "personal";
  const query = normalize(detail.query);
  return filteredMonitoringPages(source, personal ? { year: filters.year } : filters).filter((item) => {
    if (personal && (!item.personal || (detail.key === "done" && !(item.personalChecked > 0))
      || (detail.key === "ready" && !(item.personalChecked === 0 && item.reviewerChecked === 0 && item.evidence === "absent")))) return false;
    if (detail.kind === "status" && detail.key && item.status !== detail.key) return false;
    if (detail.kind === "evidence" && detail.key && item.evidence !== detail.key) return false;
    if (detail.kind === "role" && !(item.reviewers ?? []).some((reviewer) =>
      roleOf(reviewer) === detail.key && (!detail.pic || reviewer.name === detail.pic) && reviewerMatches(reviewer, filters))) return false;
    return !query || normalize(item.title).includes(query) ||
      (item.reviewers ?? []).some((reviewer) => normalize(reviewer.name).includes(query));
  });
}

function roleOfName(source, name) {
  const pages = withKnownRoles(source)?.details?.pages ?? [];
  return pages.flatMap((page) => page.reviewers ?? []).find((reviewer) => reviewer.name === name && roleOf(reviewer) !== "Unknown")?.role;
}

export function renderMonitoringDetail(t, report, filters, detail, actions) {
  shown = actions.shown ?? true;
  if (detail.kind === "role" && detail.pic) return renderPersonDetail(t, report, filters, detail, actions);
  // "Fitur saya" is my own reviewer view.
  const myRole = detail.kind === "personal" && detail.key === "checks" && report.me ? roleOfName(report, report.me) : null;
  if (myRole) return renderPersonDetail(t, report, filters, { ...detail, kind: "role", key: myRole, pic: report.me }, actions);
  const pages = monitoringDetailPages(report, filters, detail);
  const personal = detail.kind === "personal";
  const visibleFilters = detail.kind === "role" ? { ...filters, role: detail.key } : personal ? {} : filters;
  const board = report.readySnapshot?.boards?.[filters.year ?? ""];
  const totals = {
    total: board?.total ?? report.total,
    done: board?.done ?? report.done,
    ready: board?.ready ?? report.details?.statusCounts?.ready,
    checks: board ? board.checked + "/" + board.totalChecks : report.checked + "/" + report.totalChecks,
  };
  const checked = pages.reduce((total, item) => total + (number(item.personalChecked) ?? 0), 0);
  const totalChecks = pages.reduce((total, item) => total + (number(item.personalTotal) ?? 0), 0);
  const readyCoverage = report.details?.statusCounts;
  return v_flex().gap(12)
    .child(reveal(box(t, PALETTE.slate)
      .child(div().text_size(16).font_semibold().child(detail.label))
      .when(personal, (el) => el.child(dim(t, detail.key === "checks"
        ? totals.checks + " ceklis saya seluruhnya · " + checked + "/" + totalChecks + " pada halaman di rincian"
        : pages.length + " halaman di rincian · " + (totals[detail.key] ?? "—") + " tercatat di ringkasan")))
      .when(!personal, (el) => el.child(dim(t, pages.length + " halaman")))
      .when(detail.key === "ready" && readyCoverage?.readyVerified < readyCoverage?.readyCandidates, (el) =>
        el.child(dim(t, readyCoverage.readyVerified + "/" + readyCoverage.readyCandidates + " kandidat Ready terverifikasi."))), 0))
    .child(pageList(t, pages, detail.page, visibleFilters, actions, true));
}

export function renderMonitoring(t, source, filters = {}, { open, changePage, showDetail, shown: visible } = {}) {
  shown = visible ?? true;
  const report = withKnownRoles(source);
  const details = report?.details;
  const counts = details?.statusCounts;
  // Card numbers come from the per-NCM scan (confluence_tasks.board_counts) when it ran.
  const board = report?.readySnapshot?.boards?.[filters.year ?? ""];
  const ready = board ? board.ready : [counts?.ready, counts?.readyVerified, counts?.readyCandidates].every(Number.isInteger)
    ? counts.ready : null;
  const mineFeatures = board?.features;
  const checks = mineFeatures ? mineFeatures.mine + "/" + (mineFeatures.mine + mineFeatures.open)
    : board ? board.checked + "/" + board.totalChecks
    : report?.checked == null || report?.totalChecks == null ? null : report.checked + "/" + report.totalChecks;
  const out = v_flex().min_w(0).gap(12)
    .child(h_flex().gap(8).items_stretch()
      .child(metric(t, "total", "Total review saya", board?.total ?? report?.total, PALETTE.blue, showDetail, 0))
      .child(metric(t, "done", "Done Review", board?.done ?? report?.done, PALETTE.sage, showDetail, 1))
      .child(metric(t, "ready", "Ready to Review", ready, PALETTE.amber, showDetail, 2))
      .child(metric(t, "checks", "Fitur saya", checks, PALETTE.lilac, showDetail, 3)))
    .when(Boolean(board), (el) => el.child(dim(t, [board.read + "/" + board.total + " NCM terbaca",
      board.done + " sudah saya review", board.byOthers + " direview orang lain",
      (board.todo ?? 0) + " belum direview siapa pun", board.beOnly ? board.beOnly + " ada hasil BE tanpa ceklis" : ""]
      .filter(Boolean).join(" · "))));
  if (!details) return out.child(dim(t, "Rincian monitoring belum tersedia."));
  const pages = filteredMonitoringPages(report, filters);
  const statusCounts = Object.keys(STATUS).map((key) => [key, STATUS[key], pages.filter((page) => page.status === key).length,
    STATUS_COLOR[key].ink]);
  const evidenceCounts = Object.keys(EVIDENCE).map((key) => [key, EVIDENCE[key], pages.filter((page) => page.evidence === key).length,
    EVIDENCE_COLOR[key].ink]);
  const stats = reviewerStats(pages, filters, details);
  const ncm = ncmTotal(pages);
  const coverage = details.coverage;

  return out
    .when(Boolean(coverage), (el) => el.child(dim(t, [coverage.scope,
      coverage.scannedPages + "/" + coverage.totalPages + " halaman diperiksa",
      coverage.complete ? "" : "cakupan parsial"].filter(Boolean).join(" · "))))
    .when(!board && ready != null && counts.readyVerified < counts.readyCandidates,
      (el) => el.child(dim(t, "Verifikasi Ready: " + counts.readyVerified + "/" + counts.readyCandidates + " kandidat saya.")))
    .child(h_flex().gap(8).items_stretch()
      .child(breakdown(t, "status", "Status halaman", statusCounts, pages.length, PALETTE.slate, showDetail, 4))
      .child(breakdown(t, "evidence", "Bukti hasil review BE", evidenceCounts, pages.length, PALETTE.teal, showDetail, 5)))
    .child(h_flex().gap(8).items_stretch()
      .children(Object.keys(ROLE).filter((role) => role !== "Unknown" || stats.some((item) => roleOf(item) === role))
        .map((role, index) => roleChart(t, role, stats.filter((item) => roleOf(item) === role), ncm, showDetail, 6 + index))))
    .child(pageList(t, pages, filters.page, filters, { open, changePage }));
}
