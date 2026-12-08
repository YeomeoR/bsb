"use strict";

function esc(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function layout({ title, body, admin = false, notice = null, wide = false, extraHead = "" }) {
    const nav = admin
        ? `<nav>
            <a href="/admin">Today</a>
            <a href="/admin/week">Week</a>
            <a href="/admin/chart">Chart</a>
            <a href="/admin/money">Money</a>
            <a href="/admin/import">Import</a>
            <a href="/admin/settings">Settings</a>
            <form method="post" action="/admin/logout"><button class="linkish" type="submit">Sign out</button></form>
          </nav>`
        // <a href="tel:+447950119468">07950 119468</a>
        : `<nav>
            <a href="/book">Book</a>
            <a href="/booking">My booking</a>
          </nav>`;
    const banner = notice ? `<p class="notice" role="alert">${esc(notice)}</p>` : "";
    return `<!DOCTYPE html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
<link rel="stylesheet" href="/styles.css?v=41">
${extraHead}
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
</head>
<body${admin ? ` class="is-admin"` : ""}>
<a class="skip" href="#content">Skip to content</a>
<header class="top">
  ${admin
        ? `<a class="mark" href="/admin">BSB</a>`
        : `<a class="mark mark-shop" href="/"><img src="/mark.jpg" alt="BSB Wye" width="64" height="64"></a>`}
  ${nav}
</header>
<div class="pole" aria-hidden="true"></div>
<main id="content"${wide ? ` class="wide"` : ""}>
${banner}
${body}
</main>
<footer class="foot">
  <p>Bridge Street Barbers, 169 Bridge Street, Wye, TN25 5DP</p>
  <p><a href="tel:+447950119468">07950 119468</a> · <a href="mailto:bridgestreet_barbers@yahoo.co.uk">bridgestreet_barbers@yahoo.co.uk</a></p>
  <p>Pay at the shop. Nothing is charged when you book.</p>
</footer>
</body>
</html>`;
}

function notFoundPage() {
    return layout({
        title: "Page not found",
        body: `<h1>Page not found</h1><p><a href="/">Back to the shop</a></p>`,
    });
}

function serverErrorPage() {
    return layout({
        title: "Something went wrong",
        body: `<h1>Something went wrong</h1><p><a href="/">Back to the shop</a></p>`,
    });
}

module.exports = { esc, layout, notFoundPage, serverErrorPage };
