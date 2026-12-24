const request = require("supertest");
const { createApp } = require("../../src/app");
const { loadConfig } = require("../../src/config");
const { openDatabase } = require("../../src/db");

// Every test file gets its own in-memory database, so tests never touch real data.
async function startTestApp(overrides = {}) {
  const config = {
    ...loadConfig({ DATABASE_PATH: ":memory:", LOG_REQUESTS: "false" }),
    limits: { general: 10000, auth: 10000, guest: 10000 },
    ...overrides
  };
  const db = await openDatabase(config.databasePath);
  const app = createApp({ db, config });
  let counter = 0;

  async function newUser(name = "Tester") {
    counter += 1;
    const email = `user-${counter}@example.com`;
    const res = await request(app).post("/api/v1/register").send({ name, email, password: "Password123!" });
    const auth = { Authorization: `Bearer ${res.body.token}` };
    const call = method => (path, body) => {
      const pending = request(app)[method](`/api/v1${path}`).set(auth);
      return body === undefined ? pending : pending.send(body);
    };
    return { id: res.body.user.id, email, auth, get: call("get"), post: call("post"), put: call("put"), del: call("delete") };
  }

  return { app, db, config, request: request(app), newUser };
}

module.exports = { startTestApp };
