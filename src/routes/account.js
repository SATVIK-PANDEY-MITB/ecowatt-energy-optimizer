const crypto = require("crypto");
const { parse, HttpError } = require("../validation");
const { addSampleData } = require("../sample-data");

module.exports = function accountRoutes(router, { db, config, auth, store, notifications, limiters }) {
  const isDuplicate = err => String(err.message).includes("UNIQUE");

  // A guest who registers keeps the data already entered.
  router.post("/register", limiters.auth, auth.optionalUser, async (req, res) => {
    const { email, password, name } = parse("register", req.body);
    const displayName = name || email.split("@")[0].slice(0, 80);
    const passwordHash = await auth.hashPassword(password);
    let id;
    try {
      if (req.user?.role === "guest") {
        id = req.user.id;
        await db.run(
          "UPDATE users SET email = ?, password_hash = ?, name = ?, role = 'user', expires_at = NULL WHERE id = ?",
          [email, passwordHash, displayName, id]
        );
      } else {
        ({ lastID: id } = await db.run(
          "INSERT INTO users (email, password_hash, name, role) VALUES (?, ?, ?, 'user')",
          [email, passwordHash, displayName]
        ));
      }
    } catch (err) {
      if (isDuplicate(err)) throw new HttpError(409, "An account with this email already exists");
      throw err;
    }
    const user = { id, email, name: displayName, role: "user" };
    res.json({ token: auth.issueToken(user), user });
  });

  router.post("/login", limiters.auth, async (req, res) => {
    const { email, password } = parse("login", req.body);
    const row = await db.get("SELECT id, email, password_hash, name, role FROM users WHERE email = ?", [email]);
    if (!(await auth.checkPassword(password, row?.password_hash))) {
      throw new HttpError(401, "Email or password is incorrect");
    }
    const user = auth.publicUser(row);
    res.json({ token: auth.issueToken(user), user });
  });

  // Each guest gets a private workspace that is deleted after GUEST_TTL_HOURS.
  router.post("/guest", limiters.guest, async (req, res) => {
    const { sample } = parse("guest", req.body);
    const expiresAt = new Date(Date.now() + config.guestTtlHours * 3600000).toISOString();
    const { lastID } = await db.run(
      "INSERT INTO users (email, password_hash, name, role, expires_at) VALUES (?, '', 'Guest', 'guest', ?)",
      [`guest-${crypto.randomUUID()}@ecowatt.local`, expiresAt]
    );
    if (sample) {
      await addSampleData(db, lastID, store.today());
      await notifications.evaluateAlerts(lastID);
    }
    const user = { id: lastID, email: null, name: "Guest", role: "guest" };
    res.json({ token: auth.issueToken(user), user, expiresAt });
  });

  router.get("/me", auth.optionalUser, async (req, res) => {
    if (!req.user) return res.json({ user: null, authenticated: false });
    const { count } = await db.get(
      "SELECT COUNT(*) AS count FROM appliances WHERE user_id = ? AND is_sample = 1", [req.user.id]
    );
    const { expires_at: expiresAt } = await db.get("SELECT expires_at FROM users WHERE id = ?", [req.user.id]);
    res.json({ user: req.user, authenticated: req.user.role !== "guest", hasSampleData: count > 0, expiresAt });
  });

  router.delete("/me", limiters.auth, auth.requireUser, async (req, res) => {
    const { password } = parse("deleteAccount", req.body);
    if (req.user.role !== "guest") {
      const row = await db.get("SELECT password_hash FROM users WHERE id = ?", [req.user.id]);
      if (!(await auth.checkPassword(password || "", row.password_hash))) {
        throw new HttpError(403, "Password is incorrect");
      }
    }
    await db.run("DELETE FROM users WHERE id = ?", [req.user.id]);
    res.json({ message: "Account and data deleted" });
  });

  router.post("/sample-data", auth.requireUser, async (req, res) => {
    const { count } = await db.get(
      "SELECT COUNT(*) AS count FROM appliances WHERE user_id = ? AND is_sample = 1", [req.user.id]
    );
    if (count) throw new HttpError(409, "Sample data is already loaded");
    await addSampleData(db, req.user.id, store.today());
    await notifications.evaluateAlerts(req.user.id);
    res.json({ message: "Sample data added" });
  });

  router.delete("/sample-data", auth.requireUser, async (req, res) => {
    const { changes } = await db.run("DELETE FROM appliances WHERE user_id = ? AND is_sample = 1", [req.user.id]);
    await notifications.evaluateAlerts(req.user.id);
    res.json({ message: "Sample data removed", appliancesRemoved: changes });
  });
};
