require("dotenv").config({ quiet: true });

const { createApp } = require("./src/app");
const { loadConfig } = require("./src/config");
const { openDatabase } = require("./src/db");

const DIGEST_INTERVAL_MS = 60 * 1000;
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

// Runs a job repeatedly without overlapping itself; a failure is logged, not fatal.
function every(intervalMs, name, job) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await job();
    } catch (err) {
      console.error(`${name} failed:`, err.message);
    } finally {
      running = false;
    }
  };
  tick();
  return setInterval(tick, intervalMs);
}

async function start() {
  const config = loadConfig();
  const db = await openDatabase(config.databasePath);
  const app = createApp({ db, config });

  const server = await new Promise((resolve, reject) => {
    const instance = app.listen(config.port, err => (err ? reject(err) : resolve(instance)));
  });
  console.log(`EcoWatt is running at http://localhost:${server.address().port}`);

  const timers = [
    every(DIGEST_INTERVAL_MS, "Digest scheduler", app.locals.notifications.runDueDigests),
    every(CLEANUP_INTERVAL_MS, "Guest cleanup", () =>
      db.run("DELETE FROM users WHERE role = 'guest' AND expires_at IS NOT NULL AND expires_at <= ?", [new Date().toISOString()]))
  ];

  const stop = () => {
    timers.forEach(clearInterval);
    server.close(() => db.close().then(() => process.exit(0), () => process.exit(1)));
    server.closeIdleConnections();
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

start().catch(err => {
  console.error(`EcoWatt could not start: ${err.message}`);
  process.exit(1);
});
