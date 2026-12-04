// The merge rules decide whether a learner's work survives syncing between devices,
// so they are tested both on concrete scenarios and on thousands of random documents.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

const require = createRequire(import.meta.url);
const { merge, normalize, validate, recordTimeKey, LIMITS } = require("../学习App/progress-merge.js");

describe("scenarios", () => {
  test("a right answer on one device is never undone by a wrong one on another", () => {
    const phone = { quiz: { "PT-A1": { 0: "try", 1: "ok" } } };
    const laptop = { quiz: { "PT-A1": { 0: "ok", 1: "try", 2: "try" } } };
    assert.deepEqual(merge(phone, laptop).quiz, { "PT-A1": { 0: "ok", 1: "ok", 2: "try" } });
  });

  test("portfolio entries from both devices are kept, newest first", () => {
    const a = { works: [{ wid: "w1", t: "rocket", d: "", date: "2026-12-01", ts: 1 }] };
    const b = { works: [{ wid: "w2", t: "volcano", d: "", date: "2026-12-02", ts: 2 }] };
    assert.deepEqual(merge(a, b).works.map((w) => w.t), ["volcano", "rocket"]);
  });

  test("a deletion on one device is not undone by the other device's copy", () => {
    const entry = { wid: "w1", t: "rocket", d: "", date: "2026-12-01", ts: 1 };
    const deletedHere = { works: [], del: { w1: 1 } };
    const stillThere = { works: [entry] };
    assert.deepEqual(merge(deletedHere, stillThere).works, []);
    assert.deepEqual(merge(stillThere, deletedHere).works, []);
  });

  test("the newer edit of a lab-record field wins, field by field", () => {
    const k = (f) => recordTimeKey("HX-L1-001", f);
    const a = { record: { "HX-L1-001": { hypothesis: "old", result: "foam!" } }, rt: { [k("hypothesis")]: 100, [k("result")]: 300 } };
    const b = { record: { "HX-L1-001": { hypothesis: "new", result: "nothing" } }, rt: { [k("hypothesis")]: 200, [k("result")]: 50 } };
    assert.deepEqual(merge(a, b).record["HX-L1-001"], { hypothesis: "new", result: "foam!" });
  });

  test("ticked checkboxes (stored by the app as 1) survive normalising and merging", () => {
    const n = normalize({ record: { "HX-L1-001": { opt0: 1, opt1: "", find0: true, find1: false } } });
    assert.deepEqual(n.record["HX-L1-001"], { opt0: "1", opt1: "", find0: "1", find1: "" });
    assert.equal(merge(n, {}).record["HX-L1-001"].opt0, "1");
  });

  test("the daily-thinking state from the most recent day wins", () => {
    const a = { think: { streak: 9, last: "2026-12-01", idx: 3 } };
    const b = { think: { streak: 1, last: "2026-12-03", idx: 5 } };
    assert.deepEqual(merge(a, b).think, { streak: 1, last: "2026-12-03", idx: 5 });
  });

  test("the view mode is a per-device setting and is not synced", () => {
    assert.ok(!("mode" in merge({ mode: "tea" }, { mode: "par" })));
  });

  test("entries saved before sync existed get stable ids, so two copies become one", () => {
    const legacy = { t: "rocket", d: "it flew", date: "2026-11-30" };
    const merged = merge({ works: [legacy] }, { works: [{ ...legacy }] });
    assert.equal(merged.works.length, 1);
    assert.match(merged.works[0].wid, /^legacy-/);
    assert.equal(merged.works[0].ts, Date.parse("2026-11-30"));
  });

  test("unknown or malformed values are dropped instead of crashing", () => {
    const n = normalize({ quiz: { x: { 0: "maybe", 1: "ok" }, y: 5 }, works: [null, { d: "no title" }], think: "x", junk: 1 });
    assert.deepEqual(n.quiz, { x: { 1: "ok" } });
    assert.deepEqual(n.works, []);
    assert.deepEqual(n.think, { streak: 0, last: "", idx: 0 });
    assert.ok(!("junk" in n));
  });
});

describe("validate (untrusted input from the network)", () => {
  test("accepts a normal document", () => {
    assert.equal(validate(normalize({ quiz: { a: { 0: "ok" } } })), null);
  });

  test("rejects the wrong shapes", () => {
    assert.match(validate([]), /object/);
    assert.match(validate({ works: {} }), /array/);
    assert.match(validate({ quiz: "x" }), /quiz/);
  });

  test("rejects oversized documents and texts", () => {
    assert.match(validate({ works: [{ t: "x".repeat(LIMITS.text + 1) }] }), /characters/);
    assert.match(validate({ record: { p: { f: "x".repeat(LIMITS.bytes) } } }), /larger than|characters/);
    assert.match(validate({ works: Array.from({ length: LIMITS.works + 1 }, () => ({ t: "x" })) }), /at most/);
  });
});

// ---------------------------------------------------------------------------
// Property tests on random documents (seeded, so failures are reproducible)
// ---------------------------------------------------------------------------
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0) / 2 ** 32);
}

function randomDoc(r) {
  const pick = (arr) => arr[Math.floor(r() * arr.length)];
  const doc = { quiz: {}, works: [], del: {}, record: {}, rt: {}, think: {} };
  for (const id of ["A", "B", "C"]) {
    if (r() < 0.6) {
      doc.quiz[id] = {};
      for (let q = 0; q < 4; q++) if (r() < 0.5) doc.quiz[id][q] = pick(["ok", "try"]);
    }
  }
  for (const wid of ["w1", "w2", "w3", "w4"]) {
    if (r() < 0.4) doc.works.push({ wid, t: pick(["rocket", "volcano"]), d: pick(["", "fun"]), date: "2026-12-0" + pick([1, 2]), ts: pick([1, 2, 3]) });
    if (r() < 0.15) doc.del[wid] = 1;
  }
  if (r() < 0.3) doc.works.push({ t: "old", d: "", date: "2026-11-30" });   // legacy entry without an id
  for (const id of ["P1", "P2"]) {
    for (const f of ["q", "h"]) {
      if (r() < 0.5) {
        (doc.record[id] ||= {})[f] = pick(["a", "b", "c"]);
        if (r() < 0.8) doc.rt[recordTimeKey(id, f)] = pick([10, 20, 30]);
      }
    }
  }
  doc.think = { streak: pick([0, 1, 5]), last: pick(["", "2026-12-01", "2026-12-02"]), idx: pick([0, 1, 2]) };
  if (r() < 0.3) doc.think.fixed = "2026-12-02";
  return doc;
}

describe("properties hold for 3000 random document triples", () => {
  const r = rng(20261204);
  const triples = Array.from({ length: 3000 }, () => [randomDoc(r), randomDoc(r), randomDoc(r)]);

  test("commutative: merge(a, b) equals merge(b, a)", () => {
    for (const [a, b] of triples) assert.deepEqual(merge(a, b), merge(b, a));
  });

  test("associative: merge(a, merge(b, c)) equals merge(merge(a, b), c)", () => {
    for (const [a, b, c] of triples) assert.deepEqual(merge(a, merge(b, c)), merge(merge(a, b), c));
  });

  test("idempotent: merging with itself or re-merging changes nothing", () => {
    for (const [a, b] of triples) {
      const ab = merge(a, b);
      assert.deepEqual(merge(a, a), normalize(a));
      assert.deepEqual(merge(ab, b), ab);
    }
  });

  test("nothing learned is ever lost: every 'ok' in either input is 'ok' in the result", () => {
    for (const [a, b] of triples) {
      const m = merge(a, b);
      for (const doc of [a, b]) {
        for (const [id, answers] of Object.entries(doc.quiz)) {
          for (const [qi, v] of Object.entries(answers)) if (v === "ok") assert.equal(m.quiz[id][qi], "ok");
        }
      }
    }
  });

  test("the merged result always passes validation", () => {
    for (const [a, b] of triples) assert.equal(validate(merge(a, b)), null);
  });
});
