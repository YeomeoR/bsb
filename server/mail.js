"use strict";

const { formatPounds } = require("./format");

function confirmationMessage({ to, view, shop }) {
    return {
        to,
        subject: `Booked with ${view.staffName}`,
        text: [
            `Your chair with ${view.staffName} is booked.`,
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

function createMailer({ host, port, user, pass, from, send } = {}) {
    async function sendConfirmation(message) {
        if (send) return send(message);
        if (!host || !message || !message.to) return { sent: false };
        const nodemailer = require("nodemailer");
        const transport = nodemailer.createTransport({
            host,
            port: Number(port || 587),
            secure: Number(port) === 465,
            auth: user ? { user, pass: pass || "" } : undefined,
            connectionTimeout: 8000,
            greetingTimeout: 8000,
            socketTimeout: 8000,
        });
        await transport.sendMail({
            from: from || user,
            to: message.to,
            subject: message.subject,
            text: message.text,
        });
        return { sent: true };
    }
    return { sendConfirmation };
}

async function deliverConfirmation(mail, { to, view, shop }) {
    if (!mail || !to) return { sent: false };
    try {
        await mail.sendConfirmation(confirmationMessage({ to, view, shop }));
        return { sent: true };
    } catch (err) {
        console.error("confirmation email failed");
        return { sent: false };
    }
}

module.exports = { createMailer, confirmationMessage, deliverConfirmation };
