const CHANNELS = ["in_app", "push", "email"];
const DELIVERIES_KEPT = 200;

function decodeChannels(value) {
  try {
    const channels = JSON.parse(value).filter(channel => CHANNELS.includes(channel));
    return channels.length ? channels : ["in_app"];
  } catch {
    return ["in_app"];
  }
}

function createNotifications({ db, config, store }) {
  const { webhook } = config;
  const webhookActive = webhook.enabled && Boolean(webhook.url);

  // EcoWatt has no email or push service of its own. Those channels are handed to
  // the configured webhook; without one the attempt is logged as "simulated".
  async function send(payload) {
    if (payload.channel === "in_app") {
      return { status: "sent", source: "local", code: null, responsePreview: "Shown in the app" };
    }
    if (!webhookActive) {
      return { status: "simulated", source: "local", code: null, responsePreview: "No webhook configured, nothing was sent" };
    }
    try {
      const response = await fetch(webhook.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(webhook.token ? { Authorization: `Bearer ${webhook.token}` } : {})
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(webhook.timeoutMs)
      });
      await response.body?.cancel();
      return {
        status: response.ok ? "sent" : "failed",
        source: "webhook",
        code: response.status,
        responsePreview: `HTTP ${response.status}`
      };
    } catch (err) {
      return {
        status: "failed",
        source: "webhook",
        code: null,
        responsePreview: err.name === "TimeoutError" ? "The webhook timed out" : "The webhook could not be reached"
      };
    }
  }

  const metadataOf = result =>
    JSON.stringify({ source: result.source, code: result.code, responsePreview: result.responsePreview });

  async function deliver(userId, channels, subject, message) {
    const deliveries = [];
    for (const channel of channels) {
      const createdAt = new Date().toISOString();
      const result = await send({ userId, channel, subject, message, createdAt });
      const sentAt = result.status === "sent" ? new Date().toISOString() : null;
      const { lastID } = await db.run(
        `INSERT INTO notification_deliveries (user_id, channel, subject, message, status, created_at, sent_at, metadata)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [userId, channel, subject, message, result.status, createdAt, sentAt, metadataOf(result)]
      );
      deliveries.push({ id: lastID, channel, subject, message, status: result.status, created_at: createdAt, sent_at: sentAt });
    }
    await db.run(
      `DELETE FROM notification_deliveries WHERE user_id = ? AND id NOT IN
         (SELECT id FROM notification_deliveries WHERE user_id = ? ORDER BY id DESC LIMIT ?)`,
      [userId, userId, DELIVERIES_KEPT]
    );
    return deliveries;
  }

  // A retry updates the original entry, so a fixed delivery stops counting as failed.
  async function retry(userId, row) {
    const result = await send({
      userId, channel: row.channel, subject: row.subject, message: row.message, createdAt: row.created_at
    });
    const sentAt = result.status === "sent" ? new Date().toISOString() : null;
    await db.run(
      "UPDATE notification_deliveries SET status = ?, sent_at = ?, metadata = ? WHERE id = ? AND user_id = ?",
      [result.status, sentAt, metadataOf(result), row.id, userId]
    );
    return { id: row.id, channel: row.channel, subject: row.subject, message: row.message, status: result.status, sent_at: sentAt };
  }

  async function preferences(userId) {
    const row = await db.get("SELECT browser, in_app FROM notification_preferences WHERE user_id = ?", [userId]);
    return { browser: row ? Boolean(row.browser) : false, inApp: row ? Boolean(row.in_app) : true };
  }

  // Runs after a change to usage, appliances or budget. Each condition has a key,
  // so it raises one alert rather than a new one on every request.
  async function evaluateAlerts(userId) {
    const status = await store.dashboard(userId);
    const active = [];

    if (status.predictedCost > status.budget) {
      active.push({
        // A new budget counts as a new condition, so it can alert again.
        key: `budget:${status.budget}:${status.month}`,
        type: "budget",
        message: `Projected bill of INR ${status.predictedCost.toFixed(0)} is over your INR ${status.budget.toFixed(0)} budget for ${status.month}.`
      });
    }
    const topUnits = status.breakdown[status.topAppliance] || 0;
    if (topUnits > 20 && topUnits >= status.totalUnits * 0.4) {
      active.push({
        key: `usage:${status.month}`,
        type: "usage",
        message: `${status.topAppliance} accounts for ${Math.round((topUnits / status.totalUnits) * 100)}% of this month's units.`
      });
    }
    for (const anomaly of status.anomalies.slice(0, 3)) {
      active.push({
        key: `anomaly:${anomaly.day}`,
        type: "anomaly",
        message: `Unusual usage on ${anomaly.day}: ${anomaly.units.toFixed(1)} units, against a typical ${anomaly.baseline.toFixed(1)}.`
      });
    }

    // Clear unread alerts whose cause has gone away.
    await db.run(
      `DELETE FROM alerts WHERE user_id = ? AND acknowledged = 0 AND dismissed = 0
         AND dedupe_key IS NOT NULL AND dedupe_key NOT IN (SELECT value FROM json_each(?))
         AND (dedupe_key LIKE 'anomaly:%' OR dedupe_key LIKE '%:' || ?)`,
      [userId, JSON.stringify(active.map(item => item.key)), status.month]
    );

    const prefs = await preferences(userId);
    const channels = [...(prefs.inApp ? ["in_app"] : []), ...(prefs.browser && webhookActive ? ["push"] : [])];
    for (const item of active) {
      const { changes } = await db.run(
        `INSERT INTO alerts (user_id, type, message, created_at, acknowledged, dedupe_key)
         VALUES (?, ?, ?, ?, 0, ?) ON CONFLICT(user_id, dedupe_key) DO NOTHING`,
        [userId, item.type, item.message, new Date().toISOString(), item.key]
      );
      if (changes) await deliver(userId, channels, `EcoWatt ${item.type} alert`, item.message);
    }
  }

  async function digestSchedule(userId) {
    const row = await db.get("SELECT * FROM digest_jobs WHERE user_id = ?", [userId]);
    return {
      enabled: Boolean(row?.enabled),
      intervalMinutes: Number(row?.interval_minutes || 1440),
      lastRunAt: row?.last_run_at || null,
      nextRunAt: row?.next_run_at || null,
      channels: decodeChannels(row?.channels)
    };
  }

  async function saveDigestSchedule(userId, { enabled, intervalMinutes, channels }) {
    const nextRunAt = enabled ? new Date(Date.now() + intervalMinutes * 60000).toISOString() : null;
    await db.run(
      `INSERT INTO digest_jobs (user_id, enabled, interval_minutes, next_run_at, channels) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET enabled = excluded.enabled, interval_minutes = excluded.interval_minutes,
         next_run_at = excluded.next_run_at, channels = excluded.channels`,
      [userId, enabled ? 1 : 0, intervalMinutes, nextRunAt, JSON.stringify(channels)]
    );
    return digestSchedule(userId);
  }

  async function runDigest(userId, month = store.currentMonth()) {
    const [summary, schedule] = await Promise.all([store.monthlySummary(userId, month), digestSchedule(userId)]);
    await store.saveSnapshot(userId, summary);
    const deliveries = await deliver(
      userId,
      schedule.channels,
      `EcoWatt digest for ${month}`,
      `Total ${summary.totalUnits.toFixed(2)} units, cost INR ${summary.cost.toFixed(2)}, ` +
        `INR ${Math.abs(summary.budgetDelta).toFixed(2)} ${summary.budgetDelta < 0 ? "over" : "under"} budget.`
    );
    const nextRunAt = schedule.enabled
      ? new Date(Date.now() + schedule.intervalMinutes * 60000).toISOString()
      : null;
    await db.run(
      `INSERT INTO digest_jobs (user_id, last_run_at, next_run_at) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET last_run_at = excluded.last_run_at, next_run_at = excluded.next_run_at`,
      [userId, new Date().toISOString(), nextRunAt]
    );
    return { month, summary, channels: schedule.channels, deliveries, nextRunAt };
  }

  async function runDueDigests() {
    const jobs = await db.all(
      "SELECT user_id FROM digest_jobs WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?",
      [new Date().toISOString()]
    );
    for (const job of jobs) {
      try {
        await runDigest(job.user_id);
      } catch (err) {
        console.error(`Digest for user ${job.user_id} failed:`, err.message);
      }
    }
    return jobs.length;
  }

  const providerStatus = () => ({
    mode: webhookActive ? "webhook" : "local",
    webhookConfigured: Boolean(webhook.url),
    webhookEnabled: webhook.enabled,
    timeoutMs: webhook.timeoutMs
  });

  return {
    deliver, retry, preferences, evaluateAlerts, digestSchedule, saveDigestSchedule,
    runDigest, runDueDigests, providerStatus
  };
}

module.exports = { createNotifications, CHANNELS };
