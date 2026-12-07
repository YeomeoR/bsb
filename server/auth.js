"use strict";

const crypto = require("crypto");
const bcrypt = require("bcrypt");

const COOKIE = "bsb_admin";
const LOCK_MS = 15 * 60 * 1000;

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
    return payload;
}

function createAuth({ secret, cookieSecure }) {
    const failures = new Map();

    function locked(ip) {
        const row = failures.get(ip);
        if (!row || !row.until) return false;
        if (row.until <= Date.now()) {
            failures.delete(ip);
            return false;
        }
        return true;
    }

    function recordFailure(ip) {
        const row = failures.get(ip) || { count: 0, until: 0 };
        row.count += 1;
        if (row.count >= 8) {
            row.until = Date.now() + LOCK_MS;
            row.count = 0;
        }
        failures.set(ip, row);
    }

    function serialize(token, maxAge) {
        const bits = [
            `${COOKIE}=${encodeURIComponent(token)}`,
            "HttpOnly",
            "SameSite=Lax",
            "Path=/",
            `Max-Age=${maxAge}`,
        ];
        if (cookieSecure) bits.push("Secure");
        return bits.join("; ");
    }

    function read(req) {
        const header = req.headers.cookie || "";
        for (const part of header.split(";")) {
            const eq = part.indexOf("=");
            if (eq === -1) continue;
            if (part.slice(0, eq).trim() !== COOKIE) continue;
            return verify(decodeURIComponent(part.slice(eq + 1).trim()), secret);
        }
        return null;
    }

    function issue(res) {
        const token = sign({ role: "admin", exp: Date.now() + 14 * 24 * 60 * 60 * 1000 }, secret);
        res.append("Set-Cookie", serialize(token, 14 * 24 * 60 * 60));
    }

    function clear(res) {
        res.append("Set-Cookie", serialize("", 0));
    }

    function checkPassword(db, password) {
        const row = db.prepare("SELECT password_hash FROM admin_user WHERE id = 1").get();
        if (!row) return "setup";
        if (typeof password !== "string" || password.length < 1 || password.length > 200) return "bad";
        if (!bcrypt.compareSync(password, row.password_hash)) return "bad";
        return "ok";
    }

    function attempt(db, password, ip) {
        if (locked(ip)) return "locked";
        const result = checkPassword(db, password);
        if (result === "setup") return "setup";
        if (result !== "ok") {
            recordFailure(ip);
            return locked(ip) ? "locked" : "bad";
        }
        failures.delete(ip);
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

    return { read, issue, clear, attempt, requireAdmin };
}

function clientIp(req) {
    return req.socket?.remoteAddress || "local";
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
