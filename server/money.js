"use strict";

const { ApiError } = require("./errors");

function addPayment(db, { bookingId, paidOn, amountPence, method, note, now }) {
    if (bookingId != null) {
        const booking = db.prepare("SELECT id, status FROM bookings WHERE id = ?").get(bookingId);
        if (!booking || booking.status === "held") {
            throw new ApiError("not_found", "That booking cannot take a payment.", 404);
        }
    }
    const info = db.prepare(`
        INSERT INTO payments (booking_id, paid_on, amount_pence, method, note, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
    `).run(bookingId ?? null, paidOn, amountPence, method, note, now.toISOString());
    return Number(info.lastInsertRowid);
}

function deletePayment(db, id) {
    const info = db.prepare("DELETE FROM payments WHERE id = ?").run(id);
    if (info.changes !== 1) throw new ApiError("not_found", "Payment not found.", 404);
}

function listCategories(db) {
    return db.prepare("SELECT id, name FROM expense_categories ORDER BY id").all();
}

function addCategory(db, name) {
    try {
        const info = db.prepare("INSERT INTO expense_categories (name) VALUES (?)").run(name);
        return Number(info.lastInsertRowid);
    } catch (err) {
        if (String(err.message).includes("UNIQUE")) {
            throw new ApiError("duplicate", "That category already exists.", 409);
        }
        throw err;
    }
}

function addExpense(db, { paidOn, amountPence, categoryId, payee, note, now }) {
    const category = db.prepare("SELECT id FROM expense_categories WHERE id = ?").get(categoryId);
    if (!category) throw new ApiError("invalid", "Choose a category.", 400);
    const info = db.prepare(`
        INSERT INTO expenses (paid_on, amount_pence, category_id, payee, note, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
    `).run(paidOn, amountPence, categoryId, payee, note, now.toISOString());
    return Number(info.lastInsertRowid);
}

function deleteExpense(db, id) {
    const info = db.prepare("DELETE FROM expenses WHERE id = ?").run(id);
    if (info.changes !== 1) throw new ApiError("not_found", "Bill not found.", 404);
}

function listPayments(db, from, to) {
    return db.prepare(`
        SELECT p.*, b.reference
        FROM payments p
        LEFT JOIN bookings b ON b.id = p.booking_id
        WHERE p.paid_on >= ? AND p.paid_on <= ?
        ORDER BY p.paid_on, p.id
    `).all(from, to);
}

function listExpenses(db, from, to) {
    return db.prepare(`
        SELECT e.*, c.name AS category
        FROM expenses e
        JOIN expense_categories c ON c.id = e.category_id
        WHERE e.paid_on >= ? AND e.paid_on <= ?
        ORDER BY e.paid_on, e.id
    `).all(from, to);
}

function summary(db, from, to) {
    const takingsPence = db.prepare(`
        SELECT COALESCE(SUM(amount_pence), 0) AS pence FROM payments WHERE paid_on >= ? AND paid_on <= ?
    `).get(from, to).pence;
    const outgoingsPence = db.prepare(`
        SELECT COALESCE(SUM(amount_pence), 0) AS pence FROM expenses WHERE paid_on >= ? AND paid_on <= ?
    `).get(from, to).pence;
    const found = db.prepare(`
        SELECT method, COALESCE(SUM(amount_pence), 0) AS pence
        FROM payments
        WHERE paid_on >= ? AND paid_on <= ?
        GROUP BY method
    `).all(from, to);
    const byMethod = ["cash", "card", "other"].map((method) => {
        const row = found.find((item) => item.method === method);
        return { method, pence: row ? row.pence : 0 };
    });
    // a visit can hold more than one service, so the payment is shared by each price.
    // one service still receives the whole payment.
    const byService = db.prepare(`
        SELECT bi.name AS name,
          CAST(ROUND(SUM(p.amount_pence * bi.price_pence * 1.0 / totals.price)) AS INTEGER) AS pence
        FROM payments p
        JOIN booking_items bi ON bi.booking_id = p.booking_id
        JOIN (
          SELECT booking_id, SUM(price_pence) AS price
          FROM booking_items
          GROUP BY booking_id
        ) totals ON totals.booking_id = p.booking_id
        WHERE p.paid_on >= ? AND p.paid_on <= ? AND p.booking_id IS NOT NULL AND totals.price > 0
        GROUP BY bi.name
        ORDER BY bi.name
    `).all(from, to);
    const unlinkedPence = db.prepare(`
        SELECT COALESCE(SUM(amount_pence), 0) AS pence
        FROM payments
        WHERE booking_id IS NULL AND paid_on >= ? AND paid_on <= ?
    `).get(from, to).pence;
    return {
        from,
        to,
        takingsPence,
        outgoingsPence,
        netPence: takingsPence - outgoingsPence,
        byMethod,
        byService,
        unlinkedPence,
    };
}

module.exports = {
    addPayment,
    deletePayment,
    addExpense,
    deleteExpense,
    addCategory,
    listCategories,
    listPayments,
    listExpenses,
    summary,
};
