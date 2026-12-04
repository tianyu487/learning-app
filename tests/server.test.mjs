// The sync API, exercised over real HTTP against a throw-away in-memory database.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import { createApp } from "../server/app.js";
import { openDatabase } from "../server/db.js";

let server;
let base;
let db;
let clock;

before(async () => {
  db = openDatabase(":memory:");
  clock = { t: Date.parse("2026-12-04T10:00:00Z") };
  const app = createApp({ db, corsOrigins: ["https://tianyu487.github.io"], now: () => new Date(clock.t) });
  await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});

after(() => new Promise((resolve) => server.close(resolve)));

beforeEach(() => {
  db.exec("DELETE FROM users; DELETE FROM sessions; DELETE FROM progress;");
});

/** Calls the API; returns { status, body, headers }. */
async function call(method, path, { token, body, headers = {}, raw } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}

// Every test uses its own client address, because the API limits attempts per address.
let ipCounter = 0;
const freshIp = () => ({ "x-forwarded-for": `10.0.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}` });

async function register(username = "lele", password = "rocket-2026") {
  const r = await call("POST", "/auth/register", { body: { username, password }, headers: freshIp() });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.token;
}

describe("accounts", () => {
  test("register returns a session token and the normalised username", async () => {
    const r = await call("POST", "/auth/register", { body: { username: "  Lele_01 ", password: "rocket-2026" }, headers: freshIp() });
    assert.equal(r.status, 201);
    assert.equal(r.body.user.username, "lele_01");
    assert.match(r.body.token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(new Date(r.body.expiresAt) - clock.t, 30 * 24 * 3600 * 1000);
  });

  test("usernames are unique regardless of letter case", async () => {
    await register("lele");
    const r = await call("POST", "/auth/register", { body: { username: "LELE", password: "another-pass" }, headers: freshIp() });
    assert.equal(r.status, 409);
  });

  for (const [why, body] of [
    ["too short", { username: "ab", password: "rocket-2026" }],
    ["bad characters", { username: "le le!", password: "rocket-2026" }],
    ["short password", { username: "lele", password: "short" }],
    ["missing fields", {}],
  ]) {
    test(`registration is rejected: ${why}`, async () => {
      const r = await call("POST", "/auth/register", { body, headers: freshIp() });
      assert.equal(r.status, 400);
      assert.ok(r.body.error);
    });
  }

  test("passwords are stored as salted scrypt hashes, never in plain text", async () => {
    await register("lele", "rocket-2026");
    await register("mimi", "rocket-2026");
    const rows = db.prepare("SELECT password_hash FROM users ORDER BY id").all();
    assert.ok(rows.every((r) => r.password_hash.startsWith("scrypt$") && !r.password_hash.includes("rocket")));
    assert.notEqual(rows[0].password_hash, rows[1].password_hash, "same password, different salt");
  });

  test("sessions are stored as hashes, so the database alone cannot log anyone in", async () => {
    const token = await register();
    const stored = db.prepare("SELECT token_hash FROM sessions").get().token_hash;
    assert.notEqual(stored, token);
    assert.match(stored, /^[0-9a-f]{64}$/);
  });

  test("login works with the right password and gives one message for every failure", async () => {
    await register("lele", "rocket-2026");
    const ok = await call("POST", "/auth/login", { body: { username: "Lele", password: "rocket-2026" }, headers: freshIp() });
    assert.equal(ok.status, 200);
    const wrongPass = await call("POST", "/auth/login", { body: { username: "lele", password: "nope-nope" }, headers: freshIp() });
    const noUser = await call("POST", "/auth/login", { body: { username: "ghost", password: "nope-nope" }, headers: freshIp() });
    assert.equal(wrongPass.status, 401);
    assert.equal(noUser.status, 401);
    assert.equal(wrongPass.body.error, noUser.body.error, "must not reveal which usernames exist");
  });

  test("me returns the account; logout ends the session", async () => {
    const token = await register();
    assert.equal((await call("GET", "/me", { token })).body.username, "lele");
    assert.equal((await call("POST", "/auth/logout", { token })).status, 204);
    assert.equal((await call("GET", "/me", { token })).status, 401);
  });

  test("a session expires after 30 days", async () => {
    const token = await register();
    clock.t += 30 * 24 * 3600 * 1000 + 1;
    try {
      assert.equal((await call("GET", "/me", { token })).status, 401);
    } finally {
      clock.t -= 30 * 24 * 3600 * 1000 + 1;
    }
  });

  test("missing, malformed or unknown tokens are rejected", async () => {
    assert.equal((await call("GET", "/progress")).status, 401);
    assert.equal((await call("GET", "/progress", { headers: { authorization: "Basic abc" } })).status, 401);
    assert.equal((await call("GET", "/progress", { token: "made-up-token" })).status, 401);
  });

  test("deleting the account needs the password and removes all of its data", async () => {
    const token = await register();
    await call("PUT", "/progress", { token, body: { data: { quiz: { a: { 0: "ok" } } } } });
    assert.equal((await call("DELETE", "/me", { token, body: { password: "wrong-pass" } })).status, 401);
    assert.equal((await call("DELETE", "/me", { token, body: { password: "rocket-2026" } })).status, 204);
    for (const table of ["users", "sessions", "progress"]) {
      assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n, 0, `${table} not emptied`);
    }
  });
});

describe("rate limiting", () => {
  test("repeated wrong passwords lock that account for a while, even from different addresses", async () => {
    // A username no other test uses: the limiter remembers attempts across tests.
    await register("locky", "rocket-2026");
    const statuses = [];
    for (let i = 0; i < 11; i++) {
      statuses.push((await call("POST", "/auth/login", { body: { username: "locky", password: "guess-" + i }, headers: freshIp() })).status);
    }
    assert.deepEqual(statuses.slice(0, 10), Array(10).fill(401));
    assert.equal(statuses[10], 429);
    const right = await call("POST", "/auth/login", { body: { username: "locky", password: "rocket-2026" }, headers: freshIp() });
    assert.equal(right.status, 429, "locked even with the right password");
  });

  test("one address cannot hammer register/login", async () => {
    const ip = freshIp();
    let last;
    for (let i = 0; i < 31; i++) {
      last = await call("POST", "/auth/login", { body: { username: "u" + i, password: "whatever1" }, headers: ip });
    }
    assert.equal(last.status, 429);
  });
});

describe("progress sync", () => {
  test("a new account starts with empty progress at version 0", async () => {
    const token = await register();
    const r = await call("GET", "/progress", { token });
    assert.equal(r.body.version, 0);
    assert.deepEqual(r.body.data.quiz, {});
  });

  test("uploads are merged, never overwritten", async () => {
    const token = await register();
    await call("PUT", "/progress", { token, body: { data: { quiz: { "PT-A1": { 0: "ok", 1: "try" } } } } });
    // Another device that has not seen the first upload sends different answers.
    const r = await call("PUT", "/progress", { token, body: { data: { quiz: { "PT-A1": { 0: "try", 1: "ok" }, "PT-A2": { 0: "try" } } } } });
    assert.deepEqual(r.body.data.quiz, { "PT-A1": { 0: "ok", 1: "ok" }, "PT-A2": { 0: "try" } });
    assert.equal(r.body.version, 2);
    assert.deepEqual((await call("GET", "/progress", { token })).body.data.quiz, r.body.data.quiz);
  });

  test("an upload that changes nothing keeps the version", async () => {
    const token = await register();
    const first = await call("PUT", "/progress", { token, body: { data: { quiz: { a: { 0: "ok" } } } } });
    const again = await call("PUT", "/progress", { token, body: { data: { quiz: { a: { 0: "try" } } } } });
    assert.equal(again.body.version, first.body.version);
  });

  test("simultaneous uploads from several devices all end up in the result", async () => {
    const token = await register();
    await Promise.all(Array.from({ length: 12 }, (_, i) =>
      call("PUT", "/progress", { token, body: { data: { quiz: { ["C" + i]: { 0: "ok" } } } } })));
    const quiz = (await call("GET", "/progress", { token })).body.data.quiz;
    assert.equal(Object.keys(quiz).length, 12);
  });

  test("learners cannot see each other's progress", async () => {
    const lele = await register("lele");
    const mimi = await register("mimi");
    await call("PUT", "/progress", { token: lele, body: { data: { quiz: { a: { 0: "ok" } } } } });
    assert.deepEqual((await call("GET", "/progress", { token: mimi })).body.data.quiz, {});
  });

  test("malformed, wrongly shaped and oversized uploads are rejected", async () => {
    const token = await register();
    assert.equal((await call("PUT", "/progress", { token, raw: "{not json" })).status, 400);
    assert.equal((await call("PUT", "/progress", { token, body: { data: { works: "x" } } })).status, 400);
    assert.equal((await call("PUT", "/progress", { token, body: {} })).status, 400);
    const huge = { data: { record: { p: { f: "x".repeat(700 * 1024) } } } };
    assert.equal((await call("PUT", "/progress", { token, body: huge })).status, 413);
  });
});

describe("HTTP details", () => {
  test("listed origins get CORS headers; others do not", async () => {
    const allowed = await call("GET", "/health", { headers: { origin: "https://tianyu487.github.io" } });
    const other = await call("GET", "/health", { headers: { origin: "https://evil.example" } });
    assert.equal(allowed.headers.get("access-control-allow-origin"), "https://tianyu487.github.io");
    assert.equal(other.headers.get("access-control-allow-origin"), null);
    const preflight = await fetch(base + "/progress", { method: "OPTIONS", headers: { origin: "https://tianyu487.github.io" } });
    assert.equal(preflight.status, 204);
  });

  test("API responses are not cached and carry basic security headers", async () => {
    const r = await call("GET", "/health");
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    assert.equal(r.headers.get("x-powered-by"), null);
  });

  test("unknown API paths answer 404 in JSON", async () => {
    const r = await call("GET", "/nope");
    assert.equal(r.status, 404);
    assert.ok(r.body.error);
  });
});
