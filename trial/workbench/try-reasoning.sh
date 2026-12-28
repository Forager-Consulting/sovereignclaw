#!/usr/bin/env bash
# Switches Sir Clawsalot to the reasoning model for a try, or back. Temporary by design: the castle's own
# setting (clusters/local/openclaw.yaml) is untouched, so a new OpenClaw pod starts on the usual model.
# Restarts only OpenClaw's container, not its pod: OpenClaw picks up a changed model live, but then has no
# provider for it ("No API provider registered"). Needs clusters/local/ollama-reasoning.yaml running.
#
# usage (inside the distro): bash trial/workbench/try-reasoning.sh on|off|keep
#   keep: "on", only if he isn't on it already and JobClaw has no mission running. For a timer after JobClaw's
#   nightly OpenClaw restart (03:30), which would otherwise leave him on the usual model.
set -euo pipefail
export KUBECONFIG="${KUBECONFIG:-/etc/rancher/k3s/k3s.yaml}"
case "${1:-}" in on|off|keep) ;; *) echo 'usage: try-reasoning.sh on|off|keep' >&2; exit 2 ;; esac
if [ "$1" = keep ]; then
  kubectl exec -n openclaw deploy/openclaw -c main -- grep -q '"primary": "ollama/qwen3.8:27b"' /home/node/.openclaw/openclaw.json </dev/null && { echo 'Already on the reasoning model.'; exit 0; }
  BUSY="$(kubectl exec -n jobclaw deploy/postgres -- psql -U nate -d jobclaw -Atc "select count(*) from missions where status = 'RUNNING'" </dev/null)"
  [ "$BUSY" = 0 ] || { echo "JobClaw has $BUSY missions running (or didn't answer); not restarting him now." >&2; exit 1; }
  set -- on
fi
if [ "$1" = on ]; then
  kubectl rollout status deployment/ollama-reasoning -n ollama --timeout=180s </dev/null | tail -1
  kubectl exec -n ollama deploy/ollama-reasoning -- ollama list </dev/null | grep -q '^qwen3.8:27b' || { echo 'qwen3.8:27b is not in the model store' >&2; exit 1; }
fi
kubectl exec -n openclaw deploy/openclaw -c main -- node -e '
const fs = require("fs"), f = "/home/node/.openclaw/openclaw.json", c = JSON.parse(fs.readFileSync(f, "utf8")), d = c.agents.defaults;
const on = process.argv[1] === "on";
// The same provider, pointed at the other Ollama: OpenClaw takes no second provider with the ollama API.
c.models.providers.ollama.baseUrl = on ? process.argv[2] : "http://ollama.ollama.svc.cluster.local:11434";
// Named here as a reasoning model: left to find out by itself, OpenClaw has it think in the chat page only.
if (on) c.models.providers.ollama.models = [{ id: "qwen3.8:27b", name: "qwen3.8:27b", reasoning: true, input: ["text"], contextWindow: 32768, maxTokens: 8192, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }];
else delete c.models.providers.ollama.models;
d.model.primary = on ? "ollama/qwen3.8:27b" : "ollama/qwen2.5:14b";
d.thinkingDefault = on ? "medium" : "off";
fs.writeFileSync(f, JSON.stringify(c, null, 2));
console.log("Sir Clawsalot now uses", d.model.primary, "with thinking", d.thinkingDefault);
' "$1" "${REASONING_URL:-http://ollama-reasoning.ollama.svc.cluster.local:11434}" </dev/null
count() { kubectl get pods -n openclaw -l app.kubernetes.io/name=openclaw -o jsonpath='{.items[0].status.containerStatuses[?(@.name=="main")].restartCount} {.items[0].status.containerStatuses[?(@.name=="main")].ready}'; }
WAS="$(count | cut -d' ' -f1)"
kubectl exec -n openclaw deploy/openclaw -c main -- sh -c 'kill 1' </dev/null || true
for _ in $(seq 60); do sleep 3; NOW="$(count)"; [ "${NOW% *}" -gt "$WAS" ] && [ "${NOW#* }" = true ] && { echo 'OpenClaw is back.'; exit 0; }; done
echo 'OpenClaw did not come back within 3 minutes: look at its pod.' >&2; exit 1
