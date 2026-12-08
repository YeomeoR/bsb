"use strict";

const crypto = require("crypto");
const bcrypt = require("bcrypt");
const { acceptablePassword } = require("./db");

const COOKIE = "bsb_admin";
const LOCK_MS = 15 * 60 * 1000;
const RESET_MS = 20 * 60 * 1000;
const RESET_WINDOW_MS = 60 * 60 * 1000;
const SESSION_MS = 14 * 24 * 60 * 60 * 1000;

function sign(payload, secret) {
    const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const mac = crypto.createHmac("sha256", secret).update(body).digest("base64url");
    return `${body}.${mac}`;
}

function verify(token, secret) {
    if (typeof token !== "string") return null;
    const dot = token.indexOf(".");
    if (dot <= 0) return null;
    const body = token.slice(0, dot);
    const mac = token.slice(dot + 1);
    if (!mac || body.includes(".")) return null;
    const expected = crypto.createHmac("sha256", secret).update(body).digest("base64url");
    const left = Buffer.from(mac);
    const right = Buffer.from(expected);
    if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) return null;
    let payload;
    try {
        payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    } catch {
        return null;
    }
    if (!payload || payload.role !== "admin" || typeof payload.exp !== "number" || payload.exp < Date.now()) return null;
    if (typeof payload.sid !== "string" || payload.sid.length < 20) return null;
    return payload;
}

function isIp(value) {
    if (typeof value !== "string" || value.length < 2 || value.length > 45) return false;
    if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(value)) {
        return value.split(".").every((octet) => Number(octet) <= 255 && String(Number(octet)) === octet);
    }
    return value.includes(":") && /^[0-9a-f:.]{2,45}$/i.test(value) && !value.includes(":::");
}

// cloudflared is the only public door, and it connects from localhost.
// a forwarding header from anywhere else is ignored, so it cannot pick a fresh lock bucket.
function clientIp(req) {
    const remote = (req.socket && req.socket.remoteAddress) || "local";
    const loopback = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
    const header = req.headers && req.headers["cf-connecting-ip"];
    if (loopback && typeof header === "string" && isIp(header.trim())) return header.trim();
    return remote;
}

function hashToken(token) {
    return crypto.createHash("sha256").update(token).digest("hex");
}

function sameHash(token, stored) {
    if (typeof token !== "string" || typeof stored !== "string") return false;
    const left = Buffer.from(hashToken(token), "hex");
    const right = Buffer.from(stored, "hex");
    if (left.length !== right.length || left.length === 0) return false;
    return crypto.timingSafeEqual(left, right);
}

function createAuth({ secret, cookieSecure, db, passwordRounds = 12 }) {
    const rounds = Number.isInteger(passwordRounds) && passwordRounds >= 4 && passwordRounds <= 15
        ? passwordRounds
        : 12;
    // the failure count used to live in memory, so a restart wiped the lock.
    // const failures = new Map();

    function locked(database, ip) {
        const row = database.prepare("SELECT locked_until FROM login_guard WHERE ip = ?").get(ip);
        if (!row || !row.locked_until) return false;
        if (row.locked_until > Date.now()) return true;
        database.prepare("DELETE FROM login_guard WHERE ip = ?").run(ip);
        return false;
    }

    function recordFailure(database, ip) {
        const row = database.prepare("SELECT failures FROM login_guard WHERE ip = ?").get(ip);
        let failures = (row ? row.failures : 0) + 1;
        let until = 0;
        if (failures >= 8) {
            until = Date.now() + LOCK_MS;
            failures = 0;
        }
        database.prepare(`
            INSERT INTO login_guard (ip, failures, locked_until)
            VALUES (?, ?, ?)
            ON CONFLICT(ip) DO UPDATE SET failures = excluded.failures, locked_until = excluded.locked_until
        `).run(ip, failures, until);
    }

    function serialize(token, maxAge) {
        const bits = [
            `${COOKIE}=${encodeURIComponent(token)}`,
            "HttpOnly",
            // a link from another site must not carry the owner cookie
            "SameSite=Strict",
            "Path=/",
            `Max-Age=${maxAge}`,
        ];
        if (cookieSecure) bits.push("Secure");
        return bits.join("; ");
    }

    function tokenFrom(req) {
        const header = req.headers.cookie || "";
        for (const part of header.split(";")) {
            const eq = part.indexOf("=");
            if (eq === -1) continue;
            if (part.slice(0, eq).trim() !== COOKIE) continue;
            try {
                return decodeURIComponent(part.slice(eq + 1).trim());
            } catch {
                return null;
            }
        }
        return null;
    }

    function read(req) {
        const payload = verify(tokenFrom(req), secret);
        if (!payload) return null;
        const row = db.prepare("SELECT expires_at FROM admin_session WHERE id = ?").get(payload.sid);
        if (!row || row.expires_at < Date.now()) {
            if (row) db.prepare("DELETE FROM admin_session WHERE id = ?").run(payload.sid);
            return null;
        }
        return payload;
    }

    function issue(res) {
        const sid = crypto.randomBytes(32).toString("base64url");
        const exp = Date.now() + SESSION_MS;
        db.prepare("DELETE FROM admin_session WHERE expires_at < ?").run(Date.now());
        db.prepare("INSERT INTO admin_session (id, expires_at, created_at) VALUES (?, ?, ?)").run(
            sid,
            exp,
            new Date().toISOString()
        );
        res.setHeader("Cache-Control", "no-store");
        res.append("Set-Cookie", serialize(sign({ role: "admin", sid, exp }, secret), Math.floor(SESSION_MS / 1000)));
    }

    function clear(res, req) {
        const sid = req && req.admin && req.admin.sid;
        if (typeof sid === "string") db.prepare("DELETE FROM admin_session WHERE id = ?").run(sid);
        res.setHeader("Cache-Control", "no-store");
        res.append("Set-Cookie", serialize("", 0));
    }

    function checkPassword(database, password) {
        const row = database.prepare("SELECT password_hash FROM admin_user WHERE id = 1").get();
        if (!row) return "setup";
        if (typeof password !== "string" || password.length < 1 || password.length > 200) return "bad";
        if (!bcrypt.compareSync(password, row.password_hash)) return "bad";
        return "ok";
    }

    function attempt(database, password, ip) {
        if (locked(database, ip)) return "locked";
        const result = checkPassword(database, password);
        if (result === "setup") return "setup";
        if (result !== "ok") {
            recordFailure(database, ip);
            return locked(database, ip) ? "locked" : "bad";
        }
        database.prepare("DELETE FROM login_guard WHERE ip = ?").run(ip);
        return "ok";
    }

    function revokeAll() {
        db.prepare("DELETE FROM admin_session").run();
        db.prepare("DELETE FROM password_reset").run();
    }

    function changePassword({ current, next, again, ip }) {
        if (locked(db, ip)) return "locked";
        if (typeof next !== "string" || typeof again !== "string" || next !== again) return "mismatch";
        if (!acceptablePassword(next)) return "weak";
        if (next === current) return "same";
        const result = checkPassword(db, current);
        if (result === "setup") return "setup";
        if (result !== "ok") {
            recordFailure(db, ip);
            return locked(db, ip) ? "locked" : "bad";
        }
        const hash = bcrypt.hashSync(next, rounds);
        const run = db.transaction(() => {
            db.prepare("UPDATE admin_user SET password_hash = ? WHERE id = 1").run(hash);
            db.prepare("DELETE FROM login_guard WHERE ip = ?").run(ip);
            revokeAll();
        });
        run();
        return "ok";
    }

    function resetLimited(ip) {
        const row = db.prepare("SELECT count, window_start FROM reset_guard WHERE ip = ?").get(ip);
        if (!row) return false;
        if (Date.now() - row.window_start > RESET_WINDOW_MS) return false;
        return row.count >= 3;
    }

    function noteReset(ip) {
        const row = db.prepare("SELECT count, window_start FROM reset_guard WHERE ip = ?").get(ip);
        const fresh = !row || Date.now() - row.window_start > RESET_WINDOW_MS;
        const count = fresh ? 1 : row.count + 1;
        const start = fresh ? Date.now() : row.window_start;
        db.prepare(`
            INSERT INTO reset_guard (ip, count, window_start) VALUES (?, ?, ?)
            ON CONFLICT(ip) DO UPDATE SET count = excluded.count, window_start = excluded.window_start
        `).run(ip, count, start);
    }

    function beginReset(ip) {
        if (resetLimited(ip)) return { status: "locked" };
        noteReset(ip);
        const row = db.prepare("SELECT ntfy_topic, ntfy_server, shop_name FROM settings WHERE id = 1").get();
        // the same reply either way, so the page does not reveal whether a topic is saved
        if (!row || !row.ntfy_topic) return { status: "quiet" };
        const token = crypto.randomBytes(32).toString("base64url");
        db.prepare(`
            INSERT INTO password_reset (id, token_hash, expires_at) VALUES (1, ?, ?)
            ON CONFLICT(id) DO UPDATE SET token_hash = excluded.token_hash, expires_at = excluded.expires_at
        `).run(hashToken(token), Date.now() + RESET_MS);
        return {
            status: "ready",
            token,
            topic: row.ntfy_topic,
            server: row.ntfy_server || "https://ntfy.sh",
            shopName: row.shop_name,
        };
    }

    function cancelReset() {
        db.prepare("DELETE FROM password_reset").run();
    }

    function resetOpen(token) {
        const row = db.prepare("SELECT token_hash, expires_at FROM password_reset WHERE id = 1").get();
        if (!row || row.expires_at < Date.now()) return false;
        return sameHash(token, row.token_hash);
    }

    function finishReset({ token, next, again }) {
        if (typeof next !== "string" || typeof again !== "string" || next !== again) return "mismatch";
        if (!acceptablePassword(next)) return "weak";
        if (!resetOpen(token)) return "reset_bad";
        const hash = bcrypt.hashSync(next, rounds);
        const run = db.transaction(() => {
            db.prepare("UPDATE admin_user SET password_hash = ? WHERE id = 1").run(hash);
            revokeAll();
        });
        run();
        return "ok";
    }

    function requireAdmin(req, res, next) {
        const session = read(req);
        if (session) {
            req.admin = session;
            return next();
        }
        if (req.originalUrl.startsWith("/api/")) {
            return res.status(401).json({ error: { code: "unauthorised", message: "Sign in required." } });
        }
        return res.redirect(303, "/admin/login");
    }

    return {
        read,
        issue,
        clear,
        attempt,
        changePassword,
        beginReset,
        cancelReset,
        resetOpen,
        finishReset,
        requireAdmin,
    };
}

function wrap(fn) {
    return (req, res, next) => {
        try {
            const result = fn(req, res, next);
            if (result && typeof result.then === "function") result.catch(next);
            return result;
        } catch (err) {
            return next(err);
        }
    };
}

module.exports = { createAuth, clientIp, wrap };
