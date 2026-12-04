# Running and deploying the server

The server (`server/`) serves the app **and** the accounts/sync API from one port, and stores data in a
single SQLite file. It needs Node.js 22.13 or later (for the built-in `node:sqlite` module).

## Locally

```sh
npm install
npm start                 # http://localhost:3000
```

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Port to listen on |
| `DB_PATH` | `data/xkx.db` | SQLite database file (created if missing; `data/` is git-ignored) |
| `CORS_ORIGINS` | *(none)* | Comma-separated origins allowed to call the API from another site |

Node prints `ExperimentalWarning: SQLite is an experimental feature` on start; this is expected.

## With Docker

```sh
docker build -t little-scientist .
docker run -p 3000:3000 -v xkx-data:/data little-scientist
```

The database lives in the `/data` volume, so it survives new versions of the container. The container runs
as the unprivileged `node` user and has a health check on `/api/health`.

Any host that runs a Docker image **with a persistent volume** works. A host without persistent storage
loses all accounts on every redeploy, so make sure a volume is attached.

## Keeping the GitHub Pages demo and adding sync to it

The Pages copy reads `学习App/config.js`, where `window.XKX_API_BASE = null` means "no server". To let the
Pages copy log in against a deployed server:

1. Deploy the server, e.g. at `https://xkx.example.com`.
2. Start it with `CORS_ORIGINS=https://tianyu487.github.io`.
3. Set `window.XKX_API_BASE = "https://xkx.example.com";` in `学习App/config.js`.

When the server hosts the app itself, none of this is needed: it serves its own `config.js` that points
the app at the same site.

## Backups

The whole database is one file. With the server stopped, copying `xkx.db` is a complete backup; while it
runs, use `sqlite3 xkx.db ".backup backup.db"` so the copy is consistent.
