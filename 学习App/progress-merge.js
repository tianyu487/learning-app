/*
 * Progress merging, shared by the browser app and the sync server.
 *
 * A learner can use the app on several devices, offline, and sync later. Instead of
 * "last write wins" (which silently loses work), progress is merged with rules that make
 * merge(a, b) independent of order and safe to repeat:
 *
 *   merge(a, b)            == merge(b, a)               (commutative)
 *   merge(a, merge(b, c))  == merge(merge(a, b), c)     (associative)
 *   merge(a, a)            == a                         (idempotent)
 *
 * so every device and the server converge on the same state whatever order syncs happen in.
 *
 * Synced fields and their rules:
 *   quiz    {courseOrProjectId: {questionIndex: "try" | "ok"}}
 *           "ok" beats "try": the app never takes mastery away, so merging must not either.
 *   works   [{wid, t, d, date, ts}]   portfolio entries, matched by their id "wid".
 *   del     {wid: 1}                  deleted entries ("tombstones"), so a deletion on one
 *                                     device is not undone by another device's older copy.
 *   record  {projectId: {field: text}} lab-record fields (ticked checkboxes become "1")...
 *   rt      {"projectId\u0001field": editTimeMs} ...and when each field was last edited:
 *           the newer edit wins per field.
 *   think   {streak, last, idx, fixed}  daily-thinking streak: the most recent day wins.
 *
 * The view mode ("mode") is a per-device setting and is deliberately not synced.
 *
 * Loaded as a classic <script> in the browser (exposes window.ProgressMerge)
 * and with require() on the server.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ProgressMerge = api;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  const SEP = "\u0001";          // separates project id and field name in record-time keys
  const LIMITS = { bytes: 512 * 1024, works: 500, text: 5000, ids: 2000 };

  const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  /** Deterministic short hash (FNV-1a), so the same legacy entry gets the same id everywhere. */
  function hash(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(36);
  }

  /** Random id for new portfolio entries. */
  function newId() {
    const rnd = (typeof crypto !== "undefined" && crypto.getRandomValues)
      ? Array.from(crypto.getRandomValues(new Uint32Array(2)), (n) => n.toString(36)).join("")
      : Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    return "w" + Date.now().toString(36) + rnd;
  }

  /**
   * Returns a clean copy containing only the synced fields, with defaults filled in.
   * Entries saved before sync existed get stable ids and timestamps derived from their content,
   * so two devices holding the same old entry recognise it as one entry.
   */
  function normalize(input) {
    const src = isObj(input) ? input : {};
    const out = { quiz: {}, works: [], del: {}, record: {}, rt: {}, think: { streak: 0, last: "", idx: 0 } };

    if (isObj(src.quiz)) {
      for (const id of Object.keys(src.quiz)) {
        if (!isObj(src.quiz[id])) continue;
        const answers = {};
        for (const qi of Object.keys(src.quiz[id])) {
          const v = src.quiz[id][qi];
          if (v === "ok" || v === "try") answers[qi] = v;
        }
        out.quiz[id] = answers;
      }
    }
    if (isObj(src.del)) for (const wid of Object.keys(src.del)) out.del[wid] = 1;
    if (Array.isArray(src.works)) {
      for (const w of src.works) {
        if (!isObj(w) || typeof w.t !== "string") continue;
        const d = typeof w.d === "string" ? w.d : "";
        const date = typeof w.date === "string" ? w.date : "";
        const wid = typeof w.wid === "string" && w.wid ? w.wid : "legacy-" + hash([w.t, d, date].join(SEP));
        const parsed = Date.parse(date);
        const ts = Number.isFinite(w.ts) ? w.ts : (Number.isFinite(parsed) ? parsed : 0);
        out.works.push({ wid, t: w.t, d, date, ts });
      }
    }
    if (isObj(src.record)) {
      for (const id of Object.keys(src.record)) {
        if (!isObj(src.record[id])) continue;
        const fields = {};
        for (const k of Object.keys(src.record[id])) {
          const v = src.record[id][k];
          // Text fields are strings; ticked checkboxes are stored by the app as 1 (or true).
          if (typeof v === "string") fields[k] = v;
          else if (typeof v === "number" || typeof v === "boolean") fields[k] = v ? "1" : "";
        }
        out.record[id] = fields;
      }
    }
    if (isObj(src.rt)) {
      for (const k of Object.keys(src.rt)) if (Number.isFinite(src.rt[k])) out.rt[k] = src.rt[k];
    }
    if (isObj(src.think)) {
      const t = src.think;
      out.think = {
        streak: Number.isInteger(t.streak) && t.streak >= 0 ? t.streak : 0,
        last: typeof t.last === "string" ? t.last : "",
        idx: Number.isInteger(t.idx) && t.idx >= 0 ? t.idx : 0,
      };
      if (typeof t.fixed === "string") out.think.fixed = t.fixed;
    }
    out.works = sortWorks(dedupeWorks(out.works.filter((w) => !out.del[w.wid])));
    return out;
  }

  /** Keeps one entry per id; if two differ, the larger one by a fixed comparison wins. */
  function dedupeWorks(works) {
    const byId = new Map();
    for (const w of works) {
      const prev = byId.get(w.wid);
      if (!prev || compareWork(w, prev) > 0) byId.set(w.wid, w);
    }
    return [...byId.values()];
  }

  const compareWork = (a, b) => (a.ts - b.ts) || cmp(JSON.stringify(a), JSON.stringify(b));
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  /** Newest first (as the app shows them); the id breaks ties so the order is deterministic. */
  function sortWorks(works) {
    return works.sort((a, b) => (b.ts - a.ts) || cmp(a.wid, b.wid));
  }

  /** The order used to pick a daily-thinking winner: latest day, then longest streak, then the rest. */
  function thinkKey(t) {
    return [t.last, String(t.streak).padStart(9, "0"), String(t.idx).padStart(9, "0"), t.fixed || ""].join(SEP);
  }

  /** Merges two progress documents. Both inputs may be raw; the result is normalized. */
  function merge(rawA, rawB) {
    const a = normalize(rawA);
    const b = normalize(rawB);
    const out = normalize({});

    // Quiz answers: "ok" beats "try".
    for (const src of [a.quiz, b.quiz]) {
      for (const id of Object.keys(src)) {
        out.quiz[id] = out.quiz[id] || {};
        for (const qi of Object.keys(src[id])) {
          if (src[id][qi] === "ok" || !own(out.quiz[id], qi)) out.quiz[id][qi] = src[id][qi];
        }
      }
    }

    // Portfolio: union of entries, minus everything deleted on either side.
    Object.assign(out.del, a.del, b.del);
    out.works = sortWorks(dedupeWorks([...a.works, ...b.works].filter((w) => !out.del[w.wid])));

    // Lab records: per field, the newer edit wins. Equal times fall back to comparing the text,
    // so the result still does not depend on the merge order.
    const fieldKeys = new Set();
    for (const doc of [a, b]) {
      for (const id of Object.keys(doc.record)) {
        for (const k of Object.keys(doc.record[id])) fieldKeys.add(id + SEP + k);
      }
    }
    for (const key of fieldKeys) {
      const [id, k] = key.split(SEP);
      const pick = (doc) => (own(doc.record, id) && own(doc.record[id], k))
        ? { v: doc.record[id][k], t: doc.rt[key] || 0 } : null;
      const x = pick(a);
      const y = pick(b);
      const win = !x ? y : !y ? x : (x.t !== y.t ? (x.t > y.t ? x : y) : (cmp(x.v, y.v) >= 0 ? x : y));
      out.record[id] = out.record[id] || {};
      out.record[id][k] = win.v;
      if (win.t) out.rt[key] = win.t;
    }

    // Daily thinking: the state with the latest day (then longest streak) wins as a whole.
    out.think = { ...(thinkKey(a.think) >= thinkKey(b.think) ? a.think : b.think) };
    return out;
  }

  /**
   * Checks an untrusted document (from the network) against size and shape limits.
   * Returns an error message, or null if it is acceptable.
   */
  function validate(doc) {
    if (!isObj(doc)) return "progress must be a JSON object";
    let size;
    try { size = JSON.stringify(doc).length; } catch (e) { return "progress is not serialisable"; }
    if (size > LIMITS.bytes) return `progress is larger than ${LIMITS.bytes} bytes`;
    for (const key of ["quiz", "del", "record", "rt", "think"]) {
      if (own(doc, key) && !isObj(doc[key])) return `${key} must be an object`;
    }
    if (own(doc, "works") && !Array.isArray(doc.works)) return "works must be an array";
    if ((doc.works || []).length > LIMITS.works) return `at most ${LIMITS.works} portfolio entries`;
    for (const key of ["quiz", "record", "del", "rt"]) {
      if (doc[key] && Object.keys(doc[key]).length > LIMITS.ids) return `too many entries in ${key}`;
    }
    const texts = [
      ...(doc.works || []).flatMap((w) => (isObj(w) ? [w.t, w.d] : [])),
      ...Object.values(doc.record || {}).flatMap((r) => (isObj(r) ? Object.values(r) : [])),
    ];
    if (texts.some((s) => typeof s === "string" && s.length > LIMITS.text)) {
      return `texts are limited to ${LIMITS.text} characters`;
    }
    return null;
  }

  /** Key under which the edit time of one lab-record field is stored in rt. */
  const recordTimeKey = (id, field) => id + SEP + field;

  return { merge, normalize, validate, newId, recordTimeKey, LIMITS };
});
