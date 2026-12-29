#!/usr/bin/env bash
# Backs up Clawsalot's keep folder (the papers he was asked to keep, with their earlier versions) out of the
# castle to E:\Backups\sovereignclaw every night, and keeps the newest 14.
#
# usage (inside the distro, as root):
#   castle-shelf-backup.sh           make one backup now
#   castle-shelf-backup.sh install   make one, then every night at 07:35 (a systemd timer)
# To put one back: kubectl exec -i -n workbench deploy/workbench -- tar -xzf - -C /shelf < the .tgz
set -euo pipefail
export KUBECONFIG="${KUBECONFIG:-/etc/rancher/k3s/k3s.yaml}"
DEST="${BACKUP_DIR:-/mnt/e/Backups/sovereignclaw}"; KEEP=14
# With the disk missing, /mnt/e is a plain folder inside the castle: a backup there would be lost with it.
[ -n "${BACKUP_DIR:-}" ] || mountpoint -q /mnt/e || { echo 'The storage disk (E:) is not there: no backup made.' >&2; exit 1; }
[ -d "$DEST" ] || { echo "No backup folder $DEST: make it by hand first (on another PC, E: may be someone's own disk)." >&2; exit 1; }
F="$DEST/shelf-$(date -u +%Y-%m-%d-%H-%M-%S).tgz"
rm -f "$DEST"/shelf-*.tgz.part
# A backup missed while the PC was off runs as soon as it starts, before the workbench is up: wait, up to 15 minutes.
TRIES="${TRIES:-45}"
for try in $(seq "$TRIES"); do
  kubectl exec -n workbench deploy/workbench -- true </dev/null 2>/dev/null && break
  [ "$try" -lt "$TRIES" ] || { echo 'The workbench did not come up: no backup made.' >&2; exit 1; }
  sleep "${WAIT:-20}"
done
kubectl exec -n workbench deploy/workbench -- tar -C /shelf --exclude=./lost+found -czf - . > "$F.part" </dev/null
LIST="$(tar -tzf "$F.part")"  # reading it to the end is the check; a cut-off file stops here
FILES="$(grep -vc '/$' <<<"$LIST" || true)"
mv "$F.part" "$F"
ls -1t "$DEST"/shelf-*.tgz | tail -n +$((KEEP + 1)) | xargs -r -d '\n' rm -f
echo "Backed up the keep folder: $FILES files, $F"
[ "${1:-}" = install ] || exit 0
# A copy of its own, so the timer doesn't depend on where this repo is.
install -D -m 755 "$0" /usr/local/lib/sovereignclaw/castle-shelf-backup.sh
printf '%s\n' '[Unit]' "Description=SovereignClaw: nightly backup of Clawsalot's keep folder" 'After=k3s.service' '[Service]' 'Type=oneshot' 'ExecStart=/usr/bin/env bash /usr/local/lib/sovereignclaw/castle-shelf-backup.sh' > /etc/systemd/system/sovereignclaw-shelf-backup.service
printf '%s\n' '[Unit]' "Description=SovereignClaw: nightly backup of Clawsalot's keep folder (timer)" '[Timer]' 'OnCalendar=*-*-* 07:35:00' 'Persistent=true' '[Install]' 'WantedBy=timers.target' > /etc/systemd/system/sovereignclaw-shelf-backup.timer
systemctl daemon-reload && systemctl enable --now sovereignclaw-shelf-backup.timer
systemctl list-timers sovereignclaw-shelf-backup.timer --no-pager
