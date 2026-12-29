// The trial: can a local model mask a made-up transcript by reasoning and writing its own code?
//   node trial.mjs --ollama http://IP:11434 --model qwen3.8:27b --pod NAMESPACE/POD [--runs 2] [--out DIR]
// The model gets the skill (skills/mask-grades/SKILL.md) and one tool, run_python, whose code runs in the
// sealed pod. --local DIR runs it on this machine instead: only for testing the trial with a scripted model.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const here = path.dirname(fileURLToPath(import.meta.url)), out = arg("out", "results"), local = arg("local"), pod = arg("pod"), model = arg("model"), url = arg("ollama");
const MAX_TURNS = 14, NAMES = (arg("only") || "school,college,diploma,narrative,trimester").split(",");
fs.mkdirSync(out, { recursive: true });
const W = local ? path.resolve(local) : "/work";
function sh(args, input, seconds = 60) {
  const [ns, name] = (pod || "/").split("/");
  const r = local ? spawnSync(args[0], args.slice(1), { input, timeout: seconds * 1000, cwd: W, encoding: "utf8", maxBuffer: 1e7 })
    : spawnSync("kubectl", ["exec", "-i", "-n", ns, name, "-c", "python", "--", "timeout", String(seconds), ...args], { input, timeout: (seconds + 15) * 1000, encoding: "utf8", maxBuffer: 1e7 });
  return { text: `${r.stdout || ""}${r.stderr || ""}`.trim(), code: r.status };
}
if (!local) { // no run unless the box is truly sealed
  const net = sh(["python3", "-c", "import socket\nfor a in (('1.1.1.1',443),('ollama.ollama',11434),('kubernetes.default',443)):\n  try: socket.create_connection(a,4); print('OPEN',a)\n  except Exception as e: print('shut',a)"], "", 40);
  console.log(net.text);
  if (/OPEN/.test(net.text) || (net.text.match(/shut/g) || []).length !== 3) { console.error("The workbench is not sealed: stopped."); process.exit(1); }
}
sh(["mkdir", "-p", `${W}/in`, `${W}/truth`, `${W}/out`]);
const samples = fs.readFileSync(path.join(here, "samples.py"), "utf8");
const lib = (...a) => sh(["python3", "-c", samples, ...a]);
const made = lib("make", `${W}/truth`); if (made.code) { console.error(made.text); process.exit(1); }
// The answers leave the workbench before the model gets it, and go back only to score a finished run.
const read = (f) => sh(["base64", "-w0", `${W}/truth/${f}`]).text, write = (f, b64) => sh(["sh", "-c", `mkdir -p "$(dirname ${W}/${f})" && base64 -d > ${W}/${f}`], b64);
const kept = Object.fromEntries(NAMES.map((n) => [n, { pdf: read(`${n}.pdf`), json: read(`${n}.json`) }]));
sh(["rm", "-rf", `${W}/truth`]);
const skill = fs.readFileSync(path.join(here, "../../skills/mask-grades/SKILL.md"), "utf8").replace(/^---[\s\S]*?---\s*/, "");
const tools = [{ type: "function", function: { name: "run_python", description: "Runs a Python 3 script in your workbench and returns what it prints. PyMuPDF is installed (import pymupdf). There is no internet. Files stay between calls; variables do not. Always print what you need to see.",
  parameters: { type: "object", properties: { code: { type: "string", description: "The whole script." } }, required: ["code"] } } }];
async function chat(messages) {
  const r = await fetch(`${url}/api/chat`, { method: "POST", headers: { connection: "close" }, signal: AbortSignal.timeout(300_000), body: JSON.stringify({ model, messages, tools, stream: false, options: { num_ctx: 32768, temperature: 0.2 }, keep_alive: "10m" }) });
  const j = await r.json(); if (!r.ok || j.error) throw new Error(j.error || r.status); return j;
}
const results = [];
for (let run = 1; run <= Number(arg("runs", 2)); run++) for (const name of NAMES) {
  sh(["sh", "-c", `rm -rf ${W}/* && mkdir ${W}/in ${W}/out`]); write("in/transcript.pdf", kept[name].pdf);
  const messages = [{ role: "system", content: `You are a careful assistant with a workbench: the run_python tool. Use it to do the job yourself; never tell the user to run code.\n\n${skill}` },
    { role: "user", content: `Please mask the grades in ${W}/in/transcript.pdf and save the masked copy as ${W}/out/masked.pdf` }];
  const t0 = Date.now(); let turns = 0, calls = 0, tokens = 0, evalNs = 0, end = "ran out of turns", prompt = 0;
  try {
    while (turns++ < MAX_TURNS) {
      const j = await chat(messages); tokens += j.eval_count || 0; evalNs += j.eval_duration || 0; prompt = Math.max(prompt, j.prompt_eval_count || 0); messages.push(j.message);
      const asked = j.message.tool_calls || [];
      if (!asked.length) { end = "finished"; break; }
      for (const c of asked) {
        calls++;
        const code = c.function.name === "run_python" && typeof c.function.arguments?.code === "string" ? c.function.arguments.code : null;
        const r = code === null ? { text: "No such tool, or no code given. Use run_python with code." } : sh(["python3", "-"], code);
        messages.push({ role: "tool", tool_name: "run_python", content: (r.text || "(it printed nothing)").slice(0, 12000) });
      }
    }
  } catch (e) { end = `error: ${e.message}`; }
  write(`truth/${name}.json`, kept[name].json);
  const s = lib("score", `${W}/truth`, name, `${W}/out/masked.pdf`); let sc; try { sc = JSON.parse(s.text.split("\n").pop()); } catch { sc = { file: false, why: s.text.slice(-200) }; }
  const pass = !!sc.file && !sc.still_visible.length && !sc.still_in_text.length && !sc.stored_in_file.length;
  const row = { model, name, run, pass, clean: pass && !sc.wrongly_hidden.length, end, turns, calls, seconds: Math.round((Date.now() - t0) / 1000), tokensPerSecond: evalNs ? Math.round(tokens / (evalNs / 1e9)) : null, mostContext: prompt, ...sc };
  results.push(row); console.log(JSON.stringify(row));
  const tag = `${model.replace(/\W+/g, "-")}-${name}-${run}`; fs.writeFileSync(path.join(out, `${tag}.json`), JSON.stringify(messages, null, 1));
}
fs.writeFileSync(path.join(out, `summary-${model.replace(/\W+/g, "-")}.json`), JSON.stringify(results, null, 1));
console.log(`${model}: all marks hidden ${results.filter((r) => r.pass).length}/${results.length}; and nothing else lost ${results.filter((r) => r.clean).length}/${results.length}`);
