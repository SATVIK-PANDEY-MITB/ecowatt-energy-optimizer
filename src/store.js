const energy = require("./energy");
const { addDays, dayKey } = require("./dates");

const DEFAULT_BUDGET = 2000;

// Read and write helpers shared by several routes. Every query is scoped to one user.
function createStore({ db, config }) {
  const today = () => dayKey(config.timezone);
  const currentMonth = () => today().slice(0, 7);

  const getTariff = () => db.all("SELECT min_units, max_units, rate FROM tariff ORDER BY min_units");

  async function getBudget(userId, month) {
    const row = await db.get("SELECT budget FROM user_budgets WHERE user_id = ? AND month = ?", [userId, month]);
    if (row) return row.budget;
    // A budget carries forward until it is changed.
    const earlier = await db.get(
      "SELECT budget FROM user_budgets WHERE user_id = ? AND month < ? ORDER BY month DESC LIMIT 1",
      [userId, month]
    );
    return earlier ? earlier.budget : DEFAULT_BUDGET;
  }

  function usageRows(userId, { start, end, month, limit } = {}) {
    const clauses = ["u.user_id = ?", "a.user_id = ?"];
    const values = [userId, userId];
    if (start) { clauses.push("date(u.date) >= ?"); values.push(start); }
    if (end) { clauses.push("date(u.date) <= ?"); values.push(end); }
    if (month) { clauses.push("strftime('%Y-%m', u.date) = ?"); values.push(month); }
    if (limit) values.push(limit);
    return db.all(
      `SELECT u.id, u.appliance_id, a.name, a.category, a.power, u.hours, date(u.date) AS date,
              (a.power * u.hours) / 1000.0 AS units
       FROM usage u JOIN appliances a ON a.id = u.appliance_id
       WHERE ${clauses.join(" AND ")}
       ORDER BY date(u.date) DESC, u.id DESC ${limit ? "LIMIT ?" : ""}`,
      values
    );
  }

  function dailyUnits(userId, days = 60) {
    return db.all(
      `SELECT date(u.date) AS day, SUM((a.power * u.hours) / 1000.0) AS units
       FROM usage u JOIN appliances a ON a.id = u.appliance_id
       WHERE u.user_id = ? AND a.user_id = ? AND date(u.date) BETWEEN ? AND ?
       GROUP BY date(u.date) ORDER BY day`,
      [userId, userId, addDays(today(), -days), today()]
    );
  }

  async function applianceUnits(userId, { start, limit = 20 } = {}) {
    return db.all(
      `SELECT a.id, a.name, a.power, a.category, SUM((a.power * u.hours) / 1000.0) AS units
       FROM usage u JOIN appliances a ON a.id = u.appliance_id
       WHERE u.user_id = ? AND a.user_id = ? AND date(u.date) >= ?
       GROUP BY a.id ORDER BY units DESC LIMIT ?`,
      [userId, userId, start || "0000-01-01", limit]
    );
  }

  async function monthlySummary(userId, month = currentMonth()) {
    const [rows, slabs, budget, alerts] = await Promise.all([
      usageRows(userId, { month }),
      getTariff(),
      getBudget(userId, month),
      db.all(
        `SELECT id, type, message, created_at, acknowledged FROM alerts
         WHERE user_id = ? AND dismissed = 0 AND substr(created_at, 1, 7) = ? ORDER BY created_at DESC`,
        [userId, month]
      )
    ]);
    const totalUnits = energy.sum(rows.map(energy.unitsOf));
    const cost = energy.computeSlabCost(totalUnits, slabs);
    return {
      month,
      totalUnits,
      cost,
      budget,
      budgetDelta: budget - cost,
      categoryBreakdown: energy.totalsBy(rows, "category"),
      topAppliance: Object.keys(energy.totalsBy(rows, "name"))[0] || null,
      applianceCount: new Set(rows.map(row => row.appliance_id)).size,
      entryCount: rows.length,
      alertsCount: alerts.length,
      alerts
    };
  }

  function saveSnapshot(userId, summary) {
    return db.run(
      `INSERT INTO report_snapshots (user_id, month, total_units, cost, budget, budget_delta, top_appliance, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, month) DO UPDATE SET
         total_units = excluded.total_units, cost = excluded.cost, budget = excluded.budget,
         budget_delta = excluded.budget_delta, top_appliance = excluded.top_appliance,
         created_at = excluded.created_at`,
      [userId, summary.month, summary.totalUnits, summary.cost, summary.budget,
        summary.budgetDelta, summary.topAppliance, new Date().toISOString()]
    );
  }

  async function forecast(userId, days) {
    const [daily, slabs, budget] = await Promise.all([
      dailyUnits(userId), getTariff(), getBudget(userId, currentMonth())
    ]);
    return energy.buildForecast({ daily, today: today(), horizonDays: days, slabs, budget });
  }

  async function dashboard(userId) {
    const [summary, daily, slabs, rows, applianceTotals] = await Promise.all([
      monthlySummary(userId), dailyUnits(userId), getTariff(), usageRows(userId, { month: currentMonth() }),
      applianceUnits(userId, { start: addDays(today(), -30), limit: 100 })
    ]);
    const projection = energy.projectMonth(summary.totalUnits, daily, today());
    const predictedCost = energy.computeSlabCost(projection.predictedUnits, slabs);
    const status = {
      month: summary.month,
      totalUnits: summary.totalUnits,
      cost: summary.cost,
      predictedUnits: projection.predictedUnits,
      predictedCost,
      averageDailyUnits: projection.averageDailyUnits,
      daysLeft: projection.daysLeft,
      daysTracked: new Set(rows.map(row => row.date)).size,
      budget: summary.budget,
      budgetDelta: summary.budget - predictedCost,
      topAppliance: summary.topAppliance,
      breakdown: energy.totalsBy(rows, "name"),
      categoryBreakdown: summary.categoryBreakdown,
      warning: predictedCost > summary.budget ? "This month's projected bill is over your budget." : "",
      anomalies: energy.findAnomalies(daily, today())
    };
    return { ...status, dataTips: energy.buildTips({ status, applianceUnits: applianceTotals, daily, today: today(), slabs }) };
  }

  return {
    today, currentMonth, getTariff, getBudget, usageRows, dailyUnits, applianceUnits,
    monthlySummary, saveSnapshot, forecast, dashboard
  };
}

module.exports = { createStore };
