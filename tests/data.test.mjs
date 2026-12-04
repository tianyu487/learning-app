// Integrity of the generated content. These files are produced outside this repository,
// so these tests are what catches a bad regeneration before it reaches learners.
import assert from "node:assert/strict";
import { test, describe } from "node:test";

import { loadData } from "./helpers.mjs";

const W = loadData();
const COURSES = W.GRAPH_COURSES;
const QUIZ = W.GRAPH_QUIZ;
const NET = W.CHEM_NETWORK;
const EDGES = W.CHEM_EDGES;
const KP_IDS = new Set(Object.keys(NET.kpMeta));

describe("sizes quoted in the README", () => {
  test("81 courses with 452 quiz questions", () => {
    assert.equal(COURSES.length, 81);
    assert.equal(Object.values(QUIZ).flat().length, 452);
  });

  test("8 branches, 62 topics, 324 knowledge points, 8 threads", () => {
    assert.equal(NET.branches.length, 8);
    assert.equal(NET.topics.length, 62);
    assert.equal(KP_IDS.size, 324);
    assert.equal(NET.threads.length, 8);
  });

  test("249 prerequisite links and 8 characterisation links", () => {
    assert.equal(EDGES.prereq.length, 249);
    assert.equal(EDGES.characterize.length, 8);
  });

  test("illustrations for 8 courses covering 41 knowledge points", () => {
    const ill = Object.values(W.ILLUST);
    assert.equal(ill.length, 8);
    assert.equal(ill.reduce((n, x) => n + Object.keys(x.kp || {}).length, 0), 41);
  });
});

describe("courses", () => {
  test("course ids are unique and every course has a quiz", () => {
    const ids = COURSES.map((c) => c.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const c of COURSES) assert.ok((QUIZ[c.id] || []).length > 0, `${c.id} has no quiz`);
    assert.deepEqual(Object.keys(QUIZ).filter((k) => !ids.includes(k)), [], "quiz for an unknown course");
  });

  test("every course belongs to one of the 8 branches", () => {
    const branches = new Set(NET.branches.map((b) => b.id));
    for (const c of COURSES) assert.ok(branches.has(c.branch), `${c.id}: unknown branch ${c.branch}`);
  });

  test("every course knowledge point exists in the network and has an explanation", () => {
    for (const c of COURSES) {
      assert.equal(c.kpInfo.length, c.kps.length, `${c.id}: kpInfo and kps differ in length`);
      for (const [id, axis] of c.kps) {
        assert.ok(KP_IDS.has(id), `${c.id}: unknown knowledge point ${id}`);
        assert.ok(["know", "think", "logic"].includes(axis), `${c.id}: unknown axis ${axis}`);
      }
    }
  });

  test("illustrations only exist for real courses and their knowledge points", () => {
    for (const [id, ill] of Object.entries(W.ILLUST)) {
      const course = COURSES.find((c) => c.id === id);
      assert.ok(course, `illustration for unknown course ${id}`);
      // Illustrations are keyed by the short knowledge-point name shown in the course (kpInfo.n).
      const names = new Set(course.kpInfo.map((k) => k.n));
      for (const k of Object.keys(ill.kp || {})) assert.ok(names.has(k), `${id}: illustration for ${k}`);
    }
  });
});

describe("quiz questions", () => {
  const all = COURSES.flatMap((c) => (QUIZ[c.id] || []).map((q, i) => ({ c, q, where: `${c.id} #${i + 1}` })));

  test("each question has at least 2 distinct options and a valid answer index", () => {
    for (const { q, where } of all) {
      assert.ok(q.q && q.q.trim(), `${where}: empty question`);
      assert.ok(q.o.length >= 2, `${where}: fewer than 2 options`);
      assert.equal(new Set(q.o).size, q.o.length, `${where}: duplicate options`);
      assert.ok(Number.isInteger(q.a) && q.a >= 0 && q.a < q.o.length, `${where}: answer index ${q.a}`);
    }
  });

  test("each question is tagged with one of its course's knowledge points", () => {
    for (const { c, q, where } of all) {
      assert.ok(Number.isInteger(q.kp) && q.kp >= 0 && q.kp < c.kps.length, `${where}: kp ${q.kp}`);
    }
  });

  test("each question has an explanation and a basic/advanced flag", () => {
    for (const { q, where } of all) {
      assert.ok(q.why && q.why.trim(), `${where}: no explanation`);
      assert.equal(typeof q.up, "boolean", `${where}: up should be true or false`);
    }
  });

  test("every course has at least one basic question, so it can be passed", () => {
    for (const c of COURSES) assert.ok(QUIZ[c.id].some((q) => !q.up), `${c.id} has only advanced questions`);
  });
});

describe("knowledge network", () => {
  test("every knowledge point belongs to exactly one topic", () => {
    const listed = NET.topics.flatMap((t) => t.kps);
    assert.equal(listed.length, new Set(listed).size, "a knowledge point is listed in two topics");
    assert.deepEqual(new Set(listed), KP_IDS);
  });

  test("topics, stages and threads use known ids", () => {
    const branches = new Set(NET.branches.map((b) => b.id));
    const threads = new Set(NET.threads.map((t) => t.id));
    for (const t of NET.topics) assert.ok(branches.has(t.branch), `${t.id}: unknown branch`);
    for (const [id, m] of Object.entries(NET.kpMeta)) {
      assert.ok(["初", "高", "本"].includes(m.s), `${id}: unknown stage ${m.s}`);
      for (const th of m.t) assert.ok(threads.has(th), `${id}: unknown thread ${th}`);
    }
  });

  test("every edge joins two known, different knowledge points, with no duplicates", () => {
    for (const kind of ["prereq", "characterize"]) {
      const seen = new Set();
      for (const [a, b] of EDGES[kind]) {
        assert.ok(KP_IDS.has(a) && KP_IDS.has(b), `${kind}: ${a} -> ${b} uses an unknown point`);
        assert.notEqual(a, b, `${kind}: self-link on ${a}`);
        assert.ok(!seen.has(`${a}|${b}`), `${kind}: duplicate ${a} -> ${b}`);
        seen.add(`${a}|${b}`);
      }
    }
  });

  test("prerequisites have no cycles", () => {
    // A cycle would mean a point is its own prerequisite and could never be learned first.
    const next = {};
    for (const [a, b] of EDGES.prereq) (next[a] ||= []).push(b);
    const state = {};
    const visit = (u, trail) => {
      state[u] = "active";
      for (const v of next[u] || []) {
        assert.notEqual(state[v], "active", `cycle: ${[...trail, u, v].join(" -> ")}`);
        if (!state[v]) visit(v, [...trail, u]);
      }
      state[u] = "done";
    };
    for (const id of KP_IDS) if (!state[id]) visit(id, []);
  });
});
