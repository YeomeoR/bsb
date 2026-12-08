"use strict";

const ERRORS = {
    unavailable: "That time has gone. Pick another.",
    expired: "That hold has expired. Choose the time again.",
    not_held: "That hold is no longer open.",
    taken: "That time has just been taken.",
    too_late: "This is inside the cancellation window. Call the shop to change it.",
    bad_status: "This booking cannot be cancelled.",
    invalid: "Check the details and try again.",
    login: "Those details were not accepted.",
    locked: "Too many attempts. Wait 15 minutes.",
    setup: "Owner sign-in is not set up yet.",
    not_found: "That booking was not found.",
    busy: "The diary is busy. Try again in a few minutes.",
    duplicate: "That category already exists.",
    unauthorised: "Sign in required.",
    mismatch: "The new passwords do not match.",
    same: "Choose a different password.",
    weak: "Use at least 10 characters, and not a common placeholder.",
    mail: "The notification could not be sent. Check the ntfy topic.",
    reset_bad: "That reset link has expired. Ask for another.",
};

const SAVED = {
    payment: "Payment recorded.",
    expense: "Bill recorded.",
    booking: "Booking added.",
    block: "Time blocked.",
    status: "Status updated.",
    note: "Note saved.",
    import: "Import finished.",
    category: "Category added.",
    cancel: "Booking cancelled.",
    moved: "Time updated.",
    deleted: "Removed.",
    password: "Password updated. Other sessions are signed out.",
    // email: "Diary email saved.",
    ntfy: "ntfy topic saved.",
    diary: "Today's list has been sent.",
    reset_sent: "If an ntfy topic is saved, a reset link is on its way.",
};

function messageFor(code) {
    if (typeof code !== "string") return null;
    return ERRORS[code] || null;
}

function savedFor(code) {
    if (typeof code !== "string") return null;
    return SAVED[code] || null;
}

module.exports = { messageFor, savedFor };
