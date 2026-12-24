const test = require("node:test");
const assert = require("node:assert");
const http = require("node:http");
const jwt = require("jsonwebtoken");
const { startTestApp } = require("./support/app");
const { addDays, dayKey } = require("../src/dates");

const today = dayKey("Asia/Kolkata");
let ctx;
test.before(async () => { ctx = await startTestApp(); });
test.after(() => ctx.db.close());

async function userWithAppliance(power = 1000) {
  const user = await ctx.newUser();
  const { body } = await user.post("/add-appliance", { name: "Heater", category: "Heating", power });
  return { user, applianceId: body.id };
}

test("data routes need a session, and forged or expired tokens are refused", async () => {
  assert.strictEqual((await ctx.request.get("/api/v1/appliances")).status, 401);
  const user = await ctx.newUser();
  const tokens = [
    "nonsense",
    jwt.sign({ sub: String(user.id) }, "ecowatt-dev-secret"),
    jwt.sign({ sub: String(user.id) }, "", { algorithm: "none" }),
    jwt.sign({ sub: String(user.id) }, ctx.config.jwtSecret, { expiresIn: -10 })
  ];
  for (const token of tokens) {
    const res = await ctx.request.get("/api/v1/me").set("Authorization", `Bearer ${token}`);
    assert.strictEqual(res.status, 401);
  }
});

test("registration validates input and refuses duplicates", async () => {
  const register = body => ctx.request.post("/api/v1/register").send(body);
  assert.strictEqual((await register({ email: "bad", password: "Password123!" })).status, 400);
  const short = await register({ email: "short@example.com", password: "short" });
  assert.match(short.body.error, /8 characters/);
  assert.strictEqual((await register({ email: "Dup@Example.com ", password: "Password123!" })).status, 200);
  assert.strictEqual((await register({ email: "dup@example.com", password: "Password123!" })).status, 409);
});

test("login works, and wrong email and wrong password look the same", async () => {
  const { email } = await ctx.newUser();
  const login = body => ctx.request.post("/api/v1/login").send(body);
  assert.ok((await login({ email, password: "Password123!" })).body.token);
  const wrongPassword = await login({ email, password: "Password123?" });
  const wrongEmail = await login({ email: "nobody@example.com", password: "Password123!" });
  assert.strictEqual(wrongPassword.status, 401);
  assert.strictEqual(wrongEmail.status, 401);
  assert.strictEqual(wrongPassword.body.error, wrongEmail.body.error);
});

test("one user cannot read or change another user's data", async () => {
  const { user: owner, applianceId } = await userWithAppliance();
  const { body: entry } = await owner.post("/add-usage", { appliance_id: applianceId, hours: 2 });
  const other = await ctx.newUser();
  assert.deepStrictEqual((await other.get("/appliances")).body, []);
  assert.strictEqual((await other.put(`/appliances/${applianceId}`, { name: "Mine" })).status, 404);
  assert.strictEqual((await other.del(`/appliances/${applianceId}`)).status, 404);
  assert.strictEqual((await other.post("/add-usage", { appliance_id: applianceId, hours: 1 })).status, 404);
  assert.strictEqual((await other.put(`/usage/${entry.id}`, { hours: 1 })).status, 404);
  assert.strictEqual((await other.del(`/usage/${entry.id}`)).status, 404);
  assert.strictEqual((await owner.get("/usage-history")).body.length, 1);
});

test("usage rejects bad dates, impossible hours and unknown appliances", async () => {
  const { user, applianceId } = await userWithAppliance();
  const add = body => user.post("/add-usage", { appliance_id: applianceId, hours: 1, ...body });
  assert.strictEqual((await add({ date: "not-a-date" })).status, 400);
  assert.strictEqual((await add({ date: "2026-02-30" })).status, 400);
  assert.strictEqual((await add({ date: addDays(today, 5) })).status, 400);
  assert.strictEqual((await add({ hours: 25 })).status, 400);
  assert.strictEqual((await add({ hours: null })).status, 400);
  assert.strictEqual((await add({ appliance_id: 999999 })).status, 404);
});

test("an appliance cannot exceed 24 hours in a day, even with parallel requests", async () => {
  const { user, applianceId } = await userWithAppliance();
  const results = await Promise.all([1, 2, 3].map(() => user.post("/add-usage", { appliance_id: applianceId, hours: 10 })));
  assert.deepStrictEqual(results.map(res => res.status).sort(), [200, 200, 409]);
  const [entry] = (await user.get("/usage-history")).body;
  assert.strictEqual((await user.put(`/usage/${entry.id}`, { hours: 15 })).status, 409);
  assert.strictEqual((await user.put(`/usage/${entry.id}`, { hours: 14 })).status, 200);
});

test("the dashboard bills the current month only", async () => {
  const { user, applianceId } = await userWithAppliance(1000);
  await user.post("/add-usage", { appliance_id: applianceId, hours: 10 });
  await user.post("/add-usage", { appliance_id: applianceId, hours: 20, date: addDays(`${today.slice(0, 7)}-01`, -1) });
  const { body } = await user.get("/calculate");
  assert.strictEqual(body.totalUnits, 10);
  assert.strictEqual(body.cost, 50);
  assert.strictEqual(body.daysTracked, 1);
});

test("editing and deleting an appliance keeps totals consistent", async () => {
  const { user, applianceId } = await userWithAppliance(1000);
  await user.post("/add-usage", { appliance_id: applianceId, hours: 2 });
  await user.put(`/appliances/${applianceId}`, { power: 500 });
  assert.strictEqual((await user.get("/calculate")).body.totalUnits, 1);
  assert.strictEqual((await user.put(`/appliances/${applianceId}`, {})).status, 400);
  await user.del(`/appliances/${applianceId}`);
  assert.strictEqual((await user.get("/calculate")).body.totalUnits, 0);
  const { count } = await ctx.db.get("SELECT COUNT(*) AS count FROM usage WHERE appliance_id = ?", [applianceId]);
  assert.strictEqual(count, 0);
});

test("a budget alert is raised once, stays dismissed, and clears when resolved", async () => {
  const { user, applianceId } = await userWithAppliance(5000);
  await user.post("/set-budget", { budget: 10 });
  await user.post("/add-usage", { appliance_id: applianceId, hours: 3 });
  await user.get("/calculate");
  await user.get("/calculate");
  const budgetAlerts = async () => (await user.get("/alerts")).body.filter(row => row.type === "budget");
  let alerts = await budgetAlerts();
  assert.strictEqual(alerts.length, 1);

  await user.post("/set-budget", { budget: 1000000 });
  assert.strictEqual((await budgetAlerts()).length, 0);

  await user.post("/set-budget", { budget: 10 });
  alerts = await budgetAlerts();
  assert.strictEqual((await user.del(`/alerts/${alerts[0].id}`)).status, 200);
  await user.post("/add-usage", { appliance_id: applianceId, hours: 1 });
  assert.strictEqual((await budgetAlerts()).length, 0);
});

test("a budget carries forward to later months", async () => {
  const user = await ctx.newUser();
  await user.post("/set-budget", { month: "2026-01", budget: 750 });
  assert.strictEqual((await user.get("/budget?month=2026-03")).body.budget, 750);
  assert.strictEqual((await user.get("/budget?month=2025-12")).body.budget, 2000);
  assert.strictEqual((await user.post("/set-budget", { budget: -1 })).status, 400);
});

test("guests get private workspaces and keep their data when they register", async () => {
  const start = async sample => {
    const { body } = await ctx.request.post("/api/v1/guest").send({ sample });
    return { Authorization: `Bearer ${body.token}` };
  };
  const first = await start(true);
  const second = await start(false);
  const count = async auth => (await ctx.request.get("/api/v1/appliances").set(auth)).body.length;
  assert.strictEqual(await count(first), 6);
  assert.strictEqual(await count(second), 0);

  const me = await ctx.request.get("/api/v1/me").set(first);
  assert.strictEqual(me.body.hasSampleData, true);
  assert.strictEqual(me.body.user.role, "guest");

  const upgraded = await ctx.request.post("/api/v1/register").set(first)
    .send({ email: "kept@example.com", password: "Password123!" });
  assert.strictEqual(upgraded.body.user.role, "user");
  const auth = { Authorization: `Bearer ${upgraded.body.token}` };
  assert.strictEqual(await count(auth), 6);
  await ctx.request.delete("/api/v1/sample-data").set(auth);
  assert.strictEqual(await count(auth), 0);
});

test("expired guests are refused", async () => {
  const { body } = await ctx.request.post("/api/v1/guest").send({});
  await ctx.db.run("UPDATE users SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", [body.user.id]);
  const res = await ctx.request.get("/api/v1/appliances").set("Authorization", `Bearer ${body.token}`);
  assert.strictEqual(res.status, 401);
});

test("deleting an account needs the password and removes its rows", async () => {
  const { user, applianceId } = await userWithAppliance();
  await user.post("/add-usage", { appliance_id: applianceId, hours: 1 });
  assert.strictEqual((await user.del("/me", { password: "wrong" })).status, 403);
  assert.strictEqual((await user.del("/me", { password: "Password123!" })).status, 200);
  for (const table of ["appliances", "usage", "alerts"]) {
    const { count } = await ctx.db.get(`SELECT COUNT(*) AS count FROM ${table} WHERE user_id = ?`, [user.id]);
    assert.strictEqual(count, 0, table);
  }
  assert.strictEqual((await user.get("/appliances")).status, 401);
});

test("push and email are logged as simulated when no webhook is set", async () => {
  const user = await ctx.newUser();
  const { body } = await user.post("/notification-deliveries/test", { channels: ["in_app", "email"] });
  assert.deepStrictEqual(body.deliveries.map(row => row.status), ["sent", "simulated"]);
  assert.strictEqual(body.deliveries[1].sent_at, null);
});

test("webhook deliveries report failures, and a retry fixes the same entry", async () => {
  let healthy = false;
  const received = [];
  const server = http.createServer((req, res) => {
    received.push(req.headers.authorization);
    req.resume();
    res.statusCode = healthy ? 200 : 500;
    res.end("ok");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const hooked = await startTestApp({
    webhook: { enabled: true, url: `http://127.0.0.1:${server.address().port}/hook`, token: "test-token", timeoutMs: 2000 }
  });
  try {
    const user = await hooked.newUser();
    const { body } = await user.post("/notification-deliveries/test", { channels: ["email"] });
    assert.strictEqual(body.deliveries[0].status, "failed");
    healthy = true;
    const retry = await user.post("/notification-deliveries/retry-failed", {});
    assert.strictEqual(retry.body.attempted, 1);
    const { body: stats } = await user.get("/notification-deliveries/stats");
    assert.deepStrictEqual(stats.byStatus, { sent: 1 });
    assert.deepStrictEqual(received, ["Bearer test-token", "Bearer test-token"]);
  } finally {
    server.close();
    await hooked.db.close();
  }
});

test("due digests run once and are rescheduled", async () => {
  const user = await ctx.newUser();
  await user.post("/digest-schedule", { enabled: true, intervalMinutes: 60, channels: ["in_app"] });
  await ctx.db.run("UPDATE digest_jobs SET next_run_at = '2020-01-01T00:00:00.000Z' WHERE user_id = ?", [user.id]);
  const { runDueDigests } = ctx.app.locals.notifications;
  assert.strictEqual(await runDueDigests(), 1);
  assert.strictEqual(await runDueDigests(), 0);
  const { body } = await user.get("/digest-jobs/status");
  assert.ok(body.lastRunAt && body.dueInMinutes > 55);
  assert.strictEqual((await user.post("/digest-schedule", { enabled: true, intervalMinutes: 5 })).status, 400);
});

test("simulation compares with the projected month and can reduce hours", async () => {
  const { user, applianceId } = await userWithAppliance(1000);
  await user.post("/add-usage", { appliance_id: applianceId, hours: 5, date: addDays(today, -1) });
  const { body } = await user.get(`/simulate?appliance_id=${applianceId}&hours=-1&per=day`);
  assert.ok(Math.abs(body.unitsToAdd + 30) < 1e-9);
  assert.ok(body.difference < 0);
  assert.strictEqual((await user.get(`/simulate?appliance_id=${applianceId}&hours=abc`)).status, 400);
});

test("a simulated cut never exceeds what the appliance uses", async () => {
  const { user, applianceId } = await userWithAppliance(1000);
  const { body: lamp } = await user.post("/add-appliance", { name: "Lamp", power: 100, category: "Lighting" });
  const lampId = lamp.id ?? lamp.appliance.id;
  const date = addDays(today, -1);
  await user.post("/add-usage", { appliance_id: applianceId, hours: 9, date });
  await user.post("/add-usage", { appliance_id: lampId, hours: 10, date });
  const { body } = await user.get(`/simulate?appliance_id=${lampId}&hours=-24&per=day`);
  assert.strictEqual(body.capped, true);
  assert.ok(Math.abs(body.unitsToAdd + 30) < 1e-6);
  assert.ok(Math.abs(body.currentHoursPerDay - 10) < 1e-6);
});

test("changing the budget can raise a new alert, and tips follow the budget", async () => {
  const { user, applianceId } = await userWithAppliance(1000);
  await user.post("/add-usage", { appliance_id: applianceId, hours: 20, date: today });
  const budgetAlerts = async () => (await user.get("/alerts")).body.filter(row => row.type === "budget");
  await user.post("/set-budget", { budget: 90 });
  const [first] = await budgetAlerts();
  await user.del(`/alerts/${first.id}`);
  await user.post("/set-budget", { budget: 90 });
  assert.strictEqual((await budgetAlerts()).length, 0);
  await user.post("/set-budget", { budget: 80 });
  assert.strictEqual((await budgetAlerts()).length, 1);
  const { body } = await user.get("/calculate");
  assert.match(body.recommendedTips[0], /over your ₹80 budget/);
  assert.strictEqual(body.generalTips.length, 1);
});

test("reports download as CSV and PDF for a chosen month", async () => {
  const { user, applianceId } = await userWithAppliance();
  await user.post("/add-usage", { appliance_id: applianceId, hours: 2 });
  const csv = await user.get(`/report.csv?month=${today.slice(0, 7)}`);
  assert.strictEqual(csv.text.split("\n").length, 2);
  const pdf = await user.get("/report.pdf").buffer(true).parse((res, done) => {
    const chunks = [];
    res.on("data", chunk => chunks.push(chunk)).on("end", () => done(null, Buffer.concat(chunks)));
  });
  assert.strictEqual(pdf.body.subarray(0, 5).toString(), "%PDF-");
  assert.strictEqual((await user.get("/report?month=2026-13")).status, 400);
});

test("errors are JSON, with useful status codes and no internals", async () => {
  const badJson = await ctx.request.post("/api/v1/login").set("Content-Type", "application/json").send("{bad");
  assert.strictEqual(badJson.status, 400);
  const missing = await ctx.request.get("/api/v1/nope");
  assert.strictEqual(missing.status, 404);
  assert.strictEqual(missing.body.error, "Route not found");
  const user = await ctx.newUser();
  const large = await user.post("/add-appliance", { name: "x".repeat(40000), power: 1 });
  assert.strictEqual(large.status, 413);
});

test("search treats wildcard characters as plain text", async () => {
  const user = await ctx.newUser();
  await user.post("/add-appliance", { name: "Fan 100%", power: 50 });
  await user.post("/add-appliance", { name: "Lamp", power: 10 });
  assert.deepStrictEqual((await user.get(`/appliances/search?q=${encodeURIComponent("%")}`)).body.map(row => row.name), ["Fan 100%"]);
});

test("repeated sign-in attempts are rate limited", async () => {
  const limited = await startTestApp({ limits: { general: 100, auth: 3, guest: 3 } });
  const attempt = () => limited.request.post("/api/v1/login").send({ email: "a@example.com", password: "wrong-pass" });
  for (let i = 0; i < 3; i += 1) assert.strictEqual((await attempt()).status, 401);
  assert.strictEqual((await attempt()).status, 429);
  await limited.db.close();
});
