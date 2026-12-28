// Kiro account quota (used / max credits).
//
// Kiro only reports it through the /usage slash command, so this starts a short-lived
// hidden `kiro-cli chat --v2` terminal in an empty temp folder, types /usage, reads
// the screen and kills the terminal. /usage is handled by the CLI and sends no prompt.
// It never types into a dialog: /usage is sent only once the input prompt is showing.

import { exec, hc, window } from "herdr";

const sleep = (cx, ms) => new Promise((done) => cx.timer.after(ms, () => done()));

export function parseUsage(screen) {
  const credits = screen.match(/Credits\s*\(([\d.,]+)\s+of\s+([\d.,]+)/i);
  if (!credits) return null;
  const num = (s) => parseFloat(s.replace(/,/g, ""));
  const head = screen.match(/resets on\s+(\S+)\s*\|\s*([^\n]+)/i);
  return { used: num(credits[1]), limit: num(credits[2]), resets: head?.[1] ?? null, plan: head?.[2]?.trim() ?? null };
}

export function pythonCommand() {
  return window()?.platform === "windows" ? "python" : "python3";
}

export async function readKiroQuota(cx) {
  const temp = await exec(pythonCommand(), ["-X", "utf8", "-c",
    "from pathlib import Path; import tempfile; p = Path(tempfile.gettempdir()) / 'kiro-usage-probe'; p.mkdir(exist_ok=True); print(p)"]);
  if (temp.code !== 0) throw new Error("Could not create Kiro quota probe directory.");
  const dir = temp.stdout.trim();
  const started = await hc(["run", "--json", "--bg", "--no-notify", "--cwd", dir, "--", "kiro-cli", "chat", "--v2"]);
  if (started.code !== 0) throw new Error(started.stderr.trim() || "could not start kiro-cli");
  const terminal = JSON.parse(started.stdout).address;
  const screen = async () => (await hc(["read", terminal])).stdout;
  const waitFor = async (test) => {
    for (let i = 0; i < 20; i++) {
      await sleep(cx, 1000);
      const found = test(await screen());
      if (found) return found;
    }
    throw new Error("kiro-cli did not answer in time");
  };
  try {
    await waitFor((s) => s.includes("ask a question or describe a task"));
    await hc(["send", terminal, "/usage"]);
    return await waitFor(parseUsage);
  } finally {
    await hc(["kill", terminal]);
  }
}
