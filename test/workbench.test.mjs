import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { attached, runPython, skillsIn } from "../plugins/workbench/bench.js";
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), ".."), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bench-")), media = path.join(tmp, "media"), PORT = 18473, url = `http://127.0.0.1:${PORT}`;
const yaml = fs.readFileSync(path.join(repo, "clusters/local/workbench.yaml"), "utf8"), id = "---11111111-2222-3333-4444-555555555555";
let server;
before(async () => { // the server exactly as its ConfigMap carries it
  fs.writeFileSync(path.join(tmp, "server.py"), yaml.slice(yaml.indexOf("  server.py: |\n") + 15).replace(/^ {4}/gm, ""));
  fs.mkdirSync(path.join(tmp, "work")); fs.mkdirSync(path.join(tmp, "shelf")); fs.mkdirSync(path.join(media, "inbound"), { recursive: true });
  for (const [n, t] of [[`old${id}.txt`, 1000], [`list${id}.txt`, 2000]]) { const f = path.join(media, "inbound", n); fs.writeFileSync(f, n.slice(0, 4)); fs.utimesSync(f, t, t); }
  server = spawn("python3", [path.join(tmp, "server.py")], { env: { ...process.env, WORKBENCH_ROOT: path.join(tmp, "work"), WORKBENCH_SHELF: path.join(tmp, "shelf"), WORKBENCH_SECONDS: "3", PORT: String(PORT) }, stdio: "inherit" });
  for (let i = 0; i < 50; i++) { try { await fetch(url); return; } catch { await new Promise((r) => setTimeout(r, 100)); } }
});
after(() => { server.kill(); fs.rmSync(tmp, { recursive: true, force: true }); });
const go = (code, more = {}) => runPython({ code, session: "a", url, media, ...more });
test("the newest attachment is in in/, and what is saved in out/ comes back to hand over", async () => {
  const r = await go("t=open('in/list.txt').read(); open('out/my copy.txt','w').write(t.upper()); print('read', t)");
  assert.match(r, /read list/); const f = /^MEDIA:(\S+my-copy-\w{6}\.txt)$/m.exec(r)[1];
  assert.equal(fs.readFileSync(f, "utf8"), "LIST"); assert.ok(f.startsWith(path.join(media, "workbench")));
  assert.doesNotMatch(await go("import os; print(os.listdir('out'))"), /MEDIA:/, "an unchanged file is not handed over twice");
});
test("each session has its own bench", async () => assert.match(await go("import os; print(os.listdir('out'))", { session: "b" }), /\[\]/));
test("the shelf is shared by every session, and outlives a session's folder", async () => {
  await go("open('keep/ledger.txt','w').write('one')", { session: "c" });
  const mine = fs.readdirSync(path.join(tmp, "work")).map((n) => path.join(tmp, "work", n)); for (const d of mine) fs.utimesSync(d, 1000, 1000);
  assert.match(await go("import os; print(open('keep/ledger.txt').read(), os.listdir('out'))", { session: "d" }), /one \[\]/);
  assert.equal(fs.readdirSync(path.join(tmp, "work")).length, 1, "the idle folders are gone");
  assert.equal(fs.readFileSync(path.join(tmp, "shelf/now/ledger.txt"), "utf8"), "one", "clearing them leaves the shelf alone");
  await new Promise((r) => setTimeout(r, 1100)); await go("open('keep/ledger.txt','w').write('spoiled')"); await go("import os; os.remove('keep/ledger.txt')");
  const old = path.join(tmp, "shelf/before");
  assert.deepEqual(fs.readdirSync(old).sort().map((d) => fs.readFileSync(path.join(old, d, "ledger.txt"), "utf8")), ["one", "spoiled"], "every version is still there");
});
test("a named attachment, by either name; a wrong one is refused", async () => {
  assert.match(await go("print(open('in/old.txt').read())", { files: ["old.txt"] }), /old/);
  assert.equal(attached(path.join(media, "inbound"), [`old${id}.txt`]).got[0].name, "old.txt");
  assert.match(await go("print(1)", { files: ["../../secret"] }), /^NOT RUN/);
});
test("a mistake, an endless script and endless printing are reported, and the bench lives on", async () => {
  assert.match(await go("1/0"), /IT FAILED[\s\S]*ZeroDivisionError/);
  assert.match(await go("while True: pass"), /IT FAILED[\s\S]*stopped after 3 seconds/);
  const r = await go("print('x'*500000)"); assert.ok(r.length < 13000); assert.match(r, /cut here/);
  assert.match(await go("print('still here')"), /still here/);
});
test("a PDF is written afresh on its way out, so what was redacted isn't left inside; one that can't be is kept back", async () => {
  const r = await go(`import pymupdf
d = pymupdf.open(); d.new_page().insert_text((50, 60), "SECRETMARK"); d = pymupdf.open("pdf", d.tobytes())
p = d[0]; [p.add_redact_annot(q, fill=(0, 0, 0)) for q in p.search_for("SECRETMARK")]; p.apply_redactions(); d.save("out/m.pdf")
open("out/broken.pdf", "w").write("%PDF-1.7 nothing here")
has = lambda f: any(b"SECRETMARK" in (o := d.xref_stream(x) or b"") or b"SECRETMARK".hex().encode() in o.lower() for d in [pymupdf.open(f)] for x in range(1, d.xref_length()))
print("before", has("out/m.pdf"))`);
  assert.match(r, /before True/, "the test's own file must leak, or it proves nothing");
  assert.match(r, /broken\.pdf was not handed back/); assert.equal(r.match(/^MEDIA:/gm).length, 1);
  const f = /^MEDIA:(\S+)$/m.exec(r)[1];
  const left = execFileSync("python3", ["-c", "import sys,pymupdf\nd=pymupdf.open(sys.argv[1])\nprint(any(b'SECRETMARK' in (o:=d.xref_stream(x) or b'') or b'SECRETMARK'.hex().encode() in o.lower() for x in range(1,d.xref_length())), len(d))", f]).toString().trim();
  assert.equal(left, "False 1");
});
test("a bench that doesn't answer is said plainly", async () => assert.match(await go("print(1)", { url: "http://127.0.0.1:1" }), /^NOT RUN: the workbench didn't answer/));
test("skills are found with their descriptions", () => { const s = skillsIn(path.join(repo, "skills")); assert.match(s["mask-grades"].about, /transcript/); assert.match(s["mask-grades"].text, /^# Mask/); });
test("the pod is sealed", () => {
  assert.match(yaml, /egress: \[\]/); assert.match(yaml, /kubernetes\.io\/metadata\.name: openclaw/);
  assert.equal(yaml.match(/automountServiceAccountToken: false/g).length, 2); assert.doesNotMatch(yaml, /hostPath|secretRef|privileged: true/);
});
