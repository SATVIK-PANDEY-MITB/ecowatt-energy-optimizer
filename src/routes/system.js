const { version } = require("../../package.json");

module.exports = function systemRoutes(router, { db, config, auth, store, readTips }) {
  const user = auth.requireUser;

  router.get("/health", (req, res) => {
    res.json({ status: "ok", version: "v1", uptime: process.uptime(), timestamp: new Date().toISOString() });
  });

  router.get("/ready", async (req, res) => {
    try {
      await db.get("SELECT 1 AS ok");
      res.json({ status: "ready" });
    } catch {
      res.status(503).json({ status: "not-ready" });
    }
  });

  router.get("/health/extended", user, async (req, res) => {
    const started = Date.now();
    await db.get("SELECT 1 AS ok");
    res.json({
      status: "ok", version: "v1", uptime: process.uptime(),
      db: { connected: true, responseMs: Date.now() - started }, timestamp: new Date().toISOString()
    });
  });

  router.get("/version", (req, res) => {
    res.json({
      service: "EcoWatt",
      version: "v1",
      release: version,
      ephemeralStorage: config.ephemeralStorage,
      guestTtlHours: config.guestTtlHours
    });
  });

  router.get("/metrics/overview", user, async (req, res) => {
    const id = req.user.id;
    const counts = await db.get(
      `SELECT (SELECT COUNT(*) FROM appliances WHERE user_id = ?) AS appliances,
              (SELECT COUNT(*) FROM usage WHERE user_id = ?) AS usageEntries,
              (SELECT COUNT(*) FROM notification_deliveries WHERE user_id = ? AND status = 'failed') AS failedDeliveries,
              (SELECT COUNT(*) FROM alerts WHERE user_id = ? AND acknowledged = 0 AND dismissed = 0) AS pendingAlerts`,
      [id, id, id, id]
    );
    res.json({ ...counts, currentBudget: await store.getBudget(id, store.currentMonth()), generatedAt: new Date().toISOString() });
  });

  // Everything a user has entered, for a personal export.
  router.get("/data", user, async (req, res) => {
    const [appliances, usage, budgets] = await Promise.all([
      db.all("SELECT id, name, power, category, is_sample FROM appliances WHERE user_id = ?", [req.user.id]),
      db.all("SELECT id, appliance_id, hours, date(date) AS date FROM usage WHERE user_id = ?", [req.user.id]),
      db.all("SELECT month, budget FROM user_budgets WHERE user_id = ?", [req.user.id])
    ]);
    res.json({ appliances, usage, budgets });
  });

  router.get("/tips", (req, res) => {
    res.json(readTips());
  });

  // Generated from the router itself, so the list cannot fall out of date.
  router.get("/api-docs", (req, res) => {
    const routes = router.stack.filter(layer => layer.route)
      .map(({ route }) => `${Object.keys(route.methods)[0].toUpperCase()} /api/v1${route.path}`);
    res.json({ version: "v1", routes, note: "Send 'Authorization: Bearer <token>' from /register, /login or /guest." });
  });
};
