#!/usr/bin/env bash
# Restore SOC platform from a backup archive.
# Usage: sh scripts/restore.sh <backup-archive.tar.gz>
# Services must be running (docker compose up -d) before restoring.
set -euo pipefail
cd "$(dirname "$0")/.."

ARCHIVE="${1:-}"
if [ -z "$ARCHIVE" ] || [ ! -f "$ARCHIVE" ]; then
  echo "Usage: sh scripts/restore.sh <backup-archive.tar.gz>"
  echo "Available backups:"
  ls -lh backups/soc-backup-*.tar.gz 2>/dev/null || echo "  (none)"
  exit 1
fi

TMPDIR="$(mktemp -d)"
trap 'rm -rf "$TMPDIR"' EXIT
tar -xzf "$ARCHIVE" -C "$TMPDIR"
BACKUP_DIR="$(find "$TMPDIR" -maxdepth 1 -mindepth 1 -type d | head -1)"

echo "=== SOC Platform Restore ==="
echo "Source: $ARCHIVE"
echo

# --- Verify checksums ---
if [ -f "$BACKUP_DIR/checksums.sha256" ]; then
  echo "Verifying checksums..."
  (cd "$BACKUP_DIR" && sha256sum -c checksums.sha256 --quiet) || { echo "CHECKSUM MISMATCH — aborting"; exit 1; }
  echo "  -> all checksums valid"
fi

# --- Confirm ---
echo
echo "WARNING: This will OVERWRITE the current databases with the backup."
printf "Continue? [y/N] "
read -r confirm
case "$confirm" in [yY]*) ;; *) echo "Aborted."; exit 0;; esac
echo

# --- Restore SOC database ---
if [ -f "$BACKUP_DIR/soc-db.sql" ]; then
  echo "[1/5] Restoring SOC database..."
  docker compose exec -T postgres psql -U soc -d soc < "$BACKUP_DIR/soc-db.sql" > /dev/null 2>&1
  echo "  -> done"
else
  echo "[1/5] No SOC database backup found, skipping"
fi

# --- Restore Keycloak database ---
if [ -f "$BACKUP_DIR/keycloak-db.sql" ]; then
  echo "[2/5] Restoring Keycloak database..."
  docker compose stop keycloak 2>/dev/null || true
  docker compose exec -T keycloak-db psql -U keycloak -d keycloak < "$BACKUP_DIR/keycloak-db.sql" > /dev/null 2>&1
  docker compose up -d keycloak
  echo "  -> done (Keycloak restarting)"
else
  echo "[2/5] No Keycloak database backup found, skipping"
fi

# --- Restore Redis ---
if [ -f "$BACKUP_DIR/redis-dump.rdb" ]; then
  echo "[3/5] Restoring Redis..."
  docker compose stop redis 2>/dev/null || true
  docker compose cp "$BACKUP_DIR/redis-dump.rdb" redis:/data/dump.rdb
  [ -f "$BACKUP_DIR/redis-appendonly.aof" ] && docker compose cp "$BACKUP_DIR/redis-appendonly.aof" redis:/data/appendonly.aof
  docker compose up -d redis
  echo "  -> done (Redis restarting)"
else
  echo "[3/5] No Redis backup found, skipping"
fi

# --- Restore config ---
echo "[4/5] Restoring configuration..."
if [ -f "$BACKUP_DIR/dot-env" ]; then
  if [ -f .env ]; then
    cp .env ".env.pre-restore.$(date +%s)"
    echo "  -> existing .env saved as .env.pre-restore.*"
  fi
  cp "$BACKUP_DIR/dot-env" .env
  chmod 600 .env
  echo "  -> .env restored"
fi

# --- Restore reports ---
if [ -d "$BACKUP_DIR/reports" ] && [ "$(ls -A "$BACKUP_DIR/reports" 2>/dev/null)" ]; then
  echo "[5/5] Restoring reports..."
  docker compose cp "$BACKUP_DIR/reports/." backend:/srv/reports/ 2>/dev/null || true
  echo "  -> done"
else
  echo "[5/5] No reports to restore"
fi

echo
echo "=== Restore complete ==="
echo "Restart all services to apply: docker compose down && docker compose up -d"
