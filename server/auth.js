// Password hashing, session tokens and a small in-memory rate limiter.
import crypto from "node:crypto";

// scrypt is memory-hard, which makes offline guessing of leaked hashes expensive.
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT.keylen, SCRYPT);
  return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64"), hash.toString("base64")].join("$");
}

export function verifyPassword(password, stored) {
  const [scheme, N, r, p, salt, hash] = String(stored).split("$");
  if (scheme !== "scrypt") return false;
  const expected = Buffer.from(hash, "base64");
  const actual = crypto.scryptSync(password, Buffer.from(salt, "base64"), expected.length,
    { N: Number(N), r: Number(r), p: Number(p) });
  return crypto.timingSafeEqual(actual, expected);
}

// Used when the username does not exist, so a failed login takes the same time either way
// and response timing does not reveal which usernames are registered.
const DUMMY_HASH = hashPassword("not-a-real-password");
export const burnPasswordCheck = (password) => verifyPassword(password, DUMMY_HASH);

/** A new random session token (shown to the client once) and the hash stored in the database. */
export function newToken() {
  const token = crypto.randomBytes(32).toString("base64url");
  return { token, tokenHash: hashToken(token) };
}

export const hashToken = (token) => crypto.createHash("sha256").update(token).digest("hex");

/**
 * Fixed-window rate limiter kept in memory. Good enough for a single server process;
 * several processes would need a shared store such as Redis.
 */
export class RateLimiter {
  constructor({ limit, windowMs, now = Date.now }) {
    Object.assign(this, { limit, windowMs, now, hits: new Map() });
  }

  /** Records one attempt for key; returns false once the key is over its limit. */
  allow(key) {
    const t = this.now();
    const entry = this.hits.get(key);
    if (!entry || t - entry.start >= this.windowMs) {
      this.hits.set(key, { start: t, count: 1 });
      if (this.hits.size > 10000) this.prune(t);
      return true;
    }
    entry.count += 1;
    return entry.count <= this.limit;
  }

  reset(key) {
    this.hits.delete(key);
  }

  prune(t) {
    for (const [k, e] of this.hits) if (t - e.start >= this.windowMs) this.hits.delete(k);
  }
}
