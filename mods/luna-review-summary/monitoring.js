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
const PAGE_SIZE = 12;
const normalize = (value) => String(value ?? "").toLocaleLowerCase().trim();
const number = (value) => Number.isFinite(value) && value >= 0 ? value : null;
const roleOf = (reviewer) => ["BE", "FE"].includes(reviewer.role) ? reviewer.role : "Unknown";
const active = (value) => Boolean(value && value !== "all");
const options = (labels) => Object.entries(labels).map(([value, label]) => ({ value, label }));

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

export function monitoringFilters(report) {
  const details = report?.details;
  const reviewers = [...(details?.reviewers ?? []), ...(details?.pages ?? []).flatMap((page) => page.reviewers ?? [])];
  const names = [...new Set(reviewers.map((item) => item.name).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  return {
    roles: options(ROLE),
    pics: names.map((name) => ({ value: name, label: name })),
    statuses: options({ ...STATUS, anomaly: "Anomali" }),
    evidence: options(EVIDENCE),
  };
}

export function filteredMonitoringPages(report, filters = {}) {
  const details = report?.details;
  const anomalies = new Set((details?.anomalies ?? []).map((item) => item.url).filter(Boolean));
  const query = normalize(filters.query);
  return (details?.pages ?? []).flatMap((page) => {
    const status = statusOf(page);
    const evidence = evidenceOf(page);
    const anomaly = anomalies.has(page.url);
    const reviewers = page.reviewers ?? [];
    if (active(filters.status) && (filters.status === "anomaly" ? !anomaly : filters.status !== status)) return [];
    if (active(filters.evidence) && filters.evidence !== evidence) return [];
    if ((active(filters.role) || active(filters.pic)) && !reviewers.some((reviewer) => reviewerMatches(reviewer, filters))) return [];
    if (query && !normalize(page.title).includes(query) && !reviewers.some((reviewer) => normalize(reviewer.name).includes(query))) return [];
    return [{ ...page, status, evidence, anomaly }];
  });
}

function reviewerStats(pages, filters, details) {
  const stats = new Map();
  for (const page of pages) {
    const members = new Map();
    for (const reviewer of page.reviewers ?? []) {
      if (!reviewer.name || !reviewerMatches(reviewer, filters)) continue;
      const key = JSON.stringify([reviewer.name, roleOf(reviewer)]);
      const checked = reviewer.total > 0 && reviewer.checked === reviewer.total;
      members.set(key, (members.get(key) ?? true) && checked);
    }
    for (const [key, checked] of members) {
      const [name, role] = JSON.parse(key);
      const row = stats.get(key) ?? { name, role, checked: 0, total: 0 };
      row.total++;
      if (checked) row.checked++;
      stats.set(key, row);
    }
  }
  const noPageFilters = !normalize(filters.query) && !active(filters.status) && !active(filters.evidence);
  const values = !Array.isArray(details?.pages) && noPageFilters
    ? (details?.reviewers ?? []).filter((reviewer) => reviewerMatches(reviewer, filters))
    : [...stats.values()];
  return values.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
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

function metric(t, key, label, value, tone, showDetail) {
  return box(t, tone).id("review-metric-" + key).flex_1().cursor_pointer()
    .hover((el) => el.border_color(tone.ink))
    .on_click((_e, cx) => showDetail(cx, { kind: "personal", key, label }))
    .child(title(t, label))
    .child(h_flex().justify_between().items_center().gap(6)
      .child(div().text_size(22).font_semibold().text_color(tone.ink).child(value == null ? "—" : String(value)))
      .child(dim(t, "Rincian →")));
}

function bar(t, amount, total, color) {
  const percent = total > 0 ? Math.min(100, Math.round(amount / total * 100)) : 0;
  return div().w_full().h(8).rounded(4).overflow_hidden().bg(t.raised)
    .when(percent > 0, (el) => el.child(div().w(percent + "%").h_full().rounded(4).bg(color)));
}

function detailHeader(t, id, label, click) {
  return h_flex().id(id).justify_between().items_center().gap(8).cursor_pointer()
    .hover((el) => el.text_color(t.accent)).on_click(click)
    .child(title(t, label)).child(dim(t, "Rincian →"));
}

function breakdown(t, kind, label, rows, total, tone, showDetail) {
  return box(t, tone).flex_1().child(detailHeader(t, "review-detail-" + kind, label, (_e, cx) => showDetail(cx, { kind, label })))
    .children(rows.map(([key, text, size, color]) => v_flex().id("review-" + kind + "-" + key)
      .gap(4).rounded(5).cursor_pointer().hover((el) => el.bg(t.hover))
      .on_click((_e, cx) => showDetail(cx, { kind, key, label: text }))
      .child(h_flex().justify_between().gap(6).child(dim(t, text)).child(div().child(String(size))))
      .child(bar(t, size, total, color))));
}

function button(t, id, label, click) {
  return div().id(id).px(8).h(25).flex_none().flex().items_center().rounded(5).border(1).border_color(t.border)
    .text_color(t.foreground).cursor_pointer().hover((el) => el.bg(t.raised).border_color(t.accent))
    .on_click(click).child(label);
}

function roleChart(t, role, rows, showDetail) {
  const tone = ROLE_COLOR[role];
  const label = role === "Unknown" ? ROLE.Unknown : "Reviewer " + role;
  return box(t, tone).flex_1().child(detailHeader(t, "review-role-" + role, label,
    (_e, cx) => showDetail(cx, { kind: "role", key: role, label })))
    .when(!rows.length, (el) => el.child(dim(t, "Kosong untuk filter ini.")))
    .when(rows.length > 0, (el) => el.child(v_flex().id("monitoring-pic-" + role).max_h(220).gap(8).overflow_y_scrollbar()
      .children(rows.map((item, index) => v_flex().id("review-pic-" + role + "-" + index).gap(4)
        .rounded(5).cursor_pointer().hover((style) => style.bg(t.hover))
        .on_click((_e, cx) => showDetail(cx, { kind: "role", key: role, pic: item.name, label: item.name + " · " + label }))
        .child(h_flex().justify_between().items_center().gap(7)
          .child(div().flex_1().min_w(0).truncate().tooltip(item.name).child(item.name))
          .child(dim(t, item.checked + "/" + item.total + " review")))
        .child(bar(t, item.checked, item.total, tone.ink))))));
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
  return h_flex().gap(12).py(8).items_center().border_t(1).border_color(t.border)
    .child(v_flex().flex_1().min_w(0).gap(4)
      .child(div().font_semibold().min_w(0).truncate().tooltip(item.title).child(item.title))
      .child(h_flex().gap(8).flex_wrap()
        .child(div().text_size(10.5).text_color(STATUS_COLOR[item.status].ink).child(STATUS[item.status]))
        .child(dim(t, EVIDENCE[item.evidence]))
        .child(dim(t, checkLabel(item)))
        .when(detailed && item.personal, (el) => el.child(dim(t, "Ceklis saya " + item.personalChecked + "/" + item.personalTotal)))
        .when(item.anomaly, (el) => el.child(div().text_size(10.5).text_color(t.blocked).child("Anomali"))))
      .when(Boolean(picNames), (el) => el.child(div().min_w(0).truncate().tooltip(picNames).text_size(10.5).text_color(t.muted).child(picNames))))
    .when(Boolean(item.url), (el) => el.child(button(t, "monitoring-page-" + index, "Buka ↗", (_e, cx) => open(cx, item.url))));
}

function pageList(t, pages, page, filters, { open, changePage }, detailed = false) {
  const lastPage = Math.max(0, Math.ceil(pages.length / PAGE_SIZE) - 1);
  const current = Math.min(lastPage, Math.max(0, Number(page) || 0));
  const anomalies = pages.filter((item) => item.anomaly).length;
  return box(t)
    .child(h_flex().gap(8).justify_between()
      .child(title(t, "Halaman review · " + pages.length))
      .child(dim(t, anomalies + " anomali")))
    .when(!pages.length, (el) => el.child(dim(t, "Tidak ada halaman untuk kondisi ini.")))
    .children(pages.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE)
      .map((item, index) => pageRow(t, item, index, open, filters, detailed)))
    .when(lastPage > 0, (el) => el.child(h_flex().gap(8).items_center()
      .when(current > 0, (row) => row.child(button(t, "monitoring-prev", "← Sebelumnya", (_e, cx) => changePage(cx, current - 1))))
      .child(dim(t, "Halaman " + (current + 1) + "/" + (lastPage + 1)))
      .when(current < lastPage, (row) => row.child(button(t, "monitoring-next", "Berikutnya →", (_e, cx) => changePage(cx, current + 1))))));
}

export function monitoringDetailPages(report, filters, detail) {
  const personal = detail.kind === "personal";
  const query = normalize(detail.query);
  return filteredMonitoringPages(report, personal ? {} : filters).filter((item) => {
    if (personal && (!item.personal || (["done", "ready"].includes(detail.key) && item.status !== detail.key))) return false;
    if (detail.kind === "status" && detail.key && item.status !== detail.key) return false;
    if (detail.kind === "evidence" && detail.key && item.evidence !== detail.key) return false;
    if (detail.kind === "role" && !(item.reviewers ?? []).some((reviewer) =>
      roleOf(reviewer) === detail.key && (!detail.pic || reviewer.name === detail.pic) && reviewerMatches(reviewer, filters))) return false;
    return !query || normalize(item.title).includes(query) ||
      (item.reviewers ?? []).some((reviewer) => normalize(reviewer.name).includes(query));
  });
}

export function renderMonitoringDetail(t, report, filters, detail, actions) {
  const pages = monitoringDetailPages(report, filters, detail);
  const personal = detail.kind === "personal";
  const visibleFilters = detail.kind === "role" ? { ...filters, role: detail.key, pic: detail.pic ?? filters.pic } :
    personal ? {} : filters;
  const totals = {
    total: report.total,
    done: report.done,
    ready: report.details?.statusCounts?.ready,
    checks: report.checked + "/" + report.totalChecks,
  };
  const checked = pages.reduce((sum, item) => sum + (number(item.personalChecked) ?? 0), 0);
  const totalChecks = pages.reduce((sum, item) => sum + (number(item.personalTotal) ?? 0), 0);
  const readyCoverage = report.details?.statusCounts;
  return v_flex().gap(12)
    .child(box(t, PALETTE.slate)
      .child(div().text_size(16).font_semibold().child(detail.label))
      .when(personal, (el) => el.child(dim(t, detail.key === "checks"
        ? totals.checks + " ceklis saya seluruhnya · " + checked + "/" + totalChecks + " pada halaman di rincian"
        : pages.length + " halaman di rincian · " + (totals[detail.key] ?? "—") + " tercatat di ringkasan")))
      .when(detail.key === "ready" && readyCoverage?.readyVerified < readyCoverage?.readyCandidates, (el) =>
        el.child(dim(t, readyCoverage.readyVerified + "/" + readyCoverage.readyCandidates + " kandidat Ready terverifikasi."))))
    .child(pageList(t, pages, detail.page, visibleFilters, actions, true));
}

export function renderMonitoring(t, report, filters = {}, { open, changePage, showDetail } = {}) {
  const details = report?.details;
  const counts = details?.statusCounts;
  const ready = [counts?.ready, counts?.readyVerified, counts?.readyCandidates].every(Number.isInteger)
    ? counts.ready : null;
  const out = v_flex().min_w(0).gap(12)
    .child(h_flex().gap(8).items_stretch()
      .child(metric(t, "total", "Total review saya", report?.total, PALETTE.blue, showDetail))
      .child(metric(t, "done", "Done Review", report?.done, PALETTE.sage, showDetail))
      .child(metric(t, "ready", "Ready to Review", ready, PALETTE.amber, showDetail))
      .child(metric(t, "checks", "Ceklis saya", report?.checked == null || report?.totalChecks == null ? null : report.checked + "/" + report.totalChecks, PALETTE.lilac, showDetail)));
  if (!details) return out.child(dim(t, "Rincian monitoring belum tersedia."));
  const pages = filteredMonitoringPages(report, filters);
  const statusCounts = Object.keys(STATUS).map((key) => [key, STATUS[key], pages.filter((page) => page.status === key).length,
    STATUS_COLOR[key].ink]);
  const evidenceCounts = Object.keys(EVIDENCE).map((key) => [key, EVIDENCE[key], pages.filter((page) => page.evidence === key).length,
    EVIDENCE_COLOR[key].ink]);
  const stats = reviewerStats(pages, filters, details);
  const coverage = details.coverage;

  return out
    .when(Boolean(coverage), (el) => el.child(dim(t, [coverage.scope,
      coverage.scannedPages + "/" + coverage.totalPages + " halaman diperiksa",
      coverage.complete ? "" : "cakupan parsial"].filter(Boolean).join(" · "))))
    .when(ready != null && counts.readyVerified < counts.readyCandidates,
      (el) => el.child(dim(t, "Verifikasi Ready: " + counts.readyVerified + "/" + counts.readyCandidates + " kandidat saya.")))
    .child(h_flex().gap(8).items_stretch()
      .child(breakdown(t, "status", "Status halaman", statusCounts, pages.length, PALETTE.slate, showDetail))
      .child(breakdown(t, "evidence", "Bukti hasil review BE", evidenceCounts, pages.length, PALETTE.teal, showDetail)))
    .child(h_flex().gap(8).items_stretch()
      .children(Object.keys(ROLE).filter((role) => role !== "Unknown" || stats.some((item) => roleOf(item) === role))
        .map((role) => roleChart(t, role, stats.filter((item) => roleOf(item) === role), showDetail))))
    .child(pageList(t, pages, filters.page, filters, { open, changePage }));
}
