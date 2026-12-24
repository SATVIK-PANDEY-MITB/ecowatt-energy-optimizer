const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { HttpError } = require("./validation");

const HASH_ROUNDS = 10;

function createAuth({ db, config }) {
  // Compared against when the email is unknown, so both failures take the same time.
  const decoyHash = bcrypt.hash("ecowatt-decoy-password", HASH_ROUNDS);

  const publicUser = row => ({ id: row.id, email: row.role === "guest" ? null : row.email, name: row.name, role: row.role });

  function issueToken(user) {
    const expiresIn = user.role === "guest" ? `${config.guestTtlHours}h` : "7d";
    return jwt.sign({ sub: String(user.id) }, config.jwtSecret, { expiresIn, algorithm: "HS256" });
  }

  async function userFromRequest(req) {
    const [scheme, token] = (req.headers.authorization || "").split(" ");
    if (scheme !== "Bearer" || !token) return null;
    let payload;
    try {
      payload = jwt.verify(token, config.jwtSecret, { algorithms: ["HS256"] });
    } catch {
      throw new HttpError(401, "Your session has expired. Please sign in again.");
    }
    const row = await db.get(
      "SELECT id, email, name, role FROM users WHERE id = ? AND (expires_at IS NULL OR expires_at > ?)",
      [payload.sub, new Date().toISOString()]
    );
    if (!row) throw new HttpError(401, "Your session has expired. Please sign in again.");
    return publicUser(row);
  }

  async function requireUser(req, res, next) {
    req.user = await userFromRequest(req);
    if (!req.user) throw new HttpError(401, "Sign in or start a guest session first");
    next();
  }

  async function optionalUser(req, res, next) {
    req.user = await userFromRequest(req);
    next();
  }

  const hashPassword = password => bcrypt.hash(password, HASH_ROUNDS);

  async function checkPassword(password, hash) {
    const valid = await bcrypt.compare(password, hash || (await decoyHash));
    return Boolean(hash) && valid;
  }

  return { publicUser, issueToken, requireUser, optionalUser, hashPassword, checkPassword };
}

module.exports = { createAuth };
