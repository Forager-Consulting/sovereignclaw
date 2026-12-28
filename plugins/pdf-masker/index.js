// The PDF masker: Sir Clawsalot's one Tool for a private PDF. It reads only PDFs attached to the chat,
// writes only its own masked copies, and calls nothing outside the pod. The code decides what to hide;
// the model only asks. "/mask" does the same without the model.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { attachedPdf, maskPdf } from "./mask.js";

const MEDIA = path.join(process.env.OPENCLAW_STATE_DIR || path.join(os.homedir(), ".openclaw"), "media");
const strings = (v) => (Array.isArray(v) ? v : []).filter((s) => typeof s === "string" && s.trim()).slice(0, 20);

async function run({ file, also_hide, keep }) {
  const src = attachedPdf(path.join(MEDIA, "inbound"), file);
  if (!src) return { text: `NOT DONE: no attached PDF${file ? ` named like "${file}"` : ""} was found. Ask Their Majesty to attach it to a message here.` };
  let r;
  try { r = await maskPdf(fs.readFileSync(src.file), { alsoHide: strings(also_hide), keep: strings(keep) }); }
  catch (e) { return { text: `NOT DONE: ${src.name} was not masked, because ${e.message}. No copy was made.` }; }
  // Copies older than a day go, so private papers do not pile up.
  const dir = path.join(MEDIA, "masked");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const d of fs.readdirSync(dir)) { const p = path.join(dir, d); if (Date.now() - fs.statSync(p).mtimeMs > 86_400_000) fs.rmSync(p, { force: true }); }
  const out = path.join(dir, `masked-${crypto.randomBytes(3).toString("hex")}.pdf`);
  fs.writeFileSync(out, r.bytes, { mode: 0o600 });
  const n = r.pages.reduce((s, p) => s + p.length, 0);
  return { out, text: `DONE: ${src.name} masked: ${n} item${n === 1 ? "" : "s"} blacked out on ${r.pages.length} page${r.pages.length === 1 ? "" : "s"}. The original is unchanged.`
    + (r.unseen.length ? ` Not found, so not hidden: ${r.unseen.join(", ")}.` : "") + " Check every page before sharing it: a grade in an unusual place can be missed." };
}

export default definePluginEntry({
  id: "pdf-masker",
  name: "PDF masker",
  description: "Masks the grades in a PDF attached to the chat, inside the castle.",
  register(api) {
    api.registerTool({
      name: "mask_grades",
      description: "Hides the grades, GPA and class rank in a PDF (a transcript or report card) that Their Majesty attached to the chat, and makes a masked PDF copy. Use it whenever they ask to mask, hide, redact or black out grades. Needs no path: it takes the newest attached PDF. It is the only way to do this: never retype a transcript yourself.",
      parameters: { type: "object", additionalProperties: false, properties: {
        file: { type: "string", description: "Part of the attachment's name, only if several PDFs were attached." },
        also_hide: { type: "array", items: { type: "string" }, description: "Other exact words to hide, such as a name or a student number, only if asked." },
        keep: { type: "array", items: { type: "string" }, description: "Exact words to leave visible, only if asked." },
      } },
      async execute(_id, params) {
        const r = await run(params || {});
        return { content: [{ type: "text", text: r.out ? `${r.text}\nTo hand over the copy, end your reply with this line, exactly as it is and on its own:\nMEDIA:${r.out}` : r.text }] };
      },
    });
    api.registerCommand({
      name: "mask",
      description: "Mask the grades in the newest PDF attached here. Add words to hide too, separated by commas.",
      acceptsArgs: true,
      async handler(ctx) {
        const r = await run({ also_hide: String(ctx.args || "").split(",").map((s) => s.trim()).filter(Boolean) });
        return r.out ? { text: r.text, mediaUrl: r.out } : { text: r.text };
      },
    });
  },
});
