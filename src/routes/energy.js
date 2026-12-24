const { parse, HttpError, listLimit } = require("../validation");
const { addDays } = require("../dates");
const energy = require("../energy");

const MAX_APPLIANCES = 100;
const APPLIANCE_FIELDS = "id, name, power, category, is_sample";

module.exports = function energyRoutes(router, { db, auth, store, notifications, readTips }) {
  const user = auth.requireUser;

  // Appliances
  router.get("/appliances", user, async (req, res) => {
    res.json(await db.all(`SELECT ${APPLIANCE_FIELDS} FROM appliances WHERE user_id = ? ORDER BY id DESC`, [req.user.id]));
  });

  router.get("/appliances/search", user, async (req, res) => {
    const query = String(req.query.q || "").trim().slice(0, 80);
    const pattern = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
    res.json(await db.all(
      `SELECT ${APPLIANCE_FIELDS} FROM appliances
       WHERE user_id = ? AND (name LIKE ? ESCAPE '\\' OR category LIKE ? ESCAPE '\\') ORDER BY id DESC`,
      [req.user.id, pattern, pattern]
    ));
  });

  router.post("/add-appliance", user, async (req, res) => {
    const { name, power, category = "General" } = parse("addAppliance", req.body);
    const { count } = await db.get("SELECT COUNT(*) AS count FROM appliances WHERE user_id = ?", [req.user.id]);
    if (count >= MAX_APPLIANCES) throw new HttpError(409, `You can add up to ${MAX_APPLIANCES} appliances`);
    const { lastID } = await db.run(
      "INSERT INTO appliances (name, power, category, user_id) VALUES (?, ?, ?, ?)",
      [name, power, category, req.user.id]
    );
    res.json({ message: "Appliance added", id: lastID, name, power, category });
  });

  router.put("/appliances/:id", user, async (req, res) => {
    const { id } = parse("id", req.params);
    const { name = null, power = null, category = null } = parse("updateAppliance", req.body);
    const { changes } = await db.run(
      `UPDATE appliances SET name = COALESCE(?, name), power = COALESCE(?, power), category = COALESCE(?, category)
       WHERE id = ? AND user_id = ?`,
      [name, power, category, id, req.user.id]
    );
    if (!changes) throw new HttpError(404, "Appliance not found");
    await notifications.evaluateAlerts(req.user.id);
    res.json({ message: "Appliance updated" });
  });

  router.delete("/appliances/:id", user, async (req, res) => {
    const { id } = parse("id", req.params);
    const { changes } = await db.run("DELETE FROM appliances WHERE id = ? AND user_id = ?", [id, req.user.id]);
    if (!changes) throw new HttpError(404, "Appliance not found");
    await notifications.evaluateAlerts(req.user.id);
    res.json({ message: "Appliance and its usage deleted" });
  });

  // Usage. One appliance cannot run for more than 24 hours in a day.
  function checkDay(date) {
    // One day of slack covers visitors whose time zone is ahead of the server's.
    if (date > addDays(store.today(), 1)) throw new HttpError(400, "Date cannot be in the future");
  }

  const hoursLogged = (applianceId, date, exceptId = 0) => db.get(
    "SELECT COALESCE(SUM(hours), 0) AS hours FROM usage WHERE appliance_id = ? AND date(date) = ? AND id <> ?",
    [applianceId, date, exceptId]
  );

  async function explainRejectedHours(applianceId, date, exceptId) {
    const { hours } = await hoursLogged(applianceId, date, exceptId);
    throw new HttpError(409, `This appliance already has ${Number(hours.toFixed(2))} h logged on ${date}. A day has 24.`);
  }

  router.post("/add-usage", user, async (req, res) => {
    const { appliance_id: applianceId, hours, date = store.today() } = parse("addUsage", req.body);
    checkDay(date);
    const owned = await db.get("SELECT id FROM appliances WHERE id = ? AND user_id = ?", [applianceId, req.user.id]);
    if (!owned) throw new HttpError(404, "Appliance not found");

    // The limit is part of the insert, so simultaneous requests cannot slip past it.
    const { lastID, changes } = await db.run(
      `INSERT INTO usage (appliance_id, hours, date, user_id) SELECT ?, ?, ?, ?
       WHERE (SELECT COALESCE(SUM(hours), 0) FROM usage WHERE appliance_id = ? AND date(date) = ?) + ? <= 24.0001`,
      [applianceId, hours, date, req.user.id, applianceId, date, hours]
    );
    if (!changes) await explainRejectedHours(applianceId, date, 0);
    await notifications.evaluateAlerts(req.user.id);
    res.json({ message: "Usage added", id: lastID });
  });

  router.put("/usage/:id", user, async (req, res) => {
    const { id } = parse("id", req.params);
    const changesRequested = parse("updateUsage", req.body);
    const row = await db.get(
      "SELECT appliance_id, hours, date(date) AS date FROM usage WHERE id = ? AND user_id = ?", [id, req.user.id]
    );
    if (!row) throw new HttpError(404, "Usage entry not found");
    const hours = changesRequested.hours ?? row.hours;
    const date = changesRequested.date ?? row.date;
    checkDay(date);
    const { changes } = await db.run(
      `UPDATE usage SET hours = ?, date = ? WHERE id = ? AND user_id = ?
       AND (SELECT COALESCE(SUM(hours), 0) FROM usage WHERE appliance_id = ? AND date(date) = ? AND id <> ?) + ? <= 24.0001`,
      [hours, date, id, req.user.id, row.appliance_id, date, id, hours]
    );
    if (!changes) await explainRejectedHours(row.appliance_id, date, id);
    await notifications.evaluateAlerts(req.user.id);
    res.json({ message: "Usage updated" });
  });

  router.delete("/usage/:id", user, async (req, res) => {
    const { id } = parse("id", req.params);
    const { changes } = await db.run("DELETE FROM usage WHERE id = ? AND user_id = ?", [id, req.user.id]);
    if (!changes) throw new HttpError(404, "Usage entry not found");
    await notifications.evaluateAlerts(req.user.id);
    res.json({ message: "Usage deleted" });
  });

  router.get("/usage-history", user, async (req, res) => {
    const { start, end, limit = 500 } = parse("rangeQuery", req.query);
    res.json(await store.usageRows(req.user.id, { start, end, limit }));
  });

  // Budget and tariff
  router.get("/budget", user, async (req, res) => {
    const { month = store.currentMonth() } = parse("monthQuery", req.query);
    res.json({ month, budget: await store.getBudget(req.user.id, month) });
  });

  router.post("/set-budget", user, async (req, res) => {
    const { month = store.currentMonth(), budget } = parse("budget", req.body);
    await db.run(
      `INSERT INTO user_budgets (user_id, month, budget) VALUES (?, ?, ?)
       ON CONFLICT(user_id, month) DO UPDATE SET budget = excluded.budget`,
      [req.user.id, month, budget]
    );
    await notifications.evaluateAlerts(req.user.id);
    res.json({ message: "Budget updated", month, budget });
  });

  router.get("/tariff", async (req, res) => {
    res.json({ currency: "INR", note: "Example slab rates, not an official tariff.", slabs: await store.getTariff() });
  });

  // Analytics
  router.get("/calculate", user, async (req, res) => {
    const { dataTips, ...status } = await store.dashboard(req.user.id);
    // One general tip follows the calculated ones. Without usage, all are general.
    const general = readTips(status.topAppliance ? Object.keys(status.categoryBreakdown) : []);
    const generalTips = dataTips.length ? general.slice(0, 1) : general;
    const tips = [...dataTips, ...generalTips];
    res.json({ ...status, suggestion: tips[0] || "", recommendedTips: tips, generalTips });
  });

  router.get("/usage-trend", user, async (req, res) => {
    const { days = 7 } = parse("daysQuery", req.query);
    const rows = await store.dailyUnits(req.user.id, days);
    const units = new Map(rows.map(row => [row.day, row.units]));
    const trend = Array.from({ length: days }, (_, index) => {
      const day = addDays(store.today(), index - days + 1);
      return { day, units: units.get(day) || 0, tracked: units.has(day) };
    });
    res.json({ days, trend });
  });

  router.get("/top-appliances", user, async (req, res) => {
    const rows = await store.applianceUnits(req.user.id, {
      start: `${store.currentMonth()}-01`, limit: listLimit(req.query.limit, 5, 20)
    });
    res.json(rows.map(({ name, units }) => ({ name, units })));
  });

  router.get("/category-analytics", user, async (req, res) => {
    const { month = store.currentMonth() } = parse("monthQuery", req.query);
    const totals = energy.totalsBy(await store.usageRows(req.user.id, { month }), "category");
    res.json({ month, categories: Object.entries(totals).map(([name, units]) => ({ name, units })) });
  });

  router.get("/anomalies", user, async (req, res) => {
    res.json({ anomalies: energy.findAnomalies(await store.dailyUnits(req.user.id), store.today()) });
  });

  router.get("/sustainability", user, async (req, res) => {
    const { month = store.currentMonth(), emissionFactor = 0.82 } = parse("sustainability", req.query);
    const { totalUnits } = await store.monthlySummary(req.user.id, month);
    const co2Kg = totalUnits * emissionFactor;
    res.json({
      month,
      totalUnits,
      emissionFactorKgPerUnit: emissionFactor,
      co2Kg,
      co2Tonnes: co2Kg / 1000,
      treesNeededToOffsetPerYear: Number((co2Kg / 21).toFixed(2))
    });
  });
};
