// Shared model for the luna mods (copied into each luna mod folder; keep copies identical).
//
// Agent  = a space (Kiro, Codex, ...). Its first tab is the agent itself.
// Worker = a native subagent reported by this terminal session.
// Provider = what the agent's own terminal runs (kiro-cli, codex, claude).

import { spaces, panes, shared } from "herdr";

export const MONO = "JetBrains Mono";
export const MAX_WORKERS = 20;

export const STATUS = {
  blocked: { label: "NEEDS YOU", color: "blocked" },
  working: { label: "WORKING", color: "working" },
  done: { label: "DONE", color: "done" },
  idle: { label: "IDLE", color: "idle" },
};

export const activeSpace = () => spaces().find((s) => s.active) ?? null;
export const mainTab = (space) => space?.tabs?.[0] ?? null;
// A worker view tab has no terminal; the session stays the agent's own tab then.
export const sessionTab = (space) => {
  const active = space?.tabs?.find((tab) => tab.active);
  if (active && leadPane(active.id)) return active;
  const parent = active && shared("luna.codex-monitor-tabs")?.[active.id]?.parentTab;
  return (parent && space?.tabs?.find((tab) => tab.id === parent)) || mainTab(space);
};
export const workerSession = (space) => {
  const terminal = leadPane(sessionTab(space)?.id)?.terminal;
  const provider = providerOf(space).id;
  return terminal && /^[a-zA-Z0-9_-]+$/.test(terminal) && provider !== "other"
    ? { key: `${terminal}-${provider}`, terminal, provider }
    : null;
};
export const workersOf = (space) => {
  const session = workerSession(space);
  const snapshot = session ? (shared("luna.workers-by-session") ?? {})[session.key] : null;
  return snapshot?.workers ?? [];
};
export const tabStatus = (tab) => tab?.status ?? "idle";

// The terminal pane that represents a tab: its agent pane, else its first terminal.
export function leadPane(tabId) {
  const list = panes().filter((p) => p.tab === tabId && p.terminal);
  return list.find((p) => p.program?.agent) ?? list[0] ?? null;
}

const PROVIDERS = [
  { id: "kiro", name: "Kiro", run: ["kiro-cli"] },
  { id: "codex", name: "Codex", run: ["codex"] },
  { id: "claude", name: "Claude Code", run: ["claude"] },
  { id: "gemini", name: "Gemini CLI", run: ["gemini"] },
];

export function providerOf(space) {
  const pane = leadPane(sessionTab(space)?.id);
  const key = `${pane?.app ?? ""} ${pane?.program?.key ?? ""} ${pane?.program?.name ?? ""}`.toLowerCase();
  const known = PROVIDERS.find((p) => key.includes(p.id));
  if (known) return { ...known, program: pane?.program ?? null };
  return { id: "other", name: pane?.program?.name ?? "Shell", run: null, program: pane?.program ?? null };
}
