// The HTTP API (accounts and progress sync) plus static hosting of the app itself.
import path from "node:path";
import { createRequire } from "node:module";

import express from "express";

import { burnPasswordCheck, hashPassword, hashToken, newToken, RateLimiter, verifyPassword } from "./auth.js";
import { transaction } from "./db.js";

const require = createRequire(import.meta.url);
const { merge, normalize, validate } = require("../学习App/progress-merge.js");

const USERNAME = /^[a-z0-9_]{3,32}$/;
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 128;
const SESSION_DAYS = 30;

/** An error with an HTTP status and a message that is safe to show to the user. */
class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * Builds the Express app.
 *
 * @param db           database from openDatabase()
 * @param staticRoot   repository root to serve the app from, or null for an API-only server
 * @param corsOrigins  origins allowed to call the API from another site (e.g. the GitHub Pages copy)
 * @param now          clock, replaceable in tests
 */
export function createApp({ db, staticRoot = null, corsOrigins = [], now = () => new Date() } = {}) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);   // behind one reverse proxy (e.g. a hosting platform), use its client IP

  const ipLimiter = new RateLimiter({ limit: 30, windowMs: 15 * 60 * 1000, now: () => now().getTime() });
  const loginLimiter = new RateLimiter({ limit: 10, windowMs: 15 * 60 * 1000, now: () => now().getTime() });

  const sql = {
    insertUser: db.prepare("INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)"),
    userByName: db.prepare("SELECT id, username, password_hash, created_at FROM users WHERE username = ?"),
    insertSession: db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)"),
    sessionUser: db.prepare(`SELECT u.id, u.username, u.password_hash, u.created_at, s.expires_at
                             FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`),
    deleteSession: db.prepare("DELETE FROM sessions WHERE token_hash = ?"),
    deleteExpired: db.prepare("DELETE FROM sessions WHERE expires_at <= ?"),
    deleteUser: db.prepare("DELETE FROM users WHERE id = ?"),
    getProgress: db.prepare("SELECT data, version, updated_at FROM progress WHERE user_id = ?"),
    upsertProgress: db.prepare(`INSERT INTO progress (user_id, data, version, updated_at) VALUES (?, ?, ?, ?)
                                ON CONFLICT(user_id) DO UPDATE SET data = excluded.data,
                                version = excluded.version, updated_at = excluded.updated_at`),
  };

  // ---------------------------------------------------------------- middleware
  app.use((req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
      "X-Frame-Options": "SAMEORIGIN",
    });
    next();
  });

  // CORS only for the API, and only for listed origins. Auth uses a bearer token, not cookies,
  // so a cross-site page cannot make requests on a learner's behalf.
  app.use("/api", (req, res, next) => {
    const origin = req.get("origin");
    if (origin && corsOrigins.includes(origin)) {
      res.set({
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE",
        "Access-Control-Max-Age": "600",
        Vary: "Origin",
      });
    }
    if (req.method === "OPTIONS") return res.sendStatus(204);
    res.set("Cache-Control", "no-store");
    next();
  });

  app.use("/api", express.json({ limit: "600kb" }));

  /** Resolves the bearer token to a user, or answers 401. */
  function requireUser(req, res, next) {
    const match = /^Bearer (\S+)$/.exec(req.get("authorization") || "");
    const row = match && sql.sessionUser.get(hashToken(match[1]));
    if (!row || row.expires_at <= now().toISOString()) {
      throw new ApiError(401, "请先登录（登录已过期或无效）");
    }
    req.user = row;
    req.tokenHash = hashToken(match[1]);
    next();
  }

  function startSession(userId) {
    const { token, tokenHash } = newToken();
    const created = now();
    const expires = new Date(created.getTime() + SESSION_DAYS * 24 * 3600 * 1000);
    sql.deleteExpired.run(created.toISOString());
    sql.insertSession.run(tokenHash, userId, created.toISOString(), expires.toISOString());
    return { token, expiresAt: expires.toISOString() };
  }

  function readCredentials(body) {
    const username = typeof body?.username === "string" ? body.username.trim().toLowerCase() : "";
    const password = typeof body?.password === "string" ? body.password : "";
    return { username, password };
  }

  function limitByIp(req) {
    if (!ipLimiter.allow(req.ip)) throw new ApiError(429, "尝试次数太多，请 15 分钟后再试");
  }

  // ---------------------------------------------------------------- routes
  app.get("/api/health", (req, res) => res.json({ ok: true }));

  app.post("/api/auth/register", (req, res) => {
    limitByIp(req);
    const { username, password } = readCredentials(req.body);
    if (!USERNAME.test(username)) throw new ApiError(400, "用户名需为 3–32 位小写字母、数字或下划线");
    if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
      throw new ApiError(400, `密码长度需为 ${PASSWORD_MIN}–${PASSWORD_MAX} 位`);
    }
    if (sql.userByName.get(username)) throw new ApiError(409, "这个用户名已被使用");
    const { lastInsertRowid } = sql.insertUser.run(username, hashPassword(password), now().toISOString());
    res.status(201).json({ ...startSession(Number(lastInsertRowid)), user: { username } });
  });

  app.post("/api/auth/login", (req, res) => {
    limitByIp(req);
    const { username, password } = readCredentials(req.body);
    if (!loginLimiter.allow(username)) throw new ApiError(429, "这个账号尝试次数太多，请 15 分钟后再试");
    const user = username && password ? sql.userByName.get(username) : undefined;
    const ok = user ? verifyPassword(password, user.password_hash) : (burnPasswordCheck(password || "x"), false);
    // One message for both cases, so the response does not reveal which usernames exist.
    if (!ok) throw new ApiError(401, "用户名或密码不对");
    loginLimiter.reset(username);
    res.json({ ...startSession(user.id), user: { username: user.username } });
  });

  app.post("/api/auth/logout", requireUser, (req, res) => {
    sql.deleteSession.run(req.tokenHash);
    res.sendStatus(204);
  });

  app.get("/api/me", requireUser, (req, res) => {
    res.json({ username: req.user.username, createdAt: req.user.created_at });
  });

  /** Deleting an account removes the learner's sessions and progress too (ON DELETE CASCADE). */
  app.delete("/api/me", requireUser, (req, res) => {
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!verifyPassword(password, req.user.password_hash)) throw new ApiError(401, "密码不对，账号没有删除");
    sql.deleteUser.run(req.user.id);
    res.sendStatus(204);
  });

  app.get("/api/progress", requireUser, (req, res) => {
    const row = sql.getProgress.get(req.user.id);
    res.json(row
      ? { data: JSON.parse(row.data), version: row.version, updatedAt: row.updated_at }
      : { data: normalize({}), version: 0, updatedAt: null });
  });

  /**
   * Uploads a device's progress. The server merges it with what it already has (see
   * progress-merge.js) and returns the merged result, which the device then adopts.
   * Because the merge never loses an answer, devices never have to resolve conflicts.
   */
  app.put("/api/progress", requireUser, (req, res) => {
    const incoming = req.body?.data;
    const problem = validate(incoming);
    if (problem) throw new ApiError(400, problem);

    const result = transaction(db, () => {
      const row = sql.getProgress.get(req.user.id);
      const current = row ? JSON.parse(row.data) : normalize({});
      const merged = merge(current, incoming);
      const unchanged = row && JSON.stringify(merged) === JSON.stringify(current);
      if (unchanged) return { data: current, version: row.version, updatedAt: row.updated_at };
      const version = (row ? row.version : 0) + 1;
      const updatedAt = now().toISOString();
      sql.upsertProgress.run(req.user.id, JSON.stringify(merged), version, updatedAt);
      return { data: merged, version, updatedAt };
    });
    res.json(result);
  });

  app.use("/api", (req, res) => res.status(404).json({ error: "没有这个接口" }));

  // ---------------------------------------------------------------- static app
  if (staticRoot) {
    // Tells the app it is running next to this API (the GitHub Pages copy has no API: offline mode).
    app.get(encodeURI("/学习App/config.js"), (req, res) => {
      res.type("application/javascript").set("Cache-Control", "no-cache").send('window.XKX_API_BASE = "";\n');
    });
    // Only the app's own folders are public; server code, tests and the database are not.
    const options = { dotfiles: "ignore", index: false, fallthrough: true };
    for (const dir of ["学习App", "化学项目库", "读经典项目库"]) {
      app.use("/" + encodeURI(dir), express.static(path.join(staticRoot, dir), options));
    }
    app.get("/", (req, res) => res.sendFile(path.join(staticRoot, "index.html")));
  }

  // ---------------------------------------------------------------- errors
  // Express 5 passes errors thrown in route handlers (including from requireUser) to here.
  app.use((err, req, res, next) => {   // eslint-disable-line no-unused-vars
    if (err instanceof ApiError) return res.status(err.status).json({ error: err.message });
    if (err.type === "entity.parse.failed") return res.status(400).json({ error: "请求不是合法的 JSON" });
    if (err.type === "entity.too.large") return res.status(413).json({ error: "上传的进度太大" });
    console.error(err);
    return res.status(500).json({ error: "服务器出错了，请稍后再试" });
  });

  return app;
}
