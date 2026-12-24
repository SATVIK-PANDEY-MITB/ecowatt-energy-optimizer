const { parse, HttpError } = require("../validation");
const { addDays } = require("../dates");
const energy = require("../energy");

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

module.exports = function forecastRoutes(router, { db, auth, store }) {
  const user = auth.requireUser;
  const forecastFor = req => store.forecast(req.user.id, parse("daysQuery", req.query).days);

  router.get("/forecast-advanced", user, async (req, res) => {
    const forecast = await forecastFor(req);
    res.json({ ...forecast, risk: energy.forecastRisk(forecast) });
  });

  router.get("/forecast-advanced/what-if", user, async (req, res) => {
    const { days = 30, deltaPercent = 0 } = parse("whatIfQuery", req.query);
    const [forecast, slabs] = await Promise.all([store.forecast(req.user.id, days), store.getTariff()]);
    const factor = 1 + deltaPercent / 100;
    const monthlyCost = energy.computeSlabCost(forecast.monthlyUnits * factor, slabs);
    res.json({
      deltaPercent,
      baseline: { units: forecast.forecastUnits, cost: forecast.forecastCost, monthlyCost: forecast.monthlyCost },
      scenario: {
        units: forecast.forecastUnits * factor,
        cost: monthlyCost * (forecast.horizonDays / 30),
        monthlyCost,
        budgetDelta: forecast.budget - monthlyCost,
        dailyForecast: forecast.dailyForecast.map(row => ({ day: row.day, units: row.units * factor }))
      }
    });
  });

  router.get("/forecast-risk", user, async (req, res) => {
    const forecast = await forecastFor(req);
    const { confidence, budgetDelta, growthRate, variance, trackedDays } = forecast;
    res.json({ risk: energy.forecastRisk(forecast), confidence, budgetDelta, growthRate, variance, trackedDays });
  });

  // 50 means steady use, above 50 rising, below 50 falling.
  router.get("/forecast-trend-score", user, async (req, res) => {
    const { growthRate, variance } = await forecastFor(req);
    res.json({ trendScore: energy.clamp(Math.round(50 + growthRate * 100), 0, 100), growthRate, variance });
  });

  router.get("/forecast-weekday-profile", user, async (req, res) => {
    const { weekdayProfile } = await forecastFor(req);
    res.json({ profile: weekdayProfile.map(row => ({ ...row, weekdayName: WEEKDAYS[row.weekday] })) });
  });

  router.get("/forecast-savings-plan", user, async (req, res) => {
    const [applianceUnits, slabs] = await Promise.all([
      store.applianceUnits(req.user.id, { start: addDays(store.today(), -30), limit: 100 }), store.getTariff()
    ]);
    res.json({
      plan: energy.buildSavingsPlan({ applianceUnits, slabs }),
      note: "Example cuts of 15% and 10%, priced from your last 30 days of usage."
    });
  });

  router.get("/forecast-explanation", user, async (req, res) => {
    const { month = store.currentMonth() } = parse("monthQuery", req.query);
    const [status, forecast, summary] = await Promise.all([
      store.dashboard(req.user.id), store.forecast(req.user.id), store.monthlySummary(req.user.id, month)
    ]);
    const reasons = [];
    if (!forecast.trackedDays) {
      reasons.push("There is no usage from the last 4 weeks to explain yet.");
    } else {
      reasons.push(`Based on ${forecast.trackedDays} day${forecast.trackedDays === 1 ? "" : "s"} with entries in the last 4 weeks.`);
      reasons.push(`Recent use averages ${forecast.recentAverage.toFixed(2)} units a day.`);
      if (summary.topAppliance) reasons.push(`${summary.topAppliance} used the most energy ${month === store.currentMonth() ? "this month" : `in ${month}`}.`);
      if (status.anomalies.length) {
        reasons.push(`${status.anomalies.length} day${status.anomalies.length === 1 ? " was" : "s were"} well above your typical use.`);
      }
      if (forecast.insufficientData) reasons.push("Fewer than 7 days are logged, so treat this as a rough guide.");
      reasons.push(...forecast.recommendations);
    }
    res.json({ month, recentAverage: forecast.recentAverage, reasons, anomalies: status.anomalies, summary });
  });

  // Adds or removes running hours for one appliance, against this month's projected bill.
  router.get("/simulate", user, async (req, res) => {
    const { appliance_id: id, hours, per = "month" } = parse("simulate", req.query);
    const appliance = await db.get(
      "SELECT id, name, power, category FROM appliances WHERE id = ? AND user_id = ?", [id, req.user.id]
    );
    if (!appliance) throw new HttpError(404, "Appliance not found");
    const [forecast, slabs, applianceUnits] = await Promise.all([
      store.forecast(req.user.id, 30), store.getTariff(),
      store.applianceUnits(req.user.id, { start: addDays(store.today(), -28), limit: 1000 })
    ]);
    const currentUnits = forecast.monthlyUnits;
    const requested = (appliance.power * hours * (per === "day" ? 30 : 1)) / 1000;
    // A cut can't remove more than this appliance's own share of the forecast.
    const total = energy.sum(applianceUnits.map(row => row.units));
    const own = total ? currentUnits * ((applianceUnits.find(row => row.id === appliance.id)?.units || 0) / total) : 0;
    const simulatedUnits = currentUnits + Math.max(requested, -own);
    const currentCost = energy.computeSlabCost(currentUnits, slabs);
    const simulatedCost = energy.computeSlabCost(simulatedUnits, slabs);
    res.json({
      appliance, hours, per,
      capped: requested < -own,
      currentHoursPerDay: (own * 1000) / appliance.power / 30,
      unitsToAdd: simulatedUnits - currentUnits,
      currentUnits, simulatedUnits, currentCost, simulatedCost,
      difference: simulatedCost - currentCost
    });
  });
};
