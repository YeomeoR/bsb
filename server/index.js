"use strict";

const path = require("path");
const { openDatabase, ensureAdmin } = require("./db");
const { createApp } = require("./app");
const { createMailer } = require("./mail");
const { startDiaryMail } = require("./diaryMail");

const secret = process.env.SESSION_SECRET || "";
if (secret.length < 16 || secret.includes("replace-with")) {
    console.error("Set SESSION_SECRET to your own long random string.");
    process.exit(1);
}

const port = Number(process.env.PORT || 3080);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error("PORT is not a valid port.");
    process.exit(1);
}

const dbPath = process.env.DB_PATH || path.join(__dirname, "..", "data", "bsb.sqlite");
const db = openDatabase(dbPath);
if (!ensureAdmin(db, process.env.ADMIN_PASSWORD || "") && !db.prepare("SELECT id FROM admin_user WHERE id = 1").get()) {
    console.error("Owner sign-in is not set. Set ADMIN_PASSWORD to at least 10 characters and restart.");
}

// const mail = createMailer({
//     host: process.env.SMTP_HOST || "",
//     port: process.env.SMTP_PORT || "587",
//     user: process.env.SMTP_USER || "",
//     pass: process.env.SMTP_PASS || "",
//     from: process.env.MAIL_FROM || "",
// });
const mail = createMailer();
const app = createApp({
    db,
    sessionSecret: secret,
    cookieSecure: process.env.COOKIE_SECURE === "1",
    now: () => new Date(),
    mail,
});
// one morning list, at 07:00 shop time, to the ntfy topic saved in settings
startDiaryMail(db, mail);

// the Pi stays on localhost. cloudflared is the public door.
app.listen(port, "127.0.0.1", () => {
    console.log(`bsb listening on http://127.0.0.1:${port}`);
});
