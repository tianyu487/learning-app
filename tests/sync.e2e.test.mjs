// End-to-end sync: the real page, the real server and an in-memory database.
// Each browser context is a separate "device" with its own localStorage.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import puppeteer from "puppeteer-core";

import { createApp } from "../server/app.js";
import { openDatabase } from "../server/db.js";
import { APP_PAGE, ROOT, chromePath, startServer } from "./helpers.mjs";

let browser;
let server;
let appUrl;
let staticOnly;

before(async () => {
  const app = createApp({ db: openDatabase(":memory:"), staticRoot: ROOT });
  await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  appUrl = `http://127.0.0.1:${server.address().port}/${encodeURI(APP_PAGE)}`;
  staticOnly = await startServer();   // like GitHub Pages: the files only, no API
  browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: true,
    args: ["--no-sandbox", "--disable-gpu", "--proxy-server=direct://", "--proxy-bypass-list=*"],
  });
});

after(async () => {
  await browser?.close();
  await staticOnly?.close();
  await new Promise((resolve) => server.close(resolve));
});

/** Opens the app as a new device. confirmAnswer decides how confirm() dialogs are answered. */
async function device({ url = appUrl, confirmAnswer = true } = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const errors = [];
  const dialogs = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", async (d) => {
    dialogs.push(d.message());
    if (d.type() === "confirm" && !confirmAnswer) await d.dismiss(); else await d.accept();
  });
  await page.goto(url, { waitUntil: "load" });
  return { page, errors, dialogs, close: () => context.close() };
}

/** Logs in or registers through the real dialog, as a learner would. */
async function signIn(dev, kind, username, password = "rocket-2026") {
  await dev.page.click("#acct-in");
  // The dialog keeps the last username after logging out, so clear both fields before typing.
  await dev.page.$eval("#acct-name", (el) => { el.value = ""; });
  await dev.page.$eval("#acct-pass", (el) => { el.value = ""; });
  await dev.page.type("#acct-name", username);
  await dev.page.type("#acct-pass", password);
  await dev.page.click(kind === "register" ? "#acct-register" : "#acct-login");
  await dev.page.waitForFunction(() => XKXSync.status() === "ok");
}

const synced = (dev) => dev.page.waitForFunction(() => XKXSync.status() === "ok");
async function syncNow(dev) {
  await dev.page.evaluate(() => XKXSync.push());
  await synced(dev);
}

/** Answers every basic question of the first course correctly, through the app's own handler. */
const passFirstCourse = (dev) => dev.page.evaluate(() => {
  const c = GRAPH_COURSES[0];
  openCQuiz(c.id);
  GRAPH_QUIZ[c.id].forEach((q, i) => { if (!q.up) answerCQ(c.id, i, q.a); });
  return c.id;
});
const coursePassed = (dev, id) => dev.page.evaluate((cid) => cDone(cFind(cid)), id);

describe("sync between devices", () => {
  test("progress made on one device appears on another after logging in", async () => {
    const phone = await device();
    const laptop = await device();
    try {
      await signIn(phone, "register", "lele");
      const id = await passFirstCourse(phone);
      await synced(phone);
      assert.equal(await phone.page.$eval("#acct", (el) => el.textContent.includes("已同步")), true);

      await signIn(laptop, "login", "lele");
      assert.equal(await coursePassed(laptop, id), true);
      assert.deepEqual([...phone.errors, ...laptop.errors], []);
    } finally { await phone.close(); await laptop.close(); }
  });

  test("work done on two devices is combined, and a deletion carries over", async () => {
    const a = await device();
    const b = await device();
    try {
      await signIn(a, "register", "mimi");
      await signIn(b, "login", "mimi");
      // Each device adds a portfolio entry.
      for (const [dev, title] of [[a, "rocket"], [b, "volcano"]]) {
        await dev.page.evaluate((t) => {
          go("works");
          document.getElementById("w-title").value = t;
          addWork();
        }, title);
        await syncNow(dev);
      }
      await syncNow(a);
      assert.deepEqual(await a.page.evaluate(() => S.works.map((w) => w.t).sort()), ["rocket", "volcano"]);
      // Device A deletes "volcano"; device B must not bring it back.
      await a.page.evaluate(() => delWork(S.works.findIndex((w) => w.t === "volcano")));
      await syncNow(a);
      await syncNow(b);
      assert.deepEqual(await b.page.evaluate(() => S.works.map((w) => w.t)), ["rocket"]);
    } finally { await a.close(); await b.close(); }
  });

  test("progress made before logging in can be added to the account", async () => {
    const dev = await device({ confirmAnswer: true });
    try {
      const id = await passFirstCourse(dev);
      await signIn(dev, "register", "nana");
      assert.ok(dev.dialogs.some((m) => m.includes("合并到账号")));
      const other = await device();
      try {
        await signIn(other, "login", "nana");
        assert.equal(await coursePassed(other, id), true);
      } finally { await other.close(); }
    } finally { await dev.close(); }
  });

  test("declining the offer keeps that progress out of the account", async () => {
    const dev = await device({ confirmAnswer: false });
    try {
      const id = await passFirstCourse(dev);
      await signIn(dev, "register", "kiki");
      assert.equal(await coursePassed(dev, id), false);
    } finally { await dev.close(); }
  });

  test("logging out clears this device; logging back in restores everything", async () => {
    const dev = await device();
    try {
      await signIn(dev, "register", "bobo");
      const id = await passFirstCourse(dev);
      await synced(dev);
      await dev.page.click("#acct-out");
      await dev.page.waitForSelector("#acct-in");
      assert.equal(await coursePassed(dev, id), false, "the next person on this device starts fresh");
      await signIn(dev, "login", "bobo");
      assert.equal(await coursePassed(dev, id), true);
    } finally { await dev.close(); }
  });

  test("changes made offline are kept and synced when the connection returns", async () => {
    const dev = await device();
    try {
      await signIn(dev, "register", "toto");
      await dev.page.setOfflineMode(true);
      const id = await passFirstCourse(dev);
      await dev.page.evaluate(() => XKXSync.push());
      await dev.page.waitForFunction(() => XKXSync.status() === "offline");
      assert.equal(await coursePassed(dev, id), true, "still saved locally");

      await dev.page.setOfflineMode(false);
      await syncNow(dev);
      const other = await device();
      try {
        await signIn(other, "login", "toto");
        assert.equal(await coursePassed(other, id), true);
      } finally { await other.close(); }
    } finally { await dev.close(); }
  });

  test("wrong passwords show a message in the dialog", async () => {
    const dev = await device();
    try {
      await dev.page.click("#acct-in");
      await dev.page.type("#acct-name", "nobody");
      await dev.page.type("#acct-pass", "wrong-password");
      await dev.page.click("#acct-login");
      await dev.page.waitForFunction(() => document.getElementById("acct-msg").textContent.includes("不对"));
      assert.equal(await dev.page.$eval("#acct-dialog", (d) => d.open), true);
    } finally { await dev.close(); }
  });
});

describe("without a server (GitHub Pages)", () => {
  test("no account controls appear and the app works offline as before", async () => {
    const dev = await device({ url: staticOnly.url + encodeURI(APP_PAGE) });
    try {
      assert.equal(await dev.page.$("#acct"), null);
      assert.equal(await dev.page.evaluate(() => typeof window.XKXSync), "undefined");
      const id = await passFirstCourse(dev);
      await dev.page.reload({ waitUntil: "load" });
      assert.equal(await coursePassed(dev, id), true);
      assert.deepEqual(dev.errors, []);
    } finally { await dev.close(); }
  });
});
