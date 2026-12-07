"use strict";

// shop wall-clock times are Europe/London. the database stores UTC so overlap checks
// do not follow the clock of whichever machine runs the process.

const WEEKDAY_INDEX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function partsInZone(date, timeZone) {
    const fmt = new Intl.DateTimeFormat("en-GB", {
        timeZone,
        weekday: "short",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
    });
    const bag = {};
    for (const part of fmt.formatToParts(date)) {
        if (part.type !== "literal") bag[part.type] = part.value;
    }
    if (bag.hour === "24") bag.hour = "00";
    return bag;
}

function localToUtc(dateStr, timeStr, timeZone) {
    const [year, month, day] = dateStr.split("-").map(Number);
    const [hour, minute] = timeStr.split(":").map(Number);
    let guess = Date.UTC(year, month - 1, day, hour, minute, 0);
    for (let i = 0; i < 4; i += 1) {
        const got = partsInZone(new Date(guess), timeZone);
        const asUtc = Date.UTC(
            Number(got.year),
            Number(got.month) - 1,
            Number(got.day),
            Number(got.hour),
            Number(got.minute),
            Number(got.second)
        );
        const want = Date.UTC(year, month - 1, day, hour, minute, 0);
        const delta = want - asUtc;
        if (delta === 0) return new Date(guess);
        guess += delta;
    }
    return new Date(guess);
}

function formatLocal(date, timeZone) {
    const parts = partsInZone(date, timeZone);
    return {
        date: `${parts.year}-${parts.month}-${parts.day}`,
        time: `${parts.hour}:${parts.minute}`,
        weekday: parts.weekday,
    };
}

function weekdayNumber(dateStr, timeZone) {
    const parts = partsInZone(localToUtc(dateStr, "12:00", timeZone), timeZone);
    const number = WEEKDAY_INDEX[parts.weekday];
    if (number == null) throw new Error(`unknown weekday ${parts.weekday}`);
    return number;
}

function addDays(dateStr, days) {
    const [year, month, day] = dateStr.split("-").map(Number);
    const shifted = new Date(Date.UTC(year, month - 1, day + days));
    const yyyy = shifted.getUTCFullYear();
    const mm = String(shifted.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(shifted.getUTCDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
}

function todayInZone(now, timeZone) {
    return formatLocal(now, timeZone).date;
}

function isRealDate(dateStr, timeZone) {
    if (typeof dateStr !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
    const [, month, day] = dateStr.split("-").map(Number);
    if (month < 1 || month > 12 || day < 1 || day > 31) return false;
    return formatLocal(localToUtc(dateStr, "12:00", timeZone), timeZone).date === dateStr;
}

function mondayOf(dateStr, timeZone) {
    const weekday = weekdayNumber(dateStr, timeZone);
    const delta = weekday === 0 ? -6 : 1 - weekday;
    return addDays(dateStr, delta);
}

function monthToDate(now, timeZone) {
    const today = todayInZone(now, timeZone);
    return { from: `${today.slice(0, 7)}-01`, to: today };
}

module.exports = {
    localToUtc,
    formatLocal,
    weekdayNumber,
    addDays,
    todayInZone,
    isRealDate,
    mondayOf,
    monthToDate,
};
