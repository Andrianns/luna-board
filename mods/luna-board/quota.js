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

export async function readKiroQuota(cx) {
  const python = window()?.platform === "windows" ? "python" : "python3";
  const folder = await exec(python, ["-B", "-c", "import tempfile; print(tempfile.mkdtemp(prefix='luna-kiro-quota-'))"], { timeout: 4000 });
  const dir = folder.stdout.trim();
  if (folder.code !== 0 || !dir) throw new Error("could not create a temporary quota folder");
  let terminal;
  try {
    const started = await hc(["run", "--json", "--bg", "--no-notify", "--cwd", dir, "--", "kiro-cli", "chat", "--v2"]);
    if (started.code !== 0) throw new Error(started.stderr.trim() || "could not start kiro-cli");
    terminal = JSON.parse(started.stdout).address;
    const waitFor = async (test) => {
      for (let i = 0; i < 20; i++) {
        await sleep(cx, 1000);
        const found = test((await hc(["read", terminal])).stdout);
        if (found) return found;
      }
      throw new Error("kiro-cli did not answer in time");
    };
    await waitFor((s) => s.includes("ask a question or describe a task"));
    await hc(["send", terminal, "/usage"]);
    return await waitFor(parseUsage);
  } finally {
    try { if (terminal) await hc(["kill", terminal]); }
    finally { await exec(python, ["-B", "-c", "import pathlib,sys; pathlib.Path(sys.argv[1]).rmdir()", dir], { timeout: 4000 }).catch(() => {}); }
  }
}
