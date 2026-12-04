// Drives the real app page in headless Chrome. Each test gets a fresh browser context,
// so localStorage (the learner's progress) starts empty.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";

import puppeteer from "puppeteer-core";

import { APP_PAGE, chromePath, loadData, startServer } from "./helpers.mjs";

let server;
let browser;

before(async () => {
  server = await startServer();
  browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: true,
    args: ["--no-sandbox", "--disable-gpu", "--proxy-server=direct://", "--proxy-bypass-list=*"],
  });
});

after(async () => {
  await browser?.close();
  await server?.close();
});

/** Opens the app in a new, isolated browser context and records page errors and dialogs. */
async function openApp(url = server.url + encodeURI(APP_PAGE)) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const errors = [];
  const dialogs = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    // Failed requests are reported below with their URL; this console line repeats them without it.
    if (m.type() === "error" && !m.text().startsWith("Failed to load resource")) errors.push(m.text());
  });
  page.on("response", (r) => {
    // Browsers ask for /favicon.ico on their own; the app has none, which is harmless.
    if (r.status() >= 400 && !r.url().endsWith("/favicon.ico")) errors.push(`HTTP ${r.status()} ${r.url()}`);
  });
  page.on("dialog", async (d) => { dialogs.push(d.message()); await d.accept(); });
  await page.goto(url, { waitUntil: "load" });
  return { page, errors, dialogs, close: () => context.close() };
}

describe("loading", () => {
  test("the site root redirects to the app, which loads without errors", async () => {
    const app = await openApp(server.url);
    try {
      await app.page.waitForFunction(() => typeof GRAPH_COURSES !== "undefined");
      assert.ok(decodeURI(app.page.url()).endsWith(APP_PAGE));
      assert.equal(await app.page.title(), "小科学家 · 学习App");
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  });

  test("every view and every mode renders without errors", async () => {
    const app = await openApp();
    try {
      const tabs = await app.page.evaluate(() => TABS.map(([id]) => id));
      assert.equal(tabs.length, 7);
      for (const id of tabs) {
        await app.page.evaluate((v) => go(v), id);
        const text = await app.page.evaluate((v) => document.getElementById("v-" + v).innerText.trim(), id);
        assert.ok(text.length > 0, `view ${id} is empty`);
      }
      for (const mode of ["par", "tea", "stu"]) await app.page.evaluate((m) => setMode(m), mode);
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  });

  test("damaged saved progress falls back to a fresh start instead of crashing", async () => {
    const app = await openApp();
    try {
      await app.page.evaluate(() => localStorage.setItem(LS, "{not json"));
      await app.page.reload({ waitUntil: "load" });
      assert.deepEqual(await app.page.evaluate(() => S.quiz), {});
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  });
});

describe("mastery is computed from quiz answers", () => {
  // Pick, from the real data, a knowledge point with both basic and advanced questions,
  // and one with no question at all.
  const data = loadData();
  const pick = () => {
    for (const c of data.GRAPH_COURSES) {
      const qs = data.GRAPH_QUIZ[c.id];
      for (let kp = 0; kp < c.kps.length; kp++) {
        const base = qs.map((q, i) => ({ q, i })).filter((x) => x.q.kp === kp && !x.q.up).map((x) => x.i);
        const up = qs.map((q, i) => ({ q, i })).filter((x) => x.q.kp === kp && x.q.up).map((x) => x.i);
        const untested = c.kps.findIndex((_, k) => !qs.some((q) => q.kp === k));
        if (base.length && up.length && untested >= 0) return { c, qs, kp, base, up, untested };
      }
    }
    throw new Error("no suitable course in the data");
  };
  const { c, qs, kp, base, up, untested } = pick();
  const wrong = (i) => (qs[i].a + 1) % qs[i].o.length;

  /** Answers question qi of the chosen course with option oi through the app's own handler. */
  const answer = (page, qi, oi) => page.evaluate((id, q, o) => answerCQ(id, q, o), c.id, qi, oi);
  const level = (page, k) => page.evaluate((id, i) => cKpLevel(cFind(id), i), c.id, k);

  test("level 0 before any answer, 1 after a wrong answer", async () => {
    const app = await openApp();
    try {
      await app.page.evaluate((id) => openCQuiz(id), c.id);
      assert.equal(await level(app.page, kp), 0);
      await answer(app.page, base[0], wrong(base[0]));
      assert.equal(await level(app.page, kp), 1);
    } finally { await app.close(); }
  });

  test("level 2 when all basic questions are right, 3 when advanced ones are too", async () => {
    const app = await openApp();
    try {
      await app.page.evaluate((id) => openCQuiz(id), c.id);
      for (const i of base) await answer(app.page, i, qs[i].a);
      assert.equal(await level(app.page, kp), 2);
      for (const i of up) await answer(app.page, i, qs[i].a);
      assert.equal(await level(app.page, kp), 3);
    } finally { await app.close(); }
  });

  test("a wrong answer after a right one does not take mastery away", async () => {
    const app = await openApp();
    try {
      await app.page.evaluate((id) => openCQuiz(id), c.id);
      for (const i of base) await answer(app.page, i, qs[i].a);
      await answer(app.page, base[0], wrong(base[0]));
      assert.equal(await level(app.page, kp), 2);
    } finally { await app.close(); }
  });

  test("a knowledge point with no question stops at level 1", async () => {
    const app = await openApp();
    try {
      await app.page.evaluate((id) => openCQuiz(id), c.id);
      for (let i = 0; i < qs.length; i++) await answer(app.page, i, qs[i].a);
      assert.equal(await level(app.page, untested), 1);
    } finally { await app.close(); }
  });

  test("a course is passed exactly when every basic question is right", async () => {
    const app = await openApp();
    try {
      await app.page.evaluate((id) => openCQuiz(id), c.id);
      const basics = qs.map((q, i) => ({ q, i })).filter((x) => !x.q.up).map((x) => x.i);
      for (const i of basics.slice(0, -1)) await answer(app.page, i, qs[i].a);
      assert.equal(await app.page.evaluate((id) => cDone(cFind(id)), c.id), false);
      await answer(app.page, basics.at(-1), qs[basics.at(-1)].a);
      assert.equal(await app.page.evaluate((id) => cDone(cFind(id)), c.id), true);
    } finally { await app.close(); }
  });

  test("project quizzes follow the same rule", async () => {
    const app = await openApp();
    try {
      const result = await app.page.evaluate(() => {
        const p = PROJECTS[0];
        openQuiz(p.id);
        const qs = QUIZ[p.id];
        const before = projectPassed(p);
        qs.forEach((q, i) => { if (!q.up) answerQ(p.id, i, q.a); });
        return { before, after: projectPassed(p), lit: projProg(p) };
      });
      assert.deepEqual([result.before, result.after], [false, true]);
      assert.ok(result.lit > 0);
    } finally { await app.close(); }
  });

  test("answers are saved and survive a reload", async () => {
    const app = await openApp();
    try {
      await app.page.evaluate((id) => openCQuiz(id), c.id);
      for (const i of base) await answer(app.page, i, qs[i].a);
      await app.page.reload({ waitUntil: "load" });
      assert.equal(await level(app.page, kp), 2);
    } finally { await app.close(); }
  });
});

describe("lab records", () => {
  test("typed text and ticked checkboxes survive a reload", async () => {
    const app = await openApp();
    try {
      await app.page.evaluate(() => {
        recSet("HX-L1-001", "guess", "more yeast, more foam");
        recChk("HX-L1-001", "opt0", { checked: true });
      });
      await app.page.reload({ waitUntil: "load" });
      const saved = await app.page.evaluate(() => [recVal("HX-L1-001", "guess"), Boolean(recVal("HX-L1-001", "opt0"))]);
      assert.deepEqual(saved, ["more yeast, more foam", true]);
    } finally { await app.close(); }
  });
});

describe("knowledge galaxy", () => {
  const positions = (page) => page.evaluate(() =>
    [...document.querySelectorAll("#starmap .gx-node")].map((n) => `${n.dataset.id}@${n.getAttribute("transform")
      || n.querySelector("circle").getAttribute("cx") + "," + n.querySelector("circle").getAttribute("cy")}`));

  test("draws all 324 knowledge points and 257 links", async () => {
    const app = await openApp();
    try {
      await app.page.evaluate(() => go("star"));
      assert.equal(await app.page.$$eval("#starmap .gx-node", (n) => n.length), 324);
      assert.equal(await app.page.evaluate(() => GX.eEls.length), 249 + 8);
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  });

  test("the layout is identical on every load", async () => {
    const first = await openApp();
    const second = await openApp();
    try {
      await first.page.evaluate(() => go("star"));
      await second.page.evaluate(() => go("star"));
      const a = await positions(first.page);
      assert.equal(a.length, 324);
      assert.deepEqual(await positions(second.page), a);
    } finally { await first.close(); await second.close(); }
  });

  test("selecting a star highlights its whole prerequisite chain and everything it unlocks", async () => {
    // Compute the expected transitive closures independently from the edge list.
    const { prereq } = loadData().CHEM_EDGES;
    const reach = (from, forward) => {
      const seen = new Set();
      const stack = [from];
      while (stack.length) {
        const x = stack.pop();
        for (const [a, b] of prereq) {
          const [src, dst] = forward ? [a, b] : [b, a];
          if (src === x && !seen.has(dst)) { seen.add(dst); stack.push(dst); }
        }
      }
      return seen;
    };
    // The point with the longest prerequisite chain is the most demanding case.
    const ids = Object.keys(loadData().CHEM_NETWORK.kpMeta);
    const target = ids.reduce((best, id) => (reach(id, false).size > reach(best, false).size ? id : best));
    const expectedPre = [...reach(target, false)].sort();
    const expectedSuc = [...reach(target, true)].sort();
    assert.ok(expectedPre.length >= 3, "expected a point with a real prerequisite chain");

    const app = await openApp();
    try {
      await app.page.evaluate(() => go("star"));
      await app.page.evaluate((id) => gxSelectNode(id), target);
      const marked = (cls) => app.page.$$eval(`#starmap .gx-node.${cls}`, (n) => n.map((x) => x.dataset.id).sort());
      assert.deepEqual(await marked("hl-self"), [target]);
      assert.deepEqual(await marked("hl-pre"), expectedPre);
      assert.deepEqual(await marked("hl-suc"), expectedSuc);
    } finally { await app.close(); }
  });
});

describe("progress backup", () => {
  test("export produces the full progress as JSON", async () => {
    const app = await openApp();
    try {
      const exported = await app.page.evaluate(() => {
        S.quiz.demo = { 0: "ok" };
        let href = null;
        const click = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function () { href = this.href; };  // capture instead of downloading
        exportProgress();
        HTMLAnchorElement.prototype.click = click;
        return JSON.parse(decodeURIComponent(href.split(",")[1]));
      });
      assert.deepEqual(exported.quiz.demo, { 0: "ok" });
      // del (deleted portfolio entries) and rt (lab-record edit times) are what make syncing safe.
      assert.deepEqual(Object.keys(exported).sort(), ["del", "mode", "quiz", "record", "rt", "think", "works"]);
    } finally { await app.close(); }
  });

  const importFile = async (app, content) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xkx-"));
    const file = path.join(dir, "backup.json");
    fs.writeFileSync(file, content);
    await app.page.evaluate(() => setMode("par"));
    const input = await app.page.$('input[type="file"]');
    await input.uploadFile(file);
    await app.page.waitForFunction((n) => true, {}, 0);
    await new Promise((r) => setTimeout(r, 300));
  };

  test("import restores a backup and keeps it after reload", async () => {
    const app = await openApp();
    try {
      await importFile(app, JSON.stringify({ quiz: { "PT-A1": { 0: "ok" } }, works: [{ t: "rocket" }] }));
      assert.deepEqual(app.dialogs, ["进度已恢复 ✓"]);
      await app.page.reload({ waitUntil: "load" });
      const s = await app.page.evaluate(() => S);
      assert.deepEqual(s.quiz, { "PT-A1": { 0: "ok" } });
      assert.equal(s.works.length, 1);
      assert.equal(s.think.streak, 0, "missing fields are filled with defaults");
    } finally { await app.close(); }
  });

  test("importing a file that is not JSON leaves progress untouched", async () => {
    const app = await openApp();
    try {
      await app.page.evaluate(() => { S.quiz.keep = { 0: "ok" }; save(); });
      await importFile(app, "this is not a backup");
      assert.deepEqual(app.dialogs, ["文件读不出来，换一个备份文件试试"]);
      assert.deepEqual(await app.page.evaluate(() => S.quiz.keep), { 0: "ok" });
    } finally { await app.close(); }
  });
});
