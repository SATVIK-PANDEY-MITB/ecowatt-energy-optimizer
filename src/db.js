const fs = require("fs");
const path = require("path");
const sqlite3 = require("sqlite3");

// Thin promise wrapper around the sqlite3 callback API.
class Database {
  constructor(handle) {
    this.handle = handle;
  }

  all(sql, params = []) {
    return new Promise((resolve, reject) => {
      this.handle.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
    });
  }

  get(sql, params = []) {
    return new Promise((resolve, reject) => {
      this.handle.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
    });
  }

  run(sql, params = []) {
    return new Promise((resolve, reject) => {
      this.handle.run(sql, params, function (err) {
        if (err) reject(err);
        else resolve({ lastID: this.lastID, changes: this.changes });
      });
    });
  }

  exec(sql) {
    return new Promise((resolve, reject) => {
      this.handle.exec(sql, err => (err ? reject(err) : resolve()));
    });
  }

  close() {
    return new Promise((resolve, reject) => {
      this.handle.close(err => (err ? reject(err) : resolve()));
    });
  }
}

const TABLES = `
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT,
    name TEXT,
    role TEXT DEFAULT 'user'
  );
  CREATE TABLE IF NOT EXISTS appliances (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT,
    power INTEGER,
    category TEXT DEFAULT 'General'
  );
  CREATE TABLE IF NOT EXISTS usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    appliance_id INTEGER,
    hours REAL,
    date TEXT
  );
  CREATE TABLE IF NOT EXISTS tariff (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    min_units INTEGER,
    max_units INTEGER,
    rate REAL
  );
  CREATE TABLE IF NOT EXISTS user_budgets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    month TEXT,
    budget REAL,
    UNIQUE(user_id, month)
  );
  CREATE TABLE IF NOT EXISTS alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    type TEXT,
    message TEXT,
    created_at TEXT,
    acknowledged INTEGER DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS report_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    month TEXT,
    total_units REAL,
    cost REAL,
    budget REAL,
    budget_delta REAL,
    top_appliance TEXT,
    created_at TEXT
  );
  CREATE TABLE IF NOT EXISTS notification_preferences (
    user_id INTEGER PRIMARY KEY,
    browser INTEGER DEFAULT 1,
    in_app INTEGER DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS digest_jobs (
    user_id INTEGER PRIMARY KEY,
    enabled INTEGER DEFAULT 0,
    interval_minutes INTEGER DEFAULT 1440,
    last_run_at TEXT,
    next_run_at TEXT,
    channels TEXT DEFAULT '["in_app"]'
  );
  CREATE TABLE IF NOT EXISTS notification_deliveries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    channel TEXT,
    subject TEXT,
    message TEXT,
    status TEXT,
    created_at TEXT,
    sent_at TEXT,
    metadata TEXT
  );
`;

// Columns added after the first release; older database files are upgraded in place.
const ADDED_COLUMNS = [
  ["appliances", "user_id", "INTEGER DEFAULT 1"],
  ["appliances", "category", "TEXT DEFAULT 'General'"],
  ["appliances", "is_sample", "INTEGER DEFAULT 0"],
  ["usage", "user_id", "INTEGER DEFAULT 1"],
  ["users", "expires_at", "TEXT"],
  ["alerts", "dedupe_key", "TEXT"],
  ["alerts", "dismissed", "INTEGER DEFAULT 0"]
];

// Triggers keep related rows consistent, including in databases created before
// these rules existed (SQLite cannot add foreign keys to an existing table).
const INDEXES_AND_TRIGGERS = `
  DELETE FROM report_snapshots
    WHERE id NOT IN (SELECT MAX(id) FROM report_snapshots GROUP BY user_id, month);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_report_snapshots_user_month ON report_snapshots (user_id, month);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_alerts_dedupe ON alerts (user_id, dedupe_key);
  CREATE INDEX IF NOT EXISTS idx_appliances_user ON appliances (user_id);
  CREATE INDEX IF NOT EXISTS idx_usage_user_date ON usage (user_id, date);
  CREATE INDEX IF NOT EXISTS idx_usage_appliance ON usage (appliance_id);
  CREATE INDEX IF NOT EXISTS idx_deliveries_user ON notification_deliveries (user_id);

  CREATE TRIGGER IF NOT EXISTS trg_appliance_deleted AFTER DELETE ON appliances
  BEGIN
    DELETE FROM usage WHERE appliance_id = OLD.id;
  END;

  CREATE TRIGGER IF NOT EXISTS trg_user_deleted AFTER DELETE ON users
  BEGIN
    DELETE FROM usage WHERE user_id = OLD.id;
    DELETE FROM appliances WHERE user_id = OLD.id;
    DELETE FROM user_budgets WHERE user_id = OLD.id;
    DELETE FROM alerts WHERE user_id = OLD.id;
    DELETE FROM report_snapshots WHERE user_id = OLD.id;
    DELETE FROM notification_preferences WHERE user_id = OLD.id;
    DELETE FROM digest_jobs WHERE user_id = OLD.id;
    DELETE FROM notification_deliveries WHERE user_id = OLD.id;
  END;
`;

async function ensureColumn(db, table, column, definition) {
  const columns = await db.all(`PRAGMA table_info(${table})`);
  if (!columns.some(item => item.name === column)) {
    await db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

async function ensureTariff(db) {
  const { count } = await db.get("SELECT COUNT(*) AS count FROM tariff");
  if (!count) {
    await db.run("INSERT INTO tariff (min_units, max_units, rate) VALUES (0, 100, 5), (100, 200, 7), (200, 100000, 10)");
    return;
  }
  // The first release started slabs at 101 and 201, which left one unit per slab unbilled.
  await db.run("UPDATE tariff SET min_units = 100 WHERE min_units = 101 AND max_units = 200");
  await db.run("UPDATE tariff SET min_units = 200 WHERE min_units = 201 AND max_units = 100000");
}

async function openDatabase(filename) {
  if (filename !== ":memory:") fs.mkdirSync(path.dirname(filename), { recursive: true });

  const handle = await new Promise((resolve, reject) => {
    const connection = new sqlite3.Database(filename, err => (err ? reject(err) : resolve(connection)));
  });
  const db = new Database(handle);

  await db.exec("PRAGMA busy_timeout = 5000;");
  await db.exec(TABLES);
  for (const [table, column, definition] of ADDED_COLUMNS) {
    await ensureColumn(db, table, column, definition);
  }
  await db.exec(INDEXES_AND_TRIGGERS);
  await ensureTariff(db);
  return db;
}

module.exports = { openDatabase };
