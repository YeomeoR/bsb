"use strict";

// daily copy of the sqlite file. the sd card is not the only copy.
// crontab: 15 2 * * * /opt/bsb/deploy/backup.sh

const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");

function prune(dir) {
    const files = fs.readdirSync(dir)
        .filter((name) => /^bsb-\d{4}-\d{2}-\d{2}\.sqlite$/.test(name))
        .sort();
    while (files.length > 14) {
        fs.unlinkSync(path.join(dir, files.shift()));
    }
}

function backup() {
    const dbPath = process.env.DB_PATH || "/var/lib/bsb/bsb.sqlite";
    const dir = process.env.BACKUP_DIR || "/var/backups/bsb";
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().slice(0, 10);
    const dest = path.join(dir, `bsb-${stamp}.sqlite`);
    if (fs.existsSync(dest)) fs.unlinkSync(dest);
    const db = new Database(dbPath, { readonly: true, fileMustExist: true });
    return db.backup(dest).then(() => {
        db.close();
        prune(dir);
        return dest;
    });
}

if (require.main === module) {
    backup().then((dest) => {
        console.log(dest);
    }).catch((err) => {
        console.error(err.message || "backup failed");
        process.exit(1);
    });
}

module.exports = { backup };
