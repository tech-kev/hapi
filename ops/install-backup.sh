#!/usr/bin/env bash
# Einmalige (idempotente) Einrichtung des HAPI-Backups auf eine SMB-Freigabe
# (SOF-23). Als root ausführen:
#
#   bash ops/install-backup.sh //<nas>/<freigabe>[/<unterordner>]
#
# Macht:
#   1. /usr/local/sbin/hapi-backup (root:root 755)
#   2. /etc/hapi/backup-smb.cred (root 600) als Vorlage, falls noch nicht da;
#      Benutzer und Passwort trägst du dort selbst ein
#   3. /etc/systemd/system/mnt-hapibackup.mount mit der angegebenen Freigabe,
#      hapi-backup.service und hapi-backup.timer
#   4. daemon-reload, Mount und Timer aktivieren
# Voraussetzung: cifs-utils (apt install cifs-utils).
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OPS="$REPO_ROOT/ops"
SHARE="${1:-}"

[[ $EUID -eq 0 ]] || { echo "install-backup: bitte als root ausführen" >&2; exit 1; }
[[ "$SHARE" == //* ]] || { echo "usage: bash ops/install-backup.sh //<nas>/<freigabe>[/<pfad>]" >&2; exit 1; }
command -v mount.cifs >/dev/null || { echo "install-backup: cifs-utils fehlt (apt install cifs-utils)" >&2; exit 1; }
SHARE="${SHARE%/}"
NAS_HOST="${SHARE#//}"; NAS_HOST="${NAS_HOST%%/*}"
if ! timeout 5 bash -c "echo > /dev/tcp/$NAS_HOST/445" 2>/dev/null; then
    echo "install-backup: $NAS_HOST nimmt auf Port 445 (SMB) keine Verbindung an." >&2
    echo "  SMB auf dem NAS aktivieren bzw. Firewall öffnen, oder eine andere Freigabe angeben." >&2
    exit 1
fi

install -o root -g root -m 755 "$OPS/hapi-backup" /usr/local/sbin/hapi-backup
echo "installed /usr/local/sbin/hapi-backup"

install -d -o root -g root -m 755 /etc/hapi
if [[ ! -e /etc/hapi/backup-smb.cred ]]; then
    install -o root -g root -m 600 /dev/null /etc/hapi/backup-smb.cred
    printf 'username=\npassword=\n# domain=WORKGROUP\n' >/etc/hapi/backup-smb.cred
    echo "created /etc/hapi/backup-smb.cred (600): username/password eintragen"
fi

sed "s#__SHARE__#$SHARE#" "$OPS/systemd/mnt-hapibackup.mount" >/etc/systemd/system/mnt-hapibackup.mount
install -o root -g root -m 644 "$OPS/systemd/hapi-backup.service" /etc/systemd/system/hapi-backup.service
install -o root -g root -m 644 "$OPS/systemd/hapi-backup.timer" /etc/systemd/system/hapi-backup.timer
install -d -o root -g root -m 700 /mnt/hapibackup
systemctl daemon-reload
systemctl enable mnt-hapibackup.mount hapi-backup.timer
echo "enabled mnt-hapibackup.mount + hapi-backup.timer"

if grep -q '^username=.\+' /etc/hapi/backup-smb.cred; then
    systemctl restart mnt-hapibackup.mount
    systemctl start hapi-backup.timer
    echo "Freigabe eingebunden, Timer läuft. Testlauf: systemctl start hapi-backup.service"
else
    echo "Noch offen: Zugangsdaten in /etc/hapi/backup-smb.cred eintragen, dann"
    echo "  systemctl restart mnt-hapibackup.mount; systemctl start hapi-backup.timer"
fi
