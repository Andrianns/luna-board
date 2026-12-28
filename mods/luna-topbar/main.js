// TOP BAR
//  Left: the one tab you are looking at (the agent, or the worker picked in the
//  Explorer). It has no close button: agents and workers are switched from the
//  Explorer, never stacked up here.
//  Right: "Boards" and "Skillshare" share the right side; they alternate
//  (opening one hides the other, clicking the active one closes it); then the
//  window buttons. "Skillshare" shows/hides the layout's "skillshare-panel"
//  node, the same node the skillshare mod's own close/toggle controls use.

import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { theme, run, layout, window } from "herdr";
import { activeSpace, mainTab, leadPane, providerOf } from "./luna.js";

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
    const tab = space?.tabs.find((x) => x.active) ?? mainTab(space);
    const isAgent = tab && tab.id === mainTab(space)?.id;
    const pane = tab ? leadPane(tab.id) : null;
    const program = pane?.program;
    const provider = providerOf(space);
    const root = layout();
    const panel = find(root, "panel");
    const open = panel && !panel.hidden;
    const skillNode = find(root, "skillshare-panel");
    const skillOpen = skillNode && !skillNode.hidden;
    const stop = (_e, cx) => cx.stop_propagation();

    // Boards and Skillshare share the right side: opening one hides the other,
    // clicking the active one closes it.
    const showBoards = () => {
      if (open) return run("layout.hide", { id: "panel" });
      run("layout.hide", { id: "skillshare-panel" });
      run("layout.show", { id: "panel" });
    };
    const showSkillshare = () => {
      if (skillOpen) return run("layout.hide", { id: "skillshare-panel" });
      run("layout.hide", { id: "panel" });
      run("layout.show", { id: "skillshare-panel" });
    };

    // The agent's tabs only. The first one is the agent itself and cannot be closed.
    const tabItem = (item, index) => {
      const on = item.active;
      const lead = leadPane(item.id);
      const icon = lead?.program;
      return h_flex().id(`luna-tab-${item.id}`).h(32).px(12).gap(8).flex_none().items_center().cursor_pointer()
        .bg(on ? t.background : t.chrome).border(1).border_color(on ? t.accent : t.border)
        .on_mouse_down("left", stop)
        .on_click(() => run("tab.select", { id: item.id }))
        .when(Boolean(icon?.icon), (el) => el.child(icon.tint
          ? svg(icon.icon).size(14).text_color(on ? t.accent : t.muted)
          : image(icon.icon).size(14)))
        .child(div().text_size(12.5).font_semibold().text_color(on ? t.foreground : t.muted).child(index === 0 ? space.name : item.name))
        .when(item.status === "working", (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900)))
        .when(index > 0, (el) => el.child(div().id(`luna-tab-close-${item.id}`).flex_none().text_color(t.dim)
          .hover((s) => s.text_color(t.foreground)).tooltip("Tutup tab")
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: item.id }); })
          .child(svg("mods/workspace-chrome/x.svg").size(12))));
    };
    const tabs = h_flex().id("luna-tabs").flex_1().min_w(0).gap(6).items_center().overflow_x_scroll()
      .children((space?.tabs ?? []).map(tabItem));

    const boards = h_flex().id("luna-boards").h(30).px(11).gap(7).flex_none().items_center()
      .cursor_pointer().text_size(12)
      .when(open, (el) => el.bg(t.accent).text_color(t.accent_foreground))
      .when(!open, (el) => el.text_color(t.muted))
      .hover((s) => s.bg(open ? t.accent : t.hover).text_color(open ? t.accent_foreground : t.foreground))
      .on_mouse_down("left", stop)
      .on_click(showBoards)
      .child(svg("mods/luna-topbar/kanban.svg").size(14))
      .child("Boards");

    const skillshare = h_flex().id("luna-skillshare").h(30).px(11).gap(7).flex_none().items_center()
      .cursor_pointer().text_size(12)
      .when(skillOpen, (el) => el.bg(t.accent).text_color(t.accent_foreground))
      .when(!skillOpen, (el) => el.text_color(t.muted))
      .hover((s) => s.bg(skillOpen ? t.accent : t.hover).text_color(skillOpen ? t.accent_foreground : t.foreground))
      .on_mouse_down("left", stop)
      .on_click(showSkillshare)
      .child(image("mods/skillshare/mark.svg").size(14))
      .child("Skillshare");

    const winButton = (id, icon, label, action) => div().id(id).size(28).flex_none().flex().items_center().justify_center()
      .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(label).on_mouse_down("left", stop).on_click(action)
      .child(svg(`mods/tabs/win-${icon}.svg`).size(14));

    return h_flex().size_full().bg(t.chrome).font_family("IBM Plex Mono").items_center().px(10).gap(8)
      .child(tabs)
      .child(boards)
      .child(skillshare)
      .when(Boolean(w?.buttons), (el) => el.child(h_flex().ml(8).gap(4).flex_none()
        .child(winButton("luna-min", "min", "Minimize", () => run("window.minimize")))
        .child(winButton("luna-max", w.maximized ? "restore" : "max", w.maximized ? "Restore" : "Maximize", () => run("window.maximize")))
        .child(winButton("luna-close", "close", "Close window", () => run("window.close")))));
  }
}
