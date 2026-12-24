const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const cors = require("cors");
const express = require("express");
const helmet = require("helmet");
const morgan = require("morgan");
const { rateLimit } = require("express-rate-limit");

const { ROOT } = require("./config");
const { createAuth } = require("./auth");
const { createNotifications } = require("./notifications");
const { createStore } = require("./store");

const PUBLIC_DIR = path.join(ROOT, "public");
const TIPS = JSON.parse(fs.readFileSync(path.join(ROOT, "tips.json"), "utf8"));

// With categories, tips for those categories come first, then general ones.
function readTips(categories) {
  if (!categories) return TIPS.map(tip => tip.text);
  const wanted = categories.map(name => name.toLowerCase());
  const rank = tip => {
    const index = wanted.indexOf((tip.category || "").toLowerCase());
    return index === -1 ? (tip.category ? Infinity : wanted.length) : index;
  };
  return TIPS.filter(tip => rank(tip) !== Infinity).sort((a, b) => rank(a) - rank(b)).slice(0, 3).map(tip => tip.text);
}

function createLimiters(config) {
  const limiter = (windowMinutes, limit, message) => rateLimit({
    windowMs: windowMinutes * 60000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: message }
  });
  return {
    general: limiter(15, config.limits.general, "Too many requests. Please try again in a few minutes."),
    auth: limiter(15, config.limits.auth, "Too many attempts. Please try again in 15 minutes."),
    guest: limiter(60, config.limits.guest, "Too many guest sessions. Please try again in an hour.")
  };
}

function createApp({ db, config }) {
  const app = express();
  const store = createStore({ db, config });
  const notifications = createNotifications({ db, config, store });
  const context = {
    db, config, store, notifications, readTips,
    auth: createAuth({ db, config }),
    limiters: createLimiters(config)
  };

  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxy);

  app.use((req, res, next) => {
    req.requestId = crypto.randomUUID();
    res.setHeader("X-Request-Id", req.requestId);
    res.setHeader("X-API-Version", "v1");
    next();
  });
  app.use(helmet({
    crossOriginResourcePolicy: { policy: config.corsOrigins.length ? "cross-origin" : "same-origin" },
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", "data:"],
        connectSrc: ["'self'"],
        fontSrc: ["'self'"],
        manifestSrc: ["'self'"],
        workerSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"]
      }
    }
  }));
  if (config.corsOrigins.length) app.use(cors({ origin: config.corsOrigins }));
  if (config.logRequests) app.use(morgan("tiny"));

  app.use(express.static(PUBLIC_DIR, {
    setHeaders: (res, file) => {
      // Fonts and icons never change in place; the rest is revalidated on every load.
      res.setHeader("Cache-Control", /[\\/](fonts|icons)[\\/]/.test(file) ? "public, max-age=604800" : "no-cache");
    }
  }));

  const api = express.Router();
  for (const name of ["system", "account", "energy", "forecast", "reports", "alerts"]) {
    require(`./routes/${name}`)(api, context);
  }
  const protect = [context.limiters.general, express.json({ limit: "32kb" }), (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  }];

  app.use("/api/v1", protect, api);
  app.use("/api", (req, res) => res.status(404).json({ error: "Route not found" }));
  // The first release served the API from the root as well, so those paths still work.
  app.use(protect, api);

  app.use((req, res) => {
    res.status(404).json({ error: "Route not found" });
  });

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status || err.statusCode || 500;
    if (status >= 500) {
      console.error(`[${req.requestId}] ${req.method} ${req.path}`, err);
      return res.status(500).json({ error: "Something went wrong on the server", requestId: req.requestId });
    }
    const message = err.type === "entity.parse.failed" ? "Request body is not valid JSON"
      : err.type === "entity.too.large" ? "Request body is too large"
        : err.message;
    return res.status(status).json({ error: message, requestId: req.requestId });
  });

  app.locals.notifications = notifications;
  return app;
}

module.exports = { createApp };
