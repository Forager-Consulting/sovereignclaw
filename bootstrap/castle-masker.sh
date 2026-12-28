#!/usr/bin/env bash
# Teaches Sir Clawsalot to mask the grades in a PDF you attach: installs plugins/pdf-masker into
# OpenClaw and names it, with OpenClaw's own PDF reader (castle-plugins.sh), in plugins.allow. It adds
# to that list and never replaces it, and leaves the denied tools as they are, which it checks.
# Restarts the gateway. Run at install by bootstrap.sh; safe to re-run.
#
# usage (inside the distro): bash bootstrap/castle-masker.sh
set -euo pipefail
export KUBECONFIG="${KUBECONFIG:-/etc/rancher/k3s/k3s.yaml}"
HERE="$(cd "$(dirname "$0")" && pwd)"
oc() { kubectl exec -n openclaw deploy/openclaw -c main -- "$@" </dev/null; }
denied() { oc node -e 'const c=JSON.parse(require("fs").readFileSync("/home/node/.openclaw/openclaw.json","utf8"));console.log(JSON.stringify([c.tools.profile,c.tools.alsoAllow,[...c.tools.deny].sort()]))'; }
BEFORE="$(denied)"
oc rm -rf /tmp/deploy-masker
tar -C "$HERE/../plugins/pdf-masker" --exclude=node_modules -cf - . \
  | kubectl exec -i -n openclaw deploy/openclaw -c main -- sh -c 'mkdir -p /tmp/deploy-masker && tar -xf - -C /tmp/deploy-masker'
oc sh -c '
  set -e
  # It warns "Cannot find module": the libraries come with the npm install below.
  openclaw plugins install /tmp/deploy-masker --force 2>&1 | grep -E "^Installed plugin"
  cd /home/node/.openclaw/extensions/pdf-masker
  npm ci --omit=dev --no-audit --no-fund --cache /tmp/npm-cache --logs-dir /tmp/npm-logs 2>&1 | grep -E "^(added|up to date)" || true
  node -e "import(\"./mask.js\").then(() => console.log(\"The masker loads.\"))"
  rm -rf /tmp/deploy-masker'
bash "$HERE/castle-plugins.sh"
oc node -e '
const fs = require("fs"), f = "/home/node/.openclaw/openclaw.json", c = JSON.parse(fs.readFileSync(f, "utf8"));
const have = (c.plugins || {}).allow || [];
if (!have.length) { console.error("plugins.allow is empty; stopped, or every other plugin would be shut out"); process.exit(1); }
if (!have.includes("pdf-masker")) { fs.copyFileSync(f, f + ".bak-before-pdf-masker"); c.plugins.allow = [...have, "pdf-masker"]; fs.writeFileSync(f, JSON.stringify(c, null, 2)); }
console.log("plugins.allow:", c.plugins.allow.join(", "));'
kubectl rollout restart deployment/openclaw -n openclaw >/dev/null
kubectl rollout status deployment/openclaw -n openclaw --timeout=600s </dev/null | tail -1
[ "$(denied)" = "$BEFORE" ] || { echo "THE DENIED TOOLS CHANGED during this install; compare openclaw.json with its .bak-before-pdf-masker." >&2; exit 1; }
echo 'Done. Attach a PDF in the chat and ask Sir Clawsalot to mask the grades, or send /mask with it.'
