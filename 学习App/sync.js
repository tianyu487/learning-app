/*
 * Accounts and progress sync for the app.
 *
 * The app stays offline-first: progress is always saved to this browser first (save() in the
 * main page), exactly as before. When the learner is logged in, each change is also sent to the
 * server shortly afterwards. The server merges it with what it has (progress-merge.js) and returns
 * the merged progress, which replaces the local copy. If the network is down the change waits and
 * is retried, so nothing is lost by working offline.
 *
 * If no API is configured (window.XKX_API_BASE is null, as on the GitHub Pages demo), this file
 * does nothing and the app looks and behaves exactly as without it.
 *
 * Depends on globals from the main page: S, LS, def(), save(), and ProgressMerge.
 */
(function () {
  "use strict";
  const BASE = window.XKX_API_BASE;
  if (BASE === null || BASE === undefined) return;   // offline mode

  const TOKEN_KEY = "xkx_token";
  const USER_KEY = "xkx_user";
  const OWNER_KEY = "xkx_owner";   // whose progress is in this browser: an account name, or absent
  const DEBOUNCE_MS = 1200;
  const RETRY_MS = 30000;
  const PM = window.ProgressMerge;

  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* storage full or blocked */ } },
    del: (k) => { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } },
  };

  let timer = null;
  let retryTimer = null;
  let queue = Promise.resolve();   // uploads run one after another, each sending the latest progress
  let applying = false;            // true while adopting the server's copy (that save must not re-sync)
  let status = "idle";             // idle | syncing | ok | offline | error

  // ------------------------------------------------------------------ HTTP
  async function api(method, path, body) {
    const headers = { "Content-Type": "application/json" };
    const token = store.get(TOKEN_KEY);
    if (token) headers.Authorization = "Bearer " + token;
    let res;
    try {
      res = await fetch(BASE + "/api" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (e) {
      const err = new Error("网络连不上，进度先存在本机，联网后会自动同步");
      err.offline = true;
      throw err;
    }
    if (res.status === 204) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || "出错了（" + res.status + "）");
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // ------------------------------------------------------------------ syncing
  /** Adopts the server's merged progress, keeping this device's own view mode. */
  function adopt(data) {
    const mode = S.mode;
    S = Object.assign(def(), PM.normalize(data), { mode });
    applying = true;
    try { save(); } finally { applying = false; }
    refreshView();
  }

  /** One upload: sends local progress and adopts the merged result. */
  async function upload() {
    if (!store.get(TOKEN_KEY)) return;
    setStatus("syncing");
    try {
      const result = await api("PUT", "/progress", { data: PM.normalize(S) });
      store.set(OWNER_KEY, store.get(USER_KEY));
      adopt(result.data);
      setStatus("ok");
      clearTimeout(retryTimer);
    } catch (e) {
      if (e.status === 401) {
        signedOut("登录已过期，请重新登录");
      } else {
        setStatus(e.offline ? "offline" : "error", e.message);
        clearTimeout(retryTimer);
        retryTimer = setTimeout(push, RETRY_MS);
      }
    }
  }

  /** Uploads now (after any upload already running). Resolves when this upload has finished. */
  function push() {
    clearTimeout(timer);
    queue = queue.then(upload, upload);
    return queue;
  }

  /** Called by save() after every local change: shows the change as not yet synced, uploads shortly. */
  function changed() {
    if (applying || !store.get(TOKEN_KEY)) return;
    setStatus("syncing");
    clearTimeout(timer);
    timer = setTimeout(push, DEBOUNCE_MS);
  }

  /** Redraws the current screen after progress changed underneath it (not mid-quiz). */
  function refreshView() {
    const on = document.querySelector(".view.on");
    const renders = {
      "v-home": "renderHome", "v-ladder": "renderLadder", "v-courses": "renderCourses", "v-star": "renderStar",
      "v-grow": "renderGrow", "v-works": "renderWorks", "v-think": "renderThink",
      "v-parent": "renderParent", "v-teacher": "renderTeacher",
    };
    const fn = on && window[renders[on.id]];
    if (typeof fn === "function") fn();
  }

  // ------------------------------------------------------------------ sign in / out
  async function signIn(kind, username, password) {
    const result = await api("POST", kind === "register" ? "/auth/register" : "/auth/login", { username, password });
    const owner = store.get(OWNER_KEY);
    const name = result.user.username;
    // Progress in this browser that belongs to a different account must never be merged into this one.
    // Progress made before logging in at all is offered to the account.
    const hasLocal = Object.keys(S.quiz).length || S.works.length || Object.keys(S.record).length;
    let keepLocal = owner === name;
    if (!owner && hasLocal) {
      keepLocal = confirm("这台设备上已经有学习进度。要把它合并到账号「" + name + "」吗？\n选「取消」则只使用账号里的进度。");
    }
    store.set(TOKEN_KEY, result.token);
    store.set(USER_KEY, name);
    if (!keepLocal) {
      const mode = S.mode;
      S = Object.assign(def(), { mode });
      applying = true;
      try { save(); } finally { applying = false; }
    }
    await push();
    render();
  }

  /** Signs out. Progress is removed from this device, so the next person on it starts fresh. */
  async function signOut() {
    if (store.get(TOKEN_KEY)) {
      await push();   // send any change still waiting, and wait for uploads already running
      if (status === "offline" || status === "error") {
        if (!confirm("还有进度没同步到账号。现在退出，这部分进度会丢失。确定退出吗？")) return;
      }
      api("POST", "/auth/logout").catch(() => {});
    }
    signedOut("已退出。本机进度已清除，重新登录即可恢复");
  }

  function signedOut(message) {
    store.del(TOKEN_KEY);
    store.del(USER_KEY);
    store.del(OWNER_KEY);
    clearTimeout(timer);
    clearTimeout(retryTimer);
    const mode = S.mode;
    S = Object.assign(def(), { mode });
    applying = true;
    try { save(); } finally { applying = false; }
    refreshView();
    setStatus("idle", message);
    render();
  }

  // ------------------------------------------------------------------ UI
  const STATUS_TEXT = { idle: "", syncing: "同步中…", ok: "☁️ 已同步", offline: "⚠️ 未同步", error: "⚠️ 同步出错" };

  function setStatus(s, detail) {
    status = s;
    const el = document.getElementById("acct-status");
    if (el) {
      el.textContent = STATUS_TEXT[s] || "";
      el.title = detail || "";
    }
    const msg = document.getElementById("acct-msg");
    if (msg && detail) msg.textContent = detail;
  }

  function render() {
    const box = document.getElementById("acct");
    if (!box) return;
    const user = store.get(USER_KEY);
    box.innerHTML = user
      ? '<span class="acct-user">👤 ' + escapeHtml(user) + '</span> <span id="acct-status"></span> <button type="button" id="acct-out">退出</button>'
      : '<button type="button" id="acct-in">登录 / 注册</button>';
    if (user) {
      document.getElementById("acct-out").onclick = signOut;
      setStatus(status);
    } else {
      document.getElementById("acct-in").onclick = openDialog;
    }
  }

  function openDialog() {
    const dlg = document.getElementById("acct-dialog");
    document.getElementById("acct-msg").textContent = "";
    dlg.showModal();
    document.getElementById("acct-name").focus();
  }

  async function submit(kind) {
    const name = document.getElementById("acct-name").value;
    const pass = document.getElementById("acct-pass").value;
    const msg = document.getElementById("acct-msg");
    msg.textContent = kind === "register" ? "正在注册…" : "正在登录…";
    try {
      await signIn(kind, name, pass);
      document.getElementById("acct-pass").value = "";
      document.getElementById("acct-dialog").close();
    } catch (e) {
      msg.textContent = e.message;
    }
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  }

  function mount() {
    const style = document.createElement("style");
    style.textContent = `
      #acct{display:flex;align-items:center;gap:6px;font-size:13px;color:#456;white-space:nowrap}
      #acct button{border:1px solid #cfe3dc;background:#fff;border-radius:16px;padding:4px 12px;cursor:pointer;font-size:13px}
      #acct-dialog{margin:auto;border:none;border-radius:14px;padding:22px 24px;width:min(320px,90vw);box-shadow:0 10px 40px rgba(0,0,0,.2)}
      #acct-dialog::backdrop{background:rgba(30,40,50,.35)}
      @media (max-width:640px){
        header .top{flex-wrap:wrap}
        #acct{flex-basis:100%;justify-content:flex-end;order:3}
      }
      #acct-dialog h3{margin:0 0 4px}
      #acct-dialog p{margin:0 0 12px;font-size:13px;color:#678}
      #acct-dialog label{display:block;font-size:13px;margin:8px 0 3px}
      #acct-dialog input{width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid #cdd;border-radius:8px;font-size:15px}
      #acct-dialog .row{display:flex;gap:8px;margin-top:14px}
      #acct-dialog .row button{flex:1;padding:8px;border-radius:8px;border:1px solid #16a07a;cursor:pointer;font-size:14px}
      #acct-dialog .primary{background:#16a07a;color:#fff}
      #acct-dialog .secondary{background:#fff;color:#16a07a}
      #acct-msg{min-height:18px;margin-top:10px;font-size:13px;color:#c0392b}`;
    document.head.appendChild(style);

    const box = document.createElement("div");
    box.id = "acct";
    document.querySelector("header .top").appendChild(box);

    const dlg = document.createElement("dialog");
    dlg.id = "acct-dialog";
    dlg.innerHTML = `
      <form method="dialog" id="acct-form">
        <h3>登录小科学家</h3>
        <p>登录后，学习进度会保存到账号里，换设备也能接着学。</p>
        <label for="acct-name">用户名</label>
        <input id="acct-name" autocomplete="username" required minlength="3" maxlength="32">
        <label for="acct-pass">密码（至少 8 位）</label>
        <input id="acct-pass" type="password" autocomplete="current-password" required minlength="8" maxlength="128">
        <div class="row">
          <button type="button" class="primary" id="acct-login">登录</button>
          <button type="button" class="secondary" id="acct-register">注册新账号</button>
        </div>
        <div id="acct-msg" role="status"></div>
      </form>`;
    document.body.appendChild(dlg);
    document.getElementById("acct-login").onclick = () => submit("login");
    document.getElementById("acct-register").onclick = () => submit("register");
    document.getElementById("acct-form").onsubmit = (e) => { e.preventDefault(); submit("login"); };

    render();
    window.addEventListener("online", () => { if (store.get(TOKEN_KEY)) push(); });
    // Pick up changes made on other devices when the learner comes back to this tab.
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && store.get(TOKEN_KEY)) push();
    });
    if (store.get(TOKEN_KEY)) push();
  }

  window.XKXSync = { changed, push, signIn, signOut, status: () => status };
  mount();
})();
