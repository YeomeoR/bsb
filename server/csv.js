"use strict";

const { ApiError } = require("./errors");
const { gbpNumber, displayWhen } = require("./format");

const TEMPLATE = "start_local,duration_minutes,service_name,option_name,price_pence,first_name,last_name,phone,email,note\r\n";

function cell(value) {
    const text = value == null ? "" : String(value);
    if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
    return text;
}

function toCsv(headers, rows) {
    const lines = [headers.map(cell).join(",")];
    for (const row of rows) lines.push(row.map(cell).join(","));
    return `${lines.join("\r\n")}\r\n`;
}

function parseCsv(text) {
    if (typeof text !== "string") throw new ApiError("invalid", "The CSV is empty.", 400);
    const source = text.replace(/^\uFEFF/, "");
    const rows = [];
    let row = [];
    let value = "";
    let quoted = false;
    for (let i = 0; i < source.length; i += 1) {
        const char = source[i];
        if (quoted) {
            if (char === '"') {
                if (source[i + 1] === '"') {
                    value += '"';
                    i += 1;
                } else {
                    quoted = false;
                }
            } else {
                value += char;
            }
        } else if (char === '"') {
            quoted = true;
        } else if (char === ",") {
            row.push(value);
            value = "";
        } else if (char === "\n") {
            row.push(value);
            rows.push(row);
            row = [];
            value = "";
        } else if (char !== "\r") {
            value += char;
        }
    }
    if (quoted) throw new ApiError("invalid", "The CSV has an unfinished quote.", 400);
    if (value.length > 0 || row.length > 0) {
        row.push(value);
        rows.push(row);
    }
    return rows.filter((line) => line.some((item) => String(item).trim() !== ""));
}

function bookingsCsv(bookings, timeZone) {
    const rows = bookings.map((booking) => {
        const when = displayWhen(booking.start_at, timeZone);
        const end = displayWhen(booking.end_at, timeZone);
        return [
            booking.reference,
            when.date,
            when.time,
            end.time,
            booking.status,
            booking.source,
            booking.customer ? booking.customer.first_name : "",
            booking.customer ? booking.customer.last_name : "",
            booking.customer ? booking.customer.phone : "",
            booking.customer ? booking.customer.email || "" : "",
            booking.item ? booking.item.name : "",
            gbpNumber(booking.item ? booking.item.price_pence : 0),
            gbpNumber(booking.paidPence || 0),
            booking.note || "",
        ];
    });
    return toCsv(
        ["reference", "date", "time", "end_time", "status", "source", "first_name", "last_name", "phone", "email", "service", "price_gbp", "paid_gbp", "note"],
        rows
    );
}

function paymentsCsv(payments) {
    const rows = payments.map((payment) => [
        payment.paid_on,
        payment.method,
        gbpNumber(payment.amount_pence),
        payment.reference || "",
        payment.note || "",
    ]);
    return toCsv(["paid_on", "method", "amount_gbp", "booking_reference", "note"], rows);
}

function expensesCsv(expenses) {
    const rows = expenses.map((expense) => [
        expense.paid_on,
        expense.category,
        expense.payee || "",
        gbpNumber(expense.amount_pence),
        expense.note || "",
    ]);
    return toCsv(["paid_on", "category", "payee", "amount_gbp", "note"], rows);
}

function summaryCsv(summary) {
    const rows = [
        ["takings", "total", gbpNumber(summary.takingsPence)],
        ["outgoings", "total", gbpNumber(summary.outgoingsPence)],
        ["net", "total", gbpNumber(summary.netPence)],
        ["unlinked", "total", gbpNumber(summary.unlinkedPence)],
    ];
    for (const method of summary.byMethod) rows.push(["method", method.method, gbpNumber(method.pence)]);
    for (const service of summary.byService) rows.push(["service", service.name, gbpNumber(service.pence)]);
    return toCsv(["section", "label", "amount_gbp"], rows);
}

module.exports = {
    TEMPLATE,
    parseCsv,
    toCsv,
    bookingsCsv,
    paymentsCsv,
    expensesCsv,
    summaryCsv,
};
