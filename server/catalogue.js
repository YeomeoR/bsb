"use strict";

const { weekdayNumber, todayInZone, localToUtc, addDays } = require("./time");
const { DAYS, displayDate } = require("./format");

function getSettings(db) {
    return db.prepare("SELECT * FROM settings WHERE id = 1").get();
}

function listServices(db) {
    const services = db.prepare("SELECT * FROM services WHERE active = 1 ORDER BY sort_order, id").all();
    const options = db.prepare("SELECT * FROM service_options WHERE active = 1 ORDER BY sort_order, id").all();
    return services.map((service) => ({
        id: service.id,
        name: service.name,
        description: service.description,
        options: options
            .filter((option) => option.service_id === service.id)
            .map((option) => ({
                id: option.id,
                name: option.name,
                heads: option.heads,
                durationMinutes: option.duration_minutes,
                pricePence: option.price_pence,
                saturdayPricePence: option.saturday_price_pence,
            })),
    }));
}

function getOption(db, optionId) {
    return db.prepare(`
        SELECT o.*, s.name AS service_name
        FROM service_options o
        JOIN services s ON s.id = o.service_id
        WHERE o.id = ? AND o.active = 1 AND s.active = 1
    `).get(optionId);
}

function nextOpening(db, now, timeZone) {
    const today = todayInZone(now, timeZone);
    for (let i = 0; i < 8; i += 1) {
        const date = addDays(today, i);
        const hours = db.prepare("SELECT * FROM opening_hours WHERE weekday = ?").get(weekdayNumber(date, timeZone));
        if (!hours || hours.closed || !hours.opens_at || !hours.closes_at) continue;
        const opens = localToUtc(date, hours.opens_at, timeZone);
        const closes = localToUtc(date, hours.closes_at, timeZone);
        if (now >= closes) continue;
        return {
            date,
            opensAt: hours.opens_at,
            closesAt: hours.closes_at,
            openNow: now >= opens,
        };
    }
    return null;
}

function openingLine(db, now) {
    const settings = getSettings(db);
    const next = nextOpening(db, now, settings.timezone);
    if (!next) return "Closed.";
    if (next.openNow) return `Open now, until ${next.closesAt}.`;
    const today = todayInZone(now, settings.timezone);
    if (next.date === today) return `Opens today at ${next.opensAt}.`;
    return `Closed now. Opens ${displayDate(next.date, settings.timezone)} at ${next.opensAt}.`;
}

function shopView(db, now) {
    const settings = getSettings(db);
    const hours = db.prepare("SELECT * FROM opening_hours ORDER BY weekday").all().map((row) => ({
        weekday: row.weekday,
        name: DAYS[row.weekday],
        closed: Boolean(row.closed),
        opensAt: row.opens_at,
        closesAt: row.closes_at,
    }));
    return {
        name: settings.shop_name,
        address: settings.address,
        phone: settings.phone,
        email: settings.email,
        timezone: settings.timezone,
        cancellationLeadMinutes: settings.cancellation_lead_minutes,
        holdMinutes: settings.hold_minutes,
        payAtShop: true,
        saturdayRule: "On Saturday every haircut is £17 a head. Beard trims stay £10.",
        openingLine: openingLine(db, now),
        nextOpening: nextOpening(db, now, settings.timezone),
        hours,
    };
}

module.exports = { getSettings, listServices, getOption, shopView, openingLine };
