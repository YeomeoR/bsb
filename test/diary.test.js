"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { openDatabase, ensureAdmin } = require("../server/db");
const { localToUtc, formatLocal, weekdayNumber } = require("../server/time");
const { priceForOption, listSlots } = require("../server/slots");
const {
    createHold,
    confirmBooking,
    cancelByCustomer,
    cancellationInfo,
    createBlock,
    createOwnerBooking,
    setStatus,
    chartModel,
    getByReference,
} = require("../server/bookings");

const ZONE = "Europe/London";
const NOW = new Date("2026-12-01T08:00:00.000Z");

function db() {
    return openDatabase(":memory:");
}

function optionBy(database, service, name) {
    return database.prepare(`
        SELECT o.* FROM service_options o
        JOIN services s ON s.id = o.service_id
        WHERE s.name = ? AND o.name = ?
    `).get(service, name);
}

function customer(phone) {
    return { firstName: "Sam", lastName: "Lee", phone, email: null, note: null };
}

test("shop clock is GMT in winter and BST in summer", () => {
    const winter = localToUtc("2026-12-08", "12:20", ZONE);
    assert.equal(winter.toISOString(), "2026-12-08T12:20:00.000Z", "winter shop time is GMT");
    const summer = localToUtc("2026-07-08", "12:20", ZONE);
    assert.equal(summer.toISOString(), "2026-07-08T11:20:00.000Z", "summer shop time is BST");
    const back = formatLocal(localToUtc("2026-12-05", "07:40", ZONE), ZONE);
    assert.equal(back.time, "07:40", "saturday opening round-trips");
    assert.equal(back.date, "2026-12-05", "saturday date round-trips");
});

test("known December 2026 weekdays", () => {
    assert.equal(weekdayNumber("2026-12-03", ZONE), 4, "3 Dec 2026 is a Thursday");
    assert.equal(weekdayNumber("2026-12-05", ZONE), 6, "5 Dec 2026 is a Saturday");
    assert.equal(weekdayNumber("2026-12-08", ZONE), 2, "8 Dec 2026 is a Tuesday");
});

test("saturday price follows the date", () => {
    const database = db();
    const seniors = optionBy(database, "Seniors haircut", "1 person");
    const gents = optionBy(database, "Gents haircut", "1 person");
    const beard = optionBy(database, "Beard trim", "Trim");
    const child = optionBy(database, "Child haircut, up to 12", "2 people");
    assert.equal(priceForOption(database, seniors.id, "2026-12-08", ZONE), 1400, "tuesday seniors price stays £14");
    assert.equal(priceForOption(database, seniors.id, "2026-12-05", ZONE), 1700, "saturday seniors price is £17");
    assert.equal(priceForOption(database, gents.id, "2026-12-05", ZONE), 1700, "gents stay £17 on saturday");
    assert.equal(priceForOption(database, beard.id, "2026-12-05", ZONE), 1000, "beard trim stays £10 on saturday");
    assert.equal(priceForOption(database, child.id, "2026-12-08", ZONE), 1800, "two children are £18 on a weekday");
    assert.equal(priceForOption(database, child.id, "2026-12-05", ZONE), 3400, "two children are £34 on saturday");
});

test("a closed day and a cut that would pass closing offer no bad times", () => {
    const database = db();
    const seniors = optionBy(database, "Seniors haircut", "1 person");
    const child = optionBy(database, "Child haircut, up to 12", "3 people");
    const thursday = listSlots(database, { optionId: seniors.id, date: "2026-12-03", now: NOW, timeZone: ZONE });
    assert.equal(thursday.closed, true, "thursday is closed");
    assert.equal(thursday.slots.length, 0, "a closed day offers no times");
    const saturday = listSlots(database, { optionId: child.id, date: "2026-12-05", now: NOW, timeZone: ZONE });
    const labels = saturday.slots.map((slot) => slot.label);
    assert.ok(labels.includes("11:20"), "a 60 minute cut can start at 11:20 and finish at 12:20");
    assert.ok(!labels.includes("11:40"), "a 60 minute cut must not run past 12:20");
    const gents = optionBy(database, "Gents haircut", "2 people");
    const tuesday = listSlots(database, { optionId: gents.id, date: "2026-12-08", now: NOW, timeZone: ZONE });
    const tuesdayLabels = tuesday.slots.map((slot) => slot.label);
    assert.ok(tuesdayLabels.includes("17:20"), "40 minutes can start at 17:20 and finish at 18:00");
    assert.ok(!tuesdayLabels.includes("17:40"), "40 minutes must not run past 18:00");
});

test("a confirmed booking blocks that chair and the next slot stays free", () => {
    const database = db();
    const gents = optionBy(database, "Gents haircut", "1 person");
    const offered = listSlots(database, { optionId: gents.id, date: "2026-12-08", now: NOW, timeZone: ZONE });
    const slot = offered.slots.find((item) => item.label === "12:20");
    const reference = createHold(database, { optionId: gents.id, start: slot.start, now: NOW, timeZone: ZONE });
    confirmBooking(database, { reference, customer: customer("07900111222"), now: NOW });
    assert.throws(
        () => createHold(database, { optionId: gents.id, start: slot.start, now: NOW, timeZone: ZONE }),
        (err) => err.code === "unavailable",
        "a second hold on the same chair is refused"
    );
    const again = listSlots(database, { optionId: gents.id, date: "2026-12-08", now: NOW, timeZone: ZONE });
    assert.ok(!again.slots.some((item) => item.label === "12:20"), "the booked time is no longer offered");
    assert.ok(again.taken.some((item) => item.label === "12:20"), "the booked time is listed so the page can keep it closed");
    assert.ok(again.slots.some((item) => item.label === "12:40"), "the next 20 minutes stays free");
    const two = optionBy(database, "Gents haircut", "2 people");
    const longer = listSlots(database, { optionId: two.id, date: "2026-12-08", now: NOW, timeZone: ZONE });
    assert.ok(!longer.slots.some((item) => item.label === "12:00"), "a 40 minute cut cannot overlap 12:20");
});

test("an expired hold does not block the chair and cannot be confirmed", () => {
    const database = db();
    const gents = optionBy(database, "Gents haircut", "1 person");
    const offered = listSlots(database, { optionId: gents.id, date: "2026-12-08", now: NOW, timeZone: ZONE });
    const slot = offered.slots.find((item) => item.label === "15:00");
    const reference = createHold(database, { optionId: gents.id, start: slot.start, now: NOW, timeZone: ZONE });
    database.prepare("UPDATE bookings SET hold_expires_at = ? WHERE reference = ?").run("2020-01-01T00:00:00.000Z", reference);
    const open = listSlots(database, { optionId: gents.id, date: "2026-12-08", now: NOW, timeZone: ZONE });
    assert.ok(open.slots.some((item) => item.label === "15:00"), "an expired hold does not block the chair");
    assert.throws(
        () => confirmBooking(database, { reference, customer: customer("07900111222"), now: NOW }),
        (err) => err.code === "expired",
        "an expired hold cannot be confirmed"
    );
});

test("cancel is allowed before 09:20 and refused at 09:20 for a 12:20 cut", () => {
    const database = db();
    const gents = optionBy(database, "Gents haircut", "1 person");
    const offered = listSlots(database, { optionId: gents.id, date: "2026-12-08", now: NOW, timeZone: ZONE });
    const slot = offered.slots.find((item) => item.label === "12:20");
    const reference = createHold(database, { optionId: gents.id, start: slot.start, now: NOW, timeZone: ZONE });
    confirmBooking(database, { reference, customer: customer("07900111333"), now: NOW });
    const booking = getByReference(database, reference);
    const early = cancellationInfo(database, booking, new Date("2026-12-08T09:19:00.000Z"));
    const late = cancellationInfo(database, booking, new Date("2026-12-08T09:20:00.000Z"));
    assert.equal(early.allowed, true, "09:19 is still before the 09:20 deadline");
    assert.equal(late.allowed, false, "09:20 itself is too late");
    assert.equal(formatLocal(new Date(early.deadline), ZONE).time, "09:20", "the deadline is 09:20 shop time");
    cancelByCustomer(database, { reference, now: new Date("2026-12-08T09:19:00.000Z") });
    assert.equal(getByReference(database, reference).status, "cancelled", "an early cancel frees the booking");
});

test("a block removes the overlapping time only", () => {
    const database = db();
    const gents = optionBy(database, "Gents haircut", "1 person");
    createBlock(database, {
        date: "2026-12-08",
        start: "13:00",
        end: "13:20",
        reason: "Lunch",
        now: NOW,
        timeZone: ZONE,
    });
    const offered = listSlots(database, { optionId: gents.id, date: "2026-12-08", now: NOW, timeZone: ZONE });
    assert.ok(!offered.slots.some((item) => item.label === "13:00"), "13:00 is inside the block");
    assert.ok(offered.slots.some((item) => item.label === "12:40"), "12:40 ends as the block starts");
});

test("the chart places every booking on its day and time", () => {
    const database = db();
    const gents = optionBy(database, "Gents haircut", "1 person");
    const seniors = optionBy(database, "Seniors haircut", "1 person");
    const tuesday = listSlots(database, {
        optionId: gents.id,
        date: "2026-12-08",
        now: NOW,
        timeZone: ZONE,
        includePast: true,
    });
    const saturday = listSlots(database, {
        optionId: seniors.id,
        date: "2026-12-12",
        now: NOW,
        timeZone: ZONE,
        includePast: true,
    });
    const noon = tuesday.slots.find((slot) => slot.label === "12:20");
    const open = saturday.slots.find((slot) => slot.label === "07:40");
    const later = tuesday.slots.find((slot) => slot.label === "15:00");
    createOwnerBooking(database, {
        optionId: gents.id,
        start: noon.start,
        customer: { firstName: "Sam", lastName: "Chart", phone: "07900111001", email: null, note: null },
        source: "walk_in",
        now: NOW,
        timeZone: ZONE,
    });
    createOwnerBooking(database, {
        optionId: seniors.id,
        start: open.start,
        customer: { firstName: "Ada", lastName: "Saturday", phone: "07900111002", email: null, note: null },
        source: "phone",
        now: NOW,
        timeZone: ZONE,
    });
    const cancelledId = createOwnerBooking(database, {
        optionId: gents.id,
        start: later.start,
        customer: { firstName: "Ned", lastName: "Gone", phone: "07900111003", email: null, note: null },
        source: "phone",
        now: NOW,
        timeZone: ZONE,
    });
    setStatus(database, cancelledId, "cancelled");
    createBlock(database, {
        date: "2026-12-09",
        start: "13:00",
        end: "14:00",
        reason: "Lunch",
        now: NOW,
        timeZone: ZONE,
    });
    const chart = chartModel(database, NOW, ZONE);
    assert.equal(chart.axisStart, 7 * 60 + 40, "the axis starts at the earliest opening, Saturday 07:40");
    assert.equal(chart.axisEnd, 18 * 60, "the axis ends at the weekday close, 18:00");
    const tickLabels = chart.ticks.map((tick) => tick.label);
    assert.equal(tickLabels[0], "07:40", "the opening time stays on the chart");
    assert.equal(tickLabels.includes("08:00"), false, "08:00 is omitted so it does not cover 07:40");
    assert.equal(tickLabels.includes("09:00"), true, "09:00 stays because it clears the opening label");
    assert.equal(tickLabels.includes("17:00"), true, "17:00 stays because it clears the closing label");
    assert.equal(tickLabels[tickLabels.length - 1], "18:00", "the closing time stays on the chart");
    assert.equal(chart.bookingCount, 3, "cancelled bookings stay on the chart");
    const tue = chart.days.find((day) => day.date === "2026-12-08");
    const sam = tue.bars.find((bar) => bar.label.includes("Sam Chart"));
    assert.equal(sam.start, (12 * 60 + 20) - (7 * 60 + 40), "12:20 is 280 minutes after 07:40");
    assert.equal(sam.span, 20, "the gents cut lasts 20 minutes");
    assert.equal(sam.service, "adult", "a gents cut is marked as an adult");
    assert.equal(sam.who, "Sam Chart", "the chart row can show the name without the time");
    assert.ok(tue.bars.some((bar) => bar.status === "cancelled" && bar.label.includes("Ned Gone")), "a cancelled cut keeps its time");
    const sat = chart.days.find((day) => day.date === "2026-12-12");
    const ada = sat.bars.find((bar) => bar.label.includes("Ada Saturday"));
    assert.equal(ada.start, 0, "Saturday 07:40 sits on the left edge");
    assert.equal(ada.span, 20, "the saturday cut lasts 20 minutes");
    assert.equal(ada.service, "senior", "a seniors cut is marked for stripes");
    const wed = chart.days.find((day) => day.date === "2026-12-09");
    const lunch = wed.bars.find((bar) => bar.kind === "block");
    assert.equal(lunch.start, (13 * 60) - (7 * 60 + 40), "13:00 is 320 minutes after 07:40");
    assert.equal(lunch.span, 60, "the block lasts to 14:00");
    const thu = chart.days.find((day) => day.date === "2026-12-03");
    assert.equal(thu.closed, true, "a closed day between bookings is still a row");
    assert.equal(thu.gaps[0].span, chart.axisMinutes, "a closed day is shaded for the whole axis");
    const thisWeek = chart.days.filter((day) => day.date >= "2026-11-30" && day.date <= "2026-12-06");
    assert.equal(thisWeek.length, 7, "the chart includes all seven days of the current week");
    assert.ok(chart.days.some((day) => day.date === "2026-12-12"), "a booking after Sunday stays on the chart");
});

test("the database file is not readable by other accounts", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bsb-db-"));
    const file = path.join(dir, "bsb.sqlite");
    const database = openDatabase(file);
    database.close();
    assert.equal(fs.statSync(file).mode & 0o077, 0, "other accounts cannot read the database file");
    assert.equal(fs.statSync(dir).mode & 0o077, 0, "other accounts cannot list the database directory");
});

test("a short or placeholder password does not become the owner login", () => {
    const database = db();
    assert.equal(ensureAdmin(database, "short", 4), false, "a short password is refused");
    assert.equal(ensureAdmin(database, "replace-on-first-boot", 4), false, "the example password is refused");
    assert.equal(ensureAdmin(database, "correct-horse", 4), true, "a real password is stored once");
    assert.equal(ensureAdmin(database, "another-long-password", 4), false, "a later password does not replace the first");
});
