// TOP BAR
//  Left: tabs for the current agent and its workers.
//  Right: one of Boards, Reviewer, or Skillshare, followed by the window buttons.

import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { theme, run, layout, window, shared } from "herdr";
import { activeSpace, leadPane } from "./luna.js";

const PANELS = [
  { key: "boards", label: "Boards", node: "panel", icon: "mods/luna-topbar/kanban.svg" },
  { key: "reviewer", label: "Reviewer", node: "reviewer-panel", icon: "mods/luna-reviewer/review.svg" },
  { key: "skillshare", label: "Skillshare", node: "skillshare-panel", icon: "mods/skillshare/mark.svg", raster: true },
];

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

export default class LunaTopbar extends View {
  render() {
    const t = theme();
    const w = window();
    const space = activeSpace();
    const root = layout();
    const stop = (_e, cx) => cx.stop_propagation();

    const panelButton = (panel) => {
      const active = !find(root, panel.node)?.hidden;
      return h_flex().id("luna-" + panel.key).h(30).px(11).gap(7).flex_none().items_center().cursor_pointer().text_size(12)
        .when(active, (el) => el.bg(t.accent).text_color(t.accent_foreground))
        .when(!active, (el) => el.text_color(t.muted))
        .hover((s) => s.bg(active ? t.accent : t.hover).text_color(active ? t.accent_foreground : t.foreground))
        .on_mouse_down("left", stop)
        .on_click(() => {
          if (active) return run("layout.hide", { id: panel.node });
          for (const other of PANELS) {
            if (other.node !== panel.node && find(root, other.node)) run("layout.hide", { id: other.node });
          }
          run("layout.show", { id: panel.node });
        })
        .child(panel.raster ? image(panel.icon).size(14) : svg(panel.icon).size(14))
        .child(panel.label);
    };

    // The agent's tabs only. The first one is the agent itself and cannot be closed.
    const monitors = shared("luna.codex-monitor-tabs") ?? {};
    const tabItem = (item, index) => {
      const on = item.active;
      const lead = leadPane(item.id);
      const icon = lead?.program;
      const label = index === 0 ? space.name : monitors[item.id] ? item.name.replace(/^\/root\//, "") || item.name : item.name;
      return h_flex().id(`luna-tab-${item.id}`).h(32).px(12).gap(8).flex_none().items_center().cursor_pointer()
        .bg(on ? t.background : t.chrome).border(1).border_color(on ? t.accent : t.border)
        .on_mouse_down("left", stop)
        .on_click(() => run("tab.select", { id: item.id }))
        .when(Boolean(icon?.icon), (el) => el.child(icon.tint
          ? svg(icon.icon).size(14).text_color(on ? t.accent : t.muted)
          : image(icon.icon).size(14)))
        .child(div().text_size(12.5).font_semibold().text_color(on ? t.foreground : t.muted).child(label))
        .when(item.status === "working", (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900)))
        .when(index > 0, (el) => el.child(div().id(`luna-tab-close-${item.id}`).flex_none().text_color(t.dim)
          .hover((s) => s.text_color(t.foreground)).tooltip("Tutup tab")
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: item.id }); })
          .child(svg("mods/workspace-chrome/x.svg").size(12))));
    };
    const tabs = h_flex().id("luna-tabs").flex_1().min_w(0).gap(6).items_center().overflow_x_scroll()
      .children((space?.tabs ?? []).map(tabItem));

    const winButton = (id, icon, label, action) => div().id(id).size(28).flex_none().flex().items_center().justify_center()
      .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(label).on_mouse_down("left", stop).on_click(action)
      .child(svg(`mods/tabs/win-${icon}.svg`).size(14));

    return h_flex().size_full().bg(t.chrome).font_family("IBM Plex Mono").items_center().px(10).gap(8)
      .child(tabs)
      .children(PANELS.filter((panel) => find(root, panel.node)).map(panelButton))
      .when(Boolean(w?.buttons), (el) => el.child(h_flex().ml(8).gap(4).flex_none()
        .child(winButton("luna-min", "min", "Minimize", () => run("window.minimize")))
        .child(winButton("luna-max", w.maximized ? "restore" : "max", w.maximized ? "Restore" : "Maximize", () => run("window.maximize")))
        .child(winButton("luna-close", "close", "Close window", () => run("window.close")))));
  }
}
