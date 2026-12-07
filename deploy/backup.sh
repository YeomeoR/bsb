#!/bin/sh
# daily sqlite backup. the sd card is not the only copy.
# crontab: 15 2 * * * /opt/bsb/deploy/backup.sh
# only the database path is passed through. the owner password stays in the env file.
set -eu
if [ -f /etc/bsb.env ]; then
    DB_PATH=$(awk -F= '/^DB_PATH=/{print substr($0, index($0, "=") + 1)}' /etc/bsb.env)
    BACKUP_DIR=$(awk -F= '/^BACKUP_DIR=/{print substr($0, index($0, "=") + 1)}' /etc/bsb.env)
    export DB_PATH BACKUP_DIR
fi
cd /opt/bsb
exec /usr/bin/env node server/backup.js
