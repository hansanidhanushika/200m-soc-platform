#!/usr/bin/env bash
# Full SOC platform backup: databases, secrets, config, and reports.
# Usage: sh scripts/backup.sh [backup_dir]
# Default backup dir: ./backups/<timestamp>
set -euo pipefail
cd "$(dirname "$0")/.."

TS="$(date +%Y%m%d%H%M%S)"
BACKUP_DIR="${1:-./backups/$TS}"
mkdir -p "$BACKUP_DIR"

echo "=== SOC Platform Backup — $TS ==="
echo "Target: $BACKUP_DIR"
echo

# --- PostgreSQL (main SOC database) ---
echo "[1/5] Backing up SOC database..."
docker compose exec -T postgres pg_dump -U soc -d soc --clean --if-exists > "$BACKUP_DIR/soc-db.sql"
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
echo "To restore: sh scripts/restore.sh $ARCHIVE"
