const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const MIN_SECRET_LENGTH = 32;

function toInt(value, fallback, min, max) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

function toBool(value) {
  return String(value || "").trim().toLowerCase() === "true";
}

function resolveTimezone(value) {
  const timezone = value || "Asia/Kolkata";
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: timezone });
    return timezone;
  } catch {
    throw new Error(`APP_TIMEZONE "${timezone}" is not a valid IANA time zone`);
  }
}

// Production must be given a secret. In development one is generated once and
// kept beside the database, so logins survive restarts without a shared default.
function resolveJwtSecret(env, databasePath) {
  const provided = String(env.JWT_SECRET || "").trim();
  if (provided) {
    if (provided.length < MIN_SECRET_LENGTH) {
      throw new Error(`JWT_SECRET must be at least ${MIN_SECRET_LENGTH} characters long`);
    }
    return provided;
  }
  if (env.NODE_ENV === "production") {
    throw new Error("JWT_SECRET is required when NODE_ENV=production. See .env.example.");
  }
  if (databasePath === ":memory:") return crypto.randomBytes(48).toString("hex");

  const secretFile = path.join(path.dirname(databasePath), ".ecowatt-dev-secret");
  try {
    const saved = fs.readFileSync(secretFile, "utf8").trim();
    if (saved.length >= MIN_SECRET_LENGTH) return saved;
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  const generated = crypto.randomBytes(48).toString("hex");
  fs.mkdirSync(path.dirname(secretFile), { recursive: true });
  fs.writeFileSync(secretFile, generated, { mode: 0o600 });
  return generated;
}

function resolveWebhook(env) {
  const url = String(env.WEBHOOK_DELIVERY_URL || "").trim();
  if (url && !/^https?:\/\//i.test(url)) {
    throw new Error("WEBHOOK_DELIVERY_URL must start with http:// or https://");
  }
  return {
    enabled: toBool(env.ENABLE_WEBHOOK_DELIVERY),
    url,
    token: String(env.WEBHOOK_DELIVERY_TOKEN || "").trim(),
    timeoutMs: toInt(env.WEBHOOK_DELIVERY_TIMEOUT_MS, 5000, 1000, 30000)
  };
}

function loadConfig(env = process.env) {
  const databasePath = env.DATABASE_PATH === ":memory:"
    ? ":memory:"
    : path.resolve(ROOT, env.DATABASE_PATH || "database.db");

  return {
    production: env.NODE_ENV === "production",
    port: toInt(env.PORT, 3000, 0, 65535),
    databasePath,
    jwtSecret: resolveJwtSecret(env, databasePath),
    corsOrigins: String(env.CORS_ORIGIN || "").split(",").map(v => v.trim()).filter(Boolean),
    trustProxy: toInt(env.TRUST_PROXY, 0, 0, 10),
    timezone: resolveTimezone(env.APP_TIMEZONE),
    ephemeralStorage: toBool(env.EPHEMERAL_STORAGE),
    guestTtlHours: toInt(env.GUEST_TTL_HOURS, 24, 1, 720),
    logRequests: env.LOG_REQUESTS !== "false",
    limits: { general: 1000, auth: 20, guest: 20 },
    webhook: resolveWebhook(env)
  };
}

module.exports = { loadConfig, ROOT };
