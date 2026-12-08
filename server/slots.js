"use strict";

const { ApiError } = require("./errors");
const { localToUtc, weekdayNumber, isRealDate, todayInZone, addDays } = require("./time");

function toMinutes(value) {
    const [hour, minute] = value.split(":").map(Number);
    return hour * 60 + minute;
}

function fromMinutes(minutes) {
    const hour = Math.floor(minutes / 60);
    const minute = minutes % 60;
    return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

// the public calendar and the booking checks share one limit, so a typed url cannot book past it
function bookingHorizonDays() {
    const days = Number(process.env.BOOKING_HORIZON_DAYS || 92);
    return Number.isInteger(days) && days >= 1 && days <= 366 ? days : 92;
}

function lastBookableDate(now, timeZone) {
    return addDays(todayInZone(now, timeZone), bookingHorizonDays() - 1);
}

function activeStaff(db) {
    const staff = db.prepare("SELECT * FROM staff WHERE active = 1 ORDER BY id LIMIT 1").get();
    if (!staff) throw new ApiError("setup", "No barber is set up.", 500);
    return staff;
}

// saturday price follows the appointment date so a customer cannot pick the weekday price on a saturday
function priceForOption(db, optionId, dateStr, timeZone) {
    const option = db.prepare("SELECT * FROM service_options WHERE id = ?").get(optionId);
    if (!option) return null;
    if (weekdayNumber(dateStr, timeZone) === 6 && option.saturday_price_pence != null) {
        return option.saturday_price_pence;
    }
    return option.price_pence;
}

// completed and no-show still occupy the chair. cancel is the status that frees it.
function isBusy(db, staffId, start, end, now, ignoreId) {
    const params = [staffId, end.toISOString(), start.toISOString(), now.toISOString()];
    let sql = `
        SELECT id FROM bookings
        WHERE staff_id = ?
          AND start_at < ?
          AND end_at > ?
          AND (
            status IN ('confirmed', 'completed', 'no_show')
            OR (status = 'held' AND hold_expires_at > ?)
          )
    `;
    if (ignoreId != null) {
        sql += " AND id != ?";
        params.push(ignoreId);
    }
    sql += " LIMIT 1";
    if (db.prepare(sql).get(...params)) return true;
    const block = db.prepare(`
        SELECT id FROM blocked_time
        WHERE staff_id = ? AND start_at < ? AND end_at > ?
        LIMIT 1
    `).get(staffId, end.toISOString(), start.toISOString());
    return Boolean(block);
}

// a holiday is a block from opening to closing, and customers should read it as closed, not full
function dayClosure(db, date, timeZone) {
    const hours = db.prepare("SELECT * FROM opening_hours WHERE weekday = ?").get(weekdayNumber(date, timeZone));
    if (!hours || hours.closed || !hours.opens_at || !hours.closes_at) return null;
    const row = db.prepare(`
        SELECT reason FROM blocked_time
        WHERE start_at <= ? AND end_at >= ?
        ORDER BY id LIMIT 1
    `).get(localToUtc(date, hours.opens_at, timeZone).toISOString(), localToUtc(date, hours.closes_at, timeZone).toISOString());
    return row ? { reason: row.reason || "" } : null;
}

function loadVisit(db, optionIds, dateStr, timeZone) {
    if (!Array.isArray(optionIds) || optionIds.length < 1 || optionIds.length > 4) {
        throw new ApiError("invalid", "Choose one to four services.", 400);
    }
    if (new Set(optionIds).size !== optionIds.length) {
        throw new ApiError("invalid", "That service is already on this visit.", 400);
    }
    const items = optionIds.map((id) => {
        const option = db.prepare(`
            SELECT o.*, s.name AS service_name
            FROM service_options o
            JOIN services s ON s.id = o.service_id
            WHERE o.id = ? AND o.active = 1 AND s.active = 1
        `).get(id);
        if (!option) throw new ApiError("not_found", "That service was not found.", 404);
        return {
            id: option.id,
            serviceName: option.service_name,
            optionName: option.name,
            name: `${option.service_name} · ${option.name}`,
            durationMinutes: option.duration_minutes,
            pricePence: priceForOption(db, option.id, dateStr, timeZone),
        };
    });
    return {
        items,
        durationMinutes: items.reduce((sum, item) => sum + item.durationMinutes, 0),
        pricePence: items.reduce((sum, item) => sum + item.pricePence, 0),
        serviceName: items.map((item) => item.serviceName).join(" + "),
        optionName: items.map((item) => item.optionName).join(" + "),
    };
}

function listSlots(db, { optionId, optionIds, date, now, timeZone, includePast = false, ignoreId = null }) {
    if (!isRealDate(date, timeZone)) {
        throw new ApiError("invalid", "Use a real date in YYYY-MM-DD.", 400);
    }
    const ids = Array.isArray(optionIds) && optionIds.length ? optionIds : [optionId];
    const visit = loadVisit(db, ids, date, timeZone);
    const settings = db.prepare("SELECT slot_minutes FROM settings WHERE id = 1").get();
    const hours = db.prepare("SELECT * FROM opening_hours WHERE weekday = ?").get(weekdayNumber(date, timeZone));
    const result = {
        closed: false,
        message: null,
        pricePence: visit.pricePence,
        durationMinutes: visit.durationMinutes,
        serviceName: visit.serviceName,
        optionName: visit.optionName,
        items: visit.items,
        slots: [],
        // taken stays off the free list so an older client cannot treat it as bookable
        taken: [],
    };
    if (!hours || hours.closed || !hours.opens_at || !hours.closes_at) {
        return { ...result, closed: true, message: "Closed" };
    }
    const closure = dayClosure(db, date, timeZone);
    if (closure) {
        return { ...result, closed: true, message: closure.reason ? `Closed: ${closure.reason}` : "Closed" };
    }
    if (!includePast && date < todayInZone(now, timeZone)) {
        return { ...result, message: "That day has passed." };
    }
    if (!includePast && date > lastBookableDate(now, timeZone)) {
        return { ...result, message: "That day is not open for booking yet." };
    }

    const staff = activeStaff(db);
    const openMinutes = toMinutes(hours.opens_at);
    const closeMinutes = toMinutes(hours.closes_at);
    const slots = [];
    const taken = [];
    for (let minute = openMinutes; minute + visit.durationMinutes <= closeMinutes; minute += settings.slot_minutes) {
        const label = fromMinutes(minute);
        const start = localToUtc(date, label, timeZone);
        const end = new Date(start.getTime() + visit.durationMinutes * 60000);
        if (!includePast && start <= now) continue;
        const entry = { start: start.toISOString(), end: end.toISOString(), label };
        // a busy chair is returned separately so the page can show it without making it a control
        if (isBusy(db, staff.id, start, end, now, ignoreId)) {
            taken.push(entry);
            continue;
        }
        slots.push(entry);
    }
    if (slots.length === 0) result.message = "No times left that day.";
    return { ...result, slots, taken };
}

module.exports = { priceForOption, loadVisit, listSlots, isBusy, activeStaff, dayClosure, lastBookableDate };
