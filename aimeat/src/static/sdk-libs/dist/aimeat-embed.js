// GENERATED FILE — do not edit directly. Source: src/static/sdk-libs/embed/ (+ _core/).
// Rebuild: pnpm build:sdk  ·  Served at /v1/libs/aimeat-embed.js (with a per-node config prelude).
"use strict";
(() => {
  // src/static/sdk-libs/_core/escape.js
  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  // src/static/sdk-libs/_core/namespace.js
  function namespace() {
    if (!window.AIMEAT) window.AIMEAT = {};
    if (typeof window.AIMEAT.escapeHtml !== "function") window.AIMEAT.escapeHtml = escapeHtml;
    return window.AIMEAT;
  }
  function attach(key, value) {
    const ns = namespace();
    ns[key] = value;
    return ns;
  }

  // src/static/sdk-libs/embed/rules.js
  var PROTOCOL = "msc-host/1";
  var HOST_NAME = "AIMEAT";
  var EMBED_VERSION = "1.0.0";
  var OPS = ["hello", "identity", "data.get", "data.set", "data.list", "data.remove"];
  var CAPS = ["identity", "data"];
  var LIMITS = {
    /** Items one application may keep. */
    items: 20,
    /** Bytes of one stored value as JSON. */
    valueBytes: 256 * 1024,
    /** Bytes of all the items of one application together. */
    totalBytes: 900 * 1024,
    /** Requests from one frame in one window. */
    requests: 30,
    /** The window of the rate limit, in ms. */
    windowMs: 1e3,
    /** Characters of a request id. */
    idChars: 200
  };
  var KEY_PREFIX = "embed.";
  var EmbedError = class extends Error {
    /**
     * @param {string} code     bad_request · not_signed_in · denied · not_supported · too_large · too_many · failed
     * @param {string} message
     */
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  };
  function checkSrc(src) {
    if (typeof src !== "string" || !src) throw new Error("AIMEAT.embed.mount: src must be an https address.");
    let url;
    try {
      url = new URL(src);
    } catch {
      throw new Error("AIMEAT.embed.mount: src is not an address: " + src);
    }
    const host = url.hostname.toLowerCase();
    const local = host === "localhost" || host.endsWith(".localhost");
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
      throw new Error("AIMEAT.embed.mount: src must be https (http only for localhost and *.localhost): " + src);
    }
    if (url.username || url.password) throw new Error("AIMEAT.embed.mount: src must not carry a user name or a password.");
    return { url, origin: url.origin, key: keyOf(url.origin) };
  }
  function keyOf(origin) {
    return KEY_PREFIX + new URL(origin).host.toLowerCase();
  }
  function validName(name) {
    return typeof name === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(name);
  }
  function jsonBytes(value) {
    const s = JSON.stringify(value);
    return s === void 0 ? 0 : new TextEncoder().encode(s).length;
  }
  function cleanValue(value) {
    let s;
    try {
      s = JSON.stringify(value);
    } catch (e) {
      throw new EmbedError("bad_request", "value must be a JSON value: " + (e instanceof Error ? e.message : String(e)));
    }
    if (s === void 0) throw new EmbedError("bad_request", "value must be a JSON value.");
    return JSON.parse(s);
  }
  function cleanAsk(ask) {
    if (!Array.isArray(ask)) return [];
    return CAPS.filter((c) => ask.indexOf(c) >= 0);
  }
  function okAnswer(id, result) {
    return { id, ok: true, result };
  }
  function errorAnswer(id, code, message) {
    return { id, ok: false, error: { code, message } };
  }
  function rateLimiter(max, windowMs) {
    const times = [];
    return {
      take(now) {
        while (times.length && now - times[0] >= windowMs) times.shift();
        if (times.length >= max) return false;
        times.push(now);
        return true;
      }
    };
  }

  // src/static/sdk-libs/_core/session.js
  function getSession(libLabel) {
    const auth2 = window.AIMEAT && window.AIMEAT.auth;
    if (!auth2) {
      throw new Error("AIMEAT.auth is required. Include aimeat-auth.js before " + (libLabel || "this library"));
    }
    const s = auth2.getSession();
    if (!s) throw new Error("Not logged in. Call AIMEAT.auth.login() first.");
    return s;
  }
  function authFetch(path, opts, libLabel) {
    return getSession(libLabel).fetch(path, opts);
  }
  function makeSession(libLabel) {
    return {
      getSession: () => getSession(libLabel),
      authFetch: (path, opts) => authFetch(path, opts, libLabel)
    };
  }

  // src/static/sdk-libs/embed/record.js
  var { authFetch: authFetch2 } = makeSession("aimeat-embed.js");
  var TRIES = 5;
  function isRecord(v) {
    return !!v && typeof v === "object" && !Array.isArray(v) && typeof v.app === "string" && typeof v.id === "string" && Array.isArray(v.granted) && !!v.items && typeof v.items === "object" && !Array.isArray(v.items);
  }
  function failed(res, fallback) {
    const e = res && res.error;
    return new EmbedError("failed", e && e.message || fallback);
  }
  async function readRecord(key) {
    const res = await authFetch2("/v1/memory/" + encodeURIComponent(key) + "?soft=1");
    if (!res || !res.ok) {
      if (res && res.error && res.error.code === "NOT_FOUND") return { record: null, version: 0 };
      throw failed(res, "The record " + key + " could not be read.");
    }
    const d = res.data || {};
    if (d.exists === false || d.value == null && !d.exists) return { record: null, version: 0 };
    if (!isRecord(d.value)) throw new EmbedError("failed", "The record " + key + " is not an application record, and it was left as it is.");
    return { record: (
      /** @type {AppRecord} */
      d.value
    ), version: typeof d.version === "number" ? d.version : 0 };
  }
  async function changeRecord(key, change) {
    for (let i = 0; i < TRIES; i++) {
      const { record, version } = await readRecord(key);
      const next = change(record ? JSON.parse(JSON.stringify(record)) : null);
      if (!next.record) return next.result;
      const res = await authFetch2("/v1/memory", {
        method: "POST",
        body: JSON.stringify({ key, value: next.record, visibility: "private", expected_version: record ? version : 0 })
      });
      if (res && res.ok) return next.result;
      if (!(res && res.error && res.error.code === "VERSION_CONFLICT")) throw failed(res, "The record " + key + " could not be written.");
    }
    throw new EmbedError("failed", "The record " + key + " changed in another tab " + TRIES + " times in a row. Try again.");
  }
  async function deleteRecord(key) {
    const res = await authFetch2("/v1/memory/" + encodeURIComponent(key), { method: "DELETE" });
    if (res && res.ok) return true;
    if (res && res.error && res.error.code === "NOT_FOUND") return false;
    throw failed(res, "The record " + key + " could not be deleted.");
  }
  async function listRecords() {
    const res = await authFetch2("/v1/memory?prefix=" + encodeURIComponent(KEY_PREFIX));
    if (!res || !res.ok) throw failed(res, "The application records could not be listed.");
    const items = res.data && res.data.items || [];
    const out = [];
    for (const it of items) {
      if (it && typeof it.key === "string" && it.key.indexOf(KEY_PREFIX) === 0 && isRecord(it.value)) {
        out.push({ key: it.key, record: it.value });
      }
    }
    return out;
  }

  // src/static/sdk-libs/_core/lang.js
  var LANG_KEY = "aimeat-lang";
  function servedPageLang() {
    if (typeof document === "undefined" || typeof document.querySelector !== "function") return null;
    const m = (
      /** @type {HTMLMetaElement|null} */
      document.querySelector('meta[name="aimeat-page-lang"]')
    );
    const code = m && m.content ? m.content.trim().toLowerCase() : "";
    return /^[a-z]{2}$/.test(code) ? code : null;
  }
  function declaredDefaultLang() {
    if (typeof document === "undefined" || typeof document.querySelector !== "function") return null;
    const m = (
      /** @type {HTMLMetaElement|null} */
      document.querySelector('meta[name="aimeat-default-lang"]')
    );
    const code = m && m.content ? m.content.trim().toLowerCase() : "";
    return /^[a-z]{2}$/.test(code) ? code : null;
  }
  function readLang(locales) {
    const list = Array.isArray(locales) ? locales : null;
    const pick2 = list ? function(v) {
      return v && list.indexOf(v) >= 0 ? v : null;
    } : function(v) {
      return v ? String(v).slice(0, 2) : null;
    };
    const served = pick2(servedPageLang());
    if (served) return served;
    try {
      const u = pick2(new URLSearchParams(location.search).get("lang"));
      if (u) return u;
      const s = pick2(localStorage.getItem(LANG_KEY));
      if (s) return s;
      const c = document.cookie.match(/(?:^|;\s*)aimeat-lang=([a-z]{2})(?:;|$)/);
      const cv = c ? pick2(c[1]) : null;
      if (cv) return cv;
    } catch {
    }
    const declared = pick2(declaredDefaultLang());
    if (declared) return declared;
    const cfg = typeof window !== "undefined" ? window.__AIMEAT_SDK_CFG__ : void 0;
    const node = pick2(cfg && cfg.defaultLocale);
    if (node) return node;
    let nav = null;
    try {
      nav = pick2(String(navigator.language || "").slice(0, 2).toLowerCase());
    } catch {
    }
    if (nav) return nav;
    return list ? list[0] : "en";
  }

  // locales/en.json
  var embed = {
    consent: {
      title: "An application asks for your permission",
      address: "Address",
      saysTitle: "The application says its name is {{title}}.",
      saysMaker: "The application says {{maker}} made it.",
      asks: "It asks to:",
      identity: "see your name",
      data: "save its own data in your AIMEAT, nothing else",
      allow: "Allow",
      notNow: "Not now"
    },
    signIn: {
      title: "Sign in first",
      lead: "The application at this address asks for something from your AIMEAT. Sign in, and then you see what it asks.",
      button: "Sign in",
      notNow: "Not now"
    }
  };

  // locales/fi.json
  var embed2 = {
    consent: {
      title: "Sovellus pyytää lupaasi",
      address: "Osoite",
      saysTitle: "Sovellus kertoo nimekseen {{title}}.",
      saysMaker: "Sovellus kertoo tekijäkseen {{maker}}.",
      asks: "Se haluaa:",
      identity: "nähdä nimesi",
      data: "tallentaa omia tietojaan AIMEATiisi, ei mitään muuta",
      allow: "Salli",
      notNow: "Ei nyt"
    },
    signIn: {
      title: "Kirjaudu ensin sisään",
      lead: "Tässä osoitteessa oleva sovellus pyytää jotain AIMEATistasi. Kirjaudu sisään, niin näet, mitä se pyytää.",
      button: "Kirjaudu sisään",
      notNow: "Ei nyt"
    }
  };

  // locales/es.json
  var embed3 = {
    consent: {
      title: "Una aplicación te pide permiso",
      address: "Dirección",
      saysTitle: "La aplicación dice que se llama {{title}}.",
      saysMaker: "La aplicación dice que la hizo {{maker}}.",
      asks: "Quiere:",
      identity: "ver tu nombre",
      data: "guardar sus propios datos en tu AIMEAT, nada más",
      allow: "Permitir",
      notNow: "Ahora no"
    },
    signIn: {
      title: "Inicia sesión primero",
      lead: "La aplicación de esta dirección pide algo de tu AIMEAT. Inicia sesión y verás qué pide.",
      button: "Iniciar sesión",
      notNow: "Ahora no"
    }
  };

  // src/static/sdk-libs/embed/strings.js
  var STRINGS = { en: embed, fi: embed2, es: embed3 };
  var LANGS = ["en", "fi", "es"];
  function pick(key, lang, vars) {
    const path = key.split(".");
    let text = key;
    for (const bundle of [STRINGS[lang], STRINGS.en]) {
      const v = path.reduce(
        (o, k) => o && typeof o === "object" ? o[k] : void 0,
        /** @type {any} */
        bundle
      );
      if (typeof v === "string") {
        text = v;
        break;
      }
    }
    return text.replace(/\{\{(\w+)\}\}/g, (m, name) => vars && typeof vars[name] === "string" ? vars[name] : m);
  }

  // src/static/sdk-libs/embed/consent.js
  var STYLE_ID = "aimeat-embed-style";
  var EMBED_CSS = [
    ".aimeat-embed-frame{display:block;width:100%;border:0}",
    ".aimeat-embed-scrim{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;",
    "padding:16px;background:color-mix(in srgb,var(--color-base-content,#1A1A2E) 45%,transparent)}",
    ".aimeat-embed-dialog{box-sizing:border-box;width:100%;max-width:440px;max-height:100%;overflow:auto;padding:24px;",
    "background:var(--color-base-100,#FFFDF8);color:var(--color-base-content,#1A1A2E);",
    "border:var(--border-w,2px) solid var(--color-base-300,#E5E7EB);border-radius:var(--radius-box,12px);",
    "font-family:var(--font-body,'Archivo',system-ui,sans-serif);font-size:16px;line-height:1.45}",
    ".aimeat-embed-title{margin:0 0 16px;font-family:var(--font-display,var(--font-body,'Archivo',system-ui,sans-serif));font-size:20px;line-height:1.25}",
    ".aimeat-embed-label{margin:0;font-size:13px;opacity:.75}",
    ".aimeat-embed-origin{margin:2px 0 16px;font-size:18px;font-weight:700;overflow-wrap:anywhere}",
    ".aimeat-embed-says{margin:0 0 8px;font-size:14px;overflow-wrap:anywhere}",
    ".aimeat-embed-lead{margin:16px 0 6px}",
    ".aimeat-embed-list{margin:0 0 20px;padding-left:20px}",
    ".aimeat-embed-actions{display:flex;flex-wrap:wrap;gap:10px;justify-content:flex-end;margin-top:20px}",
    ".aimeat-embed-btn{font:inherit;cursor:pointer;padding:10px 18px;border-radius:var(--radius-field,8px);",
    "border:var(--border-w,2px) solid var(--color-base-300,#E5E7EB);background:transparent;color:inherit}",
    ".aimeat-embed-btn.is-primary{background:var(--color-primary,#E8564A);color:var(--color-primary-content,#FFFFFF);border-color:var(--color-primary,#E8564A)}",
    ".aimeat-embed-btn:focus-visible{outline:3px solid var(--color-primary,#E8564A);outline-offset:2px}"
  ].join("");
  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = EMBED_CSS;
    document.head.appendChild(style);
  }
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    e.className = cls;
    if (text !== void 0) e.textContent = text;
    return e;
  }
  var turn = Promise.resolve();
  function inTurn(show) {
    const mine = turn.then(show, show);
    turn = new Promise((settled) => {
      mine.then(settled, settled);
    });
    return mine;
  }
  function openDialog(spec) {
    ensureStyle();
    const lang = (
      /** @type {string} */
      readLang(LANGS)
    );
    return new Promise((resolve) => {
      const scrim = el("div", "aimeat-embed-scrim");
      const box = el("div", "aimeat-embed-dialog");
      box.setAttribute("role", "dialog");
      box.setAttribute("aria-modal", "true");
      box.setAttribute("aria-labelledby", "aimeat-embed-title");
      box.setAttribute("lang", lang);
      const title = el("h2", "aimeat-embed-title", pick(spec.titleKey, lang));
      title.id = "aimeat-embed-title";
      box.appendChild(title);
      for (const part of spec.body) box.appendChild(part);
      const actions = el("div", "aimeat-embed-actions");
      const no = el("button", "aimeat-embed-btn", pick(spec.secondaryKey, lang));
      no.setAttribute("type", "button");
      no.setAttribute("data-embed", "not-now");
      const yes = el("button", "aimeat-embed-btn is-primary", pick(spec.primaryKey, lang));
      yes.setAttribute("type", "button");
      yes.setAttribute("data-embed", spec.primaryId);
      actions.appendChild(no);
      actions.appendChild(yes);
      box.appendChild(actions);
      scrim.appendChild(box);
      let done = false;
      const finish = (answer) => {
        if (done) return;
        done = true;
        scrim.remove();
        resolve(answer);
      };
      no.addEventListener("click", () => finish(false));
      yes.addEventListener("click", () => {
        if (!spec.onPrimary) {
          finish(true);
          return;
        }
        const asked = spec.onPrimary();
        asked.then((ok) => finish(!!ok), () => finish(false));
      });
      scrim.addEventListener("keydown", (e) => {
        if (e.key === "Escape") finish(false);
      });
      document.body.appendChild(scrim);
      no.focus();
    });
  }
  function askConsent(ask) {
    return inTurn(() => {
      const lang = (
        /** @type {string} */
        readLang(LANGS)
      );
      const body = [el("p", "aimeat-embed-label", pick("consent.address", lang)), el("p", "aimeat-embed-origin", ask.origin)];
      if (ask.title) body.push(el("p", "aimeat-embed-says", pick("consent.saysTitle", lang, { title: ask.title })));
      if (ask.maker) body.push(el("p", "aimeat-embed-says", pick("consent.saysMaker", lang, { maker: ask.maker })));
      body.push(el("p", "aimeat-embed-lead", pick("consent.asks", lang)));
      const list = el("ul", "aimeat-embed-list");
      for (const cap of ask.caps) list.appendChild(el("li", "aimeat-embed-item", pick("consent." + cap, lang)));
      body.push(list);
      return openDialog({ titleKey: "consent.title", body, primaryKey: "consent.allow", primaryId: "allow", secondaryKey: "consent.notNow" });
    });
  }
  function askSignIn(origin, signIn) {
    return inTurn(() => {
      const lang = (
        /** @type {string} */
        readLang(LANGS)
      );
      const body = [el("p", "aimeat-embed-origin", origin), el("p", "aimeat-embed-lead", pick("signIn.lead", lang))];
      return openDialog({ titleKey: "signIn.title", body, primaryKey: "signIn.button", primaryId: "sign-in", secondaryKey: "signIn.notNow", onPrimary: signIn });
    });
  }

  // src/static/sdk-libs/embed/ops.js
  var declined = /* @__PURE__ */ new Map();
  var asking = /* @__PURE__ */ new Map();
  function auth() {
    const a = window.AIMEAT && window.AIMEAT.auth;
    if (!a) throw new EmbedError("failed", "This page has not loaded aimeat-auth.js.");
    return a;
  }
  async function signedIn(frame) {
    const a = auth();
    let s = a.getSession();
    if (s) return s;
    try {
      s = await a.login();
    } catch (e) {
      console.info("aimeat-embed: no silent sign-in, asking the person", e);
      s = null;
    }
    if (s) return s;
    const ok = await askSignIn(frame.origin, async () => !!await a.signIn());
    s = ok ? a.getSession() : null;
    if (!s) throw new EmbedError("not_signed_in", "The person is not signed in.");
    return s;
  }
  function ownRecord(frame, record) {
    if (record && record.app !== frame.origin) {
      throw new EmbedError("failed", "The record " + frame.key + " belongs to " + record.app + ".");
    }
    return record;
  }
  async function gate(frame, cap) {
    const session = await signedIn(frame);
    for (; ; ) {
      const no = declined.get(frame.origin);
      if (no && no.has(cap)) throw new EmbedError("denied", "The person did not allow this.");
      const record = ownRecord(frame, (await readRecord(frame.key)).record);
      if (record && record.granted.indexOf(cap) >= 0) return { session, record };
      const open = asking.get(frame.origin);
      if (open) {
        await open.answer;
        continue;
      }
      const have = record ? record.granted : [];
      const caps = CAPS.filter((c) => (c === cap || frame.ask.indexOf(c) >= 0) && have.indexOf(c) < 0 && !(no && no.has(c)));
      const answer = askConsent({ origin: frame.origin, title: frame.title, maker: frame.maker, caps }).then(async (yes) => {
        if (!yes) {
          const set = declined.get(frame.origin) || /* @__PURE__ */ new Set();
          for (const c of caps) set.add(c);
          declined.set(frame.origin, set);
          return false;
        }
        await changeRecord(frame.key, (current) => {
          const rec = ownRecord(frame, current) || {
            app: frame.origin,
            id: crypto.randomUUID(),
            granted: [],
            grantedAt: "",
            items: {}
          };
          rec.granted = CAPS.filter((c) => rec.granted.indexOf(c) >= 0 || caps.indexOf(c) >= 0);
          rec.grantedAt = (/* @__PURE__ */ new Date()).toISOString();
          return { record: rec, result: true };
        });
        return true;
      }).finally(() => {
        asking.delete(frame.origin);
      });
      asking.set(frame.origin, { caps, answer });
      await answer;
    }
  }
  function stillAllowed(frame, current, cap) {
    const rec = ownRecord(frame, current);
    if (!rec || rec.granted.indexOf(cap) < 0) throw new EmbedError("denied", "The person did not allow this.");
    return rec;
  }
  function nameOf(args) {
    if (!validName(args.name)) throw new EmbedError("bad_request", "name must be 1 to 64 characters of a-z A-Z 0-9 . _ -");
    return args.name;
  }
  var HANDLERS = {
    async hello(frame, args) {
      if (args.ask !== void 0) frame.ask = cleanAsk(args.ask);
      const a = auth();
      const session = a.getSession();
      let granted = [];
      if (session) {
        try {
          const rec = (await readRecord(frame.key)).record;
          if (rec && rec.app === frame.origin) granted = CAPS.filter((c) => rec.granted.indexOf(c) >= 0);
        } catch (e) {
          console.warn("aimeat-embed: the application's record could not be read for hello", e);
          granted = [];
        }
      }
      return { host: { name: HOST_NAME, version: EMBED_VERSION }, ops: OPS.slice(), signedIn: !!session, granted };
    },
    async identity(frame) {
      const { session, record } = await gate(frame, "identity");
      return { name: session && typeof session.displayName === "string" ? session.displayName : "", id: record.id };
    },
    async "data.get"(frame, args) {
      const name = nameOf(args);
      await gate(frame, "data");
      const rec = stillAllowed(frame, (await readRecord(frame.key)).record, "data");
      const item = Object.prototype.hasOwnProperty.call(rec.items, name) ? rec.items[name] : null;
      return item ? item.value : null;
    },
    async "data.set"(frame, args) {
      const name = nameOf(args);
      if (!Object.prototype.hasOwnProperty.call(args, "value")) throw new EmbedError("bad_request", "value is missing.");
      const value = cleanValue(args.value);
      const bytes = jsonBytes(value);
      if (bytes > LIMITS.valueBytes) throw new EmbedError("too_large", "One value may be at most 256 kB as JSON.");
      await gate(frame, "data");
      return changeRecord(frame.key, (current) => {
        const rec = stillAllowed(frame, current, "data");
        const names = Object.keys(rec.items);
        if (names.indexOf(name) < 0 && names.length >= LIMITS.items) {
          throw new EmbedError("too_large", "An application may keep at most " + LIMITS.items + " items.");
        }
        let total = bytes;
        for (const n of names) if (n !== name) total += jsonBytes(rec.items[n].value);
        if (total > LIMITS.totalBytes) throw new EmbedError("too_large", "All items of an application may be at most 900 kB together.");
        const updatedAt = (/* @__PURE__ */ new Date()).toISOString();
        rec.items[name] = { value, updatedAt };
        return { record: rec, result: { name, bytes, updatedAt } };
      });
    },
    async "data.list"(frame) {
      await gate(frame, "data");
      const rec = stillAllowed(frame, (await readRecord(frame.key)).record, "data");
      return Object.keys(rec.items).map((n) => ({ name: n, bytes: jsonBytes(rec.items[n].value), updatedAt: rec.items[n].updatedAt }));
    },
    async "data.remove"(frame, args) {
      const name = nameOf(args);
      await gate(frame, "data");
      return changeRecord(frame.key, (current) => {
        const rec = stillAllowed(frame, current, "data");
        if (!Object.prototype.hasOwnProperty.call(rec.items, name)) return { record: null, result: { removed: false } };
        delete rec.items[name];
        return { record: rec, result: { removed: true } };
      });
    }
  };
  async function handleRequest(frame, data, now) {
    if (!data || typeof data !== "object" || typeof data.id !== "string" || !data.id || data.id.length > LIMITS.idChars) return null;
    const id = data.id;
    if (!frame.limiter.take(typeof now === "number" ? now : Date.now())) {
      return errorAnswer(id, "too_many", "More than " + LIMITS.requests + " requests a second from one frame.");
    }
    if (typeof data.op !== "string") return errorAnswer(id, "bad_request", "op must be a string.");
    if (OPS.indexOf(data.op) < 0) return errorAnswer(id, "not_supported", "Unknown op: " + data.op.slice(0, 64));
    const args = data.args === void 0 || data.args === null ? {} : data.args;
    if (typeof args !== "object" || Array.isArray(args)) return errorAnswer(id, "bad_request", "args must be an object.");
    try {
      return okAnswer(id, await HANDLERS[data.op](frame, args));
    } catch (e) {
      if (e instanceof EmbedError) return errorAnswer(id, e.code, e.message);
      return errorAnswer(id, "failed", e && /** @type {Error} */
      e.message || "The host could not answer.");
    }
  }

  // src/static/sdk-libs/embed/frame.js
  var frames = /* @__PURE__ */ new Set();
  var SANDBOX = "allow-scripts allow-same-origin allow-pointer-lock allow-forms";
  var ALLOW = "fullscreen; gamepad";
  function broadcast(origin, event) {
    for (const f of frames) {
      if (f.port && (origin === null || f.origin === origin)) f.port.postMessage(event);
    }
  }
  function mount(element, opts) {
    const o = opts || /** @type {any} */
    {};
    const host = typeof element === "string" ? (
      /** @type {HTMLElement|null} */
      document.querySelector(element)
    ) : element;
    if (!host || typeof host.appendChild !== "function") throw new Error("AIMEAT.embed.mount: element is not an element on this page.");
    if (!(window.AIMEAT && window.AIMEAT.auth)) throw new Error("AIMEAT.auth is required. Include aimeat-auth.js before aimeat-embed.js");
    const { url, origin, key } = checkSrc(o.src);
    ensureStyle();
    const iframe = (
      /** @type {HTMLIFrameElement} */
      document.createElement("iframe")
    );
    iframe.className = "aimeat-embed-frame";
    iframe.setAttribute("sandbox", SANDBOX);
    iframe.setAttribute("allow", ALLOW);
    iframe.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
    iframe.setAttribute("loading", "lazy");
    if (o.title) iframe.setAttribute("title", String(o.title));
    if (o.height !== void 0 && o.height !== null) iframe.setAttribute("height", String(o.height));
    iframe.setAttribute("src", url.href);
    const frame = {
      origin,
      key,
      iframe,
      port: null,
      ask: [],
      title: o.title ? String(o.title) : void 0,
      maker: o.maker ? String(o.maker) : void 0,
      limiter: rateLimiter(LIMITS.requests, LIMITS.windowMs)
    };
    const closePort = () => {
      if (!frame.port) return;
      frame.port.onmessage = null;
      frame.port.close();
      frame.port = null;
    };
    const onMessage = (event) => {
      const win = iframe.contentWindow;
      if (!win || event.source !== win) return;
      if (event.origin !== origin) return;
      const d = event.data;
      if (!d || typeof d !== "object" || d.protocol !== PROTOCOL || d.type !== "ready") return;
      closePort();
      frame.ask = cleanAsk(d.ask);
      const channel = new MessageChannel();
      const port = channel.port1;
      frame.port = port;
      port.onmessage = (e) => {
        handleRequest(frame, e.data).then((answer) => {
          if (answer && frame.port === port) port.postMessage(answer);
        });
      };
      win.postMessage({ protocol: PROTOCOL, type: "connect" }, origin, [channel.port2]);
    };
    window.addEventListener("message", onMessage);
    frames.add(frame);
    host.appendChild(iframe);
    return {
      iframe,
      origin,
      destroy() {
        window.removeEventListener("message", onMessage);
        closePort();
        frames.delete(frame);
        iframe.remove();
      }
    };
  }

  // src/static/sdk-libs/embed/index.js
  var signOutWired = false;
  function wireSignOut() {
    if (signOutWired) return;
    const a = window.AIMEAT && window.AIMEAT.auth;
    if (!a || typeof a.on !== "function") return;
    a.on("logout", () => broadcast(null, { event: "signed-out" }));
    signOutWired = true;
  }
  var embed4 = {
    /** The library's version. */
    version: EMBED_VERSION,
    /**
     * Frame an application in `element`. `src` must be https (http only for localhost and
     * *.localhost). `title` and `maker` are shown in the permission dialog as what the application
     * says. Throws when the src is refused or aimeat-auth.js is not loaded.
     * @param {HTMLElement|string} element
     * @param {{ src: string, title?: string, maker?: string, height?: number|string }} opts
     * @returns {{ iframe: HTMLIFrameElement, origin: string, destroy: () => void }}
     */
    mount(element, opts) {
      const frame = mount(element, opts);
      wireSignOut();
      return frame;
    },
    /**
     * The applications the signed-in person has a record for: what each is allowed, how many items
     * it keeps and their size in bytes.
     * @returns {Promise<Array<{ app: string, granted: string[], grantedAt: string, items: number, bytes: number }>>}
     */
    async grants() {
      const records = await listRecords();
      return records.map(({ record }) => {
        const names = Object.keys(record.items);
        let bytes = 0;
        for (const n of names) bytes += jsonBytes(record.items[n] && record.items[n].value);
        return { app: record.app, granted: record.granted.slice(), grantedAt: record.grantedAt || "", items: names.length, bytes };
      });
    },
    /**
     * Take back what the person allowed an application. With `{ forget: true }` its record goes too,
     * the stored items and its identifier with it. An open frame of it gets `{ event: 'revoked' }`.
     * @param {string} origin  the application's origin, e.g. 'https://powersticks.aimeat.app'
     * @param {{ forget?: boolean }} [opts]
     * @returns {Promise<{ revoked: boolean, forgotten: boolean }>}
     */
    async revoke(origin, opts) {
      const { origin: app, key } = checkSrc(origin);
      let revoked;
      let forgotten = false;
      if (opts && opts.forget) {
        forgotten = await deleteRecord(key);
        revoked = forgotten;
      } else {
        revoked = await changeRecord(key, (current) => {
          if (!current || current.app !== app || !current.granted.length) return { record: null, result: false };
          current.granted = [];
          return { record: current, result: true };
        });
      }
      broadcast(app, { event: "revoked" });
      return { revoked, forgotten };
    }
  };
  attach("embed", embed4);
})();
