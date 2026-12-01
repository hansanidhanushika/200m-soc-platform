#!/usr/bin/env bash
# Install a daily backup cron job. Run once on the server.
# Usage: sh deploy/setup-backup-cron.sh [app_dir]
set -euo pipefail

APP_DIR="${1:-/opt/soc-platform}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-7}"

CRON_LINE="0 2 * * * cd $APP_DIR && bash scripts/backup.sh && find $APP_DIR/backups -name 'soc-backup-*.tar.gz' -mtime +$KEEP_DAYS -delete"

(crontab -l 2>/dev/null | grep -v "scripts/backup.sh"; echo "$CRON_LINE") | crontab -

echo "Daily backup cron installed (2:00 AM, keeping $KEEP_DAYS days)"
echo "Backups stored in: $APP_DIR/backups/"
echo "To test now: cd $APP_DIR && sh scripts/backup.sh"
