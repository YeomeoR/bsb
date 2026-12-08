"use strict";

const { listDay, presentAdmin } = require("./bookings");
const { dayClosure } = require("./slots");
const { formatLocal, todayInZone, weekdayNumber } = require("./time");
const { displayDate, displayWhen } = require("./format");
const { deliverMessage, loadNtfy } = require("./mail");

const SEND_MINUTE = 7 * 60;

const STATUS = {
    held: "Held",
    confirmed: "Confirmed",
    completed: "Completed",
    no_show: "No-show",
};

function diarySettings(db) {
    return db.prepare("SELECT timezone, ntfy_topic, ntfy_server, diary_sent_on, shop_name, address, phone FROM settings WHERE id = 1").get();
}

function minutesOf(time) {
    return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
}

function oneLine(value) {
    return String(value ?? "").replace(/[\r\n]+/g, " ").trim();
}

function closureFor(db, date, timeZone) {
    const hours = db.prepare("SELECT closed FROM opening_hours WHERE weekday = ?").get(weekdayNumber(date, timeZone));
    if (!hours || hours.closed) return { shut: true, reason: "" };
    const cover = dayClosure(db, date, timeZone);
    if (cover) return { shut: true, reason: cover.reason || "" };
    return { shut: false, reason: "" };
}

function diaryMessage(db, now, timeZone) {
    const settings = diarySettings(db);
    const date = todayInZone(now, timeZone);
    const day = listDay(db, date, now, timeZone);
    const closure = closureFor(db, date, timeZone);
    const rows = [];
    for (const booking of day.bookings) {
        if (booking.status === "cancelled") continue;
        const view = presentAdmin(booking, timeZone);
        const who = view.customer ? `${view.customer.firstName} ${view.customer.lastName}` : "Hold";
        const phone = view.customer && view.customer.phone ? ` · ${view.customer.phone}` : "";
        rows.push({
            time: view.time,
            text: oneLine(`${view.time}–${view.endTime} ${who}${phone} · ${view.service || "Booking"} · ${STATUS[view.status] || view.status}`),
        });
    }
    for (const block of day.blocks) {
        const start = displayWhen(block.start_at, timeZone);
        const end = displayWhen(block.end_at, timeZone);
        const reason = block.reason ? ` · ${block.reason}` : "";
        rows.push({
            time: start.time,
            text: oneLine(`${start.time}–${end.time} Blocked${reason}`),
        });
    }
    rows.sort((left, right) => (left.time < right.time ? -1 : left.time > right.time ? 1 : 0));
    const label = displayDate(date, timeZone);
    const lines = [label, settings.shop_name, ""];
    if (closure.shut) lines.push(closure.reason ? `Closed today. ${oneLine(closure.reason)}` : "The shop is closed.");
    if (rows.length) lines.push(rows.map((row) => row.text).join("\n"));
    else if (!closure.shut) lines.push("No appointments.");
    lines.push("", settings.address, settings.phone);
    return {
        date,
        subject: `${label} · ${settings.shop_name}`,
        text: lines.join("\n"),
    };
}

// function saveDiaryEmail(db, email) {
//     db.prepare("UPDATE settings SET diary_email = ? WHERE id = 1").run(email || null);
// }
function saveNtfy(db, topic, server) {
    db.prepare("UPDATE settings SET ntfy_topic = ?, ntfy_server = ? WHERE id = 1").run(topic || null, server || "https://ntfy.sh");
}

async function sendBuilt(db, mail, now) {
    const settings = diarySettings(db);
    const target = loadNtfy(db);
    if (!settings || !target) return { sent: false, reason: "no-address" };
    const built = diaryMessage(db, now, settings.timezone);
    const result = await deliverMessage(mail, {
        to: target.to,
        server: target.server,
        subject: built.subject,
        text: built.text,
    });
    if (!result.sent) return { sent: false, reason: "mail", date: built.date };
    return { sent: true, date: built.date, subject: built.subject };
}

async function sendDiary(db, mail, now) {
    const result = await sendBuilt(db, mail, now);
    if (!result.sent) return result;
    const settings = diarySettings(db);
    const local = formatLocal(now, settings.timezone);
    // a list sent after 07:00 is the day's copy, so the morning job does not send a second one
    if (minutesOf(local.time) >= SEND_MINUTE) {
        db.prepare(`
            UPDATE settings SET diary_sent_on = ?
            WHERE id = 1 AND (diary_sent_on IS NULL OR diary_sent_on != ?)
        `).run(result.date, result.date);
    }
    return result;
}

async function tickDiary(db, mail, now) {
    const settings = diarySettings(db);
    if (!settings || !settings.ntfy_topic) return { sent: false, reason: "no-address" };
    const local = formatLocal(now, settings.timezone);
    if (minutesOf(local.time) < SEND_MINUTE) return { sent: false, reason: "early" };
    if (settings.diary_sent_on === local.date) return { sent: false, reason: "sent" };
    const previous = settings.diary_sent_on;
    const claim = db.prepare(`
        UPDATE settings SET diary_sent_on = ?
        WHERE id = 1 AND (diary_sent_on IS NULL OR diary_sent_on != ?)
    `).run(local.date, local.date);
    if (claim.changes !== 1) return { sent: false, reason: "sent" };
    const result = await sendBuilt(db, mail, now);
    if (!result.sent) {
        db.prepare("UPDATE settings SET diary_sent_on = ? WHERE id = 1").run(previous);
        return result;
    }
    return result;
}

function startDiaryMail(db, mail) {
    const run = () => {
        tickDiary(db, mail, new Date()).catch(() => {
            console.error("diary email failed");
        });
    };
    const timer = setInterval(run, 15 * 60 * 1000);
    if (typeof timer.unref === "function") timer.unref();
    const first = setTimeout(run, 5000);
    if (typeof first.unref === "function") first.unref();
}

module.exports = { saveNtfy, sendDiary, tickDiary, startDiaryMail, diaryMessage };
