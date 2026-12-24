const { parse, HttpError, listLimit } = require("../validation");
const { toCsv } = require("../csv");

const ALERT_FIELDS = "id, type, message, created_at, acknowledged";
const DELIVERY_FIELDS = "id, channel, subject, message, status, created_at, sent_at, metadata";
const isTrue = value => ["1", "true"].includes(String(value).toLowerCase());

module.exports = function alertRoutes(router, { db, auth, store, notifications }) {
  const user = auth.requireUser;

  // Alerts. Deleting hides the alert, so the same condition does not raise it again.
  router.get("/alerts", user, async (req, res) => {
    res.json(await db.all(
      `SELECT ${ALERT_FIELDS} FROM alerts WHERE user_id = ? AND dismissed = 0 ORDER BY acknowledged, created_at DESC LIMIT 50`,
      [req.user.id]
    ));
  });

  router.get("/alerts/summary", user, async (req, res) => {
    const rows = await db.all(
      "SELECT type, acknowledged, COUNT(*) AS count FROM alerts WHERE user_id = ? AND dismissed = 0 GROUP BY type, acknowledged",
      [req.user.id]
    );
    const summary = { total: 0, acknowledged: 0, pending: 0, byType: {} };
    for (const row of rows) {
      summary.total += row.count;
      summary[row.acknowledged ? "acknowledged" : "pending"] += row.count;
      summary.byType[row.type] = (summary.byType[row.type] || 0) + row.count;
    }
    res.json(summary);
  });

  router.post("/alerts/ack-all", user, async (req, res) => {
    const { changes } = await db.run("UPDATE alerts SET acknowledged = 1 WHERE user_id = ? AND acknowledged = 0", [req.user.id]);
    res.json({ message: "All alerts acknowledged", updated: changes });
  });

  router.post("/alerts/:id/ack", user, async (req, res) => {
    const { id } = parse("id", req.params);
    const { changes } = await db.run(
      "UPDATE alerts SET acknowledged = 1 WHERE id = ? AND user_id = ? AND dismissed = 0", [id, req.user.id]
    );
    if (!changes) throw new HttpError(404, "Alert not found");
    res.json({ message: "Alert acknowledged" });
  });

  router.delete("/alerts/:id", user, async (req, res) => {
    const { id } = parse("id", req.params);
    const { changes } = await db.run(
      "UPDATE alerts SET dismissed = 1, acknowledged = 1 WHERE id = ? AND user_id = ? AND dismissed = 0", [id, req.user.id]
    );
    if (!changes) throw new HttpError(404, "Alert not found");
    res.json({ message: "Alert deleted" });
  });

  router.delete("/alerts", user, async (req, res) => {
    const filtered = req.query.acknowledged !== undefined;
    const { changes } = await db.run(
      `UPDATE alerts SET dismissed = 1, acknowledged = 1 WHERE user_id = ? AND dismissed = 0 ${filtered ? "AND acknowledged = ?" : ""}`,
      filtered ? [req.user.id, isTrue(req.query.acknowledged) ? 1 : 0] : [req.user.id]
    );
    res.json({ message: "Alerts deleted", deleted: changes });
  });

  // Preferences
  router.get("/notification-preferences", user, async (req, res) => {
    res.json(await notifications.preferences(req.user.id));
  });

  router.post("/notification-preferences", user, async (req, res) => {
    const next = { ...(await notifications.preferences(req.user.id)), ...parse("preferences", req.body) };
    await db.run(
      `INSERT INTO notification_preferences (user_id, browser, in_app) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET browser = excluded.browser, in_app = excluded.in_app`,
      [req.user.id, next.browser ? 1 : 0, next.inApp ? 1 : 0]
    );
    res.json({ message: "Notification preferences updated", ...next });
  });

  // Delivery log
  const deliveries = (userId, limit) => db.all(
    `SELECT ${DELIVERY_FIELDS} FROM notification_deliveries WHERE user_id = ? ORDER BY id DESC LIMIT ?`, [userId, limit]
  );

  router.get("/notification-deliveries", user, async (req, res) => {
    res.json(await deliveries(req.user.id, listLimit(req.query.limit, 20, 50)));
  });

  router.get("/notification-deliveries.csv", user, async (req, res) => {
    const rows = await deliveries(req.user.id, listLimit(req.query.limit, 100, 500));
    res.attachment("ecowatt-deliveries.csv").type("text/csv").send(toCsv(DELIVERY_FIELDS.split(", "), rows));
  });

  router.get("/notification-deliveries/stats", user, async (req, res) => {
    const rows = await db.all(
      "SELECT status, channel, COUNT(*) AS count FROM notification_deliveries WHERE user_id = ? GROUP BY status, channel",
      [req.user.id]
    );
    const stats = { total: 0, byStatus: {}, byChannel: {} };
    for (const row of rows) {
      stats.total += row.count;
      stats.byStatus[row.status] = (stats.byStatus[row.status] || 0) + row.count;
      stats.byChannel[row.channel] = (stats.byChannel[row.channel] || 0) + row.count;
    }
    const failed = stats.byStatus.failed || 0;
    res.json({ ...stats, failedRate: stats.total ? Number((failed / stats.total).toFixed(4)) : 0 });
  });

  router.post("/notification-deliveries/test", user, async (req, res) => {
    const {
      channels = ["in_app"],
      subject = "EcoWatt test notification",
      message = "This is a delivery test from EcoWatt."
    } = parse("testDelivery", req.body);
    res.json({ message: "Notification test finished", deliveries: await notifications.deliver(req.user.id, channels, subject, message) });
  });

  router.post("/notification-deliveries/retry-failed", user, async (req, res) => {
    const { limit = 25 } = parse("retryFailed", req.body);
    const rows = await db.all(
      `SELECT ${DELIVERY_FIELDS} FROM notification_deliveries WHERE user_id = ? AND status = 'failed' ORDER BY id DESC LIMIT ?`,
      [req.user.id, limit]
    );
    const retried = [];
    for (const row of rows) retried.push({ sourceId: row.id, deliveries: [await notifications.retry(req.user.id, row)] });
    res.json({ message: "Failed deliveries retried", attempted: rows.length, retried });
  });

  router.post("/notification-deliveries/:id/retry", user, async (req, res) => {
    const { id } = parse("id", req.params);
    const row = await db.get(`SELECT ${DELIVERY_FIELDS} FROM notification_deliveries WHERE id = ? AND user_id = ?`, [id, req.user.id]);
    if (!row) throw new HttpError(404, "Delivery not found");
    res.json({ message: "Delivery retried", sourceId: id, deliveries: [await notifications.retry(req.user.id, row)] });
  });

  router.delete("/notification-deliveries/:id", user, async (req, res) => {
    const { id } = parse("id", req.params);
    const { changes } = await db.run("DELETE FROM notification_deliveries WHERE id = ? AND user_id = ?", [id, req.user.id]);
    if (!changes) throw new HttpError(404, "Delivery not found");
    res.json({ message: "Delivery deleted" });
  });

  router.delete("/notification-deliveries", user, async (req, res) => {
    const status = String(req.query.status || "").trim();
    const { changes } = await db.run(
      `DELETE FROM notification_deliveries WHERE user_id = ? ${status ? "AND status = ?" : ""}`,
      status ? [req.user.id, status] : [req.user.id]
    );
    res.json({ message: "Deliveries deleted", deleted: changes });
  });

  router.get("/notification-provider-status", user, (req, res) => {
    res.json(notifications.providerStatus());
  });

  // Digests
  router.get("/digest-schedule", user, async (req, res) => {
    res.json(await notifications.digestSchedule(req.user.id));
  });

  router.post("/digest-schedule", user, async (req, res) => {
    const { enabled, intervalMinutes = 1440, channels = ["in_app"] } = parse("digestSchedule", req.body);
    const schedule = await notifications.saveDigestSchedule(req.user.id, { enabled, intervalMinutes, channels });
    res.json({ message: "Digest schedule updated", schedule });
  });

  router.post("/digest-schedule/enable", user, async (req, res) => {
    const { intervalMinutes = 1440, channels = ["in_app"] } = parse("digestEnable", req.body);
    const schedule = await notifications.saveDigestSchedule(req.user.id, { enabled: true, intervalMinutes, channels });
    res.json({ message: "Digest schedule enabled", schedule });
  });

  router.post("/digest-schedule/disable", user, async (req, res) => {
    const current = await notifications.digestSchedule(req.user.id);
    const schedule = await notifications.saveDigestSchedule(req.user.id, { ...current, enabled: false });
    res.json({ message: "Digest schedule disabled", schedule });
  });

  router.get("/digest-jobs/status", user, async (req, res) => {
    const schedule = await notifications.digestSchedule(req.user.id);
    const dueInMinutes = schedule.nextRunAt
      ? Math.max(0, Math.ceil((Date.parse(schedule.nextRunAt) - Date.now()) / 60000))
      : null;
    res.json({ ...schedule, dueInMinutes });
  });

  router.get("/digest-preview", user, async (req, res) => {
    const { month } = parse("monthQuery", req.query);
    const [summary, schedule] = await Promise.all([
      store.monthlySummary(req.user.id, month), notifications.digestSchedule(req.user.id)
    ]);
    res.json({ month: summary.month, summary, schedule });
  });

  router.post("/digest/run-now", user, async (req, res) => {
    const { month } = parse("digestRun", req.body);
    res.json({ message: "Digest executed", ...(await notifications.runDigest(req.user.id, month)) });
  });
};
