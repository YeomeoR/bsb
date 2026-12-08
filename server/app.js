"use strict";

const path = require("path");
const express = require("express");
const { ApiError } = require("./errors");
const { createAuth } = require("./auth");
const { mountApi } = require("./routes/api");
const { mountHtml } = require("./routes/html");
const { layout, notFoundPage, serverErrorPage } = require("./pages/layout");

function createApp({ db, sessionSecret, cookieSecure = false, now = () => new Date(), mail = null, passwordRounds = 12 }) {
    if (typeof sessionSecret !== "string" || sessionSecret.length < 16) {
        throw new Error("SESSION_SECRET must be at least 16 characters.");
    }
    const app = express();
    app.disable("x-powered-by");
    app.use(express.json({ limit: "256kb" }));
    app.use(express.urlencoded({ extended: false, limit: "256kb" }));
    app.use((req, res, next) => {
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Referrer-Policy", "same-origin");
        res.setHeader("X-Frame-Options", "DENY");
        res.setHeader(
            "Content-Security-Policy",
            "default-src 'self'; style-src 'self'; img-src 'self'; form-action 'self'; base-uri 'self'; frame-ancestors 'none'"
        );
        res.setHeader("Permissions-Policy", "geolocation=(), camera=(), microphone=()");
        req.now = now();
        req.zone = db.prepare("SELECT timezone FROM settings WHERE id = 1").get().timezone;
        next();
    });
    app.use(express.static(path.join(__dirname, "..", "web"), {
        index: false,
        dotfiles: "deny",
        maxAge: "1h",
    }));
    // the shop uses cost 12. a test can pass a lower cost so the suite stays quick.
    const auth = createAuth({ secret: sessionSecret, cookieSecure, db, passwordRounds });
    const ctx = { db, auth, mail };
    mountApi(app, ctx);
    mountHtml(app, ctx);
    app.use((req, res) => {
        if (req.originalUrl.startsWith("/api/")) {
            return res.status(404).json({ error: { code: "not_found", message: "Not found." } });
        }
        return res.status(404).type("html").send(notFoundPage());
    });
    app.use((err, req, res, next) => {
        if (res.headersSent) return next(err);
        const api = req.originalUrl.startsWith("/api/");
        if (!(err instanceof ApiError)) console.error(err);
        if (api) {
            if (err instanceof ApiError) {
                return res.status(err.status || 400).json({ error: { code: err.code, message: err.message } });
            }
            return res.status(500).json({ error: { code: "server", message: "Something went wrong." } });
        }
        if (err instanceof ApiError) {
            return res.status(err.status || 400).type("html").send(layout({
                title: "Check that and try again",
                body: `<h1>Check that and try again</h1><p>${require("./pages/layout").esc(err.message)}</p><p><a href="/">Back to the shop</a></p>`,
            }));
        }
        return res.status(500).type("html").send(serverErrorPage());
    });
    return app;
}

module.exports = { createApp };
