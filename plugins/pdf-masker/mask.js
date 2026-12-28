// Masks a PDF: finds the words to hide, then rebuilds every page as a picture with those areas painted
// out. No text layer, form field or metadata of the original is carried over, so nothing sits under a box.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { findGrades } from "./grades.js";

const FONTS = path.join(path.dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")), "standard_fonts") + "/";
GlobalFonts.registerFromPath(path.join(FONTS, "LiberationSans-Regular.ttf"), "Ruler");
const ruler = createCanvas(10, 10).getContext("2d");
ruler.font = "100px Ruler";
const SCALE = 200 / 72, MAX_PAGES = 30;

export class CannotMask extends Error {}

// The way round in which most of the page's text reads left to right.
async function upright(page) {
  const votes = [0, 0, 0, 0], vp = page.getViewport({ scale: 1 });
  for (const it of (await page.getTextContent()).items) {
    if (!it.str?.trim()) continue;
    const m = pdfjs.Util.transform(vp.transform, it.transform);
    votes[(Math.round(Math.atan2(m[1], m[0]) / (Math.PI / 2)) + 4) % 4] += it.str.length;
  }
  return (page.rotate + 360 - 90 * votes.indexOf(Math.max(...votes))) % 360;
}

// Every word on the page with its box, in points from the top left of the page turned upright.
export async function wordsOf(page, rotation = page.rotate) {
  const vp = page.getViewport({ scale: 1, rotation }), text = await page.getTextContent(), chars = [];
  for (const it of text.items) {
    if (!it.str || !it.str.trim()) { chars.push(null); continue; }
    const m = pdfjs.Util.transform(vp.transform, it.transform), h = Math.hypot(m[2], m[3]) || 10, run = Math.hypot(m[0], m[1]) || 1;
    const ux = m[0] / run, uy = m[1] / run, up = [m[2] * 0.8, m[3] * 0.8], down = [-m[2] * 0.25, -m[3] * 0.25];
    const mono = /mono/i.test(text.styles[it.fontName]?.fontFamily || "");
    const at = (i) => (mono ? i : ruler.measureText(it.str.slice(0, i)).width), k = it.width / (at(it.str.length) || 1);
    for (let i = 0; i < it.str.length; i++) {
      if (/\s/.test(it.str[i])) { chars.push(null); continue; }
      const xs = [m[4] + ux * at(i) * k, m[4] + ux * at(i + 1) * k], ys = [m[5] + uy * at(i) * k, m[5] + uy * at(i + 1) * k];
      chars.push({ s: it.str[i], h,
        x0: Math.min(...xs) + Math.min(up[0], down[0]), x1: Math.max(...xs) + Math.max(up[0], down[0]),
        y0: Math.min(...ys) + Math.min(up[1], down[1]), y1: Math.max(...ys) + Math.max(up[1], down[1]) });
    }
  }
  const words = [];
  let w = null;
  for (const c of chars) {
    if (!c) { w = null; continue; }
    const gap = w ? c.x0 - w.x1 : 0;
    if (w && Math.abs(c.y1 - w.y1) < c.h * 0.3 && gap < c.h * 0.15 && gap > -c.h * 0.5) {
      w.s += c.s; w.x1 = Math.max(w.x1, c.x1); w.y0 = Math.min(w.y0, c.y0); w.y1 = Math.max(w.y1, c.y1);
    } else words.push(w = { s: c.s, x0: c.x0, x1: c.x1, y0: c.y0, y1: c.y1 });
  }
  // Filled form fields and typed notes are drawn on the page but are not in its text.
  for (const a of await page.getAnnotations()) {
    const s = String((typeof a.fieldValue === "string" && a.fieldValue) || (a.subtype === "FreeText" && a.contentsObj?.str) || "").trim();
    if (!s) continue;
    const [x0, y0, x1, y1] = vp.convertToViewportRectangle(a.rect);
    words.push({ s, x0: Math.min(x0, x1), x1: Math.max(x0, x1), y0: Math.min(y0, y1), y1: Math.max(y0, y1) });
  }
  return words;
}

const plain = (s) => s.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}+%-]+$/gu, "");
// The words that spell a phrase ("Sam Example"), wherever it stands.
export function phrase(words, wanted) {
  const p = String(wanted).split(/\s+/).map(plain).filter(Boolean), hits = [];
  if (!p.length) return hits;
  for (let i = 0; i + p.length <= words.length; i++) if (p.every((s, j) => plain(words[i + j].s) === s)) hits.push(...words.slice(i, i + p.length));
  return hits;
}

// Widens a box until a clear strip stands on each side, so no edge of a letter shows.
function widen(g, b, W, H) {
  const y0 = Math.max(0, Math.floor(b.y0)), y1 = Math.min(H, Math.ceil(b.y1)), most = Math.round((b.y1 - b.y0) * 0.8);
  if (y1 <= y0) return b;
  const clear = (x) => {
    if (x < 0 || x >= W) return true;
    const d = g.getImageData(x, y0, 1, y1 - y0).data;
    let lo = 255, hi = 0;
    for (let i = 0; i < d.length; i += 4) { const v = (d[i] + d[i + 1] + d[i + 2]) / 3; lo = Math.min(lo, v); hi = Math.max(hi, v); }
    return hi - lo < 40;
  };
  let x0 = Math.floor(b.x0), x1 = Math.ceil(b.x1);
  for (let i = 0; i < most && !(clear(x0) && clear(x0 - 1)); i++) x0--;
  for (let i = 0; i < most && !(clear(x1) && clear(x1 + 1)); i++) x1++;
  return { x0, x1, y0, y1 };
}

export async function maskPdf(bytes, { alsoHide = [], keep = [] } = {}) {
  let pdf;
  try {
    pdf = await pdfjs.getDocument({ data: new Uint8Array(bytes), standardFontDataUrl: FONTS, isEvalSupported: false, disableFontFace: true, verbosity: 0 }).promise;
  } catch (e) {
    throw new CannotMask(e?.name === "PasswordException" ? "the PDF has a password" : "the file could not be read as a PDF");
  }
  if (pdf.numPages > MAX_PAGES) throw new CannotMask(`it has ${pdf.numPages} pages; the most is ${MAX_PAGES}`);
  const pages = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n), rotation = await upright(page), words = await wordsOf(page, rotation);
    // A scan has no words to find. Handing back an unmasked page would be worse than none.
    if (!words.length) throw new CannotMask(`page ${n} is a picture (a scan), so the grades on it cannot be found`);
    const kept = new Set(keep.flatMap((k) => phrase(words, k)));
    const hide = new Set([...findGrades(words).filter((w) => !kept.has(w)), ...alsoHide.flatMap((a) => phrase(words, a))]);
    pages.push({ page, rotation, hide: [...hide] });
  }
  const unseen = alsoHide.filter((a) => !pages.some((p) => p.hide.some((w) => phrase([w], String(a).split(/\s+/)[0]).length)));
  if (!pages.some((p) => p.hide.length)) throw new CannotMask("no grades were found in it");
  const out = await PDFDocument.create();
  for (const { page, rotation, hide } of pages) {
    const vp = page.getViewport({ scale: SCALE, rotation }), canvas = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height)), g = canvas.getContext("2d");
    await page.render({ canvas, viewport: vp }).promise;
    g.setTransform(1, 0, 0, 1, 0, 0);
    const boxes = hide.map((w) => widen(g, { x0: (w.x0 - 1) * SCALE, x1: (w.x1 + 1) * SCALE, y0: (w.y0 - 1) * SCALE, y1: (w.y1 + 1) * SCALE }, canvas.width, canvas.height));
    // A box as narrow as its letter would tell an A from a B+, so short ones all get the same width.
    boxes.forEach((b, i) => {
      const more = (b.y1 - b.y0) * 1.7 - (b.x1 - b.x0);
      if (hide[i].s.length <= 3 && more > 0) { b.x0 = Math.floor(b.x0 - more / 2); b.x1 = Math.ceil(b.x1 + more / 2); }
    });
    g.globalAlpha = 1;
    g.fillStyle = "#000";
    for (const b of boxes) g.fillRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
    const w = vp.width / SCALE, h = vp.height / SCALE;
    out.addPage([w, h]).drawImage(await out.embedJpg(await canvas.encode("jpeg", 88)), { x: 0, y: 0, width: w, height: h });
  }
  return { bytes: Buffer.from(await out.save()), pages: pages.map((p) => p.hide.map((w) => w.s)), unseen };
}

// The newest PDF attached to the chat (or the newest whose name holds `name`). Only that folder is read.
export function attachedPdf(dir, name = "") {
  const shown = (f) => f.replace(/---[0-9a-f-]{36}(?=\.pdf$)/i, ""), want = path.basename(String(name)).toLowerCase().replace(/\.pdf$/, "");
  let all = [];
  try { all = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && /\.pdf$/i.test(e.name)); } catch { /* nothing attached yet */ }
  const found = all.map((e) => ({ file: path.join(dir, e.name), name: shown(e.name), at: fs.statSync(path.join(dir, e.name)).mtimeMs })).sort((a, b) => b.at - a.at);
  return found.find((f) => !want || f.name.toLowerCase().includes(want)) || null;
}
