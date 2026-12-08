"use strict";

const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");
const bcrypt = require("bcrypt");

const REFUSED_PASSWORDS = new Set(["replace-on-first-boot", "change-me", "password", "admin"]);

const CATALOGUE = [
    {
        name: "Seniors haircut",
        description: "For older gents.",
        options: [{ name: "1 person", heads: 1, duration: 20, price: 1400, saturday: 1700 }],
    },
    {
        name: "Gents haircut",
        description: "A standard cut. Add people if more than one of you is coming.",
        options: [
            { name: "1 person", heads: 1, duration: 20, price: 1700, saturday: null },
            { name: "2 people", heads: 2, duration: 40, price: 3400, saturday: null },
            { name: "3 people", heads: 3, duration: 60, price: 5100, saturday: null },
        ],
    },
    {
        name: "Child haircut, up to 12",
        description: "For children up to 12 years old.",
        options: [
            { name: "1 person", heads: 1, duration: 20, price: 900, saturday: 1700 },
            { name: "2 people", heads: 2, duration: 40, price: 1800, saturday: 3400 },
            { name: "3 people", heads: 3, duration: 60, price: 2700, saturday: 5100 },
        ],
    },
    {
        name: "Beard trim",
        description: "Beard trim on its own. The Saturday haircut price does not apply.",
        options: [{ name: "Trim", heads: 1, duration: 20, price: 1000, saturday: null }],
    },
];

const HOURS = [
    { weekday: 0, closed: 1, opens: null, closes: null },
    { weekday: 1, closed: 1, opens: null, closes: null },
    { weekday: 2, closed: 0, opens: "09:00", closes: "18:00" },
    { weekday: 3, closed: 0, opens: "09:00", closes: "18:00" },
    { weekday: 4, closed: 1, opens: null, closes: null },
    { weekday: 5, closed: 0, opens: "09:00", closes: "18:00" },
    { weekday: 6, closed: 0, opens: "07:40", closes: "12:20" },
];

const CATEGORIES = ["Rent", "Stock", "Utilities", "Insurance", "Equipment", "Other"];

function lockDown(dbPath) {
    if (dbPath === ":memory:") return;
    const resolved = path.resolve(dbPath);
    // the file holds the password hash and customer phones
    if (fs.existsSync(resolved)) fs.chmodSync(resolved, 0o600);
    for (const suffix of ["-wal", "-shm"]) {
        const extra = `${resolved}${suffix}`;
        if (fs.existsSync(extra)) fs.chmodSync(extra, 0o600);
    }
    const dir = path.dirname(resolved);
    const holdsCode = fs.existsSync(path.join(dir, "package.json"));
    if (!holdsCode) fs.chmodSync(dir, 0o700);
}

function migrate(db) {
    const columns = db.prepare("PRAGMA table_info(settings)").all().map((row) => row.name);
    // a database created before the morning list has the table already, so the columns are added here
    if (!columns.includes("diary_email")) db.exec("ALTER TABLE settings ADD COLUMN diary_email TEXT");
    if (!columns.includes("diary_sent_on")) db.exec("ALTER TABLE settings ADD COLUMN diary_sent_on TEXT");
    // notices moved from email to ntfy, so an existing shop needs the columns beside the create script
    if (!columns.includes("ntfy_topic")) db.exec("ALTER TABLE settings ADD COLUMN ntfy_topic TEXT");
    if (!columns.includes("ntfy_server")) db.exec("ALTER TABLE settings ADD COLUMN ntfy_server TEXT");
}

function openDatabase(dbPath) {
    if (dbPath !== ":memory:") {
        fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }
    const db = new Database(dbPath);
    db.pragma("foreign_keys = ON");
    // deleted session ids and reset hashes should not linger in free pages
    db.pragma("secure_delete = ON");
    if (dbPath !== ":memory:") db.pragma("journal_mode = WAL");
    db.pragma("busy_timeout = 5000");
    db.exec(fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8"));
    migrate(db);
    seed(db);
    lockDown(dbPath);
    return db;
}

function seed(db) {
    const ready = db.prepare("SELECT id FROM settings WHERE id = 1").get();
    if (ready) return;
    const insert = db.transaction(() => {
        db.prepare(`
            INSERT INTO settings (
                id, shop_name, address, phone, email, timezone,
                cancellation_lead_minutes, hold_minutes, slot_minutes
            ) VALUES (1, ?, ?, ?, ?, ?, 180, 10, 20)
        `).run(
            "Bridge Street Barbers",
            "169 Bridge Street, Wye, TN25 5DP",
            "+44 7950 119468",
            "bridgestreet_barbers@yahoo.co.uk",
            "Europe/London"
        );
        const hours = db.prepare(`
            INSERT INTO opening_hours (weekday, opens_at, closes_at, closed)
            VALUES (?, ?, ?, ?)
        `);
        for (const row of HOURS) hours.run(row.weekday, row.opens, row.closes, row.closed);
        db.prepare("INSERT INTO staff (name, active) VALUES (?, 1)").run("Neil Whitehouse");
        const service = db.prepare(`
            INSERT INTO services (name, description, active, sort_order) VALUES (?, ?, 1, ?)
        `);
        const option = db.prepare(`
            INSERT INTO service_options (
                service_id, name, heads, duration_minutes, price_pence, saturday_price_pence, active, sort_order
            ) VALUES (?, ?, ?, ?, ?, ?, 1, ?)
        `);
        CATALOGUE.forEach((item, serviceIndex) => {
            const info = service.run(item.name, item.description, serviceIndex + 1);
            item.options.forEach((choice, optionIndex) => {
                option.run(
                    info.lastInsertRowid,
                    choice.name,
                    choice.heads,
                    choice.duration,
                    choice.price,
                    choice.saturday,
                    optionIndex + 1
                );
            });
        });
        const category = db.prepare("INSERT INTO expense_categories (name) VALUES (?)");
        for (const name of CATEGORIES) category.run(name);
    });
    insert();
}

function acceptablePassword(password) {
    return typeof password === "string"
        && password.length >= 10
        && password.length <= 200
        && !REFUSED_PASSWORDS.has(password);
}

function ensureAdmin(db, password, rounds = 12) {
    const existing = db.prepare("SELECT id FROM admin_user WHERE id = 1").get();
    if (existing) return false;
    if (!acceptablePassword(password)) return false;
    const hash = bcrypt.hashSync(password, rounds);
    db.prepare("INSERT INTO admin_user (id, password_hash) VALUES (1, ?)").run(hash);
    return true;
}

module.exports = { openDatabase, ensureAdmin, acceptablePassword };
