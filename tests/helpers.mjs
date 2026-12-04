// Shared helpers for the test suite.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const APP_DIR = path.join(ROOT, "学习App");
export const APP_PAGE = "学习App/小科学家_网络星图版.html";
export const DATA_FILES = ["chem_courses.js", "chem_network.js", "chem_edges.js", "chem_illust.js"];

/**
 * Loads the four generated data scripts the way the browser does (they only assign window.*)
 * and returns that window object.
 */
export function loadData() {
  const context = { window: {} };
  vm.createContext(context);
  for (const file of DATA_FILES) {
    vm.runInContext(fs.readFileSync(path.join(APP_DIR, file), "utf8"), context, { filename: file });
  }
  return context.window;
}

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".webp": "image/webp",
  ".png": "image/png", ".jpg": "image/jpeg", ".md": "text/plain; charset=utf-8" };

/**
 * Serves the repository under /learning-app/, the same path GitHub Pages uses,
 * so relative links behave exactly as on the live site. Resolves to { url, close }.
 */
export function startServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    let rel = decodeURIComponent(url.pathname).replace(/^\/learning-app\/?/, "");
    if (rel === "" || rel.endsWith("/")) rel += "index.html";
    const file = path.resolve(ROOT, rel);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end("not found");
      return;
    }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({
    url: `http://127.0.0.1:${server.address().port}/learning-app/`,
    close: () => new Promise((done) => server.close(done)),
  })));
}

/** Path of a Chrome/Chromium binary: $CHROME_PATH, or the first common install location found. */
export function chromePath() {
  const candidates = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium", "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"];
  const found = candidates.find((p) => p && fs.existsSync(p));
  if (!found) throw new Error("No Chrome found. Install Chrome or set CHROME_PATH.");
  return found;
}
