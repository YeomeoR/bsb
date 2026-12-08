"use strict";

const { formatPounds } = require("./format");

function confirmationMessage({ to, server, view, shop }) {
    const who = view.firstName || "Someone";
    return {
        to,
        server,
        subject: `Booked · ${view.time}`,
        text: [
            // `Your chair with ${view.staffName} is booked.`,
            `${who} booked with ${view.staffName}.`,
            "",
            `${view.dateLabel}, ${view.time}–${view.endTime}`,
            view.service,
            `${formatPounds(view.pricePence)} at the shop.`,
            "",
            `Reference: ${view.reference}`,
            `Cancel or move the time before ${view.cancellation.deadlineLabel}.`,
            "",
            shop.name,
            shop.address,
            shop.phone,
        ].join("\n"),
    };
}

function resetMessage({ to, server, url, shopName }) {
    return {
        to,
        server,
        click: url,
        subject: `Password reset for ${shopName}`,
        text: [
            `A new owner password was requested for ${shopName}.`,
            "",
            "The link works once and expires in 20 minutes.",
            url,
            "",
            "If you did not ask for this, ignore it. The current password keeps working.",
        ].join("\n"),
    };
}

function loadNtfy(db) {
    const row = db.prepare("SELECT ntfy_topic, ntfy_server FROM settings WHERE id = 1").get();
    if (!row || !row.ntfy_topic) return null;
    return { to: row.ntfy_topic, server: row.ntfy_server || "https://ntfy.sh" };
}

function createMailer({ fetch: fetchImpl } = {}) {
    const request = fetchImpl || fetch;
    async function sendConfirmation(message) {
        if (!message || !message.to) return { sent: false };
        // if (send) return send(message);
        // if (!host || !message || !message.to) return { sent: false };
        // const nodemailer = require("nodemailer");
        // const transport = nodemailer.createTransport({
        //     host,
        //     port: Number(port || 587),
        //     secure: Number(port) === 465,
        //     auth: user ? { user, pass: pass || "" } : undefined,
        //     connectionTimeout: 8000,
        //     greetingTimeout: 8000,
        //     socketTimeout: 8000,
        // });
        // await transport.sendMail({
        //     from: from || user,
        //     to: message.to,
        //     subject: message.subject,
        //     text: message.text,
        // });
        const base = String(message.server || "https://ntfy.sh").replace(/\/$/, "");
        const payload = {
            topic: message.to,
            title: message.subject || "Bridge Street Barbers",
            message: message.text || "",
        };
        if (message.click) payload.click = message.click;
        const response = await request(base, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) return { sent: false };
        return { sent: true };
    }
    return { sendConfirmation };
}

async function deliverMessage(mail, message) {
    if (!mail || !message || !message.to) return { sent: false };
    const send = mail.sendMessage || mail.sendConfirmation;
    if (typeof send !== "function") return { sent: false };
    try {
        const result = await send(message);
        if (result && result.sent === false) return { sent: false };
        return { sent: true };
    } catch (err) {
        console.error("ntfy failed");
        return { sent: false };
    }
}

async function deliverConfirmation(mail, db, { view, shop }) {
    const target = loadNtfy(db);
    if (!target) return { sent: false };
    return deliverMessage(mail, confirmationMessage({ ...target, view, shop }));
}

module.exports = { createMailer, confirmationMessage, resetMessage, loadNtfy, deliverMessage, deliverConfirmation };
