"use strict";

const { ApiError } = require("../errors");
const { wrap, clientIp } = require("../auth");
const { shopView, listServices } = require("../catalogue");
const { listSlots } = require("../slots");
const {
    getByReference,
    getById,
    createHold,
    confirmBooking,
    cancelByCustomer,
    rescheduleBooking,
    listByPhone,
    createOwnerBooking,
    setStatus,
    setNote,
    listDay,
    listBetween,
    createBlock,
    deleteBlock,
    importBookings,
    presentPublic,
    presentAdmin,
} = require("../bookings");
const { displayWhen, displayDate } = require("../format");
const { deliverConfirmation } = require("../mail");
const { mondayOf } = require("../time");
const {
    idValue,
    readCustomer,
    readRange,
    readDate,
    readTime,
    readMethod,
    readStatus,
    readSource,
    penceFromApi,
    normaliseReference,
    clean,
} = require("../validate");
const {
    addPayment,
    deletePayment,
    addExpense,
    deleteExpense,
    addCategory,
    listCategories,
    listPayments,
    listExpenses,
    summary,
} = require("../money");
const { TEMPLATE, bookingsCsv, paymentsCsv, expensesCsv, summaryCsv } = require("../csv");

function idList(value) {
    const source = Array.isArray(value) ? value : [value];
    const ids = [];
    for (const item of source) {
        const id = idValue(item);
        if (id && !ids.includes(id)) ids.push(id);
    }
    return ids;
}

const ENDPOINTS = [
    ["GET", "/api/health"],
    ["GET", "/api/shop"],
    ["GET", "/api/services"],
    ["GET", "/api/availability"],
    ["POST", "/api/holds"],
    ["GET", "/api/bookings/:reference"],
    ["POST", "/api/bookings/:reference/confirm"],
    ["POST", "/api/bookings/:reference/cancel"],
    ["POST", "/api/bookings/:reference/reschedule"],
    ["GET", "/api/bookings"],
    ["POST", "/api/admin/login"],
    ["POST", "/api/admin/logout"],
    ["GET", "/api/admin/day"],
    ["GET", "/api/admin/week"],
    ["POST", "/api/admin/bookings"],
    ["POST", "/api/admin/bookings/:id/status"],
    ["POST", "/api/admin/bookings/:id/note"],
    ["POST", "/api/admin/blocks"],
    ["DELETE", "/api/admin/blocks/:id"],
    ["GET", "/api/admin/summary"],
    ["POST", "/api/admin/payments"],
    ["DELETE", "/api/admin/payments/:id"],
    ["POST", "/api/admin/expenses"],
    ["DELETE", "/api/admin/expenses/:id"],
    ["POST", "/api/admin/categories"],
    ["POST", "/api/admin/import"],
    ["GET", "/api/admin/import.csv"],
    ["GET", "/api/admin/export"],
];

function sendCsv(res, filename, body) {
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Cache-Control", "no-store");
    res.send(`\uFEFF${body}`);
}

function presentBlock(block, timeZone) {
    const start = displayWhen(block.start_at, timeZone);
    const end = displayWhen(block.end_at, timeZone);
    return {
        id: block.id,
        start: block.start_at,
        end: block.end_at,
        date: start.date,
        time: start.time,
        endTime: end.time,
        reason: block.reason,
    };
}

function mountApi(app, { db, auth, mail }) {
    app.get("/api", wrap((req, res) => {
        res.json({ name: "Bridge Street Barbers", endpoints: ENDPOINTS.map(([method, path]) => ({ method, path })) });
    }));

    app.get("/api/health", wrap((req, res) => {
        db.prepare("SELECT 1 AS ok").get();
        res.json({ ok: true });
    }));

    app.get("/api/shop", wrap((req, res) => {
        res.json(shopView(db, req.now));
    }));

    app.get("/api/services", wrap((req, res) => {
        res.json({ services: listServices(db) });
    }));

    app.get("/api/availability", wrap((req, res) => {
        // repeated optionId means one visit. the slot has to fit every service before closing.
        const optionIds = idList(req.query.optionId);
        if (!optionIds.length || typeof req.query.date !== "string") {
            throw new ApiError("invalid", "Choose a service and a date.", 400);
        }
        const offered = listSlots(db, { optionIds, date: req.query.date, now: req.now, timeZone: req.zone });
        res.json({
            date: req.query.date,
            closed: offered.closed,
            message: offered.message,
            pricePence: offered.pricePence,
            durationMinutes: offered.durationMinutes,
            serviceName: offered.serviceName,
            optionName: offered.optionName,
            // slots is only free time. taken is optional and must not be booked.
            slots: offered.slots,
            taken: offered.taken,
        });
    }));

    app.post("/api/holds", wrap((req, res) => {
        // optionId remains the one-service body. optionIds is the same visit with more than one service.
        const optionIds = idList(req.body && (req.body.optionIds || req.body.optionId));
        const start = req.body && req.body.start;
        if (!optionIds.length || typeof start !== "string") throw new ApiError("invalid", "Choose a service and a time.", 400);
        const reference = createHold(db, { optionIds, start, now: req.now, timeZone: req.zone });
        res.status(201).json(presentPublic(db, getByReference(db, reference), req.now, req.zone));
    }));

    app.get("/api/bookings/:reference", wrap((req, res) => {
        const reference = normaliseReference(req.params.reference);
        const booking = reference && getByReference(db, reference);
        if (!booking) throw new ApiError("not_found", "Booking not found.", 404);
        res.json(presentPublic(db, booking, req.now, req.zone));
    }));

    app.post("/api/bookings/:reference/confirm", wrap(async (req, res) => {
        const reference = normaliseReference(req.params.reference);
        const existing = reference && getByReference(db, reference);
        if (!existing) throw new ApiError("not_found", "Booking not found.", 404);
        if (existing.status === "confirmed") {
            return res.json(presentPublic(db, existing, req.now, req.zone));
        }
        const customer = readCustomer(req.body);
        if (!customer) throw new ApiError("invalid", "Check the name and phone number.", 400);
        try {
            confirmBooking(db, { reference, customer, now: req.now });
        } catch (err) {
            if (err instanceof ApiError && err.code === "not_held") {
                const again = getByReference(db, reference);
                if (again && again.status === "confirmed") {
                    return res.json(presentPublic(db, again, req.now, req.zone));
                }
            }
            throw err;
        }
        const booked = getByReference(db, reference);
        await deliverConfirmation(mail, db, {
            view: presentPublic(db, booked, req.now, req.zone),
            shop: shopView(db, req.now),
        });
        res.json(presentPublic(db, booked, req.now, req.zone));
    }));

    app.get("/api/bookings", wrap((req, res) => {
        const phone = typeof req.query.phone === "string" ? req.query.phone : "";
        // lastName is required: the lookup hands out references, and a reference can cancel
        const lastName = typeof req.query.lastName === "string" ? req.query.lastName : "";
        const rows = listByPhone(db, phone, req.now, lastName);
        if (!rows) throw new ApiError("invalid", "Check the phone number and last name.", 400);
        res.json({
            bookings: rows.map((booking) => presentPublic(db, booking, req.now, req.zone)),
        });
    }));

    app.post("/api/bookings/:reference/reschedule", wrap(async (req, res) => {
        const reference = normaliseReference(req.params.reference);
        const start = req.body && req.body.start;
        if (!reference || typeof start !== "string") throw new ApiError("invalid", "Choose a time.", 400);
        rescheduleBooking(db, { reference, start, now: req.now, timeZone: req.zone });
        const booked = getByReference(db, reference);
        await deliverConfirmation(mail, db, {
            view: presentPublic(db, booked, req.now, req.zone),
            shop: shopView(db, req.now),
        });
        res.json(presentPublic(db, booked, req.now, req.zone));
    }));

    app.post("/api/bookings/:reference/cancel", wrap((req, res) => {
        const reference = normaliseReference(req.params.reference);
        if (!reference) throw new ApiError("not_found", "Booking not found.", 404);
        cancelByCustomer(db, { reference, now: req.now });
        res.json(presentPublic(db, getByReference(db, reference), req.now, req.zone));
    }));

    app.post("/api/admin/login", wrap((req, res) => {
        const result = auth.attempt(db, req.body && req.body.password, clientIp(req));
        if (result === "locked") throw new ApiError("locked", "Too many attempts. Wait 15 minutes.", 429);
        if (result === "setup") throw new ApiError("setup", "Owner sign-in is not set up yet.", 503);
        if (result !== "ok") throw new ApiError("login", "Those details were not accepted.", 401);
        auth.issue(res);
        res.json({ ok: true });
    }));

    const admin = expressAdmin(auth);

    admin.post("/logout", wrap((req, res) => {
        auth.clear(res, req);
        res.json({ ok: true });
    }));

    admin.get("/day", wrap((req, res) => {
        const date = readDate(req.query.date, req.zone);
        if (!date) throw new ApiError("invalid", "Use a real date in YYYY-MM-DD.", 400);
        const day = listDay(db, date, req.now, req.zone);
        res.json({
            date,
            dateLabel: displayDate(date, req.zone),
            bookings: day.bookings.map((booking) => presentAdmin(booking, req.zone)),
            blocks: day.blocks.map((block) => presentBlock(block, req.zone)),
        });
    }));

    admin.get("/week", wrap((req, res) => {
        const date = readDate(req.query.date, req.zone);
        if (!date) throw new ApiError("invalid", "Use a real date in YYYY-MM-DD.", 400);
        const start = mondayOf(date, req.zone);
        const days = [];
        for (let i = 0; i < 7; i += 1) {
            const { addDays } = require("../time");
            const dayDate = addDays(start, i);
            const day = listDay(db, dayDate, req.now, req.zone);
            days.push({
                date: dayDate,
                dateLabel: displayDate(dayDate, req.zone),
                bookings: day.bookings.map((booking) => presentAdmin(booking, req.zone)),
                blocks: day.blocks.map((block) => presentBlock(block, req.zone)),
            });
        }
        res.json({ start, days });
    }));

    admin.post("/bookings", wrap((req, res) => {
        const body = req.body || {};
        const optionId = idValue(body.optionId);
        const source = readSource(body.source);
        const customer = readCustomer(body);
        if (!optionId || !source || typeof body.start !== "string" || !customer) {
            throw new ApiError("invalid", "Check the service, time, and customer.", 400);
        }
        const id = createOwnerBooking(db, {
            optionId,
            start: body.start,
            customer,
            source,
            now: req.now,
            timeZone: req.zone,
        });
        res.status(201).json(presentAdmin(getById(db, id), req.zone));
    }));

    admin.post("/bookings/:id/status", wrap((req, res) => {
        const id = idValue(req.params.id);
        const status = readStatus(req.body && req.body.status);
        if (!id || !status) throw new ApiError("invalid", "Choose a status.", 400);
        setStatus(db, id, status);
        res.json(presentAdmin(getById(db, id), req.zone));
    }));

    admin.post("/bookings/:id/note", wrap((req, res) => {
        const id = idValue(req.params.id);
        if (!id) throw new ApiError("not_found", "Booking not found.", 404);
        const raw = req.body && req.body.note;
        const note = raw == null || String(raw).trim() === "" ? null : clean(String(raw), 1, 500);
        if (raw != null && String(raw).trim() !== "" && !note) throw new ApiError("invalid", "That note cannot be saved.", 400);
        setNote(db, id, note);
        res.json(presentAdmin(getById(db, id), req.zone));
    }));

    admin.post("/blocks", wrap((req, res) => {
        const body = req.body || {};
        const date = readDate(body.date, req.zone);
        const start = readTime(body.start);
        const end = readTime(body.end);
        if (!date || !start || !end) throw new ApiError("invalid", "Use a date and times like 13:00.", 400);
        const reason = body.reason == null || String(body.reason).trim() === "" ? null : clean(String(body.reason), 1, 120);
        if (body.reason != null && String(body.reason).trim() !== "" && !reason) {
            throw new ApiError("invalid", "That reason cannot be saved.", 400);
        }
        const id = createBlock(db, { date, start, end, reason, now: req.now, timeZone: req.zone });
        const block = db.prepare("SELECT * FROM blocked_time WHERE id = ?").get(id);
        res.status(201).json(presentBlock(block, req.zone));
    }));

    admin.delete("/blocks/:id", wrap((req, res) => {
        const id = idValue(req.params.id);
        if (!id) throw new ApiError("not_found", "That block was not found.", 404);
        deleteBlock(db, id);
        res.json({ ok: true });
    }));

    admin.get("/summary", wrap((req, res) => {
        const range = readRange(req.query.from, req.query.to, req.zone);
        res.json(summary(db, range.from, range.to));
    }));

    admin.post("/payments", wrap((req, res) => {
        const body = req.body || {};
        const amountPence = penceFromApi(body.amountPence);
        const paidOn = readDate(body.paidOn, req.zone);
        const method = readMethod(body.method);
        if (!amountPence || !paidOn || !method) throw new ApiError("invalid", "Check the amount, date, and method.", 400);
        const bookingId = body.bookingId == null || body.bookingId === "" ? null : idValue(body.bookingId);
        if (body.bookingId != null && body.bookingId !== "" && !bookingId) {
            throw new ApiError("invalid", "That booking id is not valid.", 400);
        }
        const note = body.note == null || String(body.note).trim() === "" ? null : clean(String(body.note), 1, 200);
        if (body.note != null && String(body.note).trim() !== "" && !note) throw new ApiError("invalid", "That note cannot be saved.", 400);
        const id = addPayment(db, { bookingId, paidOn, amountPence, method, note, now: req.now });
        res.status(201).json({ id });
    }));

    admin.delete("/payments/:id", wrap((req, res) => {
        const id = idValue(req.params.id);
        if (!id) throw new ApiError("not_found", "Payment not found.", 404);
        deletePayment(db, id);
        res.json({ ok: true });
    }));

    admin.post("/expenses", wrap((req, res) => {
        const body = req.body || {};
        const amountPence = penceFromApi(body.amountPence);
        const paidOn = readDate(body.paidOn, req.zone);
        const categoryId = idValue(body.categoryId);
        if (!amountPence || !paidOn || !categoryId) throw new ApiError("invalid", "Check the amount, date, and category.", 400);
        const payee = body.payee == null || String(body.payee).trim() === "" ? null : clean(String(body.payee), 1, 80);
        const note = body.note == null || String(body.note).trim() === "" ? null : clean(String(body.note), 1, 200);
        if ((body.payee && String(body.payee).trim() && !payee) || (body.note && String(body.note).trim() && !note)) {
            throw new ApiError("invalid", "Check the payee and note.", 400);
        }
        const id = addExpense(db, { paidOn, amountPence, categoryId, payee, note, now: req.now });
        res.status(201).json({ id });
    }));

    admin.delete("/expenses/:id", wrap((req, res) => {
        const id = idValue(req.params.id);
        if (!id) throw new ApiError("not_found", "Bill not found.", 404);
        deleteExpense(db, id);
        res.json({ ok: true });
    }));

    admin.post("/categories", wrap((req, res) => {
        const name = clean(req.body && req.body.name, 1, 40);
        if (!name) throw new ApiError("invalid", "Give the category a short name.", 400);
        const id = addCategory(db, name);
        res.status(201).json({ id, name });
    }));

    admin.post("/import", wrap((req, res) => {
        const csv = req.body && req.body.csv;
        if (typeof csv !== "string" || csv.trim() === "") throw new ApiError("invalid", "Paste the CSV first.", 400);
        res.json(importBookings(db, csv, req.now, req.zone));
    }));

    admin.get("/import.csv", wrap((req, res) => {
        sendCsv(res, "bsb-import-template.csv", TEMPLATE);
    }));

    admin.get("/export", wrap((req, res) => {
        const range = readRange(req.query.from, req.query.to, req.zone);
        const dataset = req.query.dataset;
        const filename = `${dataset}-${range.from}-to-${range.to}.csv`;
        if (dataset === "bookings") {
            return sendCsv(res, filename, bookingsCsv(listBetween(db, range.from, range.to, req.zone), req.zone));
        }
        if (dataset === "payments") return sendCsv(res, filename, paymentsCsv(listPayments(db, range.from, range.to)));
        if (dataset === "expenses") return sendCsv(res, filename, expensesCsv(listExpenses(db, range.from, range.to)));
        if (dataset === "summary") return sendCsv(res, filename, summaryCsv(summary(db, range.from, range.to)));
        throw new ApiError("invalid", "Choose bookings, payments, expenses, or summary.", 400);
    }));

    app.use("/api/admin", admin);
}

function expressAdmin(auth) {
    const { Router } = require("express");
    const router = Router();
    router.use(auth.requireAdmin);
    return router;
}

module.exports = { mountApi };
