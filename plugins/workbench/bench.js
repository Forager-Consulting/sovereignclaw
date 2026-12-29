// What the workbench's two Tools do, apart from OpenClaw so it can be tested alone.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const DAY = 86_400_000;
export const shown = (f) => f.replace(/---[0-9a-f]{8}-[0-9a-f-]{27}(?=\.[^.]+$|$)/i, "");

export function skillsIn(dir) {
  const all = {};
  for (const n of fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []) {
    const f = path.join(dir, n, "SKILL.md");
    if (!fs.existsSync(f)) continue;
    const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(fs.readFileSync(f, "utf8").replace(/\r/g, ""));
    if (m) all[n] = { about: (/^description:\s*(.+)$/m.exec(m[1]) || [])[1] || "", text: m[2].trim() };
  }
  return all;
}

// The attachments asked for by name, or the newest. Only the folder of chat attachments is ever read.
export function attached(dir, names = []) {
  const all = (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []).filter((e) => e.isFile())
    .map((e) => ({ file: path.join(dir, e.name), raw: e.name, name: shown(e.name), at: fs.statSync(path.join(dir, e.name)).mtimeMs })).sort((a, b) => b.at - a.at);
  const missing = [], got = [];
  for (const n of names) {
    const want = path.basename(String(n)), f = all.find((x) => x.raw === want) || all.find((x) => x.name === shown(want));
    if (f) got.push(f); else missing.push(want);
  }
  return { got: names.length ? got : all.slice(0, 1), missing };
}

export async function runPython({ code, files, session, url, media, fetch = globalThis.fetch }) {
  if (typeof code !== "string" || !code.trim()) return "NOT RUN: give the whole script in code.";
  const names = (Array.isArray(files) ? files : []).filter((n) => typeof n === "string").slice(0, 10), { got, missing } = attached(path.join(media, "inbound"), names);
  if (missing.length) return `NOT RUN: no attachment named ${missing.join(", ")}. Leave files out to use the newest one.`;
  const handed = Object.fromEntries(got.map((f) => [f.name, fs.readFileSync(f.file).toString("base64")]));
  let r;
  try {
    const a = await fetch(`${url}/run`, { method: "POST", signal: AbortSignal.timeout(180_000), headers: { "content-type": "application/json", connection: "close" }, body: JSON.stringify({ session, code, files: handed }) });
    r = await a.json();
    if (!a.ok) throw new Error(r.error || a.status);
  } catch (e) { return `NOT RUN: the workbench didn't answer (${String(e.message || e).split("\n")[0]}). Say so; don't claim the work is done.`; }
  // Finished files come out to a folder of their own; those older than a day go.
  const dir = path.join(media, "workbench");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const n of fs.readdirSync(dir)) if (Date.now() - fs.statSync(path.join(dir, n)).mtimeMs > DAY) fs.rmSync(path.join(dir, n), { force: true });
  const lines = [];
  for (const [n, b64] of Object.entries(r.made || {})) {
    const clean = path.basename(n).replace(/[^\w.-]+/g, "-").replace(/^[.-]+/, "") || "file", ext = path.extname(clean);
    const f = path.join(dir, `${path.basename(clean, ext)}-${crypto.randomBytes(3).toString("hex")}${ext}`);
    fs.writeFileSync(f, Buffer.from(b64, "base64"), { mode: 0o600 });
    lines.push(`MEDIA:${f}`);
  }
  return `${r.ok ? "" : "IT FAILED. Fix the script and run it again.\n"}${r.output || "(it printed nothing)"}\n\nIn in/: ${Object.keys(handed).join(", ") || "nothing"}.`
    + (lines.length ? `\nSaved from out/. Once you have checked the final file, hand it over by ending your last reply with its line, exactly as it is and on its own:\n${lines.join("\n")}` : "");
}
