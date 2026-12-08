"use strict";

const crypto = require("crypto");
const { ApiError } = require("./errors");
const { localToUtc, isRealDate, addDays, todayInZone, weekdayNumber, mondayOf } = require("./time");
const { displayWhen, displayDate, shortDate } = require("./format");
const { readCustomer } = require("./validate");
const { listSlots, isBusy, activeStaff, priceForOption } = require("./slots");
const { parseCsv } = require("./csv");

function itemName(serviceName, optionName) {
    return `${serviceName} · ${optionName}`;
}

function hydrate(db, row) {
    if (!row) return null;
    // const item = db.prepare("SELECT * FROM booking_items WHERE booking_id = ? ORDER BY id LIMIT 1").get(row.id);
    const items = db.prepare("SELECT * FROM booking_items WHERE booking_id = ? ORDER BY id").all(row.id);
    const item = items[0] || null;
    const customer = row.customer_id
        ? db.prepare("SELECT * FROM customers WHERE id = ?").get(row.customer_id)
        : null;
    const paidPence = db.prepare("SELECT COALESCE(SUM(amount_pence), 0) AS pence FROM payments WHERE booking_id = ?").get(row.id).pence;
    return { ...row, item, items, customer, paidPence };
}

function staffName(db, staffId) {
    const staff = db.prepare("SELECT name FROM staff WHERE id = ?").get(staffId);
    return staff ? staff.name : null;
}

function cutKind(name) {
    // the pattern follows the service, and an unknown name stays solid like an adult cut
    const text = String(name || "").toLowerCase();
    if (text.includes("senior")) return "senior";
    if (text.includes("child")) return "child";
    if (text.includes("beard")) return "beard";
    if (text.includes("gent")) return "adult";
    return "";
}

function barService(booking) {
    const kinds = [...new Set((booking.items || []).map((item) => cutKind(item.name)).filter(Boolean))];
    if (kinds.length === 0) return "adult";
    if (kinds.length === 1) return kinds[0];
    return "mix";
}

function serviceLabel(booking) {
    if (booking.items && booking.items.length) return booking.items.map((item) => item.name).join(" + ");
    return booking.item ? booking.item.name : null;
}

function priceTotal(booking) {
    if (booking.items && booking.items.length) {
        return booking.items.reduce((sum, item) => sum + item.price_pence, 0);
    }
    return booking.item ? booking.item.price_pence : null;
}

function chosenIds({ optionId, optionIds }) {
    if (Array.isArray(optionIds) && optionIds.length) return optionIds;
    return optionId ? [optionId] : [];
}

function getByReference(db, reference) {
    return hydrate(db, db.prepare("SELECT * FROM bookings WHERE reference = ?").get(reference));
}

function getById(db, id) {
    return hydrate(db, db.prepare("SELECT * FROM bookings WHERE id = ?").get(id));
}

function newReference(db) {
    for (let i = 0; i < 5; i += 1) {
        const reference = crypto.randomBytes(8).toString("hex");
        if (!db.prepare("SELECT 1 AS hit FROM bookings WHERE reference = ?").get(reference)) return reference;
    }
    throw new ApiError("reference", "Could not allocate a reference.", 500);
}

function upsertCustomer(db, customer, now) {
    const phoneDigits = customer.phone.replace(/\D/g, "");
    const existing = db.prepare("SELECT id FROM customers WHERE phone_digits = ? ORDER BY id DESC LIMIT 1").get(phoneDigits);
    if (existing) {
        db.prepare("UPDATE customers SET first_name = ?, last_name = ?, phone = ?, email = ? WHERE id = ?").run(
            customer.firstName,
            customer.lastName,
            customer.phone,
            customer.email,
            existing.id
        );
        return existing.id;
    }
    const info = db.prepare(`
        INSERT INTO customers (first_name, last_name, phone, phone_digits, email, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
    `).run(customer.firstName, customer.lastName, customer.phone, phoneDigits, customer.email, now.toISOString());
    return Number(info.lastInsertRowid);
}

function settingsLead(db) {
    return db.prepare("SELECT cancellation_lead_minutes AS lead, hold_minutes AS hold FROM settings WHERE id = 1").get();
}

function cancellationInfo(db, booking, now) {
    const { lead } = settingsLead(db);
    const deadline = new Date(new Date(booking.start_at).getTime() - lead * 60000);
    if (booking.status !== "confirmed") {
        return { allowed: false, code: "bad_status", deadline: deadline.toISOString(), lead };
    }
    // the live shop asks people to cancel before the deadline, so the deadline itself is too late
    const allowed = now.getTime() < deadline.getTime();
    return { allowed, code: allowed ? null : "too_late", deadline: deadline.toISOString(), lead };
}

function insertItem(db, bookingId, optionId, name, pricePence, duration) {
    db.prepare(`
        INSERT INTO booking_items (booking_id, service_option_id, name, price_pence, duration_minutes)
        VALUES (?, ?, ?, ?, ?)
    `).run(bookingId, optionId, name, pricePence, duration);
}

// immediate transaction so two confirms cannot take the same chair
function createHold(db, { optionId, optionIds, start, now, timeZone }) {
    const ids = chosenIds({ optionId, optionIds });
    const parsed = new Date(start);
    if (Number.isNaN(parsed.getTime())) throw new ApiError("invalid", "That time is not valid.", 400);
    const run = db.transaction(() => {
        const active = db.prepare(`
            SELECT COUNT(*) AS n FROM bookings WHERE status = 'held' AND hold_expires_at > ?
        `).get(now.toISOString()).n;
        if (active >= 30) throw new ApiError("busy", "The diary is busy. Try again in a few minutes.", 429);
        const local = displayWhen(parsed.toISOString(), timeZone);
        const offered = listSlots(db, { optionIds: ids, date: local.date, now, timeZone });
        const match = offered.slots.find((slot) => new Date(slot.start).getTime() === parsed.getTime());
        if (!match) throw new ApiError("unavailable", "That time is not free.", 409);
        const staff = activeStaff(db);
        // the free list is not the lock; the chair is checked again in this same transaction
        if (isBusy(db, staff.id, new Date(match.start), new Date(match.end), now)) {
            throw new ApiError("taken", "That time has just been taken.", 409);
        }
        const reference = newReference(db);
        const holdExpires = new Date(now.getTime() + settingsLead(db).hold * 60000);
        const info = db.prepare(`
            INSERT INTO bookings (
                reference, customer_id, staff_id, start_at, end_at, status, note, source, hold_expires_at, created_at
            ) VALUES (?, NULL, ?, ?, ?, 'held', NULL, 'online', ?, ?)
        `).run(reference, staff.id, match.start, match.end, holdExpires.toISOString(), now.toISOString());
        for (const item of offered.items) {
            insertItem(db, info.lastInsertRowid, item.id, item.name, item.pricePence, item.durationMinutes);
        }
        return reference;
    });
    return run.immediate();
}

function confirmBooking(db, { reference, customer, now }) {
    const run = db.transaction(() => {
        const booking = db.prepare("SELECT * FROM bookings WHERE reference = ?").get(reference);
        if (!booking || booking.status !== "held") throw new ApiError("not_held", "That hold is no longer open.", 409);
        if (!booking.hold_expires_at || booking.hold_expires_at <= now.toISOString()) {
            throw new ApiError("expired", "That hold has expired. Choose the time again.", 409);
        }
        if (isBusy(db, booking.staff_id, new Date(booking.start_at), new Date(booking.end_at), now, booking.id)) {
            throw new ApiError("taken", "That time has just been taken.", 409);
        }
        const customerId = upsertCustomer(db, customer, now);
        db.prepare(`
            UPDATE bookings
            SET customer_id = ?, status = 'confirmed', note = ?, hold_expires_at = NULL
            WHERE id = ?
        `).run(customerId, customer.note, booking.id);
        return booking.id;
    });
    return run.immediate();
}

function cancelByCustomer(db, { reference, now }) {
    const booking = db.prepare("SELECT * FROM bookings WHERE reference = ?").get(reference);
    if (!booking) throw new ApiError("not_found", "Booking not found.", 404);
    const info = cancellationInfo(db, booking, now);
    if (!info.allowed) {
        const message = info.code === "too_late"
            ? "This is inside the cancellation window. Call the shop."
            : "This booking cannot be cancelled.";
        throw new ApiError(info.code, message, 409);
    }
    db.prepare("UPDATE bookings SET status = 'cancelled' WHERE id = ?").run(booking.id);
}

function rescheduleBooking(db, { reference, start, now, timeZone }) {
    const parsed = new Date(start);
    if (Number.isNaN(parsed.getTime())) throw new ApiError("invalid", "That time is not valid.", 400);
    const run = db.transaction(() => {
        const booking = hydrate(db, db.prepare("SELECT * FROM bookings WHERE reference = ?").get(reference));
        if (!booking) throw new ApiError("not_found", "Booking not found.", 404);
        const info = cancellationInfo(db, booking, now);
        if (!info.allowed) {
            const message = info.code === "too_late"
                ? "This is inside the cancellation window. Call the shop."
                : "This booking cannot be moved.";
            throw new ApiError(info.code, message, 409);
        }
        const ids = (booking.items || []).map((item) => item.service_option_id);
        if (!ids.length || ids.some((id) => id == null)) {
            throw new ApiError("invalid", "Call the shop to move this booking.", 400);
        }
        const local = displayWhen(parsed.toISOString(), timeZone);
        const offered = listSlots(db, {
            optionIds: ids,
            date: local.date,
            now,
            timeZone,
            ignoreId: booking.id,
        });
        const match = offered.slots.find((slot) => new Date(slot.start).getTime() === parsed.getTime());
        if (!match) throw new ApiError("unavailable", "That time is not free.", 409);
        if (isBusy(db, booking.staff_id, new Date(match.start), new Date(match.end), now, booking.id)) {
            throw new ApiError("taken", "That time has just been taken.", 409);
        }
        db.prepare("UPDATE bookings SET start_at = ?, end_at = ? WHERE id = ?").run(match.start, match.end, booking.id);
        for (const item of booking.items) {
            const price = priceForOption(db, item.service_option_id, local.date, timeZone);
            db.prepare("UPDATE booking_items SET price_pence = ? WHERE id = ?").run(price, item.id);
        }
        return booking.id;
    });
    return run.immediate();
}

// the reference is enough to cancel, so a phone number alone must not hand it out.
// the last name on the booking is the second thing only the customer knows.
function listByPhone(db, phone, now, lastName) {
    const digits = String(phone || "").replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 15) return null;
    const surname = typeof lastName === "string" ? lastName.trim() : "";
    if (surname.length < 1 || surname.length > 60) return null;
    return db.prepare(`
        SELECT b.* FROM bookings b
        JOIN customers c ON c.id = b.customer_id
        WHERE c.phone_digits = ? AND lower(c.last_name) = lower(?) AND b.status = 'confirmed' AND b.end_at > ?
        ORDER BY b.start_at
        LIMIT 20
    `).all(digits, surname, now.toISOString()).map((row) => hydrate(db, row));
}

// a phone booking is often a cut and a beard together, the same as an online visit
function createOwnerBooking(db, { optionId, optionIds, start, customer, source, now, timeZone }) {
    const ids = chosenIds({ optionId, optionIds });
    const parsed = new Date(start);
    if (Number.isNaN(parsed.getTime())) throw new ApiError("invalid", "That time is not valid.", 400);
    const run = db.transaction(() => {
        const local = displayWhen(parsed.toISOString(), timeZone);
        const offered = listSlots(db, { optionIds: ids, date: local.date, now, timeZone, includePast: true });
        const match = offered.slots.find((slot) => new Date(slot.start).getTime() === parsed.getTime());
        if (!match) throw new ApiError("unavailable", "That time is not free.", 409);
        const staff = activeStaff(db);
        // the free list is not the lock; the chair is checked again in this same transaction
        if (isBusy(db, staff.id, new Date(match.start), new Date(match.end), now)) {
            throw new ApiError("taken", "That time has just been taken.", 409);
        }
        const reference = newReference(db);
        const customerId = upsertCustomer(db, customer, now);
        const info = db.prepare(`
            INSERT INTO bookings (
                reference, customer_id, staff_id, start_at, end_at, status, note, source, hold_expires_at, created_at
            ) VALUES (?, ?, ?, ?, ?, 'confirmed', ?, ?, NULL, ?)
        `).run(reference, customerId, staff.id, match.start, match.end, customer.note, source, now.toISOString());
        if (ids.length === 1) {
            insertItem(db, info.lastInsertRowid, ids[0], itemName(offered.serviceName, offered.optionName), offered.pricePence, offered.durationMinutes);
        } else {
            for (const item of offered.items) {
                insertItem(db, info.lastInsertRowid, item.id, item.name, item.pricePence, item.durationMinutes);
            }
        }
        return Number(info.lastInsertRowid);
    });
    return run.immediate();
}

const OCCUPYING = ["confirmed", "completed", "no_show"];

function setStatus(db, id, status, now = new Date()) {
    const booking = db.prepare("SELECT * FROM bookings WHERE id = ?").get(id);
    if (!booking) throw new ApiError("not_found", "Booking not found.", 404);
    if (booking.status === "held" && status !== "cancelled") {
        throw new ApiError("bad_status", "Release the hold, or book it in with a name.", 409);
    }
    // a cancel frees the chair, so someone else may have that time by now
    if (booking.status === "cancelled" && OCCUPYING.includes(status)
        && isBusy(db, booking.staff_id, new Date(booking.start_at), new Date(booking.end_at), now, booking.id)) {
        throw new ApiError("taken", "That time has been booked since. Add a new booking instead.", 409);
    }
    db.prepare("UPDATE bookings SET status = ?, hold_expires_at = NULL WHERE id = ?").run(status, id);
}

// at the chair the customer pays what is left, and the cut is done
function settleBooking(db, { id, method, now, timeZone }) {
    const run = db.transaction(() => {
        const booking = getById(db, id);
        if (!booking) throw new ApiError("not_found", "Booking not found.", 404);
        if (booking.status !== "confirmed" && booking.status !== "completed") {
            throw new ApiError("bad_status", "Only a booked or finished cut can be paid.", 409);
        }
        const balance = (priceTotal(booking) || 0) - (booking.paidPence || 0);
        if (balance <= 0) throw new ApiError("paid", "This booking is already paid.", 409);
        // takings land on the appointment day, not the day the button was pressed
        const paidOn = displayWhen(booking.start_at, timeZone).date;
        db.prepare(`
            INSERT INTO payments (booking_id, paid_on, amount_pence, method, note, created_at)
            VALUES (?, ?, ?, ?, NULL, ?)
        `).run(booking.id, paidOn, balance, method, now.toISOString());
        db.prepare("UPDATE bookings SET status = 'completed' WHERE id = ?").run(booking.id);
        return balance;
    });
    return run.immediate();
}

function customerHistory(db, customerId, now) {
    if (!customerId) return null;
    const nowIso = now.toISOString();
    const counts = db.prepare(`
        SELECT
          SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS visits,
          SUM(CASE WHEN status = 'no_show' THEN 1 ELSE 0 END) AS noShows,
          SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
          SUM(CASE WHEN status = 'confirmed' AND start_at > ? THEN 1 ELSE 0 END) AS upcoming,
          MAX(CASE WHEN status = 'completed' THEN start_at END) AS lastVisit
        FROM bookings WHERE customer_id = ?
    `).get(nowIso, customerId);
    const spent = db.prepare(`
        SELECT COALESCE(SUM(p.amount_pence), 0) AS pence
        FROM payments p JOIN bookings b ON b.id = p.booking_id
        WHERE b.customer_id = ?
    `).get(customerId).pence;
    const recent = db.prepare(`
        SELECT * FROM bookings WHERE customer_id = ? AND status != 'held'
        ORDER BY start_at DESC LIMIT 6
    `).all(customerId).map((row) => hydrate(db, row));
    return {
        visits: counts.visits || 0,
        noShows: counts.noShows || 0,
        cancelled: counts.cancelled || 0,
        upcoming: counts.upcoming || 0,
        lastVisit: counts.lastVisit,
        spentPence: spent,
        recent,
    };
}

function setNote(db, id, note) {
    const booking = db.prepare("SELECT id FROM bookings WHERE id = ?").get(id);
    if (!booking) throw new ApiError("not_found", "Booking not found.", 404);
    db.prepare("UPDATE bookings SET note = ? WHERE id = ?").run(note, id);
}

function listDay(db, date, now, timeZone) {
    if (!isRealDate(date, timeZone)) throw new ApiError("invalid", "Use a real date in YYYY-MM-DD.", 400);
    const start = localToUtc(date, "00:00", timeZone);
    const end = localToUtc(addDays(date, 1), "00:00", timeZone);
    const nowIso = now.toISOString();
    const rows = db.prepare(`
        SELECT * FROM bookings
        WHERE start_at < ? AND end_at > ?
        ORDER BY start_at, id
    `).all(end.toISOString(), start.toISOString());
    const bookings = rows
        .filter((row) => row.status !== "held" || (row.hold_expires_at && row.hold_expires_at > nowIso))
        .map((row) => hydrate(db, row));
    const blocks = db.prepare(`
        SELECT * FROM blocked_time
        WHERE start_at < ? AND end_at > ?
        ORDER BY start_at, id
    `).all(end.toISOString(), start.toISOString());
    return { bookings, blocks };
}

function minutesOf(hhmm) {
    const [hour, minute] = String(hhmm).split(":").map(Number);
    return hour * 60 + minute;
}

function hhmm(minutes) {
    const hour = Math.floor(minutes / 60);
    const minute = minutes % 60;
    return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function chartTicks(axisStart, axisEnd) {
    const axisMinutes = axisEnd - axisStart;
    const ticks = [{ at: 0, label: hhmm(axisStart), edge: "start" }];
    // saturday opens at 07:40, so 08:00 would be drawn on top of that label
    const gap = 45;
    for (let minute = Math.ceil((axisStart + 1) / 60) * 60; minute < axisEnd; minute += 60) {
        if (minute - axisStart < gap || axisEnd - minute < gap) continue;
        ticks.push({ at: minute - axisStart, label: hhmm(minute), edge: "" });
    }
    ticks.push({ at: axisMinutes, label: hhmm(axisEnd), edge: "end" });
    return ticks;
}

// range is { from, to } as local dates. without it the chart is this week plus any day with a booking.
function chartModel(db, now, timeZone, range = null) {
    // one row per civil day. the offset is minutes after the earliest opening,
    // so 12:20 lines up on every date.
    const nowIso = now.toISOString();
    // const bookings = db.prepare(`
    //     SELECT * FROM bookings
    //     WHERE status != 'held' OR (hold_expires_at IS NOT NULL AND hold_expires_at > ?)
    //     ORDER BY start_at, id
    // `).all(nowIso).map((row) => hydrate(db, row));
    // const blocks = db.prepare("SELECT * FROM blocked_time ORDER BY start_at, id").all();
    // a paged chart only loads its own days, so years of imported history do not slow the page
    const lower = range ? localToUtc(range.from, "00:00", timeZone).toISOString() : "";
    const upper = range ? localToUtc(addDays(range.to, 1), "00:00", timeZone).toISOString() : "9999";
    const bookings = db.prepare(`
        SELECT * FROM bookings
        WHERE (status != 'held' OR (hold_expires_at IS NOT NULL AND hold_expires_at > ?))
          AND start_at >= ? AND start_at < ?
        ORDER BY start_at, id
    `).all(nowIso, lower, upper).map((row) => hydrate(db, row));
    const blocks = db.prepare("SELECT * FROM blocked_time WHERE start_at >= ? AND start_at < ? ORDER BY start_at, id").all(lower, upper);
    const hours = db.prepare("SELECT * FROM opening_hours").all();
    let axisStart = Infinity;
    let axisEnd = -Infinity;
    for (const row of hours) {
        if (row.closed || !row.opens_at || !row.closes_at) continue;
        axisStart = Math.min(axisStart, minutesOf(row.opens_at));
        axisEnd = Math.max(axisEnd, minutesOf(row.closes_at));
    }
    const bars = [];
    for (const booking of bookings) {
        const when = displayWhen(booking.start_at, timeZone);
        const end = displayWhen(booking.end_at, timeZone);
        const startMin = minutesOf(when.time);
        const span = Math.max(1, Math.round((new Date(booking.end_at) - new Date(booking.start_at)) / 60000));
        const who = booking.customer
            ? `${booking.customer.first_name} ${booking.customer.last_name}`
            : "Hold";
        bars.push({
            date: when.date,
            kind: "booking",
            status: booking.status,
            service: barService(booking),
            startMin,
            span,
            who,
            label: `${when.time} ${who}`,
            title: `${when.time}–${end.time} ${serviceLabel(booking) || "Booking"}`,
            href: `/admin/bookings/${booking.id}`,
        });
        axisStart = Math.min(axisStart, startMin);
        axisEnd = Math.max(axisEnd, startMin + span);
    }
    for (const block of blocks) {
        const when = displayWhen(block.start_at, timeZone);
        const end = displayWhen(block.end_at, timeZone);
        const startMin = minutesOf(when.time);
        const span = Math.max(1, Math.round((new Date(block.end_at) - new Date(block.start_at)) / 60000));
        const reason = block.reason || "Blocked";
        bars.push({
            date: when.date,
            kind: "block",
            status: "block",
            startMin,
            span,
            who: reason,
            label: `${when.time} ${reason}`,
            title: `${when.time}–${end.time} ${reason}`,
            href: `/admin?date=${when.date}`,
        });
        axisStart = Math.min(axisStart, startMin);
        axisEnd = Math.max(axisEnd, startMin + span);
    }
    if (!Number.isFinite(axisStart) || !Number.isFinite(axisEnd) || axisEnd <= axisStart) {
        axisStart = 7 * 60 + 40;
        axisEnd = 18 * 60;
    }
    const axisMinutes = axisEnd - axisStart;
    const ticks = chartTicks(axisStart, axisEnd);
    // always the Monday to Sunday around today, then any booking that falls outside that week
    const today = todayInZone(now, timeZone);
    let from = range ? range.from : mondayOf(today, timeZone);
    let to = range ? range.to : addDays(from, 6);
    for (const bar of bars) {
        if (range) break;
        if (bar.date < from) from = bar.date;
        if (bar.date > to) to = bar.date;
    }
    const dates = [];
    let cursor = from;
    let guard = 0;
    while (cursor <= to && guard < 1000) {
        dates.push(cursor);
        cursor = addDays(cursor, 1);
        guard += 1;
    }
    const seen = new Set(dates);
    for (const bar of bars) {
        if (!seen.has(bar.date)) {
            dates.push(bar.date);
            seen.add(bar.date);
        }
    }
    dates.sort();
    const byDate = new Map();
    for (const bar of bars) {
        const list = byDate.get(bar.date) || [];
        list.push({
            kind: bar.kind,
            status: bar.status,
            service: bar.service || "",
            start: bar.startMin - axisStart,
            span: bar.span,
            who: bar.who || "",
            label: bar.label,
            title: bar.title,
            href: bar.href,
        });
        byDate.set(bar.date, list);
    }
    const hourByWeekday = new Map(hours.map((row) => [row.weekday, row]));
    const days = dates.map((date) => {
        const row = hourByWeekday.get(weekdayNumber(date, timeZone));
        const closed = !row || Boolean(row.closed);
        const gaps = [];
        if (closed) {
            gaps.push({ start: 0, span: axisMinutes });
        } else {
            const open = minutesOf(row.opens_at);
            const close = minutesOf(row.closes_at);
            if (open > axisStart) gaps.push({ start: 0, span: open - axisStart });
            if (close < axisEnd) gaps.push({ start: close - axisStart, span: axisEnd - close });
        }
        const dayBars = byDate.get(date) || [];
        dayBars.sort((a, b) => a.start - b.start);
        return {
            date,
            label: shortDate(date, timeZone),
            closed,
            today: date === today,
            weekStart: weekdayNumber(date, timeZone) === 1,
            count: dayBars.filter((bar) => bar.kind === "booking" && bar.status !== "cancelled").length,
            gaps,
            bars: dayBars,
        };
    });
    // the line for the present moment, only while today is on screen and inside the axis
    const nowLocal = displayWhen(nowIso, timeZone);
    const nowMin = minutesOf(nowLocal.time) - axisStart;
    const nowAt = days.some((day) => day.today) && nowMin >= 0 && nowMin <= axisMinutes ? nowMin : null;
    return {
        axisStart,
        axisEnd,
        axisMinutes,
        grid: (60 - (axisStart % 60)) % 60,
        ticks,
        from,
        to,
        nowAt,
        fromLabel: displayDate(from, timeZone),
        toLabel: displayDate(to, timeZone),
        bookingCount: bookings.length,
        days,
    };
}

function listBetween(db, from, to, timeZone) {
    const start = localToUtc(from, "00:00", timeZone);
    const end = localToUtc(addDays(to, 1), "00:00", timeZone);
    return db.prepare(`
        SELECT * FROM bookings
        WHERE start_at >= ? AND start_at < ? AND status != 'held'
        ORDER BY start_at, id
    `).all(start.toISOString(), end.toISOString()).map((row) => hydrate(db, row));
}

function bookedBetween(db, staffId, startAt, endAt, now) {
    return db.prepare(`
        SELECT COUNT(*) AS n FROM bookings
        WHERE staff_id = ? AND start_at < ? AND end_at > ?
          AND (status IN ('confirmed', 'completed', 'no_show') OR (status = 'held' AND hold_expires_at > ?))
    `).get(staffId, endAt.toISOString(), startAt.toISOString(), now.toISOString()).n;
}

function createBlock(db, { date, start, end, reason, now, timeZone }) {
    if (!isRealDate(date, timeZone)) throw new ApiError("invalid", "Use a real date in YYYY-MM-DD.", 400);
    const startAt = localToUtc(date, start, timeZone);
    const endAt = localToUtc(date, end, timeZone);
    if (endAt <= startAt) throw new ApiError("invalid", "The end is not after the start.", 400);
    const staff = activeStaff(db);
    // a block hides the time from new customers. it must not hide someone already booked into it.
    if (bookedBetween(db, staff.id, startAt, endAt, now)) {
        throw new ApiError("booked", "That time has a booking. Move or cancel it first.", 409);
    }
    const info = db.prepare(`
        INSERT INTO blocked_time (staff_id, start_at, end_at, reason, created_at)
        VALUES (?, ?, ?, ?, ?)
    `).run(staff.id, startAt.toISOString(), endAt.toISOString(), reason, now.toISOString());
    return Number(info.lastInsertRowid);
}

// a holiday is one block per open day, so the diary, the chart and the public times all see it
function closeDays(db, { from, to, reason, now, timeZone }) {
    if (!isRealDate(from, timeZone) || !isRealDate(to, timeZone)) {
        throw new ApiError("invalid", "Use real dates in YYYY-MM-DD.", 400);
    }
    if (from > to) throw new ApiError("invalid", "The first day is after the last day.", 400);
    const run = db.transaction(() => {
        const staff = activeStaff(db);
        const days = [];
        let cursor = from;
        for (let i = 0; cursor <= to; i += 1) {
            if (i >= 62) throw new ApiError("invalid", "Close two months or less at a time.", 400);
            const hours = db.prepare("SELECT * FROM opening_hours WHERE weekday = ?").get(weekdayNumber(cursor, timeZone));
            if (hours && !hours.closed && hours.opens_at && hours.closes_at) {
                const startAt = localToUtc(cursor, hours.opens_at, timeZone);
                const endAt = localToUtc(cursor, hours.closes_at, timeZone);
                if (bookedBetween(db, staff.id, startAt, endAt, now)) {
                    throw new ApiError("booked", `${displayDate(cursor, timeZone)} has a booking. Move or cancel it first.`, 409);
                }
                days.push({ startAt, endAt });
            }
            cursor = addDays(cursor, 1);
        }
        const insert = db.prepare(`
            INSERT INTO blocked_time (staff_id, start_at, end_at, reason, created_at)
            VALUES (?, ?, ?, ?, ?)
        `);
        for (const day of days) {
            insert.run(staff.id, day.startAt.toISOString(), day.endAt.toISOString(), reason, now.toISOString());
        }
        return days.length;
    });
    return run.immediate();
}

function deleteBlock(db, id) {
    const info = db.prepare("DELETE FROM blocked_time WHERE id = ?").run(id);
    if (info.changes !== 1) throw new ApiError("not_found", "That block was not found.", 404);
}

function field(line, index, name) {
    const value = line[index[name]];
    return value == null ? "" : String(value).trim();
}

function importOne(db, line, index, now, timeZone) {
    const run = db.transaction(() => {
        const stamp = field(line, index, "start_local");
        const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})$/.exec(stamp);
        if (!match || !isRealDate(match[1], timeZone)) {
            throw new ApiError("invalid", "This row has a start time the diary cannot read.", 400);
        }
        const serviceName = field(line, index, "service_name");
        const optionName = field(line, index, "option_name");
        const service = serviceName
            ? db.prepare("SELECT * FROM services WHERE lower(name) = lower(?) AND active = 1").get(serviceName)
            : null;
        let option = null;
        if (service) {
            if (optionName) {
                option = db.prepare(`
                    SELECT * FROM service_options
                    WHERE service_id = ? AND lower(name) = lower(?) AND active = 1
                `).get(service.id, optionName);
            } else {
                const options = db.prepare("SELECT * FROM service_options WHERE service_id = ? AND active = 1").all(service.id);
                if (options.length === 1) option = options[0];
            }
        }
        let duration = field(line, index, "duration_minutes");
        duration = duration === "" ? null : Number(duration);
        if (duration == null && option) duration = option.duration_minutes;
        if (!Number.isInteger(duration) || duration < 5 || duration > 480) {
            throw new ApiError("invalid", "This row needs a duration, or a known menu name.", 400);
        }
        let price = field(line, index, "price_pence");
        price = price === "" ? null : Number(price);
        if (price == null && option) price = priceForOption(db, option.id, match[1], timeZone);
        if (!Number.isInteger(price) || price < 0 || price > 10000000) {
            throw new ApiError("invalid", "This row needs a price, or a known menu name.", 400);
        }
        const customer = readCustomer({
            firstName: field(line, index, "first_name"),
            lastName: field(line, index, "last_name"),
            phone: field(line, index, "phone"),
            email: field(line, index, "email"),
            note: field(line, index, "note"),
        });
        if (!customer) throw new ApiError("invalid", "This row needs a name and a phone number.", 400);
        const startAt = localToUtc(match[1], match[2], timeZone);
        const endAt = new Date(startAt.getTime() + duration * 60000);
        const staff = activeStaff(db);
        if (isBusy(db, staff.id, startAt, endAt, now, null)) {
            throw new ApiError("unavailable", "This row overlaps a booking.", 409);
        }
        const reference = newReference(db);
        const customerId = upsertCustomer(db, customer, now);
        const name = option && service ? itemName(service.name, option.name) : itemName(serviceName || "Booking", optionName || "Imported");
        const info = db.prepare(`
            INSERT INTO bookings (
                reference, customer_id, staff_id, start_at, end_at, status, note, source, hold_expires_at, created_at
            ) VALUES (?, ?, ?, ?, ?, 'confirmed', ?, 'import', NULL, ?)
        `).run(reference, customerId, staff.id, startAt.toISOString(), endAt.toISOString(), customer.note, now.toISOString());
        insertItem(db, info.lastInsertRowid, option ? option.id : null, name, price, duration);
        return reference;
    });
    return run.immediate();
}

function importBookings(db, text, now, timeZone) {
    const table = parseCsv(text);
    if (table.length < 2) throw new ApiError("invalid", "Add a header and at least one booking.", 400);
    const header = table[0].map((item) => item.trim());
    const required = ["start_local", "duration_minutes", "service_name", "option_name", "price_pence", "first_name", "last_name", "phone", "email", "note"];
    for (const name of required) {
        if (!header.includes(name)) throw new ApiError("invalid", `The header needs a ${name} column.`, 400);
    }
    if (table.length - 1 > 500) throw new ApiError("invalid", "Import 500 bookings or fewer at a time.", 400);
    const index = Object.fromEntries(header.map((name, position) => [name, position]));
    const references = [];
    const failed = [];
    for (let row = 1; row < table.length; row += 1) {
        try {
            references.push(importOne(db, table[row], index, now, timeZone));
        } catch (err) {
            if (!(err instanceof ApiError)) throw err;
            failed.push({ line: row + 1, message: err.message });
        }
    }
    return { imported: references.length, references, failed };
}

function presentPublic(db, booking, now, timeZone) {
    const when = displayWhen(booking.start_at, timeZone);
    const end = displayWhen(booking.end_at, timeZone);
    const { lead } = settingsLead(db);
    const deadline = new Date(new Date(booking.start_at).getTime() - lead * 60000);
    const deadlineWhen = displayWhen(deadline.toISOString(), timeZone);
    const cancel = booking.status === "confirmed"
        ? cancellationInfo(db, booking, now)
        : { allowed: false, code: "bad_status" };
    return {
        reference: booking.reference,
        status: booking.status,
        start: booking.start_at,
        end: booking.end_at,
        date: when.date,
        time: when.time,
        endTime: end.time,
        dateLabel: when.dateLabel,
        service: serviceLabel(booking),
        services: (booking.items || []).map((item) => ({ name: item.name, pricePence: item.price_pence })),
        pricePence: priceTotal(booking),
        staffName: staffName(db, booking.staff_id),
        firstName: booking.customer ? booking.customer.first_name : null,
        note: booking.note,
        holdExpiresAt: booking.hold_expires_at,
        cancellation: {
            allowed: Boolean(cancel.allowed),
            deadline: deadline.toISOString(),
            deadlineLabel: `${deadlineWhen.time} on ${deadlineWhen.dateLabel}`,
            leadMinutes: lead,
        },
    };
}

function presentAdmin(booking, timeZone) {
    const when = displayWhen(booking.start_at, timeZone);
    const end = displayWhen(booking.end_at, timeZone);
    return {
        id: booking.id,
        reference: booking.reference,
        status: booking.status,
        source: booking.source,
        start: booking.start_at,
        end: booking.end_at,
        date: when.date,
        time: when.time,
        endTime: end.time,
        dateLabel: when.dateLabel,
        service: serviceLabel(booking),
        pricePence: priceTotal(booking),
        paidPence: booking.paidPence,
        note: booking.note,
        holdExpiresAt: booking.hold_expires_at,
        customer: booking.customer
            ? {
                firstName: booking.customer.first_name,
                lastName: booking.customer.last_name,
                phone: booking.customer.phone,
                email: booking.customer.email,
            }
            : null,
    };
}

module.exports = {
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
    listBetween,
    chartModel,
    createBlock,
    closeDays,
    deleteBlock,
    importBookings,
    cancellationInfo,
    presentPublic,
    presentAdmin,
};
