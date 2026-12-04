# Little Scientist (小科学家) — a knowledge-graph learning app for chemistry

[![CI](https://github.com/tianyu487/learning-app/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/tianyu487/learning-app/actions/workflows/ci.yml)

**English** | [简体中文](README.zh-CN.md)

Little Scientist is a browser-based learning app for children and teenagers. It turns school chemistry into
a **map of 324 knowledge points** drawn as a galaxy, and lets a learner light up each star by doing a
hands-on project or a short course and then **answering questions about it** — never by ticking a box.

The app itself is static — no framework, no build step — and works offline. An optional **Node.js server**
adds accounts and syncs progress across devices, with a merge that never loses work done offline.

**▶ Live demo: <https://tianyu487.github.io/learning-app/>**
&nbsp;·&nbsp; The interface is in Chinese. The demo runs without the server, so progress stays in your browser.

![The knowledge galaxy: 324 knowledge points on 8 spiral arms, with the learned ones lit up](docs/screenshots/star-map.webp)

## What it does

| | |
|---|---|
| **Knowledge galaxy** | 324 knowledge points from 62 topics, laid out on 8 spiral arms (one per branch of chemistry). Lines are prerequisite links. Click a star to see everything that must be learned before it and everything it unlocks; click a "thread" to trace one big idea, such as conservation, across the whole subject. |
| **Quest ladder** | 7 hands-on projects across 6 levels — six chemistry builds from *Elephant Toothpaste* to a *home-made photometer*, plus a Sherlock Holmes forensics project. Each has a driving question, a 5-step task card, a fill-in lab record and a quiz. |
| **Course library** | 81 short chemistry courses ordered along the graph, each with a hook, guiding questions and a quiz — 452 multiple-choice questions with explanations in total. The first 8 courses also have hand-drawn SVG illustrations. |
| **Evidence-based mastery** | A knowledge point lights up only through quiz answers. Self-rating is not possible. |
| **Three-axis dashboard** | Progress is reported on three axes — knowledge, scientific thinking, and reasoning — instead of one score. |
| **Portfolio and daily thinking** | A place to log finished work, and one short open question a day with a streak counter. |
| **Parent and mentor views** | A parent view that reports "what the child has made" before any numbers, and a mentor view with lesson-preparation notes for each project. |
| **Backup** | Export and import all progress as a JSON file. |
| **Accounts and sync** | With the server running, learners log in and their progress follows them between devices. Work done offline on two devices is merged, never overwritten. See [docs/SYNC.md](docs/SYNC.md). |

<table>
<tr>
<td width="50%"><img src="docs/screenshots/home.webp" alt="Home screen"><br><sub>Home</sub></td>
<td width="50%"><img src="docs/screenshots/courses.webp" alt="Course library"><br><sub>Course library — 81 courses in 8 branches</sub></td>
</tr>
<tr>
<td><img src="docs/screenshots/quiz.webp" alt="Quiz with explanations"><br><sub>Quiz — every question is tied to a knowledge point</sub></td>
<td><img src="docs/screenshots/dashboard.webp" alt="Three-axis dashboard"><br><sub>Three-axis dashboard</sub></td>
</tr>
</table>

## Run it

Online: open the [live demo](https://tianyu487.github.io/learning-app/).

Locally: clone the repository and open `学习App/小科学家_网络星图版.html` in a browser. Nothing to install.

```sh
git clone https://github.com/tianyu487/learning-app.git
cd learning-app
python3 -m http.server 8000      # optional — opening the file directly also works
# then visit http://localhost:8000/
```

Keep the three folders `学习App/`, `化学项目库/` and `读经典项目库/` side by side: the app links to the
project pages by relative path.

**With accounts and sync** (Node.js 22.13 or later):

```sh
npm install
npm start      # app + API on http://localhost:3000, data in data/xkx.db
```

A `Dockerfile` is included; [docs/DEPLOY.md](docs/DEPLOY.md) covers configuration, deployment and backups.

## Tests

```sh
npm install
npm test      # 86 tests, about 20 seconds; needs Google Chrome (or set CHROME_PATH)
```

The suite runs on every push and pull request (GitHub Actions):

| File | What it checks |
|---|---|
| `tests/data.test.mjs` | The generated content: the counts quoted in this README, unique ids, every quiz answer index and knowledge-point tag in range, every edge between real knowledge points, and **no cycles in the prerequisite graph** |
| `tests/app.test.mjs` | The real page in headless Chrome: every view renders without errors, the **mastery rules** (levels 0–3, wrong answers never undo a right one, untested points stop at level 1), progress surviving a reload, the galaxy drawing all 324 stars **identically on every load** and highlighting exactly the prerequisite and follow-on chains, and progress export / import |
| `tests/links.test.mjs` | Every link from the app to the project libraries, the site redirect, and every file the READMEs reference |
| `tests/merge.test.mjs` | The sync merge rules on concrete cases, and **commutativity, associativity and idempotence on 3,000 random document triples** — plus "no correct answer is ever lost" |
| `tests/server.test.mjs` | The API over real HTTP: registration and login rules, hashed passwords and sessions, expiry, rate limits, merging uploads, 12 simultaneous uploads, learners isolated from each other, oversized and malformed input, CORS |
| `tests/sync.e2e.test.mjs` | Two simulated devices in headless Chrome using the real login dialog and server: progress moving between devices, combined portfolios and synced deletions, offline changes synced on reconnect, logout clearing a shared device, and no account controls on the static (GitHub Pages) copy |

The content is generated outside this repository, so these tests are what stop a bad regeneration
(a missing knowledge point, a prerequisite loop, a wrong answer index) from reaching learners.

## Technical architecture

```mermaid
flowchart TB
  SRC[("Knowledge-graph source<br/>chemistry_graph.json<br/>(kept outside this repository)")]

  subgraph DATA["Data layer — four generated scripts, loaded as globals"]
    COURSES["chem_courses.js<br/>81 courses · 452 quiz questions"]
    NETWORK["chem_network.js<br/>8 branches · 62 topics<br/>324 knowledge points · 8 threads"]
    EDGES["chem_edges.js<br/>249 prerequisite links<br/>8 characterisation links"]
    ILLUST["chem_illust.js<br/>SVG illustrations<br/>8 courses · 41 knowledge points"]
  end

  subgraph APP["App — static files (vanilla JS, no framework, works offline)"]
    STATE["State store<br/>one object in localStorage"]
    SYNC["sync.js + progress-merge.js<br/>offline-first sync, conflict-free merge"]
    ENGINE["Evaluation engine<br/>quiz answers → mastery level 0–3"]
    GALAXY["Galaxy renderer<br/>deterministic polar layout → SVG"]
    VIEWS["Views<br/>home · ladder · courses · galaxy · dashboard<br/>portfolio · daily thinking · parent · mentor"]
  end

  subgraph SRV["Optional server — Node.js + Express"]
    API["REST API<br/>accounts · sessions · progress"]
    DB[("SQLite<br/>users · sessions · progress")]
  end

  LIB["Project library — static pages<br/>化学项目库/ · 读经典项目库/<br/>project cards · exercises · handover sheets"]
  FILE[["JSON backup file"]]

  SRC -. "generated offline" .-> DATA
  COURSES --> ENGINE
  NETWORK --> GALAXY
  EDGES --> GALAXY
  ILLUST --> VIEWS
  STATE <--> ENGINE
  ENGINE --> GALAXY
  ENGINE --> VIEWS
  GALAXY --> VIEWS
  VIEWS -- "relative links" --> LIB
  STATE <-- "export / import" --> FILE
  STATE <--> SYNC
  SYNC <-- "HTTPS · bearer token<br/>upload → merged copy" --> API
  API <--> DB
```

### Design decisions

**No build, no dependencies in the app.** The app is one HTML file of about 1,480 lines (roughly 300 CSS, 220 markup,
950 JavaScript) plus four data scripts, and loads nothing from the network. It runs from `file://` or from
any static host. Views are
plain functions that write HTML into a container; navigation is a function that shows one container.

**Content is data, not code.** Courses, questions, the knowledge network and its edges live in four
generated files that only assign `window.*` globals. Regenerating the content never touches the app. If
the network files fail to load, the galaxy shows a message naming the missing files instead of a blank page.

**Mastery is computed, never entered.** Each question is tagged with the knowledge point it tests and with
whether it is a *basic* or an *advanced* question. The level of a knowledge point is derived from the stored
answers every time it is displayed:

| Level | Meaning | Rule |
|---|---|---|
| 0 | Not lit | No question of this course or project has been attempted |
| 1 | Encountered | Attempted, but not every basic question on this point is correct |
| 2 | Learned | Every basic question on this point is correct |
| 3 | Can apply | Every basic **and** every advanced question on this point is correct (only reachable when the point has advanced questions) |

A knowledge point with no question of its own (a hands-on goal, for example) stops at level 1 until a mentor
confirms it. A project counts as passed when all of its basic questions are correct.

**A layout that never moves.** The galaxy does not use a force simulation, so the picture is identical on
every load and a learner can build a mental map of it.

1. Each of the 8 branches gets a 45° sector; its topics are ordered by school stage and placed at
   increasing radius, so every arm reads junior-secondary → senior-secondary → university from the centre outward.
2. A twist proportional to the radius (up to 26°) turns the sectors into spiral arms.
3. The knowledge points of a topic fan out around the topic's position.
4. Sixty rounds of grid-based overlap removal push stars apart, each clamped to 10 px from its
   computed anchor so the structure is preserved.
5. Star size encodes school stage and the number of direct prerequisites; brightness encodes the learner's level.
6. Selecting a star highlights its full prerequisite chain and everything downstream of it
   (a transitive closure over the 249 prerequisite edges).

**Offline first, sync without conflicts.** All state is one JSON object under a single `localStorage` key,
and every change is saved there first. With an account, the change is then uploaded; the server **merges**
it with its stored copy instead of overwriting it, and every device adopts the merged result. The merge
rules ("a correct answer beats a wrong one", deletions leave tombstones, the newer edit of a lab-record
field wins) are commutative, associative and idempotent, so devices converge whatever order they sync in
and never have to resolve a conflict — the same idea as a CRDT. Passwords are scrypt-hashed, sessions are
stored as hashes, login is rate-limited, and logging out clears a shared device.
Details, API and security choices: [docs/SYNC.md](docs/SYNC.md).

### Repository layout

```
index.html                       Site entry point — redirects to the app (used by GitHub Pages)
server/                          Optional server: app.js (API), auth.js (hashing, tokens, rate limits),
                                 db.js (SQLite schema), index.js (start-up)
tests/                           Data, app, link, merge, API and two-device sync tests
docs/SYNC.md · docs/DEPLOY.md    Sync design, API and security · running and deploying the server
Dockerfile                       Container for the app + server
学习App/                          The app
  小科学家_网络星图版.html           Main page: markup, styles and all application logic
  chem_courses.js                 GRAPH_COURSES, GRAPH_QUIZ
  chem_network.js                 CHEM_NETWORK (branches, topics, knowledge points, threads)
  chem_edges.js                   CHEM_EDGES (prerequisite and characterisation links)
  chem_illust.js                  ILLUST (SVG illustrations)
  progress-merge.js               Merge rules for synced progress (shared with the server)
  sync.js                         Login dialog and automatic sync (inactive without a server)
  config.js                       Where the API is: null on GitHub Pages (offline mode)
化学项目库/                        Chemistry project library — 7 projects, HX-L1 to HX-L6
  <project>/项目导师/               Mentor material: project card, exercises, knowledge-point map
  <project>/产品供应链/             Kit and supply handover sheet
  <project>/视频宣发/               Video and promotion handover sheet
  <project>/学员端/                 Learner task card and record card (HX-L1-001 only, so far)
读经典项目库/                      "Reading the classics" project library — 1 project
project制作/                      Content-production material: numbering rules, the master project
                                  table and its generator script, and one fully worked project
docs/screenshots/                Screenshots used in this README
```

## Status and limitations

- The interface and all content are in Chinese.
- The live demo has no server, so it stays offline-only; accounts need the server to be deployed
  (see [docs/DEPLOY.md](docs/DEPLOY.md)). There is no password reset, and parents and mentors share the
  learner's account.
- Only chemistry is populated. The data scripts are generated from a knowledge-graph source that is not
  part of this repository, so the content cannot be regenerated from here.
