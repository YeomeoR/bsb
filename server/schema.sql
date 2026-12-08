PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  shop_name TEXT NOT NULL,
  address TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT NOT NULL,
  timezone TEXT NOT NULL,
  cancellation_lead_minutes INTEGER NOT NULL,
  hold_minutes INTEGER NOT NULL,
  slot_minutes INTEGER NOT NULL,
  -- diary_email is unused. notices go to ntfy.
  diary_email TEXT,
  diary_sent_on TEXT,
  -- blank topic means do not send. the name is a secret: anyone who knows it can read the messages.
  ntfy_topic TEXT,
  ntfy_server TEXT
);

CREATE TABLE IF NOT EXISTS opening_hours (
  weekday INTEGER PRIMARY KEY CHECK (weekday BETWEEN 0 AND 6),
  opens_at TEXT,
  closes_at TEXT,
  closed INTEGER NOT NULL CHECK (closed IN (0, 1))
);

CREATE TABLE IF NOT EXISTS staff (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  active INTEGER NOT NULL CHECK (active IN (0, 1))
);

CREATE TABLE IF NOT EXISTS services (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL CHECK (active IN (0, 1)),
  sort_order INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS service_options (
  id INTEGER PRIMARY KEY,
  service_id INTEGER NOT NULL REFERENCES services(id),
  name TEXT NOT NULL,
  heads INTEGER NOT NULL,
  duration_minutes INTEGER NOT NULL,
  price_pence INTEGER NOT NULL,
  saturday_price_pence INTEGER,
  active INTEGER NOT NULL CHECK (active IN (0, 1)),
  sort_order INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  phone_digits TEXT NOT NULL,
  email TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  customer_id INTEGER REFERENCES customers(id),
  staff_id INTEGER NOT NULL REFERENCES staff(id),
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('held', 'confirmed', 'completed', 'cancelled', 'no_show')),
  note TEXT,
  source TEXT NOT NULL CHECK (source IN ('online', 'walk_in', 'phone', 'import')),
  hold_expires_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS bookings_staff_span ON bookings (staff_id, start_at, end_at);

CREATE TABLE IF NOT EXISTS booking_items (
  id INTEGER PRIMARY KEY,
  booking_id INTEGER NOT NULL REFERENCES bookings(id),
  service_option_id INTEGER REFERENCES service_options(id),
  name TEXT NOT NULL,
  price_pence INTEGER NOT NULL,
  duration_minutes INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY,
  booking_id INTEGER REFERENCES bookings(id),
  paid_on TEXT NOT NULL,
  amount_pence INTEGER NOT NULL CHECK (amount_pence > 0),
  method TEXT NOT NULL CHECK (method IN ('cash', 'card', 'other')),
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS payments_paid_on ON payments (paid_on);

CREATE TABLE IF NOT EXISTS expense_categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY,
  paid_on TEXT NOT NULL,
  amount_pence INTEGER NOT NULL CHECK (amount_pence > 0),
  category_id INTEGER NOT NULL REFERENCES expense_categories(id),
  payee TEXT,
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS expenses_paid_on ON expenses (paid_on);

CREATE TABLE IF NOT EXISTS blocked_time (
  id INTEGER PRIMARY KEY,
  staff_id INTEGER NOT NULL REFERENCES staff(id),
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_user (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  password_hash TEXT NOT NULL
);

-- the cookie only names a row. sign-out and a password change delete the row.
CREATE TABLE IF NOT EXISTS admin_session (
  id TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

-- the reset link is the only copy of the token. the table keeps its hash.
CREATE TABLE IF NOT EXISTS password_reset (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  token_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS login_guard (
  ip TEXT PRIMARY KEY,
  failures INTEGER NOT NULL,
  locked_until INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS reset_guard (
  ip TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window_start INTEGER NOT NULL
);
