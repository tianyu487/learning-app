# Accounts and progress sync

The app is offline-first: it saves every change to the browser first, exactly as it did before accounts
existed. When a learner is logged in, the change is also sent to a small Node.js server, so progress
follows the learner between devices. On the GitHub Pages demo there is no server; the app works offline
and no account controls are shown.

![The login dialog, shown when the app runs with the server](screenshots/login.webp)

## How a change travels

```mermaid
sequenceDiagram
  autonumber
  participant L as Learner
  participant P as Page (app)
  participant LS as localStorage
  participant SY as sync.js
  participant API as Server /api/progress
  participant DB as SQLite

  L->>P: answers a question
  P->>LS: save() — always local first
  P->>SY: changed()
  Note over SY: status "同步中…", wait 1.2 s for more changes
  SY->>API: PUT progress (Bearer token)
  API->>DB: BEGIN IMMEDIATE, read stored copy
  API->>API: merged = merge(stored, uploaded)
  API->>DB: write merged, version + 1, COMMIT
  API-->>SY: merged progress
  SY->>LS: adopt merged copy (keeps this device's view mode)
  SY->>P: redraw the current screen
  Note over SY: offline? keep it local, retry every 30 s and when back online
```

## Why merge instead of "last write wins"

A learner can answer questions on a phone on the bus and on a laptop at home, with neither device having
seen the other's work. With "last write wins", whichever device synced last would silently erase the
other's answers. Instead, the server **merges** every upload with what it already has, using rules
in `学习App/progress-merge.js` (the same file runs in the browser and on the server):

| Data | Rule |
|---|---|
| Quiz answers | `"ok"` beats `"try"`. The app never takes mastery away, so syncing must not either. |
| Portfolio entries | Each entry has an id; the union of both sides is kept. |
| Deleted portfolio entries | A deletion leaves a *tombstone* (the id in `del`), so another device's older copy cannot bring the entry back. |
| Lab-record fields | Each field stores when it was last edited (`rt`); the newer edit wins, field by field. |
| Daily-thinking streak | The state from the most recent day wins. |
| View mode (student / parent / mentor) | Per device; never synced. |

These rules make the merge **commutative, associative and idempotent**: whatever order uploads arrive
in, and however often they are repeated, every device ends up with the same progress, and no device ever
has to resolve a conflict. `tests/merge.test.mjs` checks these three properties on 3,000 random triples of
documents, plus the guarantee that no correct answer is ever lost. This is the same idea as a CRDT
(conflict-free replicated data type), applied to one small document.

Progress saved before this feature existed has no entry ids. `normalize()` derives an id from the
entry's content, so the same old entry on two devices is recognised as one.

## API

All endpoints are under `/api`, take and return JSON, and identify the learner with
`Authorization: Bearer <token>`.

| Method and path | Purpose | Responses |
|---|---|---|
| `GET /api/health` | Liveness check | 200 |
| `POST /api/auth/register` | `{username, password}` → new account and session | 201 `{token, expiresAt, user}` · 400 invalid · 409 name taken · 429 |
| `POST /api/auth/login` | `{username, password}` → session | 200 `{token, expiresAt, user}` · 401 · 429 |
| `POST /api/auth/logout` | Ends this session | 204 |
| `GET /api/me` | Current account | 200 `{username, createdAt}` · 401 |
| `DELETE /api/me` | `{password}` → deletes the account and all of its progress | 204 · 401 |
| `GET /api/progress` | Stored progress | 200 `{data, version, updatedAt}` |
| `PUT /api/progress` | `{data}` → merge with stored progress | 200 merged `{data, version, updatedAt}` · 400 invalid · 413 too large |

Usernames are 3–32 lowercase letters, digits or underscores (input is lower-cased, so `Lele` and `lele`
are the same account). Passwords are 8–128 characters.

## Security choices

| Concern | What the server does |
|---|---|
| Stored passwords | Salted **scrypt** hashes (memory-hard, so leaked hashes are expensive to crack); compared in constant time. |
| Stored sessions | Random 256-bit tokens; the database keeps only their **SHA-256**, so a copy of the database cannot be used to log in. Sessions expire after 30 days and are deleted on logout. |
| Guessing passwords | At most 10 failed logins per account and 30 auth requests per address in 15 minutes (`429`). |
| Finding out who has an account | Login gives the same message for an unknown user and a wrong password, and spends the same time hashing in both cases. |
| Cross-site requests | Authentication uses a bearer token, not cookies, so other sites cannot act for a logged-in learner. CORS is allowed only for origins listed in `CORS_ORIGINS`. |
| Oversized or malformed data | JSON bodies are capped at 600 KB; progress is validated for shape, number of entries and text length before it is merged. |
| Two devices writing at once | Each upload runs in a `BEGIN IMMEDIATE` transaction, so two uploads can never read the same stored copy and overwrite each other. |
| Shared family devices | Logging out removes the progress from that device. Progress made before logging in is only added to an account after the learner confirms, and progress belonging to one account is never merged into another. |
| Children's data | Only a username and password are collected; `DELETE /api/me` erases the account and its progress. |

The token is kept in `localStorage`, so a script injected into the page could read it. The page loads no
third-party scripts and escapes all user text it displays, which is what keeps that risk small; moving the
token to an `HttpOnly` cookie would remove it, at the cost of needing CSRF protection.

## Known limits

- The rate limiter lives in the server's memory: it resets on restart and does not work across several
  server processes (that would need a shared store such as Redis).
- There is no password reset, because no e-mail address is collected. A forgotten password means a new account.
- Parents and mentors use the same account as the learner; separate read-only accounts for them would be a
  natural next step.
