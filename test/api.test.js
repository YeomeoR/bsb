"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcrypt");
const { openDatabase } = require("../server/db");
const { createApp } = require("../server/app");
const { createMailer } = require("../server/mail");
const { clientIp } = require("../server/auth");
const { tickDiary } = require("../server/diaryMail");

const HASH = bcrypt.hashSync("correct-horse", 4);
const SECRET = "test-secret-123456";

function makeDb() {
    const db = openDatabase(":memory:");
    db.prepare("INSERT INTO admin_user (id, password_hash) VALUES (1, ?)").run(HASH);
    return db;
}

function listen(app) {
    return new Promise((resolve) => {
        const server = app.listen(0, "127.0.0.1", () => resolve(server));
    });
}

async function withApp(fn, options = {}) {
    const db = makeDb();
    let clock = new Date("2026-12-01T08:00:00.000Z");
    const app = createApp({
        db,
        sessionSecret: SECRET,
        cookieSecure: false,
        passwordRounds: 4,
        now: () => clock,
        mail: options.mail || null,
    });
    const server = await listen(app);
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        await fn({
            base,
            db,
            setNow: (date) => {
                clock = date;
            },
        });
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
}

async function api(base, path, { method = "GET", cookie, body } = {}) {
    const headers = {};
    if (body !== undefined) headers["content-type"] = "application/json";
    if (cookie) headers.cookie = cookie;
    const response = await fetch(base + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "manual",
    });
    const text = await response.text();
    let json = null;
    try {
        json = text ? JSON.parse(text) : null;
    } catch {
        json = null;
    }
    return { status: response.status, json, text, headers: response.headers };
}

async function login(base) {
    const response = await api(base, "/api/admin/login", {
        method: "POST",
        body: { password: "correct-horse" },
    });
    assert.equal(response.status, 200, "the owner password signs in");
    const cookies = response.headers.getSetCookie();
    return cookies.map((item) => item.split(";")[0]).join("; ");
}

async function optionId(base, serviceName, optionName) {
    const response = await api(base, "/api/services");
    const service = response.json.services.find((item) => item.name === serviceName);
    return service.options.find((item) => item.name === optionName).id;
}

test("the menu and the shop clock are public", async () => {
    await withApp(async ({ base }) => {
        const shop = await api(base, "/api/shop");
        assert.equal(shop.status, 200, "the shop endpoint is public");
        assert.equal(shop.json.payAtShop, true, "nothing is charged online");
        assert.equal(shop.json.nextOpening.openNow, false, "08:00 is before Tuesday opening");
        assert.equal(shop.json.nextOpening.opensAt, "09:00", "Tuesday opens at 09:00");
        const services = await api(base, "/api/services");
        const seniors = services.json.services.find((item) => item.name === "Seniors haircut");
        assert.equal(seniors.options[0].saturdayPricePence, 1700, "seniors publish the Saturday price");
        const home = await api(base, "/");
        assert.equal(home.status, 200, "the home page loads");
        assert.match(home.text, /Bridge Street Barbers/, "the shop name is on the page");
        assert.match(home.text, /Pay at the shop/, "the page says payment is at the shop");
        assert.match(home.text, /src="\/chair-hero\.jpg\?v=1"/, "the wide crop of the chair is the hero");
        assert.match(home.text, /alt="The chair at Bridge Street Barbers"/, "the hero names the chair");
        assert.match(home.text, /src="\/tools\.jpg\?v=1"/, "the tools photograph is on the page");
        assert.match(home.text, /Takara Belmont Elegance 225/, "the page names the closest chair still made");
        assert.match(home.text, /class="menu-row"/, "each service is one row");
        assert.match(home.text, /src="\/cut-senior\.png\?v=2"/, "the seniors card has its own sticker");
        assert.match(home.text, /src="\/cut-gents\.png\?v=2"/, "the gents card has its own sticker");
        assert.match(home.text, /src="\/cut-child\.png\?v=2"/, "the child card has its own sticker");
        assert.match(home.text, /src="\/cut-beard\.png\?v=2"/, "the beard card has its own sticker");
        const css = await api(base, "/styles.css");
        assert.match(css.text, /@keyframes pole-turn/, "the bottom hover turns like a barber pole");
        assert.match(css.text, /\.is-admin \.inline \{ align-items: end/, "a day button sits level with its field");
        assert.match(home.text, /£14\.00 <em class="sat-price">\(Saturday £17\.00\)<\/em>/, "the saturday price sits in brackets");
        assert.match(home.text, /£27\.00 <em class="sat-price">\(Saturday £51\.00\)<\/em>/, "three children show the saturday price in brackets");
        const header = home.text.split("</nav>")[0];
        assert.equal(/tel:/.test(header), false, "the header does not repeat the shop number");
        assert.equal((home.text.match(/href="tel:\+447950119468"/g) || []).length, 2, "the shop number is in the intro and the footer");
    });
});

test("selecting saturday replaces the weekday price on the page", async () => {
    await withApp(async ({ base }) => {
        const seniors = await optionId(base, "Seniors haircut", "1 person");
        const child = await optionId(base, "Child haircut, up to 12", "2 people");
        const beard = await optionId(base, "Beard trim", "Trim");
        const saturday = await api(base, `/book?option=${seniors}&date=2026-12-12`);
        const tuesday = await api(base, `/book?option=${seniors}&date=2026-12-08`);
        const twoChildren = await api(base, `/book?option=${child}&date=2026-12-12`);
        const beardSaturday = await api(base, `/book?option=${beard}&date=2026-12-12`);
        assert.match(saturday.text, /20 min · £17\.00 <em class="sat-price">\(Saturday price\)<\/em>/, "seniors saturday heading is £17");
        assert.equal(/20 min · £14\.00/.test(saturday.text), false, "seniors saturday heading does not stay on £14");
        assert.match(saturday.text, /You would pay £17\.00/, "the pay line uses the saturday price");
        assert.match(tuesday.text, /20 min · £14\.00/, "a weekday heading stays on £14");
        assert.match(tuesday.text, /You would pay £14\.00/, "the weekday pay line is £14");
        assert.match(twoChildren.text, /40 min · £34\.00 <em class="sat-price">\(Saturday price\)<\/em>/, "two children on saturday are £34");
        assert.match(beardSaturday.text, /20 min · £10\.00/, "a beard trim stays £10 on saturday");
    });
});

test("choose a cut shows one card per service with its options as rows", async () => {
    await withApp(async ({ base }) => {
        const page = await api(base, "/book");
        assert.equal((page.text.match(/<section class="choice">/g) || []).length, 4, "four services make four cards");
        assert.match(page.text, /<img src="\/cut-gents\.png\?v=2"/, "a choose-a-cut card carries the gents sticker");
        assert.equal((page.text.match(/<h2>Gents haircut<\/h2>/g) || []).length, 1, "the gents name is said once, not once per option");
        assert.equal((page.text.match(/class="pick"/g) || []).length, 8, "every option is still a row to tap");
        assert.match(page.text, /1 person <span class="pick-time">20 min<\/span><\/span>\s*<span class="pick-price">£14\.00 <em class="sat-price">\(Saturday £17\.00\)<\/em>/, "a row carries the time and both prices");
        const gents = await optionId(base, "Gents haircut", "2 people");
        assert.match(page.text, new RegExp(`href="/book\\?option=${gents}"`), "a row opens that option");
    });
});

test("the add-to-visit list shows what each extra costs and nothing is preselected", async () => {
    await withApp(async ({ base }) => {
        const gents = await optionId(base, "Gents haircut", "1 person");
        const page = await api(base, `/book?option=${gents}`);
        const select = page.text.split('name="option" required>')[1].split("</select>")[0];
        assert.match(page.text, /<h1>Choose a time<\/h1>/, "the heading names the step, not the service twice");
        assert.match(page.text, /<h2>Your visit<\/h2>/, "the order sits in its own box");
        assert.match(page.text, /Gents haircut \(1 person\)<\/span> <span>20 min · £17\.00/, "the visit line shows the cut, its time, and its price");
        assert.match(select, /^<option value="" disabled selected>Add another service…<\/option>/, "the first entry is an empty prompt");
        assert.match(select, /Beard trim, Trim · 20 min · £10\.00/, "an extra shows its time and price");
        assert.match(select, /Seniors haircut, 1 person · 20 min · £14\.00 \(Saturday £17\.00\)/, "before a day is chosen the saturday price is named");
        assert.equal(/Gents haircut/.test(select), false, "another gents option is not offered as an extra");
        const saturday = await api(base, `/book?option=${gents}&date=2026-12-12`);
        const satSelect = saturday.text.split('name="option" required>')[1].split("</select>")[0];
        assert.match(satSelect, /Seniors haircut, 1 person · 20 min · £17\.00</, "on a saturday the extra shows the saturday price");
    });
});

test("the day picker pages a monday-first month calendar up to three months ahead", async () => {
    await withApp(async ({ base }) => {
        const gents = await optionId(base, "Gents haircut", "1 person");
        const gridOf = (text) => text.split('<ul class="days">')[1].split("</ul>")[0];
        const page = await api(base, `/book?option=${gents}`);
        const grid = gridOf(page.text);
        const cells = grid.match(/<li[ >]/g) || [];
        assert.equal(cells.length, 35, "december 2026 fills five monday-first rows");
        assert.match(page.text, /<strong>December 2026<\/strong>/, "the calendar names the month");
        assert.match(page.text, /<ul class="cal-head" aria-hidden="true"><li>Mon<\/li>/, "columns start on monday");
        assert.match(grid, /^<li class="blank" aria-hidden="true"><\/li>/, "monday 30 november is an empty cell, not a december day");
        assert.match(grid, /aria-label="Thu 3 Dec, closed"/, "thursday is shown closed");
        assert.match(grid, /href="\/book\?option=\d+&amp;date=2026-12-01" aria-label="Tue 1 Dec"/, "today is a link");
        assert.match(grid, /date=2026-12-29"/, "the end of the month is bookable");
        assert.equal(/aria-label="Previous month"/.test(page.text), false, "there is no month before this one to book");
        assert.match(page.text, /href="\/book\?option=\d+&amp;month=2027-01" aria-label="Next month"/, "the next month is one tap away");

        const march = await api(base, `/book?option=${gents}&month=2027-03`);
        const marchGrid = gridOf(march.text);
        assert.match(march.text, /<strong>March 2027<\/strong>/, "the third month ahead can be shown");
        assert.match(marchGrid, /date=2027-03-02" aria-label="Tue 2 Mar"/, "92 days from 1 december is still bookable");
        assert.match(marchGrid, /aria-label="Fri 5 Mar, not open for booking yet"/, "past the limit a day is shown but not offered");
        assert.equal(/aria-label="Next month"/.test(march.text), false, "the calendar stops at the booking limit");
        const far = await api(base, `/book?option=${gents}&month=2027-09`);
        assert.match(far.text, /<strong>March 2027<\/strong>/, "a month past the limit falls back to the last bookable month");

        const late = await api(base, `/api/availability?optionId=${gents}&date=2027-03-05`);
        assert.equal(late.json.slots.length, 0, "the API offers no times past the limit");
        const hold = await api(base, "/api/holds", { method: "POST", body: { optionId: gents, start: "2027-03-05T10:00:00.000Z" } });
        assert.equal(hold.status, 409, "a typed request cannot hold a time past the limit");
        const inside = await api(base, `/api/availability?optionId=${gents}&date=2027-03-02`);
        assert.ok(inside.json.slots.length > 0, "the last bookable day still has times");
    });
});

test("the chart page places bookings on their times", async () => {
    await withApp(async ({ base }) => {
        const stranger = await api(base, "/admin/chart");
        assert.equal(stranger.status, 303, "the chart needs the owner");
        assert.equal(stranger.headers.get("location"), "/admin/login", "a stranger is sent to sign in");
        const gate = await api(base, "/admin/login");
        assert.equal(/<h1>/.test(gate.text), false, "the sign-in page has no heading");
        assert.match(gate.text, /class="sign-in">\s*<input name="password" type="password"/, "the page is a password field with the button beside it");
        assert.equal(/<label>/.test(gate.text), false, "the password field has no label copy");
        assert.match(gate.text, /<button type="submit" aria-label="Sign in"><\/button>/, "the button has no visible copy");
        const look = await api(base, "/styles.css");
        assert.match(look.text, /button:hover:not\(\.linkish\),\s*a\.button:hover \{\s*background: #e10600/, "a button hover fills the button");
        assert.match(look.text, /button, \.button \{\s*min-height: 34px/, "buttons are a slim height");
        assert.match(look.text, /\.notice \{[^}]*max-width: 30rem/, "a notice stays the width of the form");
        const cookie = await login(base);
        const gents = await optionId(base, "Gents haircut", "1 person");
        const day = await api(base, `/api/availability?optionId=${gents}&date=2026-12-08`);
        const slot = day.json.slots.find((item) => item.label === "12:20");
        const booking = await api(base, "/api/admin/bookings", {
            method: "POST",
            cookie,
            body: {
                optionId: gents,
                start: slot.start,
                firstName: "Sam",
                lastName: "Chart",
                phone: "07900111333",
                source: "walk_in",
            },
        });
        assert.equal(booking.status, 201, "the chart booking is stored");
        const page = await api(base, "/admin/chart", { cookie });
        assert.equal(page.status, 200, "the owner can open the chart");
        assert.match(page.text, /Sam Chart/, "the booking name is on the chart");
        assert.match(page.text, /slot-280-20/, "12:20 lasts 20 minutes and starts 280 minutes after 07:40");
        assert.match(page.text, /class="bar bar-confirmed bar-adult slot-280-20"/, "a gents cut is a solid adult bar");
        const blocked = await api(base, "/api/admin/blocks", {
            method: "POST",
            cookie,
            body: { date: "2026-12-08", start: "13:00", end: "14:00", reason: "Lunch" },
        });
        assert.equal(blocked.status, 201, "the owner can block an hour");
        const withBlock = await api(base, "/admin/chart", { cookie });
        assert.match(withBlock.text, /class="gantt-block slot-320-60"/, "13:00–14:00 fills that hour on the chart");
        assert.equal(/bar-block slot-320-60/.test(withBlock.text), false, "a block is not drawn as a booking chip");
        assert.match(page.text, /class="gantt-who"[^>]*>Sam Chart</, "the chart shows the customer name");
        assert.match(look.text, /max-height: none/, "a day is not clamped to one clipped line");
        assert.match(look.text, /\.bar \{ top: 50%; height: 1\.35rem; margin-top: -0\.675rem; \}/, "a chip keeps its height");
        assert.match(page.text, /tick-at-0[^>]*>07:40/, "the opening time is labelled");
        assert.doesNotMatch(page.text, /tick-at-20"/, "08:00 is not drawn on top of 07:40");
        assert.match(page.text, /tick-at-80[^>]*>09:00/, "the next hour label is 09:00");
        const css = await api(base, "/admin/chart.css", { cookie });
        assert.equal(css.status, 200, "the chart stylesheet loads for the owner");
        assert.match(css.text, /--axis: 620/, "the axis runs from 07:40 to 18:00");
        assert.match(css.text, /\.slot-280-20 \{ --start: 280; --span: 20; \}/, "the 12:20 bar is positioned in the stylesheet");
        assert.match(page.text, /Tue 8 Dec/, "the booking day is a row");
        assert.match(page.text, /Sun 6 Dec/, "the week still shows Sunday when it has no booking");
        assert.ok((page.text.match(/gantt-row/g) || []).length >= 7, "the chart shows at least seven days");
        assert.match(page.text, /href="\/admin\/bookings\//, "a bar opens the booking");
        const week = await api(base, "/admin/week", { cookie });
        assert.equal(week.status, 200, "the owner can open the week");
        assert.equal((week.text.match(/<h2>/g) || []).length, 7, "the week lists seven dates");
    });
});

test("the chart pages by week and month and marks today", async () => {
    await withApp(async ({ base }) => {
        const cookie = await login(base);
        const gents = await optionId(base, "Gents haircut", "1 person");
        const day = await api(base, `/api/availability?optionId=${gents}&date=2027-01-05`);
        const slot = day.json.slots.find((item) => item.label === "10:00");
        const booked = await api(base, "/api/admin/bookings", {
            method: "POST",
            cookie,
            body: { optionId: gents, start: slot.start, firstName: "Jan", lastName: "Later", phone: "07900111444", source: "phone" },
        });
        assert.equal(booked.status, 201, "a january booking is stored");
        const rows = (text) => (text.match(/class="gantt-row[ "]/g) || []).length;

        const december = await api(base, "/admin/chart", { cookie });
        assert.match(december.text, /<h1>December 2026<\/h1>/, "the chart opens on this month");
        assert.equal(rows(december.text), 31, "every day of december is a row");
        assert.equal(/Jan Later/.test(december.text), false, "a january booking is not on the december page");
        assert.match(december.text, /href="\/admin\/chart\?view=month&amp;date=2027-01-01">Next ›/, "next goes to january");
        assert.match(december.text, /href="\/admin\/chart\?view=month&amp;date=2026-11-01">‹ Previous/, "previous goes to november");
        assert.match(december.text, /<div class="gantt-row gantt-today">/, "today has its own row style");
        assert.match(december.text, /class="gantt-now now-at-20"/, "08:00 is drawn 20 minutes after the 07:40 axis start");
        assert.match(december.text, /href="\/admin\/chart\.css\?view=month&amp;date=2026-12-01"/, "the stylesheet is asked for the same month");
        const css = await api(base, "/admin/chart.css?view=month&date=2026-12-01", { cookie });
        assert.match(css.text, /\.now-at-20 \{ --at: 20; \}/, "the now line is positioned in the stylesheet");

        const january = await api(base, "/admin/chart?view=month&date=2027-01-01", { cookie });
        assert.match(january.text, /Jan Later/, "the january page shows the january booking");
        assert.equal(/gantt-now/.test(january.text), false, "no now line on a month without today");
        const janCss = await api(base, "/admin/chart.css?view=month&date=2027-01-01", { cookie });
        assert.match(janCss.text, /\.slot-140-20 \{/, "10:00 sits 140 minutes after 07:40 in the january stylesheet");

        const week = await api(base, "/admin/chart?view=week&date=2026-12-09", { cookie });
        assert.match(week.text, /<h1>Week of Monday 7 Dec 2026<\/h1>/, "a week view starts on monday");
        assert.equal(rows(week.text), 7, "a week is seven rows");
        assert.match(week.text, /date=2026-11-30">‹ Previous/, "previous goes back one week");
        assert.match(week.text, /date=2026-12-14">Next ›/, "next goes forward one week");
        assert.match(week.text, /aria-current="page">Week/, "the week button shows it is on");
    });
});

test("the owner diary shows the saturday price for the open day", async () => {
    await withApp(async ({ base }) => {
        const cookie = await login(base);
        const seniors = await optionId(base, "Seniors haircut", "1 person");
        const page = await api(base, `/admin?date=2026-12-12&option=${seniors}`, { cookie });
        assert.equal(page.status, 200, "the owner can open a saturday");
        assert.match(page.text, /Seniors haircut · 1 person · £17\.00/, "the saturday service list shows £17");
        assert.match(page.text, /£17\.00 Saturday price/, "the chosen cut states the saturday price");
        assert.equal(/Seniors haircut · 1 person · £14\.00/.test(page.text), false, "the saturday list does not keep the weekday price");
    });
});

test("availability, hold, overlap, expiry, and cancel go through the API", async () => {
    await withApp(async ({ base, db, setNow }) => {
        const seniors = await optionId(base, "Seniors haircut", "1 person");
        const tuesday = await api(base, `/api/availability?optionId=${seniors}&date=2026-12-08`);
        const saturday = await api(base, `/api/availability?optionId=${seniors}&date=2026-12-05`);
        const closed = await api(base, `/api/availability?optionId=${seniors}&date=2026-12-03`);
        assert.equal(tuesday.json.pricePence, 1400, "Tuesday seniors price is £14");
        assert.equal(saturday.json.pricePence, 1700, "Saturday seniors price is £17");
        assert.equal(closed.json.closed, true, "Thursday is closed");
        const child = await optionId(base, "Child haircut, up to 12", "3 people");
        const long = await api(base, `/api/availability?optionId=${child}&date=2026-12-05`);
        const labels = long.json.slots.map((slot) => slot.label);
        assert.ok(labels.includes("11:20"), "60 minutes can finish on the Saturday close");
        assert.ok(!labels.includes("11:40"), "60 minutes cannot run past Saturday close");

        const gents = await optionId(base, "Gents haircut", "1 person");
        const day = await api(base, `/api/availability?optionId=${gents}&date=2026-12-08`);
        const slot = day.json.slots.find((item) => item.label === "12:20");
        const held = await api(base, "/api/holds", { method: "POST", body: { optionId: gents, start: slot.start } });
        assert.equal(held.status, 201, "a free time can be held");
        const confirmed = await api(base, `/api/bookings/${held.json.reference}/confirm`, {
            method: "POST",
            body: { firstName: "Sam", lastName: "Lee", phone: "07900111222", email: "", note: "<script>alert(1)</script>" },
        });
        assert.equal(confirmed.status, 200, "the hold confirms");
        assert.equal(confirmed.json.status, "confirmed", "the booking is confirmed");
        assert.equal(confirmed.json.pricePence, 1700, "the confirmed price is £17");
        const clash = await api(base, "/api/holds", { method: "POST", body: { optionId: gents, start: slot.start } });
        assert.equal(clash.status, 409, "the same chair cannot be held twice");
        assert.equal(clash.json.error.code, "unavailable", "the clash says the time is not free");
        const book = await api(base, `/book?option=${gents}&date=2026-12-08`);
        assert.equal(book.text.includes(`value="${slot.start}"`), false, "a taken time has no booking control");
        assert.match(book.text, /disabled aria-label="12:20 taken"/, "the taken time is shown and cannot be clicked");
        const posted = await api(base, "/book/hold", { method: "POST", body: { optionId: gents, start: slot.start } });
        assert.equal(posted.status, 303, "a posted taken time is refused");
        assert.match(posted.headers.get("location"), /error=unavailable/, "the refusal sends the customer back to choose another time");

        const later = day.json.slots.find((item) => item.label === "15:00");
        const second = await api(base, "/api/holds", { method: "POST", body: { optionId: gents, start: later.start } });
        db.prepare("UPDATE bookings SET hold_expires_at = ? WHERE reference = ?").run("2020-01-01T00:00:00.000Z", second.json.reference);
        const freed = await api(base, `/api/availability?optionId=${gents}&date=2026-12-08`);
        assert.ok(freed.json.slots.some((item) => item.label === "15:00"), "an expired hold is bookable again");
        const expired = await api(base, `/api/bookings/${second.json.reference}/confirm`, {
            method: "POST",
            body: { firstName: "Sam", lastName: "Lee", phone: "07900111222" },
        });
        assert.equal(expired.status, 409, "an expired hold cannot be confirmed");
        assert.equal(expired.json.error.code, "expired", "the API names the expiry");

        const page = await api(base, `/booking/${confirmed.json.reference}`);
        assert.equal(page.status, 200, "the customer can open the booking");
        assert.equal(page.text.includes("<script>"), false, "a note cannot inject a script tag");
        assert.match(page.text, /&lt;script&gt;/, "the note is shown escaped");

        setNow(new Date("2026-12-08T09:19:00.000Z"));
        const early = await api(base, `/api/bookings/${confirmed.json.reference}/cancel`, { method: "POST", body: {} });
        assert.equal(early.status, 200, "cancel before 09:20 works");
        assert.equal(early.json.status, "cancelled", "the booking is cancelled");
    });
});

test("admin routes refuse strangers and record money", async () => {
    await withApp(async ({ base }) => {
        const hidden = await api(base, "/api/admin/summary?from=2026-12-01&to=2026-12-31");
        assert.equal(hidden.status, 401, "the summary needs the owner");
        const file = await api(base, "/api/admin/export?dataset=bookings&from=2026-12-01&to=2026-12-31");
        assert.equal(file.status, 401, "a download needs the owner");
        const cookie = await login(base);
        const gents = await optionId(base, "Gents haircut", "1 person");
        const day = await api(base, `/api/availability?optionId=${gents}&date=2026-12-09`);
        const slot = day.json.slots.find((item) => item.label === "15:00");
        const booking = await api(base, "/api/admin/bookings", {
            method: "POST",
            cookie,
            body: {
                optionId: gents,
                start: slot.start,
                firstName: "Ada",
                lastName: "Lovelace",
                phone: "07900999888",
                source: "phone",
                note: "window",
            },
        });
        assert.equal(booking.status, 201, "the owner can add a phone booking");
        const paid = await api(base, "/api/admin/payments", {
            method: "POST",
            cookie,
            body: { bookingId: booking.json.id, paidOn: "2026-12-09", amountPence: 1700, method: "cash" },
        });
        assert.equal(paid.status, 201, "a cash payment is recorded");
        const expense = await api(base, "/api/admin/expenses", {
            method: "POST",
            cookie,
            body: { paidOn: "2026-12-02", amountPence: 500, categoryId: 1, payee: "Landlord" },
        });
        assert.equal(expense.status, 201, "a bill is recorded");
        const totals = await api(base, "/api/admin/summary?from=2026-12-01&to=2026-12-31", { cookie });
        assert.equal(totals.json.takingsPence, 1700, "takings are £17");
        assert.equal(totals.json.outgoingsPence, 500, "outgoings are £5");
        assert.equal(totals.json.netPence, 1200, "what is left is £12");
        const csv = await api(base, "/api/admin/export?dataset=summary&from=2026-12-01&to=2026-12-31", { cookie });
        assert.equal(csv.status, 200, "the owner can download the summary");
        assert.match(csv.text, /17\.00/, "the CSV shows pounds, not pence");
        assert.match(csv.text, /Ada|takings/, "the download is the summary");
        const diary = await api(base, `/admin/bookings/${booking.json.id}`, { cookie });
        assert.match(diary.text, /window/, "the owner page shows the note");
        assert.equal(diary.text.includes("<script>"), false, "the admin page has no injected script from this note");
    });
});

test("a visit can add a service, move, and be found by phone", async () => {
    const sent = [];
    await withApp(async ({ base, setNow, db }) => {
        db.prepare("UPDATE settings SET ntfy_topic = ? WHERE id = 1").run("bsb-owner-topic1");
        const gents = await optionId(base, "Gents haircut", "1 person");
        const beard = await optionId(base, "Beard trim", "Trim");
        const seniors = await optionId(base, "Seniors haircut", "1 person");
        const both = await api(base, `/api/availability?optionId=${gents}&optionId=${beard}&date=2026-12-08`);
        assert.equal(both.json.pricePence, 2700, "a cut and a beard are £27");
        assert.equal(both.json.durationMinutes, 40, "the visit lasts 40 minutes");
        assert.equal(both.json.slots.some((slot) => slot.label === "17:20"), true, "17:20 still finishes at 18:00");
        assert.equal(both.json.slots.some((slot) => slot.label === "17:40"), false, "17:40 would run past closing");
        const slot = both.json.slots.find((item) => item.label === "12:20");
        const hold = await api(base, "/api/holds", {
            method: "POST",
            body: { optionIds: [gents, beard], start: slot.start },
        });
        assert.equal(hold.status, 201, "the combined visit can be held");
        assert.match(hold.json.service, /Beard trim/, "the hold names the beard");
        assert.equal(hold.json.pricePence, 2700, "the hold price is both services");
        assert.equal(hold.json.staffName, "Neil Whitehouse", "the visit is with Neil");
        const confirmed = await api(base, `/api/bookings/${hold.json.reference}/confirm`, {
            method: "POST",
            body: { firstName: "Sam", lastName: "Visit", phone: "07900888777", email: "sam@example.com" },
        });
        assert.equal(confirmed.status, 200, "the combined visit confirms");
        assert.equal(sent.length, 1, "a booking notice is handed to ntfy");
        assert.match(sent[0].text, /Neil Whitehouse/, "the notice names Neil");
        assert.match(sent[0].text, new RegExp(hold.json.reference), "the notice has the reference");
        assert.equal(sent[0].to, "bsb-owner-topic1", "the notice goes to the ntfy topic");
        const found = await api(base, "/api/bookings?phone=07900 888 777&lastName=visit");
        assert.equal(found.json.bookings.length, 1, "the phone number and last name find the upcoming visit");
        assert.equal(found.json.bookings[0].reference, hold.json.reference, "the phone lookup returns that reference");
        const phoneOnly = await api(base, "/api/bookings?phone=07900888777");
        assert.equal(phoneOnly.status, 400, "a phone number alone does not hand out the reference");
        const wrongName = await api(base, "/api/bookings?phone=07900888777&lastName=Other");
        assert.equal(wrongName.json.bookings.length, 0, "the wrong last name finds nothing");
        const missing = await api(base, "/api/bookings?phone=07900000000&lastName=Visit");
        assert.equal(missing.json.bookings.length, 0, "another phone has no bookings");
        const guessed = await api(base, "/booking?phone=07900888777");
        assert.equal(guessed.text.includes(hold.json.reference), false, "the page does not list a booking for a phone alone");
        const listed = await api(base, "/booking?phone=07900888777&lastName=Visit");
        assert.match(listed.text, new RegExp(hold.json.reference), "the page links the booking found by phone");
        const later = both.json.slots.find((item) => item.label === "15:00");
        const moved = await api(base, `/api/bookings/${hold.json.reference}/reschedule`, {
            method: "POST",
            body: { start: later.start },
        });
        assert.equal(moved.status, 200, "the visit can move before the deadline");
        assert.equal(moved.json.time, "15:00", "the visit is now at 15:00");
        assert.equal(moved.json.pricePence, 2700, "a weekday move keeps the weekday price");
        assert.equal(sent.length, 2, "moving sends another notice");
        const freed = await api(base, `/api/availability?optionId=${gents}&date=2026-12-08`);
        assert.equal(freed.json.slots.some((item) => item.label === "12:20"), true, "the old time is free again");
        const morning = freed.json.slots.find((item) => item.label === "09:00");
        const seniorHold = await api(base, "/api/holds", {
            method: "POST",
            body: { optionId: seniors, start: morning.start },
        });
        await api(base, `/api/bookings/${seniorHold.json.reference}/confirm`, {
            method: "POST",
            body: { firstName: "Ada", lastName: "Price", phone: "07900888666", email: "ada@example.com" },
        });
        const saturday = await api(base, `/api/availability?optionId=${seniors}&date=2026-12-12`);
        const open = saturday.json.slots.find((item) => item.label === "07:40");
        const repriced = await api(base, `/api/bookings/${seniorHold.json.reference}/reschedule`, {
            method: "POST",
            body: { start: open.start },
        });
        assert.equal(repriced.status, 200, "the seniors cut can move to Saturday");
        assert.equal(repriced.json.pricePence, 1700, "Saturday replaces the £14 weekday price");
        assert.match(repriced.json.staffName, /Neil Whitehouse/, "the moved booking still names Neil");
        setNow(new Date("2026-12-12T04:40:00.000Z"));
        const late = await api(base, `/api/bookings/${seniorHold.json.reference}/reschedule`, {
            method: "POST",
            body: { start: open.start },
        });
        assert.equal(late.status, 409, "the deadline itself is too late to move");
        const cookie = await login(base);
        const day = await api(base, "/api/admin/day?date=2026-12-08", { cookie });
        const row = day.json.bookings.find((item) => item.reference === hold.json.reference);
        const paid = await api(base, "/api/admin/payments", {
            method: "POST",
            cookie,
            body: { bookingId: row.id, paidOn: "2026-12-08", amountPence: 2700, method: "cash" },
        });
        assert.equal(paid.status, 201, "the visit can be paid in one amount");
        const summary = await api(base, "/api/admin/summary?from=2026-12-01&to=2026-12-31", { cookie });
        const gentsRow = summary.json.byService.find((item) => item.name.startsWith("Gents"));
        const beardRow = summary.json.byService.find((item) => item.name.startsWith("Beard"));
        assert.equal(gentsRow.pence, 1700, "the cut keeps its own share of the payment");
        assert.equal(beardRow.pence, 1000, "the beard keeps its own share of the payment");
        assert.equal(summary.json.takingsPence, 2700, "takings count the payment once");
    }, {
        mail: {
            async sendConfirmation(message) {
                sent.push(message);
                return { sent: true };
            },
        },
    });
});

test("a broken mailer does not undo the booking", async () => {
    await withApp(async ({ base, db }) => {
        db.prepare("UPDATE settings SET ntfy_topic = ? WHERE id = 1").run("bsb-owner-topic1");
        const gents = await optionId(base, "Gents haircut", "1 person");
        const day = await api(base, `/api/availability?optionId=${gents}&date=2026-12-08`);
        const slot = day.json.slots.find((item) => item.label === "10:00");
        const hold = await api(base, "/api/holds", { method: "POST", body: { optionId: gents, start: slot.start } });
        const confirmed = await api(base, `/api/bookings/${hold.json.reference}/confirm`, {
            method: "POST",
            body: { firstName: "Ned", lastName: "Post", phone: "07900888555", email: "ned@example.com" },
        });
        assert.equal(confirmed.status, 200, "the booking stands when ntfy fails");
        assert.equal(confirmed.json.status, "confirmed", "the booking is confirmed");
    }, {
        mail: {
            async sendConfirmation() {
                throw new Error("smtp down");
            },
        },
    });
});

test("eight bad passwords lock the owner out", async () => {
    await withApp(async ({ base }) => {
        for (let i = 0; i < 7; i += 1) {
            const attempt = await api(base, "/api/admin/login", { method: "POST", body: { password: "wrong-password" } });
            assert.equal(attempt.status, 401, "a wrong password is refused");
        }
        const eighth = await api(base, "/api/admin/login", { method: "POST", body: { password: "wrong-password" } });
        assert.equal(eighth.status, 429, "the eighth failure locks sign-in");
        const correct = await api(base, "/api/admin/login", { method: "POST", body: { password: "correct-horse" } });
        assert.equal(correct.status, 429, "the right password stays locked for the wait");
        assert.equal(correct.json.error.code, "locked", "the API says the sign-in is locked");
    });
});

test("a hostile name does not drop the bookings table", async () => {
    await withApp(async ({ base }) => {
        const gents = await optionId(base, "Gents haircut", "1 person");
        const day = await api(base, `/api/availability?optionId=${gents}&date=2026-12-09`);
        const slot = day.json.slots.find((item) => item.label === "16:00");
        const held = await api(base, "/api/holds", { method: "POST", body: { optionId: gents, start: slot.start } });
        const confirmed = await api(base, `/api/bookings/${held.json.reference}/confirm`, {
            method: "POST",
            body: {
                firstName: "Robert",
                lastName: "Robert'); DROP TABLE bookings;--",
                phone: "07900111000",
            },
        });
        assert.equal(confirmed.status, 200, "the name is stored as text");
        const services = await api(base, "/api/services");
        assert.equal(services.status, 200, "the menu still loads after the hostile name");
        const again = await api(base, `/api/bookings/${held.json.reference}`);
        assert.equal(again.status, 200, "the booking row is still there");
    });
});

test("a forwarding header cannot choose the lock bucket", () => {
    const tunnel = {
        socket: { remoteAddress: "127.0.0.1" },
        headers: { "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": "198.51.100.4" },
    };
    assert.equal(clientIp(tunnel), "203.0.113.9", "the tunnel's client address is the cloudflare header");
    const spoofed = {
        socket: { remoteAddress: "198.51.100.8" },
        headers: { "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": "203.0.113.9" },
    };
    assert.equal(clientIp(spoofed), "198.51.100.8", "a direct connection ignores a client-supplied address");
    const junk = {
        socket: { remoteAddress: "127.0.0.1" },
        headers: { "cf-connecting-ip": "not-an-ip" },
    };
    assert.equal(clientIp(junk), "127.0.0.1", "a header that is not an address is ignored");
});

test("sign-out and a password change both kill the old cookie", async () => {
    await withApp(async ({ base, db }) => {
        const first = await api(base, "/api/admin/login", { method: "POST", body: { password: "correct-horse" } });
        const issued = first.headers.getSetCookie().join(" ");
        assert.match(issued, /HttpOnly/, "the owner cookie is not readable by script");
        assert.match(issued, /SameSite=Strict/, "another site does not send the owner cookie");
        const cookie = issued.split(";")[0];
        const out = await api(base, "/api/admin/logout", { method: "POST", cookie });
        assert.equal(out.status, 200, "sign-out answers");
        const afterOut = await api(base, "/api/admin/day?date=2026-12-08", { cookie });
        assert.equal(afterOut.status, 401, "the signed-out cookie no longer opens the diary");

        const again = await login(base);
        db.prepare("DELETE FROM admin_session").run();
        const forged = await api(base, "/api/admin/day?date=2026-12-08", { cookie: again });
        assert.equal(forged.status, 401, "a cookie with no session row is refused");

        const live = await login(base);
        const mismatch = await api(base, "/admin/password", {
            method: "POST",
            cookie: live,
            body: { current: "correct-horse", next: "correct-horse-2", again: "different-horse" },
        });
        assert.match(mismatch.headers.get("location"), /error=mismatch/, "the two new passwords must match");
        const weak = await api(base, "/admin/password", {
            method: "POST",
            cookie: live,
            body: { current: "correct-horse", next: "short", again: "short" },
        });
        assert.match(weak.headers.get("location"), /error=weak/, "a short password is refused");
        const wrong = await api(base, "/admin/password", {
            method: "POST",
            cookie: live,
            body: { current: "not-the-password", next: "correct-horse-2", again: "correct-horse-2" },
        });
        assert.match(wrong.headers.get("location"), /error=login/, "the current password is checked");
        const changed = await api(base, "/admin/password", {
            method: "POST",
            cookie: live,
            body: { current: "correct-horse", next: "correct-horse-2", again: "correct-horse-2" },
        });
        assert.equal(changed.status, 303, "the new password is saved");
        assert.match(changed.headers.get("location"), /saved=password/, "the page says the password changed");
        const stale = await api(base, "/api/admin/day?date=2026-12-08", { cookie: live });
        assert.equal(stale.status, 401, "the cookie from before the change is refused");
        const fresh = changed.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ");
        const day = await api(base, "/api/admin/day?date=2026-12-08", { cookie: fresh });
        assert.equal(day.status, 200, "the new cookie opens the diary");
        const oldPassword = await api(base, "/api/admin/login", { method: "POST", body: { password: "correct-horse" } });
        assert.equal(oldPassword.status, 401, "the old password no longer signs in");
        const newPassword = await api(base, "/api/admin/login", { method: "POST", body: { password: "correct-horse-2" } });
        assert.equal(newPassword.status, 200, "the new password signs in");
    });
});

test("a reset link works once and only when an ntfy topic is saved", async () => {
    const sent = [];
    await withApp(async ({ base, db }) => {
        const gate = await api(base, "/admin/login");
        assert.match(gate.text, /href="\/admin\/reset"/, "sign-in offers a password reset");
        const quiet = await api(base, "/admin/reset-request", { method: "POST", body: {} });
        assert.match(quiet.headers.get("location"), /saved=reset_sent/, "the page does not say whether a topic is saved");
        assert.equal(sent.length, 0, "no topic means no notification");
        db.prepare("UPDATE settings SET ntfy_topic = ? WHERE id = 1").run("bsb-owner-topic1");
        const asked = await api(base, "/admin/reset-request", { method: "POST", body: {} });
        assert.match(asked.headers.get("location"), /saved=reset_sent/, "the request is accepted");
        assert.equal(sent.length, 1, "one reset notice is sent");
        assert.equal(sent[0].to, "bsb-owner-topic1", "the reset goes to the ntfy topic");
        const found = sent[0].text.match(/\/admin\/reset\/([A-Za-z0-9_-]+)/);
        assert.ok(found, "the notice carries the reset link");
        db.prepare("UPDATE password_reset SET expires_at = ? WHERE id = 1").run(Date.now() - 1000);
        const stale = await api(base, `/admin/reset/${found[1]}`);
        assert.equal(stale.status, 400, "an expired link does not show the form");
        const again = await api(base, "/admin/reset-request", { method: "POST", body: {} });
        assert.match(again.headers.get("location"), /saved=reset_sent/, "a fresh link can be asked for");
        const link = sent[1].text.match(/\/admin\/reset\/([A-Za-z0-9_-]+)/);
        const weak = await api(base, `/admin/reset/${link[1]}`, {
            method: "POST",
            body: { next: "short", again: "short" },
        });
        assert.match(weak.headers.get("location"), /error=weak/, "the new password still has to be long enough");
        const done = await api(base, `/admin/reset/${link[1]}`, {
            method: "POST",
            body: { next: "correct-horse-9", again: "correct-horse-9" },
        });
        assert.equal(done.status, 303, "the reset sets the password");
        assert.match(done.headers.get("location"), /\/admin\?saved=password/, "the owner lands in the diary");
        const reused = await api(base, `/admin/reset/${link[1]}`, {
            method: "POST",
            body: { next: "another-password-99", again: "another-password-99" },
        });
        assert.match(reused.headers.get("location"), /error=reset_bad/, "the link cannot be used twice");
        const oldPassword = await api(base, "/api/admin/login", { method: "POST", body: { password: "correct-horse" } });
        assert.equal(oldPassword.status, 401, "the password from before the reset is refused");
        const nextPassword = await api(base, "/api/admin/login", { method: "POST", body: { password: "another-password-99" } });
        assert.equal(nextPassword.status, 401, "the second attempt did not change the password");
        const signed = await api(base, "/api/admin/login", { method: "POST", body: { password: "correct-horse-9" } });
        assert.equal(signed.status, 200, "the password from the link signs in");
    }, {
        mail: {
            async sendConfirmation(message) {
                sent.push(message);
            },
        },
    });
});

test("settings stores the ntfy topic and the morning list goes once", async () => {
    const sent = [];
    await withApp(async ({ base, db }) => {
        const stranger = await api(base, "/admin/settings");
        assert.equal(stranger.status, 303, "settings needs the owner");
        const cookie = await login(base);
        const saved = await api(base, "/admin/settings/notify", {
            method: "POST",
            cookie,
            body: { topic: "bsb-owner-topic1", server: "https://ntfy.example" },
        });
        assert.match(saved.headers.get("location"), /saved=ntfy/, "the topic is saved");
        const page = await api(base, "/admin/settings", { cookie });
        assert.match(page.text, /value="bsb-owner-topic1"/, "the saved topic is shown");
        assert.match(page.text, /value="https:\/\/ntfy\.example"/, "the saved server is shown");
        assert.match(page.text, /class="actions">\s*<button type="submit">Save<\/button>\s*<button type="submit" formaction="\/admin\/diary\/send">/, "save and send share one row");
        assert.match(page.text, /name="current"/, "the password form is on the settings page");
        const bad = await api(base, "/admin/settings/notify", {
            method: "POST",
            cookie,
            body: { topic: "nope", server: "https://ntfy.sh" },
        });
        assert.match(bad.headers.get("location"), /error=invalid/, "a short topic is refused");
        const badServer = await api(base, "/admin/settings/notify", {
            method: "POST",
            cookie,
            body: { topic: "bsb-owner-topic1", server: "http://evil.example" },
        });
        assert.match(badServer.headers.get("location"), /error=invalid/, "a public http server is refused");
        const gents = await optionId(base, "Gents haircut", "1 person");
        const day = await api(base, `/api/availability?optionId=${gents}&date=2026-12-08`);
        const slot = day.json.slots.find((item) => item.label === "10:00");
        const booking = await api(base, "/api/admin/bookings", {
            method: "POST",
            cookie,
            body: {
                optionId: gents,
                start: slot.start,
                firstName: "Pat",
                lastName: "List",
                phone: "07900999000",
                source: "phone",
            },
        });
        assert.equal(booking.status, 201, "the appointment is in the diary");
        await api(base, "/api/admin/blocks", {
            method: "POST",
            cookie,
            body: { date: "2026-12-08", start: "13:00", end: "14:00", reason: "Lunch" },
        });
        const missed = await tickDiary(db, null, new Date("2026-12-08T08:00:00.000Z"));
        assert.equal(missed.sent, false, "nothing is sent when ntfy is not set up");
        assert.equal(
            db.prepare("SELECT diary_sent_on FROM settings WHERE id = 1").get().diary_sent_on,
            null,
            "a failed send is not marked as delivered"
        );
        const monday = await tickDiary(db, { async sendConfirmation(message) { sent.push(message); } }, new Date("2026-12-07T07:00:00.000Z"));
        assert.equal(monday.sent, true, "a closed morning still sends");
        assert.match(sent[0].text, /The shop is closed\./, "monday says the shop is closed");
        const early = await tickDiary(db, { async sendConfirmation(message) { sent.push(message); } }, new Date("2026-12-08T06:30:00.000Z"));
        assert.equal(early.reason, "early", "before 07:00 the list waits");
        assert.equal(sent.length, 1, "the early check does not send");
        const morning = await tickDiary(db, { async sendConfirmation(message) { sent.push(message); } }, new Date("2026-12-08T07:00:00.000Z"));
        assert.equal(morning.sent, true, "the 07:00 list is sent");
        assert.equal(sent[1].to, "bsb-owner-topic1", "the list goes to the saved topic");
        assert.match(sent[1].subject, /Tuesday 8 Dec 2026/, "the subject names the day");
        assert.match(sent[1].text, /10:00–10:20 Pat List · 07900999000/, "the appointment is on the list");
        assert.match(sent[1].text, /13:00–14:00 Blocked · Lunch/, "the blocked hour is on the list");
        const repeat = await tickDiary(db, { async sendConfirmation(message) { sent.push(message); } }, new Date("2026-12-08T09:00:00.000Z"));
        assert.equal(repeat.reason, "sent", "the same morning is not sent twice");
        assert.equal(sent.length, 2, "only one tuesday notice was produced");
        const button = await api(base, "/admin/diary/send", { method: "POST", cookie });
        assert.match(button.headers.get("location"), /saved=diary/, "send now uses the saved topic");
        assert.equal(sent.length, 3, "the button sends a copy");
        const cleared = await api(base, "/admin/settings/notify", { method: "POST", cookie, body: { topic: "" } });
        assert.match(cleared.headers.get("location"), /saved=ntfy/, "a blank topic is saved");
        const empty = await api(base, "/admin/settings", { cookie });
        assert.match(empty.text, /name="topic" maxlength="64" value=""/, "the topic can be cleared");
    }, {
        mail: {
            async sendConfirmation(message) {
                sent.push(message);
            },
        },
    });
});

test("a notice is posted to ntfy as json", async () => {
    const calls = [];
    const mailer = createMailer({
        fetch: async (url, options) => {
            calls.push({ url, body: options.body, type: options.headers["Content-Type"] });
            return { ok: true };
        },
    });
    const result = await mailer.sendConfirmation({
        to: "bsb-owner-topic1",
        server: "https://ntfy.example",
        subject: "Tuesday",
        text: "10:00 Pat",
        click: "https://shop.example/admin/reset/abc",
    });
    assert.equal(result.sent, true, "a 2xx from ntfy counts as sent");
    assert.equal(calls[0].url, "https://ntfy.example", "the post goes to the saved server");
    assert.equal(calls[0].type, "application/json", "the body is json");
    const payload = JSON.parse(calls[0].body);
    assert.equal(payload.topic, "bsb-owner-topic1", "the topic is the destination");
    assert.equal(payload.title, "Tuesday", "the title is the subject");
    assert.equal(payload.message, "10:00 Pat", "the message is the list");
    assert.equal(payload.click, "https://shop.example/admin/reset/abc", "a reset link can be opened from the phone");
    const refused = createMailer({
        fetch: async () => ({ ok: false }),
    });
    const failed = await refused.sendConfirmation({ to: "bsb-owner-topic1", server: "https://ntfy.sh", subject: "No", text: "No" });
    assert.equal(failed.sent, false, "a refused post is not marked sent");
});
