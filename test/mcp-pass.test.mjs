// mcp-pass (clusters/local/mcp-pass.yaml), OpenClaw's optional pass for an MCP server behind an OAuth
// gateway: the script as the ConfigMap holds it, against a fake sign-in server and a fake gateway.
// Made-up secrets only. Run: node --test test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";

const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const yaml = read("clusters/local/mcp-pass.yaml");
const script = yaml.split("  mcp-pass.mjs: |\n")[1].split("\n").map((l) => l.slice(4)).join("\n");
const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mcp-pass-")), "mcp-pass.mjs");
fs.writeFileSync(file, script);
const { oauthPass, passHandler, start, SignInRefused } = await import(file);

// A sign-in server that answers each request with the next of `answers` (a status or an Error).
function fakeSignIn(...answers) {
  const calls = [];
  let issued = 0;
  const fetch = async (url, init) => {
    calls.push({ url, init });
    const a = answers.length ? answers.shift() : 200;
    if (a instanceof Error) throw a;
    if (a !== 200) return new Response(JSON.stringify({ error: "invalid_client" }), { status: a });
    issued++;
    return new Response(JSON.stringify({ access_token: `pass-${issued}`, expires_in: 300 }), { status: 200 });
  };
  return { fetch, calls };
}
const passWith = (si, clock = { t: 1e6 }, sleeps = []) => ({ clock, sleeps,
  p: oauthPass({ tokenUrl: "http://signin.test/token", clientId: "clawsalot", clientSecret: "made-up-secret", fetch: si.fetch,
    now: () => clock.t, sleep: async (ms) => { sleeps.push(ms); } }) });

test("the pass: client credentials, reused, renewed a minute before its end, forgotten on demand", async () => {
  const si = fakeSignIn();
  const { p, clock } = passWith(si);
  assert.equal(await p.get(), "pass-1");
  assert.equal(si.calls[0].init.body, "grant_type=client_credentials");
  assert.equal(si.calls[0].init.headers.authorization, `Basic ${Buffer.from("clawsalot:made-up-secret").toString("base64")}`);
  clock.t += 200_000; assert.equal(await p.get(), "pass-1");
  clock.t += 41_000; assert.equal(await p.get(), "pass-2");
  p.forget(); assert.equal(await p.get(), "pass-3");
  assert.deepEqual(await Promise.all([p.get(), p.get()]), ["pass-3", "pass-3"]);
});

test("the pass: a refusal fails plainly without the secret; a sign-in server starting is waited for", async () => {
  await assert.rejects(passWith(fakeSignIn(401)).p.get(), (e) => e instanceof SignInRefused && /refused clawsalot: 401 invalid_client/.test(e.message) && !e.message.includes("made-up"));
  const w = passWith(fakeSignIn(new TypeError("fetch failed"), 503, 200));
  assert.equal(await w.p.get(), "pass-1");
  assert.deepEqual(w.sleeps, [6000, 6000]);
});

// A fake gateway: refuses passes in `stale`, records what it saw, answers JSON or an event stream.
async function fakeGateway(stale = new Set()) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let body = ""; for await (const c of req) body += c;
    seen.push({ method: req.method, url: req.url, headers: req.headers, body });
    const auth = req.headers.authorization || "";
    if (stale.has(auth.slice(7)) || !auth.startsWith("Bearer pass-")) { res.writeHead(401).end("Unauthorized"); return; }
    if (req.method === "GET") {
      res.writeHead(200, { "content-type": "text/event-stream", "mcp-session-id": "s-1" });
      res.write("event: message\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"ping\"}\n\n"); res.end(); return;
    }
    res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s-1" }).end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { echoed: body.length } }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { seen, url: `http://127.0.0.1:${server.address().port}/jobclaw/mcp`, close: () => server.close() };
}
async function helper(handler) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

test("a call goes to the gateway with the pass in place of OpenClaw's own header; headers and streams come back", async () => {
  const gw = await fakeGateway();
  const h = await helper(passHandler({ upstream: gw.url, pass: passWith(fakeSignIn()).p }));
  const r = await fetch(`${h.base}/mcp`, { method: "POST", body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer openclaws-own", "mcp-session-id": "s-1" } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("mcp-session-id"), "s-1");
  assert.deepEqual(await r.json(), { jsonrpc: "2.0", id: 1, result: { echoed: 46 } });
  assert.equal(gw.seen[0].url, "/jobclaw/mcp");
  assert.equal(gw.seen[0].headers.authorization, "Bearer pass-1");
  assert.equal(gw.seen[0].headers["mcp-session-id"], "s-1");
  const s = await fetch(`${h.base}/mcp`, { headers: { accept: "text/event-stream" } });
  assert.match(await s.text(), /^event: message\ndata: \{"jsonrpc":"2.0","method":"ping"\}/);
  gw.close(); h.close();
});

test("a pass the gateway refuses is renewed once; a second refusal is passed on", async () => {
  const gw = await fakeGateway(new Set(["pass-1"]));
  const h = await helper(passHandler({ upstream: gw.url, pass: passWith(fakeSignIn()).p }));
  const r = await fetch(`${h.base}/mcp`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
  assert.equal(r.status, 200);
  assert.deepEqual(gw.seen.map((x) => x.headers.authorization), ["Bearer pass-1", "Bearer pass-2"]);
  assert.equal(gw.seen[1].body, "{}");
  const gw2 = await fakeGateway(new Set(["pass-1", "pass-2"]));
  const h2 = await helper(passHandler({ upstream: gw2.url, pass: passWith(fakeSignIn()).p }));
  assert.equal((await fetch(`${h2.base}/mcp`, { method: "POST", body: "{}" })).status, 401);
  for (const x of [gw, h, gw2, h2]) x.close();
});

test("a refused sign-in or an unreachable gateway answers 502, plainly and without secrets", async () => {
  const logs = [];
  const h = await helper(passHandler({ upstream: "http://127.0.0.1:9/none", pass: passWith(fakeSignIn(401)).p, log: (m) => logs.push(m) }));
  const r = await fetch(`${h.base}/mcp`, { method: "POST", body: "{}" });
  assert.equal(r.status, 502);
  assert.equal(await r.text(), "mcp-pass: sign-in refused\n");
  assert.match(logs[0], /refused clawsalot/);
  assert.ok(!logs.join().includes("made-up"));
  h.close();
});

test("sovereign by default: with no client Secret it idles, says so, and sends nothing anywhere", async () => {
  const server = start({ MCP_PASS_PORT: "0", MCP_PASS_UPSTREAM: "http://gateway.test/mcp" });
  await new Promise((r) => server.once("listening", r));
  const { address, port } = server.address();
  assert.equal(address, "127.0.0.1");
  assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 503);
  const r = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", body: "{}" });
  assert.equal(r.status, 503);
  assert.match(await r.text(), /no client/);
  server.close();
});

test("run as the program through a symlink, as from a ConfigMap, it starts and listens", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-pass-cm-"));
  fs.symlinkSync(file, path.join(dir, "mcp-pass.mjs"));
  const child = spawn(process.execPath, [path.join(dir, "mcp-pass.mjs")], { env: { MCP_PASS_PORT: "0" }, stdio: ["ignore", "ignore", "pipe"] });
  let err = "";
  const said = await new Promise((resolve) => {
    child.stderr.on("data", (d) => { err += d; if (err.includes("\n")) resolve(err); });
    child.on("exit", (code) => resolve(`exited ${code}: ${err}`));
    setTimeout(() => resolve(`silent: ${err}`), 5000);
  });
  child.kill();
  assert.match(said, /^mcp-pass: no client Secret in this castle; idle on 127\.0\.0\.1:\d+/);
});

test("OpenClaw's pod: mcp-pass sorts after main, takes its Secret optionally, and carries the caller label", () => {
  const app = read("clusters/local/openclaw.yaml");
  assert.ok("mcp-pass" > "main", "main must stay containers/1 for ignoreDifferences");
  assert.match(app, /- \/spec\/template\/spec\/containers\/1\/env/);
  assert.match(app, /prefix: MCP_PASS_\n\s+secretRef: \{ name: keycloak-clawsalot, optional: true \}/);
  assert.match(app, /jobclaw\/ai-gateway-caller: clawsalot/);
  assert.match(app, /command: \[node, \/mcp-pass\/mcp-pass\.mjs\]/);
  assert.match(app, /resources: \{ requests: \{ cpu: 100m, memory: 96Mi \}, limits: \{ cpu: 100m, memory: 96Mi \} \}/);
  assert.match(yaml, /namespace: openclaw/);
});
