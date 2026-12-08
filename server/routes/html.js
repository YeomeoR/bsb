"use strict";

const { ApiError } = require("../errors");
const { wrap, clientIp } = require("../auth");
const { shopView, listServices, getOption } = require("../catalogue");
const { listSlots, dayClosure, lastBookableDate } = require("../slots");
const { messageFor, savedFor } = require("../messages");
const { todayInZone, addDays, weekdayNumber, mondayOf, monthToDate, localToUtc } = require("../time");
const { displayDate, shortDate, DAYS, formatPounds } = require("../format");
const {
    idValue,
    readCustomer,
    readRange,
    readDate,
    readTime,
    readMethod,
    readStatus,
    readSource,
    readNtfyTopic,
    readNtfyServer,
    readResetToken,
    penceFromPounds,
    normaliseReference,
    clean,
} = require("../validate");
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
    settleBooking,
    customerHistory,
    setNote,
    listDay,
    chartModel,
    createBlock,
    closeDays,
    deleteBlock,
    importBookings,
    presentPublic,
    presentAdmin,
} = require("../bookings");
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
const { listBetween: bookingsBetween } = require("../bookings");
const { TEMPLATE, bookingsCsv, paymentsCsv, expensesCsv, summaryCsv } = require("../csv");
const { homePage, bookChoices, bookTimes, holdPage, lookupPage, bookingPage } = require("../pages/public");
const { deliverConfirmation, deliverMessage, resetMessage } = require("../mail");
const { saveNtfy, sendDiary } = require("../diaryMail");
const {
    loginPage,
    dayPage,
    weekPage,
    chartPage,
    chartCss,
    bookingAdminPage,
    moneyPage,
    importPage,
    settingsPage,
    resetRequestPage,
    resetPasswordPage,
    resetExpiredPage,
} = require("../pages/admin");
const { notFoundPage } = require("../pages/layout");

function page(res, html, status = 200) {
    res.setHeader("Cache-Control", "no-store");
    res.status(status).type("html").send(html);
}

function noticeFrom(req) {
    return messageFor(req.query.error) || savedFor(req.query.saved);
}

function requestOrigin(req) {
    const configured = process.env.PUBLIC_ORIGIN || "";
    if (/^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(configured)) return configured.replace(/\/$/, "");
    const host = req.get("host") || "";
    if (!/^[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(host)) return "";
    const remote = (req.socket && req.socket.remoteAddress) || "";
    const loopback = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
    const forwarded = req.get("x-forwarded-proto");
    let proto = req.protocol || "http";
    // the tunnel terminates https. only a localhost peer may say so.
    if (loopback && (forwarded === "https" || forwarded === "http")) proto = forwarded;
    return `${proto}://${host}`;
}

function safeReturn(value, fallback) {
    if (typeof value !== "string" || !value.startsWith("/admin")) return fallback;
    if (value.startsWith("//") || value.includes("\\") || /[\r\n]/.test(value)) return fallback;
    return value;
}

function optionView(row) {
    return {
        id: row.id,
        name: row.name,
        serviceName: row.service_name,
        durationMinutes: row.duration_minutes,
        pricePence: row.price_pence,
        saturdayPricePence: row.saturday_price_pence,
    };
}

function allOptions(db) {
    return listServices(db).flatMap((service) => service.options.map((option) => ({
        id: option.id,
        name: option.name,
        serviceName: service.name,
        durationMinutes: option.durationMinutes,
        pricePence: option.pricePence,
        saturdayPricePence: option.saturdayPricePence,
    })));
}

// function upcomingDays(db, now, timeZone) {
//     const today = todayInZone(now, timeZone);
//     const days = [];
//     for (let i = 0; i < 21; i += 1) {
//         const date = addDays(today, i);
//         const weekday = weekdayNumber(date, timeZone);
//         const hours = db.prepare("SELECT * FROM opening_hours WHERE weekday = ?").get(weekday);
//         days.push({
//             date,
//             name: DAYS[weekday].slice(0, 3),
//             number: String(Number(date.slice(8))),
//             closed: !hours || Boolean(hours.closed),
//         });
//     }
//     return days;
// }

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function shiftMonth(month, by) {
    const [year, number] = month.split("-").map(Number);
    const index = year * 12 + (number - 1) + by;
    return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

// one month at a time, monday first, paged up to the booking limit so three months never become one long page
function calendarMonth(db, now, timeZone, wanted) {
    const today = todayInZone(now, timeZone);
    const last = lastBookableDate(now, timeZone);
    const firstMonth = today.slice(0, 7);
    const lastMonth = last.slice(0, 7);
    let month = typeof wanted === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(wanted) ? wanted : firstMonth;
    if (month < firstMonth) month = firstMonth;
    if (month > lastMonth) month = lastMonth;
    const [year, number] = month.split("-").map(Number);
    const length = new Date(Date.UTC(year, number, 0)).getUTCDate();
    const first = `${month}-01`;
    const monday = mondayOf(first, timeZone);
    const lead = Math.round((Date.parse(`${first}T12:00:00Z`) - Date.parse(`${monday}T12:00:00Z`)) / 86400000);
    const total = Math.ceil((lead + length) / 7) * 7;
    const days = [];
    for (let i = 0; i < total; i += 1) {
        const date = addDays(monday, i);
        const weekday = weekdayNumber(date, timeZone);
        const outside = date.slice(0, 7) !== month;
        const hours = outside ? null : db.prepare("SELECT * FROM opening_hours WHERE weekday = ?").get(weekday);
        days.push({
            date,
            name: DAYS[weekday].slice(0, 3),
            number: String(Number(date.slice(8))),
            month: shortDate(date, timeZone).split(" ")[2],
            outside,
            past: date < today,
            later: date > last,
            closed: outside || !hours || Boolean(hours.closed) || Boolean(dayClosure(db, date, timeZone)),
        });
    }
    return {
        month,
        label: `${MONTH_NAMES[number - 1]} ${year}`,
        prev: month > firstMonth ? shiftMonth(month, -1) : null,
        next: month < lastMonth ? shiftMonth(month, 1) : null,
        days,
    };
}

function monthFor(req) {
    if (typeof req.query.month === "string") return req.query.month;
    return typeof req.query.date === "string" ? req.query.date.slice(0, 7) : "";
}

function sendCsv(res, filename, body) {
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Cache-Control", "no-store");
    res.send(`\uFEFF${body}`);
}

function idList(value) {
    const source = Array.isArray(value) ? value : [value];
    const ids = [];
    for (const item of source) {
        const id = idValue(item);
        if (id && !ids.includes(id)) ids.push(id);
    }
    return ids;
}

function mountHtml(app, { db, auth, mail }) {
    app.get("/", wrap((req, res) => {
        page(res, homePage({
            shop: shopView(db, req.now),
            services: listServices(db),
            notice: noticeFrom(req),
        }));
    }));

    app.get("/book", wrap((req, res) => {
        const shop = shopView(db, req.now);
        const services = listServices(db);
        const notice = noticeFrom(req);
        const optionIds = idList(req.query.option);
        if (!optionIds.length) {
            return page(res, bookChoices({
                shop,
                services,
                serviceId: idValue(req.query.service),
                notice,
            }));
        }
        const chosen = optionIds.map((id) => getOption(db, id)).filter(Boolean);
        if (chosen.length !== optionIds.length) return page(res, notFoundPage(), 404);
        const date = typeof req.query.date === "string" ? req.query.date : "";
        let availability = null;
        if (date) {
            try {
                availability = listSlots(db, { optionIds, date, now: req.now, timeZone: req.zone });
            } catch (err) {
                if (err instanceof ApiError && err.code === "invalid") {
                    const query = new URLSearchParams({ error: "invalid" });
                    for (const id of optionIds) query.append("option", String(id));
                    return res.redirect(303, `/book?${query}`);
                }
                throw err;
            }
        }
        page(res, bookTimes({
            shop,
            options: chosen.map(optionView),
            catalogue: allOptions(db),
            date,
            // days: upcomingDays(db, req.now, req.zone),
            calendar: calendarMonth(db, req.now, req.zone, monthFor(req)),
            availability,
            notice,
        }));
    }));

    app.post("/book/hold", wrap((req, res) => {
        const optionIds = idList(req.body && req.body.optionId);
        const start = req.body && req.body.start;
        try {
            if (!optionIds.length || typeof start !== "string") throw new ApiError("invalid", "Choose a service and a time.", 400);
            const reference = createHold(db, { optionIds, start, now: req.now, timeZone: req.zone });
            return res.redirect(303, `/book/hold/${reference}`);
        } catch (err) {
            if (!(err instanceof ApiError)) throw err;
            let date = "";
            const parsed = new Date(start || "");
            if (!Number.isNaN(parsed.getTime())) {
                const { formatLocal } = require("../time");
                date = formatLocal(parsed, req.zone).date;
            }
            const query = new URLSearchParams({ error: err.code });
            for (const id of optionIds) query.append("option", String(id));
            if (date) query.set("date", date);
            return res.redirect(303, `/book?${query}`);
        }
    }));

    app.get("/book/hold/:reference", wrap((req, res) => {
        const reference = normaliseReference(req.params.reference);
        const booking = reference && getByReference(db, reference);
        if (!booking) return page(res, notFoundPage(), 404);
        if (booking.status === "confirmed") return res.redirect(303, `/booking/${reference}`);
        page(res, holdPage({
            shop: shopView(db, req.now),
            booking: presentPublic(db, booking, req.now, req.zone),
            notice: noticeFrom(req),
            now: req.now,
        }));
    }));

    app.post("/book/hold/:reference", wrap(async (req, res) => {
        const reference = normaliseReference(req.params.reference);
        if (!reference) return res.redirect(303, "/booking?error=not_found");
        const customer = readCustomer(req.body);
        if (!customer) return res.redirect(303, `/book/hold/${reference}?error=invalid`);
        try {
            const existing = getByReference(db, reference);
            if (existing && existing.status === "confirmed") return res.redirect(303, `/booking/${reference}`);
            confirmBooking(db, { reference, customer, now: req.now });
            const booked = getByReference(db, reference);
            await deliverConfirmation(mail, db, {
                view: presentPublic(db, booked, req.now, req.zone),
                shop: shopView(db, req.now),
            });
            return res.redirect(303, `/booking/${reference}`);
        } catch (err) {
            if (!(err instanceof ApiError)) throw err;
            const again = getByReference(db, reference);
            if (again && again.status === "confirmed") return res.redirect(303, `/booking/${reference}`);
            return res.redirect(303, `/book/hold/${reference}?error=${err.code}`);
        }
    }));

    app.get("/booking", wrap((req, res) => {
        const reference = normaliseReference(typeof req.query.reference === "string" ? req.query.reference : "");
        if (req.query.reference && reference) return res.redirect(303, `/booking/${reference}`);
        const phone = typeof req.query.phone === "string" ? req.query.phone : "";
        if (phone) {
            const lastName = typeof req.query.lastName === "string" ? req.query.lastName : "";
            const found = listByPhone(db, phone, req.now, lastName);
            if (!found) return page(res, lookupPage({ notice: messageFor("invalid") }));
            return page(res, lookupPage({
                notice: found.length ? null : "No upcoming bookings for that phone and last name.",
                matches: found.map((booking) => presentPublic(db, booking, req.now, req.zone)),
            }));
        }
        const notice = req.query.reference ? messageFor("not_found") : noticeFrom(req);
        page(res, lookupPage({ notice }));
    }));

    app.get("/booking/:reference", wrap((req, res) => {
        const reference = normaliseReference(req.params.reference);
        const booking = reference && getByReference(db, reference);
        if (!booking || booking.status === "held") return page(res, lookupPage({ notice: messageFor("not_found") }), 404);
        page(res, bookingPage({
            booking: presentPublic(db, booking, req.now, req.zone),
            notice: noticeFrom(req),
        }));
    }));

    app.get("/booking/:reference/reschedule", wrap((req, res) => {
        const reference = normaliseReference(req.params.reference);
        const booking = reference && getByReference(db, reference);
        if (!booking || booking.status !== "confirmed") return page(res, lookupPage({ notice: messageFor("not_found") }), 404);
        const view = presentPublic(db, booking, req.now, req.zone);
        if (!view.cancellation.allowed) return res.redirect(303, `/booking/${reference}?error=too_late`);
        const optionIds = (booking.items || []).map((item) => item.service_option_id).filter(Boolean);
        if (!optionIds.length) return res.redirect(303, `/booking/${reference}?error=invalid`);
        const date = typeof req.query.date === "string" ? req.query.date : "";
        let availability = null;
        if (date) {
            try {
                availability = listSlots(db, {
                    optionIds,
                    date,
                    now: req.now,
                    timeZone: req.zone,
                    ignoreId: booking.id,
                });
            } catch (err) {
                if (!(err instanceof ApiError)) throw err;
                return res.redirect(303, `/booking/${reference}/reschedule?error=${err.code}`);
            }
        }
        const options = optionIds.map((id) => {
            const row = getOption(db, id);
            return row ? optionView(row) : null;
        }).filter(Boolean);
        page(res, bookTimes({
            shop: shopView(db, req.now),
            options,
            date,
            // days: upcomingDays(db, req.now, req.zone),
            calendar: calendarMonth(db, req.now, req.zone, monthFor(req)),
            availability,
            notice: noticeFrom(req),
            moving: view,
        }));
    }));

    app.post("/booking/:reference/reschedule", wrap(async (req, res) => {
        const reference = normaliseReference(req.params.reference);
        const start = req.body && req.body.start;
        if (!reference || typeof start !== "string") return res.redirect(303, "/booking?error=invalid");
        try {
            rescheduleBooking(db, { reference, start, now: req.now, timeZone: req.zone });
            const booked = getByReference(db, reference);
            await deliverConfirmation(mail, db, {
                view: presentPublic(db, booked, req.now, req.zone),
                shop: shopView(db, req.now),
            });
            return res.redirect(303, `/booking/${reference}?saved=moved`);
        } catch (err) {
            if (!(err instanceof ApiError)) throw err;
            return res.redirect(303, `/booking/${reference}/reschedule?error=${err.code}`);
        }
    }));

    app.post("/booking/:reference/cancel", wrap((req, res) => {
        const reference = normaliseReference(req.params.reference);
        if (!reference) return res.redirect(303, "/booking?error=not_found");
        try {
            cancelByCustomer(db, { reference, now: req.now });
            return res.redirect(303, `/booking/${reference}?saved=cancel`);
        } catch (err) {
            if (!(err instanceof ApiError)) throw err;
            return res.redirect(303, `/booking/${reference}?error=${err.code}`);
        }
    }));

    app.get("/admin/login", wrap((req, res) => {
        if (auth.read(req)) return res.redirect(303, "/admin");
        page(res, loginPage({ notice: noticeFrom(req) }));
    }));

    app.post("/admin/login", wrap((req, res) => {
        const result = auth.attempt(db, req.body && req.body.password, clientIp(req));
        if (result !== "ok") {
            const code = result === "bad" ? "login" : result;
            return res.redirect(303, `/admin/login?error=${code}`);
        }
        auth.issue(res);
        return res.redirect(303, "/admin");
    }));

    app.post("/admin/logout", auth.requireAdmin, wrap((req, res) => {
        auth.clear(res, req);
        res.redirect(303, "/admin/login");
    }));

    app.get("/admin/settings", auth.requireAdmin, wrap((req, res) => {
        const row = db.prepare("SELECT ntfy_topic, ntfy_server, diary_sent_on, timezone FROM settings WHERE id = 1").get();
        page(res, settingsPage({
            topic: row.ntfy_topic || "",
            server: row.ntfy_server || "https://ntfy.sh",
            lastSent: row.diary_sent_on ? displayDate(row.diary_sent_on, row.timezone) : "",
            notice: noticeFrom(req),
        }));
    }));

    // app.post("/admin/settings/email", auth.requireAdmin, wrap((req, res) => {
    //     const email = readEmail(req.body && req.body.email);
    //     if (email == null) return res.redirect(303, "/admin/settings?error=invalid");
    //     saveDiaryEmail(db, email);
    //     return res.redirect(303, "/admin/settings?saved=email");
    // }));
    app.post("/admin/settings/notify", auth.requireAdmin, wrap((req, res) => {
        const topic = readNtfyTopic(req.body && req.body.topic);
        const server = readNtfyServer(req.body && req.body.server);
        if (topic == null || server == null) return res.redirect(303, "/admin/settings?error=invalid");
        saveNtfy(db, topic, server);
        return res.redirect(303, "/admin/settings?saved=ntfy");
    }));

    app.post("/admin/diary/send", auth.requireAdmin, wrap(async (req, res) => {
        const result = await sendDiary(db, mail, req.now);
        if (!result.sent) {
            const code = result.reason === "no-address" ? "invalid" : "mail";
            return res.redirect(303, `/admin/settings?error=${code}`);
        }
        return res.redirect(303, "/admin/settings?saved=diary");
    }));

    app.post("/admin/password", auth.requireAdmin, wrap((req, res) => {
        const body = req.body || {};
        const result = auth.changePassword({
            current: body.current,
            next: body.next,
            again: body.again,
            ip: clientIp(req),
        });
        if (result !== "ok") {
            const code = result === "bad" ? "login" : result;
            return res.redirect(303, `/admin/settings?error=${code}`);
        }
        auth.issue(res);
        return res.redirect(303, "/admin/settings?saved=password");
    }));

    app.get("/admin/reset", wrap((req, res) => {
        page(res, resetRequestPage({ notice: noticeFrom(req) }));
    }));

    app.post("/admin/reset-request", wrap(async (req, res) => {
        const outcome = auth.beginReset(clientIp(req));
        if (outcome.status === "locked") return res.redirect(303, "/admin/reset?error=locked");
        if (outcome.status !== "ready") return res.redirect(303, "/admin/reset?saved=reset_sent");
        const origin = requestOrigin(req);
        if (!origin) {
            auth.cancelReset();
            return res.redirect(303, "/admin/reset?error=mail");
        }
        const result = await deliverMessage(mail, resetMessage({
            to: outcome.topic,
            server: outcome.server,
            url: `${origin}/admin/reset/${outcome.token}`,
            shopName: outcome.shopName,
        }));
        if (!result.sent) {
            auth.cancelReset();
            return res.redirect(303, "/admin/reset?error=mail");
        }
        return res.redirect(303, "/admin/reset?saved=reset_sent");
    }));

    app.get("/admin/reset/:token", wrap((req, res) => {
        const token = readResetToken(req.params.token);
        if (!token || !auth.resetOpen(token)) {
            return page(res, resetExpiredPage({
                notice: noticeFrom(req) || messageFor("reset_bad"),
            }), 400);
        }
        page(res, resetPasswordPage({ token, notice: noticeFrom(req) }));
    }));

    app.post("/admin/reset/:token", wrap((req, res) => {
        const token = readResetToken(req.params.token);
        if (!token) return res.redirect(303, "/admin/reset?error=reset_bad");
        const body = req.body || {};
        const result = auth.finishReset({ token, next: body.next, again: body.again });
        if (result === "reset_bad") return res.redirect(303, "/admin/reset?error=reset_bad");
        if (result !== "ok") return res.redirect(303, `/admin/reset/${token}?error=${result}`);
        auth.issue(res);
        return res.redirect(303, "/admin?saved=password");
    }));

    app.get("/admin", auth.requireAdmin, wrap((req, res) => {
        const date = readDate(req.query.date, req.zone) || todayInZone(req.now, req.zone);
        const weekday = weekdayNumber(date, req.zone);
        const hours = db.prepare("SELECT * FROM opening_hours WHERE weekday = ?").get(weekday);
        const closed = !hours || Boolean(hours.closed);
        const selectedId = idValue(req.query.option);
        const selectedRow = selectedId ? getOption(db, selectedId) : null;
        let slots = [];
        if (selectedRow && !closed) {
            const offered = listSlots(db, {
                optionId: selectedRow.id,
                date,
                now: req.now,
                timeZone: req.zone,
                includePast: true,
            });
            slots = offered.slots;
        }
        const day = listDay(db, date, req.now, req.zone);
        page(res, dayPage({
            shop: shopView(db, req.now),
            date,
            dateLabel: displayDate(date, req.zone),
            closed,
            bookings: day.bookings.map((booking) => presentAdmin(booking, req.zone)),
            blocks: day.blocks.map((block) => ({
                id: block.id,
                time: require("../format").displayWhen(block.start_at, req.zone).time,
                endTime: require("../format").displayWhen(block.end_at, req.zone).time,
                reason: block.reason,
            })),
            options: allOptions(db),
            selected: selectedRow ? optionView(selectedRow) : null,
            slots,
            saturday: weekday === 6,
            notice: noticeFrom(req),
        }));
    }));

    app.get("/admin/week", auth.requireAdmin, wrap((req, res) => {
        const anchor = readDate(req.query.date, req.zone) || todayInZone(req.now, req.zone);
        const start = mondayOf(anchor, req.zone);
        const days = [];
        for (let i = 0; i < 7; i += 1) {
            const date = addDays(start, i);
            const day = listDay(db, date, req.now, req.zone);
            days.push({
                date,
                dateLabel: displayDate(date, req.zone),
                bookings: day.bookings.map((booking) => presentAdmin(booking, req.zone)),
            });
        }
        page(res, weekPage({ startLabel: displayDate(start, req.zone), days, notice: noticeFrom(req) }));
    }));

    // the page and its stylesheet read the same query, so every bar class the page uses is in the css
    function chartView(req) {
        // month by default: the whole calendar at a glance, week is one tap away
        const view = req.query.view === "week" ? "week" : "month";
        const anchor = readDate(req.query.date, req.zone) || todayInZone(req.now, req.zone);
        let from;
        let to;
        let prev;
        let next;
        if (view === "month") {
            const month = anchor.slice(0, 7);
            from = `${month}-01`;
            to = addDays(`${shiftMonth(month, 1)}-01`, -1);
            prev = `${shiftMonth(month, -1)}-01`;
            next = `${shiftMonth(month, 1)}-01`;
        } else {
            from = mondayOf(anchor, req.zone);
            to = addDays(from, 6);
            prev = addDays(from, -7);
            next = addDays(from, 7);
        }
        return { view, anchor, from, to, prev, next, query: `view=${view}&date=${anchor}` };
    }

    app.get("/admin/chart.css", auth.requireAdmin, wrap((req, res) => {
        const view = chartView(req);
        res.setHeader("Cache-Control", "no-store");
        // res.type("css").send(chartCss(chartModel(db, req.now, req.zone)));
        res.type("css").send(chartCss(chartModel(db, req.now, req.zone, view)));
    }));

    app.get("/admin/chart", auth.requireAdmin, wrap((req, res) => {
        const view = chartView(req);
        page(res, chartPage({
            // chart: chartModel(db, req.now, req.zone),
            chart: chartModel(db, req.now, req.zone, view),
            view,
            today: todayInZone(req.now, req.zone),
            notice: noticeFrom(req),
        }));
    }));

    app.post("/admin/bookings", auth.requireAdmin, wrap((req, res) => {
        const body = req.body || {};
        const optionId = idValue(body.optionId);
        const source = readSource(body.source);
        const customer = readCustomer(body);
        const date = readDate(body.date, req.zone) || todayInZone(req.now, req.zone);
        try {
            if (!optionId || !source || typeof body.start !== "string" || !customer) {
                throw new ApiError("invalid", "Check the service, time, and customer.", 400);
            }
            createOwnerBooking(db, {
                optionId,
                start: body.start,
                customer,
                source,
                now: req.now,
                timeZone: req.zone,
            });
            return res.redirect(303, `/admin?date=${date}&saved=booking`);
        } catch (err) {
            if (!(err instanceof ApiError)) throw err;
            const query = new URLSearchParams({ date, error: err.code });
            if (optionId) query.set("option", String(optionId));
            return res.redirect(303, `/admin?${query}`);
        }
    }));

    app.get("/admin/bookings/:id", auth.requireAdmin, wrap((req, res) => {
        const id = idValue(req.params.id);
        const booking = id && getById(db, id);
        if (!booking) return page(res, notFoundPage(), 404);
        page(res, bookingAdminPage({
            booking: presentAdmin(booking, req.zone),
            notice: noticeFrom(req),
        }));
    }));

    app.post("/admin/bookings/:id/status", auth.requireAdmin, wrap((req, res) => {
        const id = idValue(req.params.id);
        const status = readStatus(req.body && req.body.status);
        if (!id || !status) return res.redirect(303, "/admin?error=invalid");
        try {
            setStatus(db, id, status);
            return res.redirect(303, `/admin/bookings/${id}?saved=status`);
        } catch (err) {
            if (!(err instanceof ApiError)) throw err;
            return res.redirect(303, `/admin/bookings/${id}?error=${err.code}`);
        }
    }));

    app.post("/admin/bookings/:id/note", auth.requireAdmin, wrap((req, res) => {
        const id = idValue(req.params.id);
        if (!id) return res.redirect(303, "/admin?error=not_found");
        const raw = req.body && req.body.note;
        const note = raw == null || String(raw).trim() === "" ? null : clean(String(raw), 1, 500);
        if (raw != null && String(raw).trim() !== "" && !note) {
            return res.redirect(303, `/admin/bookings/${id}?error=invalid`);
        }
        try {
            setNote(db, id, note);
            return res.redirect(303, `/admin/bookings/${id}?saved=note`);
        } catch (err) {
            if (!(err instanceof ApiError)) throw err;
            return res.redirect(303, `/admin/bookings/${id}?error=${err.code}`);
        }
    }));

    app.post("/admin/blocks", auth.requireAdmin, wrap((req, res) => {
        const body = req.body || {};
        const date = readDate(body.date, req.zone) || todayInZone(req.now, req.zone);
        const start = readTime(body.start);
        const end = readTime(body.end);
        const reason = body.reason == null || String(body.reason).trim() === "" ? null : clean(String(body.reason), 1, 120);
        try {
            if (!start || !end) throw new ApiError("invalid", "Use times like 13:00.", 400);
            if (body.reason != null && String(body.reason).trim() !== "" && reason == null) {
                throw new ApiError("invalid", "That reason cannot be saved.", 400);
            }
            createBlock(db, { date, start, end, reason, now: req.now, timeZone: req.zone });
            return res.redirect(303, `/admin?date=${date}&saved=block`);
        } catch (err) {
            if (!(err instanceof ApiError)) throw err;
            return res.redirect(303, `/admin?date=${date}&error=${err.code}`);
        }
    }));

    app.post("/admin/blocks/:id/delete", auth.requireAdmin, wrap((req, res) => {
        const id = idValue(req.params.id);
        const date = readDate(req.body && req.body.date, req.zone) || todayInZone(req.now, req.zone);
        try {
            if (!id) throw new ApiError("not_found", "That block was not found.", 404);
            deleteBlock(db, id);
            return res.redirect(303, `/admin?date=${date}&saved=deleted`);
        } catch (err) {
            if (!(err instanceof ApiError)) throw err;
            return res.redirect(303, `/admin?date=${date}&error=${err.code}`);
        }
    }));

    app.get("/admin/money", auth.requireAdmin, wrap((req, res) => {
        const fallback = monthToDate(req.now, req.zone);
        let range = fallback;
        let notice = noticeFrom(req);
        if (req.query.from || req.query.to) {
            try {
                range = readRange(req.query.from, req.query.to, req.zone);
            } catch (err) {
                if (!(err instanceof ApiError)) throw err;
                notice = err.message;
            }
        }
        page(res, moneyPage({
            summary: summary(db, range.from, range.to),
            payments: listPayments(db, range.from, range.to),
            expenses: listExpenses(db, range.from, range.to),
            categories: listCategories(db),
            today: todayInZone(req.now, req.zone),
            notice,
        }));
    }));

    app.post("/admin/payments", auth.requireAdmin, wrap((req, res) => {
        const body = req.body || {};
        const back = safeReturn(body.returnTo, "/admin/money");
        try {
            const amountPence = penceFromPounds(body.amountPounds);
            const paidOn = readDate(body.paidOn, req.zone);
            const method = readMethod(body.method);
            if (!amountPence || !paidOn || !method) throw new ApiError("invalid", "Check the amount, date, and method.", 400);
            const bookingId = body.bookingId == null || body.bookingId === "" ? null : idValue(body.bookingId);
            if (body.bookingId && !bookingId) throw new ApiError("invalid", "That booking id is not valid.", 400);
            const note = body.note == null || String(body.note).trim() === "" ? null : clean(String(body.note), 1, 200);
            addPayment(db, { bookingId, paidOn, amountPence, method, note, now: req.now });
            const join = back.includes("?") ? "&" : "?";
            return res.redirect(303, `${back}${join}saved=payment`);
        } catch (err) {
            if (!(err instanceof ApiError)) throw err;
            const join = back.includes("?") ? "&" : "?";
            return res.redirect(303, `${back}${join}error=${err.code}`);
        }
    }));

    app.post("/admin/payments/:id/delete", auth.requireAdmin, wrap((req, res) => {
        const id = idValue(req.params.id);
        try {
            if (!id) throw new ApiError("not_found", "Payment not found.", 404);
            deletePayment(db, id);
            return res.redirect(303, "/admin/money?saved=deleted");
        } catch (err) {
            if (!(err instanceof ApiError)) throw err;
            return res.redirect(303, `/admin/money?error=${err.code}`);
        }
    }));

    app.post("/admin/expenses", auth.requireAdmin, wrap((req, res) => {
        const body = req.body || {};
        const back = safeReturn(body.returnTo, "/admin/money");
        try {
            const amountPence = penceFromPounds(body.amountPounds);
            const paidOn = readDate(body.paidOn, req.zone);
            const categoryId = idValue(body.categoryId);
            if (!amountPence || !paidOn || !categoryId) throw new ApiError("invalid", "Check the amount, date, and category.", 400);
            const payee = body.payee == null || String(body.payee).trim() === "" ? null : clean(String(body.payee), 1, 80);
            const note = body.note == null || String(body.note).trim() === "" ? null : clean(String(body.note), 1, 200);
            addExpense(db, { paidOn, amountPence, categoryId, payee, note, now: req.now });
            const join = back.includes("?") ? "&" : "?";
            return res.redirect(303, `${back}${join}saved=expense`);
        } catch (err) {
            if (!(err instanceof ApiError)) throw err;
            const join = back.includes("?") ? "&" : "?";
            return res.redirect(303, `${back}${join}error=${err.code}`);
        }
    }));

    app.post("/admin/expenses/:id/delete", auth.requireAdmin, wrap((req, res) => {
        const id = idValue(req.params.id);
        try {
            if (!id) throw new ApiError("not_found", "Bill not found.", 404);
            deleteExpense(db, id);
            return res.redirect(303, "/admin/money?saved=deleted");
        } catch (err) {
            if (!(err instanceof ApiError)) throw err;
            return res.redirect(303, `/admin/money?error=${err.code}`);
        }
    }));

    app.post("/admin/categories", auth.requireAdmin, wrap((req, res) => {
        const name = clean(req.body && req.body.name, 1, 40);
        if (!name) return res.redirect(303, "/admin/money?error=invalid");
        try {
            addCategory(db, name);
            return res.redirect(303, "/admin/money?saved=category");
        } catch (err) {
            if (!(err instanceof ApiError)) throw err;
            return res.redirect(303, `/admin/money?error=${err.code}`);
        }
    }));

    app.get("/admin/import", auth.requireAdmin, wrap((req, res) => {
        page(res, importPage({ result: null, notice: noticeFrom(req) }));
    }));

    app.post("/admin/import", auth.requireAdmin, wrap((req, res) => {
        const csv = req.body && req.body.csv;
        if (typeof csv !== "string" || csv.trim() === "") {
            return page(res, importPage({ result: null, notice: messageFor("invalid") }), 400);
        }
        const result = importBookings(db, csv, req.now, req.zone);
        page(res, importPage({ result, notice: null }));
    }));

    app.get("/admin/import.csv", auth.requireAdmin, wrap((req, res) => {
        sendCsv(res, "bsb-import-template.csv", TEMPLATE);
    }));

    app.get("/admin/export", auth.requireAdmin, wrap((req, res) => {
        const range = readRange(req.query.from, req.query.to, req.zone);
        const dataset = req.query.dataset;
        const filename = `${dataset}-${range.from}-to-${range.to}.csv`;
        if (dataset === "bookings") return sendCsv(res, filename, bookingsCsv(bookingsBetween(db, range.from, range.to, req.zone), req.zone));
        if (dataset === "payments") return sendCsv(res, filename, paymentsCsv(listPayments(db, range.from, range.to)));
        if (dataset === "expenses") return sendCsv(res, filename, expensesCsv(listExpenses(db, range.from, range.to)));
        if (dataset === "summary") return sendCsv(res, filename, summaryCsv(summary(db, range.from, range.to)));
        throw new ApiError("invalid", "Choose bookings, payments, expenses, or summary.", 400);
    }));
}

module.exports = { mountHtml };
