// node --test test/pdf-masker.test.mjs   (first: npm install, in plugins/pdf-masker)
// Every transcript here is made up. Each is drawn twice, with and without its grades: a pixel that
// differs between the two is part of a grade, and must come out black in the masked copy.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import { attachedPdf, maskPdf } from "../plugins/pdf-masker/mask.js";
const need = createRequire(new URL("../plugins/pdf-masker/mask.js", import.meta.url));
const { PDFDocument, StandardFonts, degrees } = need("pdf-lib"), { createCanvas } = need("@napi-rs/canvas");
const pdfjs = await import(need.resolve("pdfjs-dist/legacy/build/pdf.mjs"));
const FONTS = path.join(path.dirname(need.resolve("pdfjs-dist/package.json")), "standard_fonts") + "/";

// rows: [y, [x, text, isGrade?]...]
async function draw(rows, { font = StandardFonts.Helvetica, size = 10, page = [612, 792], turn = 0, grades = true, field } = {}) {
  const d = await PDFDocument.create(), p = d.addPage(page), f = await d.embedFont(font);
  if (turn) p.setRotation(degrees(turn));
  for (const [y, ...cells] of rows) for (const [x, s, g] of cells) if (!g || grades) p.drawText(s, { x, y: page[1] - y, size, font: f });
  if (field) { const t = d.getForm().createTextField("g"); t.setText(grades ? field : ""); t.addToPage(p, { x: 300, y: 500, width: 60, height: 18, borderWidth: 0 }); }
  return d.save();
}
async function pixels(bytes) {
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(bytes), standardFontDataUrl: FONTS, disableFontFace: true, verbosity: 0 }).promise, page = await pdf.getPage(1);
  const v = page.getViewport({ scale: 200 / 72, rotation: 0 }), c = createCanvas(Math.ceil(v.width), Math.ceil(v.height));
  await page.render({ canvas: c, viewport: v }).promise;
  return { d: c.getContext("2d").getImageData(0, 0, c.width, c.height).data, text: (await page.getTextContent()).items.map((i) => i.str).join("") };
}
async function check(rows, opts = {}, expected) {
  const full = await draw(rows, opts), r = await maskPdf(full, opts.mask);
  const [a, b, m] = await Promise.all([pixels(full), pixels(await draw(rows, { ...opts, grades: false })), pixels(r.bytes)]);
  let grade = 0, leaked = 0;
  for (let i = 0; i < a.d.length; i += 4) {
    if (Math.abs(a.d[i] - b.d[i]) > 40) { grade++; if (m.d[i] > 60) leaked++; }
  }
  assert.equal(m.text, "", "the copy has no text to select");
  if (expected) assert.deepEqual(r.pages[0].slice().sort(), expected.slice().sort());
  assert.ok(grade > 0); assert.equal(leaked, 0, `${leaked} of ${grade} grade pixels still show`);
  return r;
}

const school = [
  [50, [50, "Maple Hollow High School"], [300, "Grade Level: 11"], [420, "DOB 04/12/2010"]],
  [80, [50, "Student: Sam Example"]],
  [100, [50, "Course"], [300, "Grade"], [380, "Credits"], [460, "Year"]],
  ...[["Algebra 2 Honors", "B+"], ["English 10", "A-"], ["US History", "C"], ["Vitamin C and Health", "A"], ["Physical Education", "P"], ["AP Calculus BC", "91"]]
    .map(([c, g], i) => [120 + i * 16, [50, c], [305, g, 1], [385, "1.00"], [460, "2025"]]),
  [240, [50, "Cumulative GPA:"], [130, "3.72", 1], [250, "Class Rank:"], [310, "14", 1], [324, "of"], [336, "212", 1]],
  [260, [50, "Total Credits: 6.00"]],
];
const schoolHides = ["B+", "A-", "C", "A", "P", "91", "3.72", "14", "212"];

test("a school transcript: grades, GPA and rank go; courses, credits and years stay", () => check(school, {}, schoolHides));
test("in Times, and on a page turned sideways", async () => {
  await check(school, { font: StandardFonts.TimesRoman }, schoolHides);
  for (const turn of [90, 180, 270]) await check(school, { turn }, schoolHides);
});
test("two columns with quality points", () => check([
  [60, ...[40, 330].flatMap((x) => [[x, "Course"], [x + 60, "Title"], [x + 175, "Cr"], [x + 200, "Grd"], [x + 230, "Pts"]])],
  [76, [40, "CS 101"], [100, "Programming"], [215, "4.0"], [242, "A", 1], [270, "16.0", 1], [330, "CS 201"], [390, "Data Structures"], [505, "4.0"], [532, "C+", 1], [560, "9.2", 1]],
  [92, [40, "PH 1110"], [100, "Mechanics"], [215, "3.0"], [242, "W", 1], [270, "0.0", 1], [330, "HU 1400"], [390, "Theatre"], [505, "3.0"], [532, "CR", 1], [560, "0.0", 1]],
], { size: 8 }, ["A", "16.0", "C+", "9.2", "W", "0.0", "CR", "0.0"]));
test("number grades by quarter", () => check([
  [60, [40, "Subject"], [200, "Q1"], [240, "Q2"], [280, "Q3"], [320, "Final"], [420, "Credit"]],
  [78, [40, "Biology"], [200, "88", 1], [240, "92", 1], [280, "I", 1], [320, "89", 1], [420, "5.0"]],
  [94, [40, "Spanish 3"], [200, "100", 1], [240, "97", 1], [280, "71", 1], [320, "99", 1], [420, "5.0"]],
], { font: StandardFonts.Courier }, ["88", "92", "I", "89", "100", "97", "71", "99"]));
test("a whole row stored as one run of text is still covered, in any font", async () => {
  for (const font of [StandardFonts.Courier, StandardFonts.Helvetica, StandardFonts.TimesRoman, StandardFonts.HelveticaBold]) {
    const row = "World Literature Honors     1.00     B+     WWWWMMMM illicit", bytes = await draw([[60, [40, row]]], { font }), r = await maskPdf(bytes);
    assert.deepEqual(r.pages[0], ["B+"]);
    const d = await PDFDocument.create(), f = await d.embedFont(font), x = 40 + f.widthOfTextAtSize(row.slice(0, row.indexOf("B+")), 10), w = f.widthOfTextAtSize("B+", 10);
    const { d: px } = await pixels(r.bytes), W = Math.ceil(612 * 200 / 72), k = 200 / 72;
    for (let y = Math.round((60 - 7) * k); y < 60 * k; y++) for (let i = Math.round(x * k); i < (x + w) * k; i++) assert.ok(px[(y * W + i) * 4] < 60, `${font}: the B+ shows`);
  }
});
test("a grade typed into a form field is hidden", () => check([[60, [40, "Biology final grade below"]]], { field: "A-" }, ["A-"]));
test("other words can be hidden, or kept, when asked", async () => {
  const r = await maskPdf(await draw(school), { alsoHide: ["Sam Example", "Nobody"], keep: ["91"] });
  assert.ok(r.pages[0].includes("Sam") && r.pages[0].includes("Example") && !r.pages[0].includes("91"));
  assert.deepEqual(r.unseen, ["Nobody"]);
});
test("a scan, a page with nothing to hide, or a broken file gives no copy", async () => {
  const d = await PDFDocument.create(); d.addPage().drawRectangle({ x: 10, y: 10, width: 50, height: 50 });
  await assert.rejects(maskPdf(await d.save()), /scan/);
  await assert.rejects(maskPdf(await draw([[60, [40, "Dear parents, school is closed on Monday."]]])), /no grades/);
  await assert.rejects(maskPdf(Buffer.from("not a pdf")), /could not be read/);
});
test("only the newest attached PDF is read, by its own name", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "masker-")), id = "---11111111-2222-3333-4444-555555555555";
  for (const [n, t] of [[`old${id}.pdf`, 1000], [`new${id}.pdf`, 2000], ["photo.png", 3000]]) { fs.writeFileSync(path.join(dir, n), ""); fs.utimesSync(path.join(dir, n), t, t); }
  assert.equal(attachedPdf(dir).name, "new.pdf");
  assert.equal(attachedPdf(dir, "old.pdf").name, "old.pdf");
  assert.equal(attachedPdf(dir, "../../etc/passwd"), null);
  assert.equal(attachedPdf(path.join(dir, "none")), null);
  fs.rmSync(dir, { recursive: true });
});
