#!/usr/bin/env bash
# Full SOC platform backup: databases, secrets, config, and reports.
# Usage: sh scripts/backup.sh [backup_dir]
# Default backup dir: ./backups/<timestamp>
#
# Remote backup: set BACKUP_REMOTE_HOST, BACKUP_REMOTE_USER, BACKUP_REMOTE_DIR,
# and optionally BACKUP_REMOTE_PORT in .env or environment to SCP the archive
# to a remote server after each backup.
set -euo pipefail
cd "$(dirname "$0")/.."

# Load remote backup settings from .env if present
if [ -f .env ]; then
  BACKUP_REMOTE_HOST="${BACKUP_REMOTE_HOST:-$(grep -s '^BACKUP_REMOTE_HOST=' .env | cut -d= -f2)}"
  BACKUP_REMOTE_USER="${BACKUP_REMOTE_USER:-$(grep -s '^BACKUP_REMOTE_USER=' .env | cut -d= -f2)}"
  BACKUP_REMOTE_DIR="${BACKUP_REMOTE_DIR:-$(grep -s '^BACKUP_REMOTE_DIR=' .env | cut -d= -f2)}"
  BACKUP_REMOTE_PORT="${BACKUP_REMOTE_PORT:-$(grep -s '^BACKUP_REMOTE_PORT=' .env | cut -d= -f2)}"
fi
BACKUP_REMOTE_HOST="${BACKUP_REMOTE_HOST:-}"
BACKUP_REMOTE_USER="${BACKUP_REMOTE_USER:-root}"
BACKUP_REMOTE_DIR="${BACKUP_REMOTE_DIR:-/root/soc-backups}"
BACKUP_REMOTE_PORT="${BACKUP_REMOTE_PORT:-22}"

TS="$(date +%Y%m%d%H%M%S)"
BACKUP_DIR="${1:-./backups/$TS}"
mkdir -p "$BACKUP_DIR"

echo "=== SOC Platform Backup — $TS ==="
echo "Target: $BACKUP_DIR"
echo

# --- PostgreSQL (main SOC database) ---
echo "[1/5] Backing up SOC database..."
docker compose exec -T postgres pg_dump -U soc -d soc --clean --if-exists --exclude-table-data=alerts > "$BACKUP_DIR/soc-db.sql"
echo "  -> soc-db.sql ($(du -h "$BACKUP_DIR/soc-db.sql" | cut -f1))"

# --- PostgreSQL (Keycloak database) ---
echo "[2/5] Backing up Keycloak database..."
if docker compose ps keycloak-db --status running -q 2>/dev/null | grep -q .; then
  docker compose exec -T keycloak-db pg_dump -U keycloak -d keycloak --clean --if-exists > "$BACKUP_DIR/keycloak-db.sql"
  echo "  -> keycloak-db.sql ($(du -h "$BACKUP_DIR/keycloak-db.sql" | cut -f1))"
else
  echo "  -> skipped (keycloak-db not running)"
fi

# --- Redis ---
echo "[3/5] Backing up Redis..."
if docker compose ps redis --status running -q 2>/dev/null | grep -q .; then
  docker compose exec -T redis redis-cli -a "${REDIS_PASSWORD:-$(grep REDIS_PASSWORD .env 2>/dev/null | cut -d= -f2)}" BGSAVE >/dev/null 2>&1 || true
  sleep 2
  docker compose cp redis:/data/appendonly.aof "$BACKUP_DIR/redis-appendonly.aof" 2>/dev/null || true
  docker compose cp redis:/data/dump.rdb "$BACKUP_DIR/redis-dump.rdb" 2>/dev/null || true
  echo "  -> redis data copied"
else
  echo "  -> skipped (redis not running)"
fi

# --- Configuration files ---
echo "[4/5] Backing up configuration..."
cp .env "$BACKUP_DIR/dot-env" 2>/dev/null || echo "  -> .env not found"
cp docker-compose.yml "$BACKUP_DIR/docker-compose.yml" 2>/dev/null || true
[ -d deploy/keycloak ] && cp -r deploy/keycloak "$BACKUP_DIR/keycloak-realm" 2>/dev/null || true
echo "  -> config files copied"

# --- Reports volume ---
echo "[5/5] Backing up reports..."
if docker compose ps backend --status running -q 2>/dev/null | grep -q .; then
  mkdir -p "$BACKUP_DIR/reports"
  docker compose cp backend:/srv/reports/. "$BACKUP_DIR/reports/" 2>/dev/null || true
  echo "  -> reports copied"
else
  echo "  -> skipped (backend not running)"
fi

# --- Checksum ---
(cd "$BACKUP_DIR" && find . -type f -exec sha256sum {} \;) > "$BACKUP_DIR/checksums.sha256"

# --- Compress ---
ARCHIVE="./backups/soc-backup-$TS.tar.gz"
tar -czf "$ARCHIVE" -C "$(dirname "$BACKUP_DIR")" "$(basename "$BACKUP_DIR")"
rm -rf "$BACKUP_DIR"

SIZE="$(du -h "$ARCHIVE" | cut -f1)"
echo
echo "=== Backup complete: $ARCHIVE ($SIZE) ==="

# --- Remote copy ---
if [ -n "$BACKUP_REMOTE_HOST" ]; then
  echo "Sending to $BACKUP_REMOTE_USER@$BACKUP_REMOTE_HOST:$BACKUP_REMOTE_DIR ..."
  ssh -p "$BACKUP_REMOTE_PORT" -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new \
    "$BACKUP_REMOTE_USER@$BACKUP_REMOTE_HOST" "mkdir -p '$BACKUP_REMOTE_DIR'"
  scp -P "$BACKUP_REMOTE_PORT" -o ConnectTimeout=10 \
    "$ARCHIVE" "$BACKUP_REMOTE_USER@$BACKUP_REMOTE_HOST:$BACKUP_REMOTE_DIR/"
  echo "  -> remote copy done"
  # Clean old remote backups (keep same retention as local)
  ssh -p "$BACKUP_REMOTE_PORT" "$BACKUP_REMOTE_USER@$BACKUP_REMOTE_HOST" \
    "find '$BACKUP_REMOTE_DIR' -name 'soc-backup-*.tar.gz' -mtime +${BACKUP_KEEP_DAYS:-7} -delete" 2>/dev/null || true
fi

echo "To restore: sh scripts/restore.sh $ARCHIVE"
