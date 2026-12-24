const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const sqlite3 = require("sqlite3");
const { loadConfig } = require("../src/config");
const { openDatabase } = require("../src/db");

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "ecowatt-"));

test("production refuses to start without a strong secret", () => {
  assert.throws(() => loadConfig({ NODE_ENV: "production" }), /JWT_SECRET is required/);
  assert.throws(() => loadConfig({ JWT_SECRET: "short" }), /at least 32/);
  assert.throws(() => loadConfig({ DATABASE_PATH: ":memory:", APP_TIMEZONE: "Nowhere/City" }), /time zone/);
});

test("development creates its own secret and reuses it", () => {
  const dir = tempDir();
  const env = { DATABASE_PATH: path.join(dir, "nested", "app.db") };
  const first = loadConfig(env).jwtSecret;
  assert.ok(first.length >= 32);
  assert.strictEqual(loadConfig(env).jwtSecret, first);
  fs.rmSync(dir, { recursive: true });
});

test("a new database is created with its folder and tariff, and reopening is safe", async () => {
  const dir = tempDir();
  const file = path.join(dir, "data", "app.db");
  for (let i = 0; i < 2; i += 1) {
    const db = await openDatabase(file);
    assert.strictEqual((await db.get("SELECT COUNT(*) AS count FROM tariff")).count, 3);
    await db.close();
  }
  fs.rmSync(dir, { recursive: true });
});

test("a first-release database is upgraded without losing data", async () => {
  const dir = tempDir();
  const file = path.join(dir, "old.db");
  await new Promise((resolve, reject) => {
    const old = new sqlite3.Database(file);
    old.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE NOT NULL, password_hash TEXT, name TEXT, role TEXT DEFAULT 'user');
      CREATE TABLE appliances (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, power INTEGER);
      CREATE TABLE usage (id INTEGER PRIMARY KEY AUTOINCREMENT, appliance_id INTEGER, hours REAL, date TEXT);
      CREATE TABLE tariff (id INTEGER PRIMARY KEY AUTOINCREMENT, min_units INTEGER, max_units INTEGER, rate REAL);
      INSERT INTO users (email, name) VALUES ('old@example.com', 'Old');
      INSERT INTO appliances (name, power) VALUES ('Bulb', 20);
      INSERT INTO usage (appliance_id, hours, date) VALUES (1, 3, '2026-04-06T13:42:10.826Z');
      INSERT INTO tariff (min_units, max_units, rate) VALUES (0, 100, 5), (101, 200, 7), (201, 100000, 10);
    `, err => (err ? reject(err) : old.close(closeErr => (closeErr ? reject(closeErr) : resolve()))));
  });

  const db = await openDatabase(file);
  assert.deepStrictEqual((await db.all("SELECT min_units FROM tariff ORDER BY id")).map(row => row.min_units), [0, 100, 200]);
  assert.deepStrictEqual(await db.get("SELECT name, category, user_id, is_sample FROM appliances"),
    { name: "Bulb", category: "General", user_id: 1, is_sample: 0 });
  assert.strictEqual((await db.get("SELECT date(date) AS day FROM usage")).day, "2026-04-06");
  await db.close();
  fs.rmSync(dir, { recursive: true });
});
