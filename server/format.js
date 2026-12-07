"use strict";

const { weekdayNumber, formatLocal } = require("./time");

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatPounds(pence) {
    const amount = Number(pence) || 0;
    const sign = amount < 0 ? "-" : "";
    const abs = Math.abs(amount);
    return `${sign}£${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

function gbpNumber(pence) {
    const amount = Number(pence) || 0;
    const sign = amount < 0 ? "-" : "";
    const abs = Math.abs(amount);
    return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

function displayDate(dateStr, timeZone) {
    const [, month, day] = dateStr.split("-");
    const weekday = weekdayNumber(dateStr, timeZone);
    return `${DAYS[weekday]} ${Number(day)} ${MONTHS[Number(month) - 1]} ${dateStr.slice(0, 4)}`;
}

function shortDate(dateStr, timeZone) {
    const [, month, day] = dateStr.split("-");
    const weekday = weekdayNumber(dateStr, timeZone);
    return `${DAYS[weekday].slice(0, 3)} ${Number(day)} ${MONTHS[Number(month) - 1]}`;
}

function displayWhen(iso, timeZone) {
    const local = formatLocal(new Date(iso), timeZone);
    return {
        date: local.date,
        time: local.time,
        dateLabel: displayDate(local.date, timeZone),
    };
}

function durationLabel(minutes) {
    if (minutes === 60) return "1 hour";
    return `${minutes} min`;
}

function leadLabel(minutes) {
    if (minutes % 60 === 0) {
        const hours = minutes / 60;
        return hours === 1 ? "1 hour" : `${hours} hours`;
    }
    return `${minutes} minutes`;
}

module.exports = {
    DAYS,
    formatPounds,
    gbpNumber,
    displayDate,
    shortDate,
    displayWhen,
    durationLabel,
    leadLabel,
};
