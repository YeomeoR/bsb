"use strict";

const { isRealDate } = require("./time");
const { ApiError } = require("./errors");

function clean(value, min, max) {
    if (typeof value !== "string") return null;
    const text = value.trim();
    if (text.length < min || text.length > max) return null;
    if (/[\u0000-\u001F\u007F]/.test(text)) return null;
    return text;
}

function idValue(value) {
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 1) return value;
    if (typeof value === "string" && /^\d+$/.test(value)) {
        const number = Number(value);
        if (Number.isSafeInteger(number) && number >= 1) return number;
    }
    return null;
}

function penceFromApi(value) {
    if (!Number.isInteger(value) || value < 1 || value > 10000000) return null;
    return value;
}

function penceFromPounds(input) {
    const text = String(input ?? "").trim().replace(/^£/, "");
    if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
    const [whole, fraction = ""] = text.split(".");
    const pence = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
    if (!Number.isSafeInteger(pence) || pence < 1 || pence > 10000000) return null;
    return pence;
}

function readCustomer(body) {
    const source = body || {};
    const firstName = clean(source.firstName, 1, 60);
    const lastName = clean(source.lastName, 1, 60);
    const phone = clean(source.phone, 1, 30);
    if (!firstName || !lastName || !phone) return null;
    const digits = phone.replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 15) return null;
    let email = null;
    if (source.email != null && String(source.email).trim() !== "") {
        email = clean(String(source.email), 3, 120);
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
    }
    let note = null;
    if (source.note != null && String(source.note).trim() !== "") {
        note = clean(String(source.note), 1, 500);
        if (!note) return null;
    }
    return { firstName, lastName, phone, email, note };
}

function readRange(from, to, timeZone) {
    if (typeof from !== "string" || typeof to !== "string" || !isRealDate(from, timeZone) || !isRealDate(to, timeZone)) {
        throw new ApiError("invalid", "Use real dates in YYYY-MM-DD.", 400);
    }
    if (from > to) throw new ApiError("invalid", "The start date is after the end date.", 400);
    const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000;
    if (days > 366) throw new ApiError("invalid", "Choose a range of a year or less.", 400);
    return { from, to };
}

function readDate(value, timeZone) {
    if (typeof value !== "string" || !isRealDate(value, timeZone)) return null;
    return value;
}

function readTime(value) {
    if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
    return value;
}

function readMethod(value) {
    if (value === "cash" || value === "card" || value === "other") return value;
    return null;
}

function readStatus(value) {
    if (value === "confirmed" || value === "completed" || value === "cancelled" || value === "no_show") return value;
    return null;
}

function readSource(value) {
    if (value === "walk_in" || value === "phone") return value;
    return null;
}

function readNtfyTopic(value) {
    if (value == null || String(value).trim() === "") return "";
    const topic = String(value).trim();
    // a short name on the public server can be subscribed to by anyone
    if (!/^[A-Za-z0-9_-]{12,64}$/.test(topic)) return null;
    return topic;
}

function readNtfyServer(value) {
    if (value == null || String(value).trim() === "") return "https://ntfy.sh";
    const server = String(value).trim().replace(/\/$/, "");
    if (/^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(server)) return server;
    // a shop server on this machine is allowed. other http hosts are not.
    if (/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/.test(server)) return server;
    return null;
}

function readEmail(value) {
    if (value == null || String(value).trim() === "") return "";
    const email = clean(String(value), 3, 120);
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
    return email;
}

function readResetToken(value) {
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]{40,80}$/.test(value)) return null;
    return value;
}

function normaliseReference(value) {
    if (typeof value !== "string") return null;
    const reference = value.trim().toLowerCase().replace(/[\s-]/g, "");
    if (!/^[a-f0-9]{16}$/.test(reference)) return null;
    return reference;
}

module.exports = {
    clean,
    idValue,
    penceFromApi,
    penceFromPounds,
    readCustomer,
    readRange,
    readDate,
    readTime,
    readMethod,
    readStatus,
    readSource,
    readEmail,
    readNtfyTopic,
    readNtfyServer,
    readResetToken,
    normaliseReference,
};
