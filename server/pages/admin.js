"use strict";

const { esc, layout } = require("./layout");
const { formatPounds, gbpNumber } = require("../format");

const STATUS = {
    held: "Held",
    confirmed: "Confirmed",
    completed: "Completed",
    cancelled: "Cancelled",
    no_show: "No-show",
};

function money(pence) {
    return esc(formatPounds(pence));
}

function loginPage({ notice }) {
    return layout({
        title: "Owner sign in",
        notice,
        // <h1>Owner sign in</h1>
        // <form method="post" action="/admin/login" class="stack">
        //   <label>Password <input name="password" type="password" autocomplete="current-password" required></label>
        //   <button type="submit">Sign in</button>
        // </form>
        body: `<div class="gate">
          <form method="post" action="/admin/login" class="sign-in">
            <input name="password" type="password" autocomplete="current-password" required aria-label="Password">
            <button type="submit" aria-label="Sign in"></button>
          </form>
          <p class="reset-link"><a href="/admin/reset">Reset password</a></p>
        </div>`,
    });
}

function paidLabel(booking) {
    const price = booking.pricePence || 0;
    const paid = booking.paidPence || 0;
    if (paid <= 0) return "Not paid yet";
    if (paid >= price) return `Paid ${formatPounds(paid)}`;
    return `Paid ${formatPounds(paid)} of ${formatPounds(price)}`;
}

function priceOn(option, saturday) {
    if (saturday && option.saturdayPricePence != null) return option.saturdayPricePence;
    return option.pricePence;
}

function dayPage({ shop, date, dateLabel, closed, bookings, blocks, options, selected, slots, saturday, notice }) {
    const rows = bookings.map((booking) => {
        const who = booking.customer ? `${booking.customer.firstName} ${booking.customer.lastName}` : "Hold";
        return `<li>
          <a href="/admin/bookings/${booking.id}">
            <strong>${esc(booking.time)}</strong>
            ${esc(who)} · ${esc(booking.service || "Booking")}
          </a>
          <span>${money(booking.pricePence)} · ${esc(STATUS[booking.status] || booking.status)} · ${esc(paidLabel(booking))}</span>
        </li>`;
    }).join("");
    const blockRows = blocks.map((block) => (
        `<li>${esc(block.time)}–${esc(block.endTime)} ${esc(block.reason || "Blocked")}
          <form method="post" action="/admin/blocks/${block.id}/delete"><input type="hidden" name="date" value="${esc(date)}"><button type="submit">Remove</button></form>
        </li>`
    )).join("");
    const optionOptions = options.map((option) => {
        const selectedAttr = selected && selected.id === option.id ? " selected" : "";
        return `<option value="${option.id}"${selectedAttr}>${esc(option.serviceName)} · ${esc(option.name)} · ${money(priceOn(option, saturday))}</option>`;
    }).join("");
    let slotField = `<p>Choose a service, then show the free times.</p>`;
    if (selected) {
        const amount = priceOn(selected, saturday);
        const saturdayCut = saturday && selected.saturdayPricePence != null && selected.saturdayPricePence !== selected.pricePence;
        const priceLine = `<p class="price">${money(amount)}${saturdayCut ? " Saturday price" : ""}</p>`;
        if (!slots.length) {
            slotField = `${priceLine}<p>No free times for that service on this day.</p>`;
        } else {
            const choices = slots.map((slot) => `<option value="${esc(slot.start)}">${esc(slot.label)}</option>`).join("");
            slotField = `${priceLine}<label>Time <select name="start" required>${choices}</select></label>
              <label>First name <input name="firstName" required maxlength="60"></label>
              <label>Last name <input name="lastName" required maxlength="60"></label>
              <label>Phone <input name="phone" type="tel" required maxlength="30"></label>
              <label>Email <input name="email" type="email" maxlength="120"></label>
              <fieldset>
                <legend>How did they book?</legend>
                <label><input type="radio" name="source" value="walk_in" checked> Walk-in</label>
                <label><input type="radio" name="source" value="phone"> Phone</label>
              </fieldset>
              <label>Note <input name="note" maxlength="500"></label>
              <button type="submit">Add booking</button>`;
        }
    }
    const addForm = closed
        ? `<p>The shop is closed on this day.</p>`
        : `<h2>Add a booking</h2>
          <form method="get" action="/admin" class="stack">
            <input type="hidden" name="date" value="${esc(date)}">
            <label>Service <select name="option">${optionOptions}</select></label>
            <button type="submit">Show free times</button>
          </form>
          <form method="post" action="/admin/bookings" class="stack">
            <input type="hidden" name="date" value="${esc(date)}">
            ${selected ? `<input type="hidden" name="optionId" value="${selected.id}">` : ""}
            ${slotField}
          </form>`;
    return layout({
        title: dateLabel,
        admin: true,
        notice,
        body: `<p class="eyebrow">${esc(shop.openingLine)}</p>
        <h1>${esc(dateLabel)}</h1>
        <form method="get" action="/admin" class="inline">
          <label>Date <input type="date" name="date" value="${esc(date)}" required></label>
          <button type="submit">Open day</button>
        </form>
        <h2>Bookings</h2>
        ${rows ? `<ul class="diary">${rows}</ul>` : `<p>No bookings yet.</p>`}
        <h2>Blocked</h2>
        ${blockRows ? `<ul class="diary">${blockRows}</ul>` : `<p>Nothing blocked.</p>`}
        <h2>Block time</h2>
        <form method="post" action="/admin/blocks" class="stack">
          <input type="hidden" name="date" value="${esc(date)}">
          <label>From <input name="start" required placeholder="13:00" pattern="[0-2][0-9]:[0-5][0-9]"></label>
          <label>To <input name="end" required placeholder="14:00" pattern="[0-2][0-9]:[0-5][0-9]"></label>
          <label>Reason <input name="reason" maxlength="120"></label>
          <button type="submit">Block this time</button>
        </form>
        <p>Cancel frees the chair. No-show keeps the time closed.</p>
        ${addForm}`,
    });
}

function weekPage({ startLabel, days, notice }) {
    const columns = days.map((day) => {
        const items = day.bookings.map((booking) => {
            const who = booking.customer ? booking.customer.firstName : "Hold";
            return `<li><a href="/admin/bookings/${booking.id}">${esc(booking.time)} ${esc(who)}</a></li>`;
        }).join("");
        return `<section>
          <h2><a href="/admin?date=${esc(day.date)}">${esc(day.dateLabel)}</a></h2>
          ${items ? `<ul>${items}</ul>` : `<p>Clear</p>`}
        </section>`;
    }).join("");
    return layout({
        title: `Week of ${startLabel}`,
        admin: true,
        notice,
        body: `<h1>Week of ${esc(startLabel)}</h1>
        <div class="week">${columns}</div>`,
    });
}

function slotClass(start, span) {
    return `slot-${start}-${span}`;
}

function tickClass(at) {
    return `tick-at-${at}`;
}

function chartCss(chart) {
    // the page policy allows stylesheets from this site only, so each offset is a class
    const rules = [`.gantt { --axis: ${chart.axisMinutes}; --grid: ${chart.grid}; }`];
    const seen = new Set();
    function add(name, body) {
        if (seen.has(name)) return;
        seen.add(name);
        rules.push(`.${name} { ${body} }`);
    }
    for (const tick of chart.ticks) add(tickClass(tick.at), `--at: ${tick.at};`);
    if (chart.nowAt != null) add(`now-at-${chart.nowAt}`, `--at: ${chart.nowAt};`);
    for (const day of chart.days) {
        for (const gap of day.gaps) add(slotClass(gap.start, gap.span), `--start: ${gap.start}; --span: ${gap.span};`);
        for (const bar of day.bars) add(slotClass(bar.start, bar.span), `--start: ${bar.start}; --span: ${bar.span};`);
    }
    return rules.join("\n");
}

const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// view is optional so the chart still renders for a caller that does not page
function chartPage({ chart, notice, view = null, today = "" }) {
    const ticks = chart.ticks.map((tick) => (
        `<span class="tick${tick.edge ? ` tick-${tick.edge}` : ""} ${tickClass(tick.at)}">${esc(tick.label)}</span>`
    )).join("");
    const rows = chart.days.map((day) => {
        const gaps = day.gaps.map((gap) => (
            `<span class="gantt-shut ${slotClass(gap.start, gap.span)}"></span>`
        )).join("");
        const bars = day.bars.map((bar) => {
            // a block covers the hour, it is not a booking chip
            if (bar.kind === "block") {
                return `<a class="gantt-block ${slotClass(bar.start, bar.span)}" href="${esc(bar.href)}" title="${esc(bar.title)}"></a>`;
            }
            const cut = bar.service ? ` bar-${esc(bar.service)}` : "";
            return `<a class="bar bar-${esc(bar.status)}${cut} ${slotClass(bar.start, bar.span)}" href="${esc(bar.href)}" title="${esc(bar.title)}">${esc(bar.label)}</a>`;
        }).join("");
        // const names = day.bars.map((bar) => (
        //     `<a class="gantt-who" href="${esc(bar.href)}">${esc(bar.label)}</a>`
        // )).join("");
        // const who = day.bars.map((bar) => bar.label).join(", ");
        // const names = day.bars.length
        //     ? `<span class="gantt-names" title="${esc(who)}">${day.bars.map((bar) => (
        //         `<a class="gantt-who" href="${esc(bar.href)}">${esc(bar.label)}</a>`
        //     )).join("")}</span>`
        //     : "";
        // two names, then a count; the chip does not grow with the list
        const people = day.bars.filter((bar) => bar.kind !== "block");
        const shown = people.slice(0, 2);
        const extra = people.length - shown.length;
        const nameLinks = shown.map((bar) => (
            `<a class="gantt-who" href="${esc(bar.href)}">${esc(bar.who || bar.label)}</a>`
        )).join("");
        const more = extra > 0
            ? `<a class="gantt-more" href="/admin?date=${esc(day.date)}">+${extra} more</a>`
            : "";
        const names = nameLinks ? `<span class="gantt-names">${nameLinks}${more}</span>` : "";
        const nowLine = day.today && chart.nowAt != null ? `<span class="gantt-now now-at-${chart.nowAt}" title="Now"></span>` : "";
        const classes = ["gantt-row"];
        if (day.today) classes.push("gantt-today");
        if (day.weekStart) classes.push("gantt-week");
        const count = day.count ? ` <span class="gantt-count">${day.count}</span>` : "";
        // return `<div class="gantt-row">
        //   <div class="gantt-label"><a href="/admin?date=${esc(day.date)}">${esc(day.label)}</a>${names}</div>
        //   <div class="gantt-track">${gaps}${bars}</div>
        // </div>`;
        return `<div class="${classes.join(" ")}">
          <div class="gantt-label"><span class="gantt-day"><a href="/admin?date=${esc(day.date)}">${esc(day.label)}</a>${count}</span>${names}</div>
          <div class="gantt-track">${gaps}${bars}${nowLine}</div>
        </div>`;
    }).join("");
    const count = chart.bookingCount === 1 ? "1 booking" : `${chart.bookingCount} bookings`;
    let heading = "All bookings";
    let pager = "";
    let sheet = "/admin/chart.css";
    if (view) {
        const href = (v, date) => `/admin/chart?view=${v}&amp;date=${esc(date)}`;
        const [year, month] = view.from.split("-").map(Number);
        heading = view.view === "month" ? `${MONTHS_LONG[month - 1]} ${year}` : `Week of ${chart.fromLabel}`;
        sheet = `/admin/chart.css?view=${esc(view.view)}&amp;date=${esc(view.anchor)}`;
        pager = `<div class="chart-bar">
          <p class="chart-steps">
            <a class="step-link" href="${href(view.view, view.prev)}">‹ Previous</a>
            <a class="step-link" href="${href(view.view, today)}">Today</a>
            <a class="step-link" href="${href(view.view, view.next)}">Next ›</a>
          </p>
          <p class="chart-views">
            <a class="step-link${view.view === "week" ? " is-on" : ""}" href="${href("week", view.anchor)}"${view.view === "week" ? ` aria-current="page"` : ""}>Week</a>
            <a class="step-link${view.view === "month" ? " is-on" : ""}" href="${href("month", view.anchor)}"${view.view === "month" ? ` aria-current="page"` : ""}>Month</a>
          </p>
          <form method="get" action="/admin/chart" class="inline chart-jump">
            <input type="hidden" name="view" value="${esc(view.view)}">
            <label>Go to <input type="date" name="date" value="${esc(view.anchor)}" required></label>
            <button type="submit">Go</button>
          </form>
        </div>`;
    }
    return layout({
        title: heading,
        admin: true,
        wide: true,
        // extraHead: `<link rel="stylesheet" href="/admin/chart.css">`,
        extraHead: `<link rel="stylesheet" href="${sheet}">`,
        notice,
        // body: `<h1>All bookings</h1>
        body: `<h1>${esc(heading)}</h1>
        ${pager}
        <p>${esc(chart.fromLabel)} to ${esc(chart.toLabel)}. ${esc(count)}. A bar starts at the appointment time and lasts for the cut. Shaded time is outside opening hours.</p>
        <ul class="legend">
          <li><i class="swatch bar-confirmed"></i> Confirmed</li>
          <li><i class="swatch bar-held"></i> Held</li>
          <li><i class="swatch bar-completed"></i> Completed</li>
          <li><i class="swatch bar-no_show"></i> No-show</li>
          <li><i class="swatch bar-cancelled"></i> Cancelled</li>
          <li><i class="swatch bar-block"></i> Blocked</li>
        </ul>
        <ul class="legend">
          <li><i class="swatch bar-confirmed bar-adult"></i> Adult</li>
          <li><i class="swatch bar-confirmed bar-senior"></i> Senior</li>
          <li><i class="swatch bar-confirmed bar-child"></i> Child</li>
          <li><i class="swatch bar-confirmed bar-beard"></i> Beard</li>
          <li><i class="swatch bar-confirmed bar-mix"></i> More than one</li>
        </ul>
        <div class="gantt">
          <div class="gantt-head">
            <span class="gantt-label">Date</span>
            <div class="gantt-scale">${ticks}</div>
          </div>
          ${rows}
        </div>`,
    });
}

function bookingAdminPage({ booking, notice }) {
    const who = booking.customer
        ? `${booking.customer.firstName} ${booking.customer.lastName}`
        : "No name yet";
    const phone = booking.customer ? booking.customer.phone : "";
    const email = booking.customer && booking.customer.email ? booking.customer.email : "";
    const balance = Math.max(0, (booking.pricePence || 0) - (booking.paidPence || 0));
    const statuses = ["confirmed", "completed", "no_show", "cancelled"].map((status) => (
        `<form method="post" action="/admin/bookings/${booking.id}/status">
          <input type="hidden" name="status" value="${status}">
          <button type="submit"${booking.status === status ? " disabled" : ""}>${esc(STATUS[status])}</button>
        </form>`
    )).join("");
    return layout({
        title: who,
        admin: true,
        notice,
        body: `<p><a href="/admin?date=${esc(booking.date)}">Back to the day</a></p>
        <h1>${esc(who)}</h1>
        <p class="summary">${esc(booking.dateLabel)} · ${esc(booking.time)}–${esc(booking.endTime)}</p>
        <p>${esc(booking.service || "")} · ${money(booking.pricePence)} · ${esc(paidLabel(booking))}</p>
        <p>Status: ${esc(STATUS[booking.status] || booking.status)} · ${esc(booking.source)} · ${esc(booking.reference)}</p>
        ${phone ? `<p><a href="tel:${esc(phone)}">${esc(phone)}</a></p>` : ""}
        ${email ? `<p>${esc(email)}</p>` : ""}
        ${booking.note ? `<p>Note: ${esc(booking.note)}</p>` : ""}
        <div class="actions">${statuses}</div>
        <p>Cancel frees the chair. No-show keeps the time closed.</p>
        <h2>Note</h2>
        <form method="post" action="/admin/bookings/${booking.id}/note" class="stack">
          <label>Note <textarea name="note" maxlength="500">${esc(booking.note || "")}</textarea></label>
          <button type="submit">Save note</button>
        </form>
        <h2>Take a payment</h2>
        <form method="post" action="/admin/payments" class="stack">
          <input type="hidden" name="bookingId" value="${booking.id}">
          <input type="hidden" name="returnTo" value="/admin/bookings/${booking.id}">
          <label>Date <input type="date" name="paidOn" value="${esc(booking.date)}" required></label>
          <label>Amount in pounds <input name="amountPounds" inputmode="decimal" required value="${balance ? esc(gbpNumber(balance)) : ""}"></label>
          <label>Method
            <select name="method">
              <option value="cash">Cash</option>
              <option value="card">Card</option>
              <option value="other">Other</option>
            </select>
          </label>
          <label>Note <input name="note" maxlength="200"></label>
          <button type="submit">Record payment</button>
        </form>`,
    });
}

function moneyPage({ summary, payments, expenses, categories, today, notice }) {
    const methods = summary.byMethod.map((row) => `<li>${esc(row.method)} ${money(row.pence)}</li>`).join("");
    const services = summary.byService.map((row) => `<li>${esc(row.name)} ${money(row.pence)}</li>`).join("");
    const paymentRows = payments.map((payment) => (
        `<tr>
          <td>${esc(payment.paid_on)}</td>
          <td>${esc(payment.method)}</td>
          <td>${money(payment.amount_pence)}</td>
          <td>${esc(payment.reference || "Not linked")}</td>
          <td>${esc(payment.note || "")}</td>
          <td><form method="post" action="/admin/payments/${payment.id}/delete"><button type="submit">Remove</button></form></td>
        </tr>`
    )).join("");
    const expenseRows = expenses.map((expense) => (
        `<tr>
          <td>${esc(expense.paid_on)}</td>
          <td>${esc(expense.category)}</td>
          <td>${esc(expense.payee || "")}</td>
          <td>${money(expense.amount_pence)}</td>
          <td>${esc(expense.note || "")}</td>
          <td><form method="post" action="/admin/expenses/${expense.id}/delete"><button type="submit">Remove</button></form></td>
        </tr>`
    )).join("");
    const categoryOptions = categories.map((category) => `<option value="${category.id}">${esc(category.name)}</option>`).join("");
    const query = `from=${esc(summary.from)}&amp;to=${esc(summary.to)}`;
    return layout({
        title: "Money",
        admin: true,
        notice,
        body: `<h1>Money in and out</h1>
        <form method="get" action="/admin/money" class="inline">
          <label>From <input type="date" name="from" value="${esc(summary.from)}" required></label>
          <label>To <input type="date" name="to" value="${esc(summary.to)}" required></label>
          <button type="submit">Show</button>
        </form>
        <div class="figures">
          <p><span>In</span> <strong>${money(summary.takingsPence)}</strong></p>
          <p><span>Out</span> <strong>${money(summary.outgoingsPence)}</strong></p>
          <p><span>Left</span> <strong>${money(summary.netPence)}</strong></p>
        </div>
        <h2>By method</h2>
        <ul>${methods}</ul>
        ${summary.unlinkedPence ? `<p>Not linked to a booking: ${money(summary.unlinkedPence)}</p>` : ""}
        <h2>By service</h2>
        ${services ? `<ul>${services}</ul>` : `<p>No service takings in this range.</p>`}
        <p class="downloads">
          <a href="/admin/export?dataset=bookings&amp;${query}">Download bookings</a>
          <a href="/admin/export?dataset=payments&amp;${query}">Download payments</a>
          <a href="/admin/export?dataset=expenses&amp;${query}">Download bills</a>
          <a href="/admin/export?dataset=summary&amp;${query}">Download summary</a>
        </p>
        <h2>Payments</h2>
        ${paymentRows ? `<div class="sheet"><table><thead><tr><th>Date</th><th>Method</th><th>Amount</th><th>Booking</th><th>Note</th><th></th></tr></thead><tbody>${paymentRows}</tbody></table></div>` : `<p>No payments in this range.</p>`}
        <h2>Record a payment with no booking</h2>
        <form method="post" action="/admin/payments" class="stack">
          <input type="hidden" name="returnTo" value="/admin/money?from=${esc(summary.from)}&amp;to=${esc(summary.to)}">
          <label>Date <input type="date" name="paidOn" value="${esc(today)}" required></label>
          <label>Amount in pounds <input name="amountPounds" inputmode="decimal" required></label>
          <label>Method <select name="method"><option value="cash">Cash</option><option value="card">Card</option><option value="other">Other</option></select></label>
          <label>Note <input name="note" maxlength="200"></label>
          <button type="submit">Record payment</button>
        </form>
        <h2>Bills and outgoings</h2>
        ${expenseRows ? `<div class="sheet"><table><thead><tr><th>Date</th><th>Category</th><th>Payee</th><th>Amount</th><th>Note</th><th></th></tr></thead><tbody>${expenseRows}</tbody></table></div>` : `<p>No bills in this range.</p>`}
        <form method="post" action="/admin/expenses" class="stack">
          <input type="hidden" name="returnTo" value="/admin/money?from=${esc(summary.from)}&amp;to=${esc(summary.to)}">
          <label>Date <input type="date" name="paidOn" value="${esc(today)}" required></label>
          <label>Amount in pounds <input name="amountPounds" inputmode="decimal" required></label>
          <label>Category <select name="categoryId">${categoryOptions}</select></label>
          <label>Payee <input name="payee" maxlength="80"></label>
          <label>Note <input name="note" maxlength="200"></label>
          <button type="submit">Record bill</button>
        </form>
        <h2>New category</h2>
        <form method="post" action="/admin/categories" class="inline">
          <label>Name <input name="name" required maxlength="40"></label>
          <button type="submit">Add category</button>
        </form>`,
    });
}

function settingsPage({ topic, server, lastSent, notice }) {
    const sent = lastSent
        ? `<p>Last morning list: ${esc(lastSent)}.</p>`
        : `<p>The morning list has not been sent yet.</p>`;
    // const send = email
    //     ? `<form method="post" action="/admin/diary/send"><button type="submit">Send today's list</button></form>`
    //     : "";
    // the two submits share one row. a second form was a block, so the buttons touched.
    const send = topic
        ? `<button type="submit" formaction="/admin/diary/send">Send today's list</button>`
        : "";
    return layout({
        title: "Settings",
        admin: true,
        notice,
        body: `<h1>Settings</h1>
        <h2>Notifications</h2>
        <p>Bookings, the 07:00 list, and password resets are sent to this ntfy topic. Subscribe to the same topic in the ntfy app. The name is a secret. Leave it blank to stop the messages.</p>
        ${sent}
        <form method="post" action="/admin/settings/notify" class="stack">
          <label>Topic <input name="topic" maxlength="64" value="${esc(topic)}" autocomplete="off" spellcheck="false"></label>
          <label>Server <input name="server" maxlength="120" value="${esc(server)}" autocomplete="off" spellcheck="false"></label>
          <div class="actions">
            <button type="submit">Save</button>
            ${send}
          </div>
        </form>
        <h2>Password</h2>
        <p>At least 10 characters. Changing it signs out every other session.</p>
        <form method="post" action="/admin/password" class="stack">
          <label>Current password <input name="current" type="password" required maxlength="200" autocomplete="current-password"></label>
          <label>New password <input name="next" type="password" required minlength="10" maxlength="200" autocomplete="new-password"></label>
          <label>Repeat new password <input name="again" type="password" required minlength="10" maxlength="200" autocomplete="new-password"></label>
          <button type="submit">Change password</button>
        </form>`,
    });
}

function resetRequestPage({ notice }) {
    return layout({
        title: "Reset password",
        notice,
        body: `<div class="gate">
          <form method="post" action="/admin/reset-request" class="stack">
            <p>If an ntfy topic is saved, a reset link is sent there. The link works once, for 20 minutes.</p>
            <button type="submit">Send a reset link</button>
          </form>
          <p class="reset-link"><a href="/admin/login">Back to sign in</a></p>
        </div>`,
    });
}

function resetPasswordPage({ token, notice }) {
    return layout({
        title: "Set a new password",
        notice,
        body: `<form method="post" action="/admin/reset/${esc(token)}" class="stack">
          <h1>Set a new password</h1>
          <p>At least 10 characters. This link works once.</p>
          <label>New password <input name="next" type="password" required minlength="10" maxlength="200" autocomplete="new-password"></label>
          <label>Repeat new password <input name="again" type="password" required minlength="10" maxlength="200" autocomplete="new-password"></label>
          <button type="submit">Set password</button>
        </form>`,
    });
}

function resetExpiredPage({ notice }) {
    return layout({
        title: "Reset password",
        notice,
        body: `<p><a href="/admin/reset">Ask for another link</a></p>`,
    });
}

function importPage({ result, notice }) {
    let report = "";
    if (result) {
        const failed = result.failed.map((row) => `<li>Line ${row.line}: ${esc(row.message)}</li>`).join("");
        report = `<p>Imported ${result.imported}.</p>${failed ? `<ul>${failed}</ul>` : ""}`;
    }
    return layout({
        title: "Import bookings",
        admin: true,
        notice,
        body: `<h1>Import bookings</h1>
        <p>Paste one booking per line. Times are UK time, for example 2026-12-09 15:00. price_pence is 1700 for £17. Leave price or duration blank to use the menu.</p>
        <p><a href="/admin/import.csv">Download the header</a></p>
        <pre>start_local,duration_minutes,service_name,option_name,price_pence,first_name,last_name,phone,email,note</pre>
        ${report}
        <form method="post" action="/admin/import" class="stack">
          <label>CSV <textarea name="csv" required rows="12"></textarea></label>
          <button type="submit">Import</button>
        </form>`,
    });
}

module.exports = {
    loginPage,
    dayPage,
    weekPage,
    chartPage,
    chartCss,
    bookingAdminPage,
    moneyPage,
    importPage,
    settingsPage,
    resetRequestPage,
    resetPasswordPage,
    resetExpiredPage,
};
