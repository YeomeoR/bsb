"use strict";

const { esc, layout } = require("./layout");
const { formatPounds, durationLabel, leadLabel, shortDate } = require("../format");
const { weekdayNumber } = require("../time");

function saturdayNote(text) {
    // the saturday figure is not the price you pay on a weekday
    return ` <em class="sat-price">(${esc(text)})</em>`;
}

function cutPhoto(name) {
    // each service is a cut-out sticker; the hero keeps the wide chair crop
    // "Seniors haircut": "cut-senior.jpg",
    const file = {
        "Seniors haircut": "cut-senior.png",
        "Gents haircut": "cut-gents.png",
        "Child haircut, up to 12": "cut-child.png",
        "Beard trim": "cut-beard.png",
    }[name] || "chair-hero.jpg";
    return `/${file}?v=2`;
}

function priceLabel(option) {
    const weekday = esc(formatPounds(option.pricePence));
    if (option.saturdayPricePence != null && option.saturdayPricePence !== option.pricePence) {
        return `${weekday}${saturdayNote(`Saturday ${formatPounds(option.saturdayPricePence)}`)}`;
    }
    return weekday;
}

function homePage({ shop, services, notice }) {
    const order = [1, 2, 3, 4, 5, 6, 0];
    const hours = order.map((weekday) => shop.hours.find((row) => row.weekday === weekday));
    // const cards = services.map((service) => {
    //     const href = service.options.length === 1
    //         ? `/book?option=${service.options[0].id}`
    //         : `/book?service=${service.id}`;
    //     const prices = service.options.map((option) => (
    //         `<li>${esc(option.name)} · ${priceLabel(option)} · ${esc(durationLabel(option.durationMinutes))}</li>`
    //     )).join("");
    //     return `<article class="card">...</article>`;
    // }).join("");
    // one row per service, the same shape as the original site: name, price, time, a picture of the chair
    const cards = services.map((service) => {
        const href = service.options.length === 1
            ? `/book?option=${service.options[0].id}`
            : `/book?service=${service.id}`;
        const prices = service.options.map((option) => (
            `${esc(option.name)} · ${priceLabel(option)} · ${esc(durationLabel(option.durationMinutes))}`
        )).join("<br>");
        // <img src="/chair-hero.jpg?v=1" width="2200" height="980" alt="">
        return `<a class="menu-row" href="${href}">
          <img src="${cutPhoto(service.name)}" width="1024" height="1024" alt="">
          <span>
            <strong>${esc(service.name)}</strong>
            <span class="menu-note">${esc(service.description)}</span>
            <span class="menu-price">${prices}</span>
          </span>
        </a>`;
    }).join("");
    const hourRows = hours.map((row) => (
        `<tr><th scope="row">${esc(row.name)}</th><td>${row.closed ? "Closed" : `${esc(row.opensAt)}–${esc(row.closesAt)}`}</td></tr>`
    )).join("");
    // <h1>Book a chair</h1>
    // <a href="tel:+447950119468">${esc(shop.phone)}</a>
    // the frame shows the whole chair, arms and footrest included
    return layout({
        title: "Bridge Street Barbers",
        wide: true,
        notice,
        // <img class="hero-chair" src="/chair.jpg?v=2" ...>
        // the wide crop is the same photograph the original site uses across the top
        body: `<figure class="hero-bleed">
          <img src="/chair-hero.jpg?v=1" width="2200" height="980" alt="The chair at Bridge Street Barbers">
        </figure>
        <section class="intro">
          <div>
            <h1>${esc(shop.name)}</h1>
            <p class="eyebrow">${esc(shop.address)} · <a href="tel:+447950119468">${esc(shop.phone)}</a></p>
            <p class="hero-open">${esc(shop.openingLine)}</p>
            <p class="lead">${esc(shop.saturdayRule)} You pay at the shop. Cancel up to ${esc(leadLabel(shop.cancellationLeadMinutes))} before.</p>
          </div>
          <p class="hero-actions">
            <a class="button" href="/book">Book</a>
            <a class="button button-line" href="/booking">My booking</a>
          </p>
        </section>
        <h2>Service menu</h2>
        <div class="menu-list">${cards}</div>
        <h2>The shop</h2>
        <div class="shop-band">
          <figure>
            <img src="/chair.jpg?v=2" width="1156" height="1500" alt="The whole chair, with its chrome footboard">
            <figcaption>The chair. Vintage hydraulic, diamond stitched and piped in red, square chrome arms, ribbed footboard.</figcaption>
          </figure>
          <figure>
            <img src="/tools.jpg?v=1" width="1600" height="1067" alt="Clippers, scissors, a razor and a comb">
            <figcaption>Clippers, scissors, a razor and a comb. The nearest chair still made is the Takara Belmont Elegance 225 Diamond Stitch, in black with white piping.</figcaption>
          </figure>
        </div>
        <h2>Hours</h2>
        <table class="hours"><tbody>${hourRows}</tbody></table>`,
    });
}

function bookChoices({ shop, services, serviceId, notice }) {
    const chosen = services.find((service) => service.id === serviceId);
    // const list = (chosen ? [chosen] : services).map((service) => {
    //     const options = service.options.map((option) => (
    //         `<a class="choice" href="/book?option=${option.id}">
    //           <strong>${esc(service.name)}</strong>
    //           <span>${esc(option.name)} · ${esc(durationLabel(option.durationMinutes))}</span>
    //           <span>${priceLabel(option)}</span>
    //         </a>`
    //     )).join("");
    //     return options;
    // }).join("");
    // one card per service, options as rows: the name is said once and the price lines up on the right
    const list = (chosen ? [chosen] : services).map((service) => {
        const rows = service.options.map((option) => (
            `<li><a class="pick" href="/book?option=${option.id}">
              <span class="pick-name">${esc(option.name)} <span class="pick-time">${esc(durationLabel(option.durationMinutes))}</span></span>
              <span class="pick-price">${priceLabel(option)}</span>
            </a></li>`
        )).join("");
        return `<section class="choice">
          <img src="${cutPhoto(service.name)}" width="1024" height="1024" alt="">
          <h2>${esc(service.name)}</h2>
          ${service.description ? `<p>${esc(service.description)}</p>` : ""}
          <ul class="picks">${rows}</ul>
        </section>`;
    }).join("");
    return layout({
        title: "Choose a cut",
        notice,
        body: `<p class="step">Step 1 of 3</p>
        <h1>${chosen ? esc(chosen.name) : "Choose a cut"}</h1>
        <p>${esc(shop.saturdayRule)}</p>
        <div class="choices">${list}</div>`,
    });
}

function pricesDiffer(option) {
    return option.saturdayPricePence != null && option.saturdayPricePence !== option.pricePence;
}

function priceForDay(option, dayName) {
    if (dayName === "Sat" && pricesDiffer(option)) return option.saturdayPricePence;
    return option.pricePence;
}

function visitQuery(options) {
    return options.map((option) => `option=${option.id}`).join("&amp;");
}

function visitPrice(options, dayName) {
    return options.reduce((sum, option) => sum + priceForDay(option, dayName), 0);
}

function bookTimes({ shop, options, catalogue = [], date, calendar, availability, notice, moving = null }) {
    const days = calendar.days;
    const selected = days.find((day) => day.date === date);
    const saturday = Boolean(date) && weekdayNumber(date, shop.timezone) === 6;
    const differs = options.some(pricesDiffer);
    const duration = options.reduce((sum, option) => sum + option.durationMinutes, 0);
    // the heading follows the chosen day. the old site left the weekday price on screen after saturday was picked.
    let priceLine = esc(formatPounds(visitPrice(options, "")));
    if (date && availability && availability.pricePence != null) {
        priceLine = esc(formatPounds(availability.pricePence));
        if (saturday && differs) priceLine += saturdayNote("Saturday price");
    } else if (differs) {
        priceLine = `${esc(formatPounds(visitPrice(options, "")))}${saturdayNote(`Saturday ${formatPounds(visitPrice(options, "Sat"))}`)}`;
    }
    const dayHref = (day) => moving
        ? `/booking/${esc(moving.reference)}/reschedule?date=${esc(day.date)}`
        : `/book?${visitQuery(options)}&amp;date=${esc(day.date)}`;
    // const dayLinks = days.map((day) => {
    //     if (day.closed) return `<li><span class="shut">${esc(day.name)} ${esc(day.number)} closed</span></li>`;
    //     const current = day.date === date ? ` class="current"` : "";
    //     const chip = differs ? `<span class="day-price">${esc(formatPounds(visitPrice(options, day.name)))}</span>` : "";
    //     return `<li><a${current} href="${dayHref(day)}"><span class="day-name">${esc(day.name)} ${esc(day.number)}</span>${chip}</a></li>`;
    // }).join("");
    // the weekday sits in the column head, so a cell carries the number and the month only where it changes
    // the month sits in the calendar title, so a cell carries only its number
    const dayLinks = days.map((day) => {
        const label = `${day.name} ${day.number} ${day.month}`;
        if (day.outside) return `<li class="blank" aria-hidden="true"></li>`;
        if (day.past) return `<li><span class="shut past" aria-label="${esc(label)}, passed">${esc(day.number)}</span></li>`;
        if (day.later) return `<li><span class="shut later" aria-label="${esc(label)}, not open for booking yet">${esc(day.number)}</span></li>`;
        if (day.closed) return `<li><span class="shut" aria-label="${esc(label)}, closed">${esc(day.number)}</span></li>`;
        const current = day.date === date ? ` class="current" aria-current="date"` : "";
        const chip = differs ? `<span class="day-price">${esc(formatPounds(visitPrice(options, day.name)))}</span>` : "";
        return `<li><a${current} href="${dayHref(day)}" aria-label="${esc(label)}"><span class="day-name">${esc(day.number)}</span>${chip}</a></li>`;
    }).join("");
    const monthHref = (month) => moving
        ? `/booking/${esc(moving.reference)}/reschedule?month=${esc(month)}${date ? `&amp;date=${esc(date)}` : ""}`
        : `/book?${visitQuery(options)}&amp;month=${esc(month)}${date ? `&amp;date=${esc(date)}` : ""}`;
    const prevLink = calendar.prev
        ? `<a class="cal-step" href="${monthHref(calendar.prev)}" aria-label="Previous month">‹</a>`
        : `<span class="cal-step" aria-hidden="true">‹</span>`;
    const nextLink = calendar.next
        ? `<a class="cal-step" href="${monthHref(calendar.next)}" aria-label="Next month">›</a>`
        : `<span class="cal-step" aria-hidden="true">›</span>`;
    const weekHead = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((name) => `<li>${name}</li>`).join("");
    const dayName = saturday ? "Sat" : "";
    const chosen = options.map((option) => {
        const rest = options.filter((item) => item.id !== option.id);
        const remove = !moving && options.length > 1
            ? ` <a href="/book?${visitQuery(rest)}${date ? `&amp;date=${esc(date)}` : ""}">Remove</a>`
            : "";
        // return `<li>${esc(option.serviceName)}, ${esc(option.name)}${remove}</li>`;
        return `<li><span>${esc(option.serviceName)} (${esc(option.name)})</span> <span>${esc(durationLabel(option.durationMinutes))} · ${esc(formatPounds(priceForDay(option, dayName)))}</span>${remove}</li>`;
    }).join("");
    // const spare = catalogue.filter((option) => !options.some((item) => item.id === option.id));
    // a second option of the same service is the same cut twice, not an extra
    const spare = catalogue.filter((option) => !options.some((item) => item.serviceName === option.serviceName));
    const spareLabel = (option) => {
        const base = `${option.serviceName}, ${option.name} · ${durationLabel(option.durationMinutes)} · ${formatPounds(priceForDay(option, dayName))}`;
        return !date && pricesDiffer(option) ? `${base} (Saturday ${formatPounds(option.saturdayPricePence)})` : base;
    };
    // the empty first entry stops the first service reading as already chosen
    const add = !moving && spare.length && options.length < 4
        ? `<form method="get" action="/book" class="inline add-visit">
            ${options.map((option) => `<input type="hidden" name="option" value="${option.id}">`).join("")}
            ${date ? `<input type="hidden" name="date" value="${esc(date)}">` : ""}
            <label>Add to this visit <select name="option" required><option value="" disabled selected>Add another service…</option>${spare.map((option) => `<option value="${option.id}">${esc(spareLabel(option))}</option>`).join("")}</select></label>
            <button type="submit">Add</button>
          </form>`
        : "";
    let times = "";
    if (date && availability) {
        const price = formatPounds(availability.pricePence);
        const message = availability.slots.length
            ? ""
            : `<p>${esc(availability.message || "No times left that day.")}</p>`;
        const post = moving ? `/booking/${esc(moving.reference)}/reschedule` : "/book/hold";
        const rows = [
            ...availability.slots.map((slot) => ({ ...slot, free: true })),
            ...(availability.taken || []).map((slot) => ({ ...slot, free: false })),
        ].sort((a, b) => (a.start < b.start ? -1 : 1));
        const buttons = rows.map((slot) => {
            // a taken chair is not a form, so it cannot be posted by someone else
            if (!slot.free) return `<button type="button" disabled aria-label="${esc(slot.label)} taken">${esc(slot.label)}</button>`;
            return `<form method="post" action="${post}">
              ${moving ? "" : options.map((option) => `<input type="hidden" name="optionId" value="${option.id}">`).join("")}
              <input type="hidden" name="start" value="${esc(slot.start)}">
              <button type="submit">${esc(slot.label)}</button>
            </form>`;
        }).join("");
        // const when = selected ? `${selected.name} ${selected.number}` : date;
        // the chosen day can sit in a month the calendar has paged away from
        const when = selected ? `${selected.name} ${selected.number}` : shortDate(date, shop.timezone);
        const holdLine = moving
            ? "Choosing a time moves the booking."
            : `Choosing a time holds it for ${shop.holdMinutes} minutes.`;
        times = `<h2>${esc(availability.closed ? "Closed" : when)}</h2>
          <p>You would pay ${esc(price)} at the shop. ${esc(holdLine)}</p>
          ${message}
          <div class="times">${buttons}</div>`;
    }
    const title = options.map((option) => `${option.serviceName}, ${option.name}`).join(" + ");
    return layout({
        title: moving ? "Move this time" : "Choose a time",
        notice,
        // <h1>${esc(title)}</h1>
        // <ul class="visit">${chosen}</ul>
        // ${add}
        // <p class="price">${esc(durationLabel(duration))} · ${priceLine}</p>
        body: `<p class="step">${moving ? "Move the visit" : "Step 2 of 3"}</p>
        <h1>${moving ? "Move this time" : "Choose a time"}</h1>
        <section class="visit-box">
          <h2>Your visit</h2>
          <ul class="visit">${chosen}</ul>
          <p class="price">Total ${esc(durationLabel(duration))} · ${priceLine}</p>
        </section>
        ${add}
        <h2 class="cal-title">Pick a day</h2>
        <div class="cal">
          <div class="cal-bar">${prevLink}<strong>${esc(calendar.label)}</strong>${nextLink}</div>
          <ul class="cal-head" aria-hidden="true">${weekHead}</ul>
          <ul class="days">${dayLinks}</ul>
        </div>
        ${times}`,
    });
}

function holdPage({ shop, booking, notice, now }) {
    const open = booking.status === "held" && booking.holdExpiresAt && new Date(booking.holdExpiresAt).getTime() > now.getTime();
    const summary = `<p class="summary">${esc(booking.dateLabel)} · ${esc(booking.time)}–${esc(booking.endTime)} · ${esc(booking.service)} · ${esc(formatPounds(booking.pricePence))}</p>`;
    if (!open) {
        return layout({
            title: "Hold expired",
            notice,
            body: `<h1>That hold has expired</h1>${summary}<p><a class="button" href="/book">Choose another time</a></p>`,
        });
    }
    return layout({
        title: "Your details",
        notice,
        body: `<p class="step">Step 3 of 3</p>
        <h1>Your details</h1>
        ${summary}
        <p>With ${esc(booking.staffName)}.</p>
        <p>Nothing is charged now. Pay ${esc(formatPounds(booking.pricePence))} at the shop. Cancel or move the time before ${esc(booking.cancellation.deadlineLabel)}.</p>
        <form method="post" action="/book/hold/${esc(booking.reference)}" class="stack">
          <label>First name <input name="firstName" autocomplete="given-name" required maxlength="60"></label>
          <label>Last name <input name="lastName" autocomplete="family-name" required maxlength="60"></label>
          <label>Phone <input name="phone" type="tel" autocomplete="tel" required maxlength="30"></label>
          <!-- <label>Email, if you want one <input name="email" type="email" autocomplete="email" maxlength="120"></label> -->
          <label>Email, optional <input name="email" type="email" autocomplete="email" maxlength="120"></label>
          <label>Note for Neil <textarea name="note" maxlength="500"></textarea></label>
          <button type="submit">Confirm booking</button>
        </form>`,
    });
}

function lookupPage({ notice, matches = null }) {
    const list = Array.isArray(matches)
        ? (matches.length
            ? `<ul class="diary">${matches.map((booking) => (
                `<li><a href="/booking/${esc(booking.reference)}">${esc(booking.dateLabel)} · ${esc(booking.time)} · ${esc(booking.service)}</a></li>`
            )).join("")}</ul>`
            : "")
        : "";
    return layout({
        title: "My booking",
        notice,
        body: `<h1>My booking</h1>
        <p>Enter the reference from your confirmation, or the phone number and last name on the booking.</p>
        <form method="get" action="/booking" class="stack">
          <label>Reference <input name="reference" autocomplete="off"></label>
          <button type="submit">Show booking</button>
        </form>
        <form method="get" action="/booking" class="stack">
          <label>Phone <input name="phone" type="tel" autocomplete="tel" required></label>
          <label>Last name <input name="lastName" autocomplete="family-name" required maxlength="60"></label>
          <button type="submit">Find bookings</button>
        </form>
        ${list}`,
    });
}

function bookingPage({ booking, notice }) {
    const price = formatPounds(booking.pricePence);
    let action = "";
    if (booking.status === "confirmed" && booking.cancellation.allowed) {
        action = `<p class="actions"><a class="button" href="/booking/${esc(booking.reference)}/reschedule">Move this time</a></p>
        <form method="post" action="/booking/${esc(booking.reference)}/cancel">
          <button type="submit">Cancel booking</button>
        </form>
        <p>You can cancel or move the time before ${esc(booking.cancellation.deadlineLabel)}.</p>`;
    } else if (booking.status === "confirmed") {
        action = `<p>This is inside the cancellation window. Call 07950 119468 to change it.</p>`;
    } else if (booking.status === "cancelled") {
        action = `<p>This booking is cancelled.</p>`;
    }
    const note = booking.note ? `<p>Note: ${esc(booking.note)}</p>` : "";
    return layout({
        title: "Your booking",
        notice,
        body: `<h1>${booking.status === "confirmed" ? "You are booked" : esc(booking.status)}</h1>
        <p class="reference">${esc(booking.reference)}</p>
        <p>Keep this reference. It is how you find or cancel the booking.</p>
        <p class="summary">${esc(booking.dateLabel)} · ${esc(booking.time)}–${esc(booking.endTime)}</p>
        <p>With ${esc(booking.staffName)}.</p>
        <p>${esc(booking.service)} · ${esc(price)} at the shop</p>
        ${booking.firstName ? `<p>Name: ${esc(booking.firstName)}</p>` : ""}
        ${note}
        ${action}
        <p><a href="/">Back to the shop</a></p>`,
    });
}

module.exports = { homePage, bookChoices, bookTimes, holdPage, lookupPage, bookingPage };
