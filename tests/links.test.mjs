// Every relative link in the app and in the READMEs must point to a file in the repository.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { APP_DIR, APP_PAGE, DATA_FILES, ROOT } from "./helpers.mjs";

const html = fs.readFileSync(path.join(ROOT, APP_PAGE), "utf8");

test("the app page loads all four data scripts", () => {
  for (const f of DATA_FILES) assert.match(html, new RegExp(`<script src="${f}"`), `${f} is not loaded`);
});

test("links from the app to the project libraries resolve", () => {
  const links = [...new Set([...html.matchAll(/\.\.\/[^"'`<> ]+\.html/g)].map((m) => m[0]))];
  assert.ok(links.length >= 10, `expected the project links, found only ${links.length}`);
  const missing = links.filter((l) => !fs.existsSync(path.resolve(APP_DIR, decodeURIComponent(l))));
  assert.deepEqual(missing, []);
});

test("the site entry point redirects to the app page", () => {
  const index = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const target = encodeURI(APP_PAGE);
  assert.ok(index.includes(`url=${target}`) && index.includes(`location.replace("${target}"`));
});

test("images and files referenced by the READMEs exist", () => {
  for (const readme of ["README.md", "README.zh-CN.md"]) {
    const text = fs.readFileSync(path.join(ROOT, readme), "utf8");
    const refs = [...text.matchAll(/(?:\]\(|src=")((?!https?:|#|mailto:)[^)"\s]+)/g)].map((m) => m[1]);
    for (const ref of refs) assert.ok(fs.existsSync(path.join(ROOT, ref)), `${readme}: missing ${ref}`);
  }
});
