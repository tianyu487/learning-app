// Starts the server: the app and its sync API on one port.
//
//   PORT          port to listen on (default 3000)
//   DB_PATH       SQLite file (default data/xkx.db)
//   CORS_ORIGINS  comma-separated origins that may call the API from another site,
//                 e.g. https://tianyu487.github.io
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createApp } from "./app.js";
import { openDatabase } from "./db.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dbPath = process.env.DB_PATH || path.join(root, "data", "xkx.db");
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const db = openDatabase(dbPath);
const corsOrigins = (process.env.CORS_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
const app = createApp({ db, staticRoot: root, corsOrigins });

const port = Number(process.env.PORT) || 3000;
const server = app.listen(port, () => console.log(`Little Scientist on http://localhost:${port}  (database: ${dbPath})`));

// Close cleanly on shutdown so SQLite finishes its writes.
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => { db.close(); process.exit(0); }));
}
