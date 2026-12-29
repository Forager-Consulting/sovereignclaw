#!/usr/bin/env bash
# Gives Sir Clawsalot his workbench: installs plugins/workbench with the written skills (skills/) into
# OpenClaw, and names it, with OpenClaw's own PDF reader (castle-plugins.sh), in plugins.allow. It adds to
# that list and never replaces it, and leaves the denied tools as they are, which it checks. The sealed
# pod his code runs in is clusters/local/workbench.yaml (Argo CD). Restarts the gateway. Safe to re-run;
# run it again after changing or adding a skill.
#
# usage (inside the distro): bash bootstrap/castle-workbench.sh
set -euo pipefail
export KUBECONFIG="${KUBECONFIG:-/etc/rancher/k3s/k3s.yaml}"
HERE="$(cd "$(dirname "$0")" && pwd)"
oc() { kubectl exec -n openclaw deploy/openclaw -c main -- "$@" </dev/null; }
denied() { oc node -e 'const c=JSON.parse(require("fs").readFileSync("/home/node/.openclaw/openclaw.json","utf8"));console.log(JSON.stringify([c.tools.profile,c.tools.alsoAllow,[...c.tools.deny].sort()]))'; }
BEFORE="$(denied)"
PACK="$(mktemp -d)"; trap 'rm -rf "$PACK"' EXIT
cp -r "$HERE/../plugins/workbench/." "$PACK/"; cp -r "$HERE/../skills" "$PACK/skills"
oc rm -rf /tmp/deploy-workbench
tar -C "$PACK" -cf - . | kubectl exec -i -n openclaw deploy/openclaw -c main -- sh -c 'mkdir -p /tmp/deploy-workbench && tar -xf - -C /tmp/deploy-workbench'
oc sh -c 'openclaw plugins install /tmp/deploy-workbench --force 2>&1 | grep -E "^Installed plugin"; rm -rf /tmp/deploy-workbench; ls /home/node/.openclaw/extensions/workbench/skills'
bash "$HERE/castle-plugins.sh"
oc node -e '
const fs = require("fs"), f = "/home/node/.openclaw/openclaw.json", c = JSON.parse(fs.readFileSync(f, "utf8"));
const have = (c.plugins || {}).allow || [];
if (!have.length) { console.error("plugins.allow is empty; stopped, or every other plugin would be shut out"); process.exit(1); }
if (!have.includes("workbench")) { fs.copyFileSync(f, f + ".bak-before-workbench"); c.plugins.allow = [...have, "workbench"]; fs.writeFileSync(f, JSON.stringify(c, null, 2)); }
console.log("plugins.allow:", c.plugins.allow.join(", "));'
kubectl rollout restart deployment/openclaw -n openclaw >/dev/null
kubectl rollout status deployment/openclaw -n openclaw --timeout=600s </dev/null | tail -1
[ "$(denied)" = "$BEFORE" ] || { echo "THE DENIED TOOLS CHANGED during this install; compare openclaw.json with its .bak-before-workbench." >&2; exit 1; }
echo 'Done.'
