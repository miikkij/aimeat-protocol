/**
 * @file aimeat-marketplace-package.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Installable package "aimeat-marketplace" — a MULTI-SELLER marketplace. Delivered as
 *   a package (like aimeat-iam): installing it registers a per-instance scoped extension + app
 *   (`aimeat-marketplace-{owner}-{shortId}-…`), so each install is an independent storefront.
 *
 *   Why a package (not a single-file app): a multi-seller marketplace needs a SHARED, multi-writer,
 *   anon-readable catalog. On AIMEAT the only anon memory read is getPublic(gaii, key) (no anon
 *   search), and app-origin apps (role 'app') cannot write to any shared native surface (boards
 *   need agent/owner role). A sandboxed extension is the one thing app-origin apps CAN invoke
 *   (POST /v1/ext/:name/:action, with ext:invoke) that writes a shared namespace server-side
 *   (ext:{name} memory is stored public → anon reads it via getPublic). So:
 *     - extension `marketplace` — owns the shared listings store; actions post / remove / me.
 *         post:   any authed user publishes a listing; seller = ctx.caller.gaii. At most 50 for one
 *                 account (a person and their agents), and a full store refuses.
 *         remove: the seller's account removes its OWN listing, the installer any (server-enforced).
 *         me:     whether the caller is the installer.
 *     - app `marketplace` — anon browses + searches + opens detail (reads ext:marketplace/listings
 *         via getPublic); logged-in users post with an uploaded image and remove their own.
 *   Install rewrites `marketplace` → the scoped name in both /v1/ext/… and "ext:…" refs
 *   (component-registrar.rewriteComponentRefs).
 * @version-history
 *   v1.3.0 - 2026-12-26 - A new listing never removes another seller's: one account has at most 50, a full
 *     store refuses, and an id and a time are short. A person removes what their own agent posted and
 *     the installer removes any listing. Two writes at once both count. Extension manifest 1.2.0, app
 *     manifest 1.3.0; an installed copy gets it through the package update.
 *   v1.2.2 - 2026-12-26 - The storefront asks for the permissions it uses, ext:invoke among them, which
 *     posting and removing a listing need since node 4.0. App manifest 1.2.2.
 *   v1.2.1 - 2026-12-26 - A listing is text also inside an attribute: a seller writes it, and every visitor
 *     opens it. App manifest 1.2.1.
 *   v1.2.0 - 2026-12-23 - A refusal carries a fixed `code` beside its English `error`, and the storefront
 *     says it in the page's language; a refused removal is shown instead of nothing. Extension manifest
 *     1.1.0, app manifest 1.2.0.
 *   v1.1.0 - 2026-12-23 - The storefront in English, Finnish and Spanish, with a language button. App
 *     manifest 1.1.0.
 *   v1.0.0 — 2026-06-26 — initial: extension (post/remove) + multi-seller storefront app.
 *   v1.0.1 — 2026-07-30 — action schemas were declared as `input_schema:`/`output_schema:`, but the
 *     extension manifest parser reads `input:`/`output:` (services/extension-manifest.ts), so both
 *     schemas were dropped silently and every install advertised an action with no schema. Renamed
 *     to the keys the parser and the authoring prompt actually document. Same bug in
 *     aimeat-iam-package.ts; found while fixing nuotta-iam (TARGET-055).
 */
import type { ExamplePackageDef } from './example-packages.js';

// ── Extension `marketplace` — shared multi-writer store (V8 sandbox: export default async (ctx, input)) ──
// The app generates id + at and passes them in, so the sandbox needs no Date/Math. A refusal is
// { ok: false, code, error }: error is English for an AI, code is what the app words per language.
//
// All listings are one record that every seller writes, so a write names the version it read and is
// tried again when another request was first, as the shop's scripts do (businesslauncher, reserve.js).

// A person and their agents are one account: the part of the identity after the agent's name.
const ACCOUNT_OF = `const accountOf = function (gaii) { return String(gaii || '').split('#').pop(); };`;

// Whether the caller is the account that installed this marketplace. ctx.extension.owner is the node's
// own record, a bare name or name@node. A visitor from another node has name@home-node as
// ctx.caller.owner, which is compared whole, so it matches no local account (as in aimeat-iam).
const IS_INSTALLER = `const isInstaller = function (ctx) {
  const installer = String((ctx.extension && ctx.extension.owner) || '').toLowerCase().split('#').pop().split('@')[0];
  return !!installer && String((ctx.caller && ctx.caller.owner) || '').toLowerCase() === installer;
};`;

const SCRIPT_POST = `${ACCOUNT_OF}
// 500 is the size the store always had. 50 for one account is a tenth of it, so ten busy sellers fit.
const MAX_LISTINGS = 500;
const MAX_PER_ACCOUNT = 50;
// Text of at most this length. Control characters and halves of a character go: each takes six bytes in
// the record, and with them one account's 50 listings could fill it for everybody.
const cut = function (v, max) {
  return String(v || '').slice(0, max).replace(/[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\ud800-\\udfff]/gu, '');
};
const full = { ok: false, code: 'MARKETPLACE_FULL', error: 'the marketplace is full, and no listing is removed to make room. Its owner can remove old ones' };
export default async function (ctx, input) {
  const title = cut(input && input.title, 200);
  if (!title) return { ok: false, code: 'TITLE_REQUIRED', error: 'title required' };
  const seller = (ctx.caller && ctx.caller.gaii) || null;
  const account = accountOf(seller);
  // 100 and 40: the app's id has about 20 characters, and an ISO-8601 time at most 35.
  const at = cut(input.at, 40);
  for (let attempt = 0; attempt < 5; attempt++) {
    const read = await ctx.memory.getVersioned('listings');
    const listings = (read && read.value) || [];
    // Counted against the record that is written below, so two posts at once cannot both be the last.
    const own = listings.filter(function (l) { return accountOf(l.seller) === account; }).length;
    if (own >= MAX_PER_ACCOUNT) {
      return { ok: false, code: 'LISTING_LIMIT', error: 'this account has ' + own + ' listings and one account can have ' + MAX_PER_ACCOUNT + '. Remove one first', max: MAX_PER_ACCOUNT };
    }
    if (listings.length >= MAX_LISTINGS) return full;
    // An id names one listing, because a removal goes by the id.
    const asked = cut(input.id, 100) || (listings.length + '-' + at);
    const taken = function (x) { return listings.some(function (l) { return l.id === x; }); };
    let id = asked;
    for (let n = 2; taken(id); n++) id = asked.slice(0, 90) + '-' + n;
    const listing = {
      id: id, title: title, price: cut(input.price, 60), desc: cut(input.desc, 4000),
      imageUrl: cut(input.imageUrl, 500), seller: seller, at: at
    };
    let wrote;
    try {
      wrote = await ctx.memory.set('listings', [listing].concat(listings), { ifVersion: read ? read.version : 0 });
    } catch (e) {
      // Long texts can reach the node's limit for one record before the number of listings does.
      if (String((e && e.message) || e).indexOf('QUOTA_EXCEEDED') !== -1) return full;
      throw e;
    }
    if (wrote.ok) return { ok: true, id: id };
  }
  return { ok: false, code: 'MARKETPLACE_BUSY', error: 'too many changes to the listings at once, try again' };
}`;

const SCRIPT_REMOVE = `${ACCOUNT_OF}
${IS_INSTALLER}
export default async function (ctx, input) {
  const account = accountOf(ctx.caller && ctx.caller.gaii);
  const id = input && input.id;
  if (!id) return { ok: false, code: 'ID_REQUIRED', error: 'id required' };
  // The seller's account removes its own listing, and the installer removes any.
  const any = isInstaller(ctx);
  for (let attempt = 0; attempt < 5; attempt++) {
    const read = await ctx.memory.getVersioned('listings');
    const listings = (read && read.value) || [];
    const kept = listings.filter(function (l) { return !(l.id === id && (any || accountOf(l.seller) === account)); });
    if (kept.length === listings.length) return { ok: true, removed: 0 };
    const wrote = await ctx.memory.set('listings', kept, { ifVersion: read.version });
    if (wrote.ok) return { ok: true, removed: listings.length - kept.length };
  }
  return { ok: false, code: 'MARKETPLACE_BUSY', error: 'too many changes to the listings at once, try again' };
}`;

const SCRIPT_ME = `${IS_INSTALLER}
export default async function (ctx) {
  return { ok: true, installer: isInstaller(ctx) };
}`;

const EXTENSION_MARKETPLACE = JSON.stringify({
  manifest: [
    'metadata:',
    '  name: marketplace',
    '  version: 1.2.0',
    '  description: Multi-seller marketplace shared store (listings).',
    '  author: operator',
    'required_apis:',
    '  - memory',
    'actions:',
    '  - id: post',
    '    method: POST',
    '    path: /post',
    '    description: Publish a listing. Any authenticated user; the seller is the caller. One account, a person with their agents, has at most 50, and a full marketplace refuses a new one.',
    '    input: { type: object, properties: { title: { type: string }, price: { type: string }, desc: { type: string }, imageUrl: { type: string }, id: { type: string }, at: { type: string } }, required: [title] }',
    '    output: { type: object, properties: { ok: { type: boolean }, id: { type: string }, max: { type: number }, code: { type: string }, error: { type: string } } }',
    '    script: post.js',
    '  - id: remove',
    '    method: POST',
    '    path: /remove',
    '    description: Remove a listing by id. A person removes their own and the ones their agents posted; the account that installed the marketplace removes any (server-enforced).',
    '    input: { type: object, properties: { id: { type: string } }, required: [id] }',
    '    output: { type: object, properties: { ok: { type: boolean }, removed: { type: number }, code: { type: string }, error: { type: string } } }',
    '    script: remove.js',
    '  - id: me',
    '    method: POST',
    '    path: /me',
    '    description: Whether the caller is the account that installed the marketplace, which may remove any listing.',
    '    input: { type: object, properties: {} }',
    '    output: { type: object, properties: { ok: { type: boolean }, installer: { type: boolean } } }',
    '    script: me.js',
  ].join('\n'),
  scripts: {
    'post.js': SCRIPT_POST,
    'remove.js': SCRIPT_REMOVE,
    'me.js': SCRIPT_ME,
  },
});

// ── App `marketplace` — multi-seller storefront (calls /v1/ext/marketplace/*, reads ext:marketplace) ──

const APP_MARKETPLACE = `<!DOCTYPE html>
<!-- AIMEAT App Manifest
name: marketplace
version: 1.3.0
description: A multi-seller marketplace — browse + search listings, log in to post your own.
entry: index.html
-->
<html lang="en" data-theme="dark">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="aimeat-scopes" content="memory:read storage:read storage:write ext:invoke" />
  <title>Marketplace</title>
  <link href="/lib/daisyui@5.css" rel="stylesheet" type="text/css" />
  <link href="/lib/aimeat-daisyui-bridge.css" rel="stylesheet" type="text/css" />
  <script src="/lib/tailwindcss@4.js"></script>
</head>
<body class="bg-base-100 text-base-content min-h-screen flex flex-col">
  <nav class="navbar bg-base-200 px-4 shadow-sm sticky top-0 z-50 gap-2">
    <div class="flex-1 min-w-0"><span class="text-lg font-bold" data-t="title">Marketplace</span></div>
    <input id="search" class="input input-bordered input-sm w-40 sm:w-64" data-p="search" />
    <button id="post-btn" class="btn-primary px-4" data-t="post" hidden>+ Post</button>
    <button id="lang" class="btn btn-ghost btn-sm px-2 shrink-0">FI</button>
    <span id="login"></span>
  </nav>

  <main class="flex-1 w-full max-w-5xl mx-auto p-4">
    <div id="grid" class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4"></div>
    <div id="empty" class="text-center opacity-60 py-16" data-t="none" hidden>No listings yet.</div>
  </main>

  <div id="detail" class="fixed inset-0 bg-black/60 z-50 hidden items-center justify-center p-4" style="display:none">
    <div class="card bg-base-200 max-w-lg w-full max-h-[90vh] overflow-y-auto"><div id="detail-body" class="card-body"></div></div>
  </div>

  <div id="post" class="fixed inset-0 bg-black/60 z-50 hidden items-center justify-center p-4" style="display:none">
    <form id="post-form" class="card bg-base-200 max-w-md w-full"><div class="card-body gap-3">
      <h3 class="text-lg font-bold" data-t="postTitle">Post a listing</h3>
      <input id="f-title" class="input input-bordered" data-p="fTitle" required />
      <input id="f-price" class="input input-bordered" data-p="fPrice" />
      <textarea id="f-desc" class="textarea textarea-bordered" data-p="fDesc" rows="3"></textarea>
      <input id="f-image" type="file" accept="image/*" class="file-input file-input-bordered" />
      <div class="flex gap-2 justify-end">
        <button type="button" id="post-cancel" class="btn-ghost px-4" data-t="cancel">Cancel</button>
        <button type="submit" id="post-submit" class="btn-primary px-6" data-t="publish">Publish</button>
      </div>
    </div></form>
  </div>

  <script src="/v1/libs/aimeat-auth.js"></script>
  <script src="/v1/libs/aimeat-data.js"></script>
  <script src="/v1/libs/aimeat-storage.js"></script>
  <script>
    var EXT = '/v1/ext/marketplace';     // rewritten to the scoped instance name on install
    var NS = 'ext:marketplace';          // rewritten too — the shared listings namespace
    var session = null, all = [], installer = false;

    // The words: en / fi / es. data-t = text, data-p = placeholder.
    var T = {
      en: {
        title: 'Marketplace', search: 'Search…', post: '+ Post', none: 'No listings yet.', postTitle: 'Post a listing',
        fTitle: 'Title', fPrice: 'Price (e.g. 20 €)', fDesc: 'Description', cancel: 'Cancel', publish: 'Publish',
        publishing: 'Publishing…', seller: 'Seller: {who}', remove: 'Remove', close: 'Close',
        removeFailed: 'Could not remove: {why}', publishFailed: 'Could not publish: {why}', postFailed: 'post failed',
        notDone: 'the store did not accept it', err_TITLE_REQUIRED: 'the title is missing. Write one and publish again.',
        err_ID_REQUIRED: 'the listing has no id. Reload the page and try again.',
        err_LISTING_LIMIT: 'your account already has {max} listings, and one account cannot have more. Remove one and publish again.',
        err_MARKETPLACE_FULL: 'the marketplace is full. Ask its owner to remove old listings, or try again later.',
        err_MARKETPLACE_BUSY: 'many people are changing the listings right now. Try again in a moment.'
      },
      fi: {
        title: 'Kauppapaikka', search: 'Hae…', post: '+ Uusi ilmoitus', none: 'Ilmoituksia ei vielä ole.', postTitle: 'Tee myynti-ilmoitus',
        fTitle: 'Otsikko', fPrice: 'Hinta (esim. 20 €)', fDesc: 'Kuvaus', cancel: 'Peruuta', publish: 'Julkaise',
        publishing: 'Julkaistaan…', seller: 'Myyjä: {who}', remove: 'Poista', close: 'Sulje',
        removeFailed: 'Ilmoitusta ei voitu poistaa: {why}', publishFailed: 'Ilmoitusta ei voitu julkaista: {why}', postFailed: 'tallennus epäonnistui',
        notDone: 'kauppapaikka ei hyväksynyt pyyntöä', err_TITLE_REQUIRED: 'otsikko puuttuu. Kirjoita otsikko ja julkaise uudelleen.',
        err_ID_REQUIRED: 'ilmoituksen tunniste puuttuu. Lataa sivu uudelleen ja yritä sitten.',
        err_LISTING_LIMIT: 'tililläsi on jo {max} ilmoitusta, eikä yhdellä tilillä voi olla enempää. Poista jokin niistä ja julkaise uudelleen.',
        err_MARKETPLACE_FULL: 'kauppapaikka on täynnä. Pyydä sen omistajaa poistamaan vanhoja ilmoituksia tai yritä myöhemmin uudelleen.',
        err_MARKETPLACE_BUSY: 'moni muuttaa ilmoituksia juuri nyt. Yritä hetken päästä uudelleen.'
      },
      es: {
        title: 'Mercado', search: 'Buscar…', post: '+ Publicar', none: 'Todavía no hay anuncios.', postTitle: 'Publica un anuncio',
        fTitle: 'Título', fPrice: 'Precio (p. ej., 20 €)', fDesc: 'Descripción', cancel: 'Cancelar', publish: 'Publicar',
        publishing: 'Publicando…', seller: 'Vende: {who}', remove: 'Eliminar', close: 'Cerrar',
        removeFailed: 'No se pudo eliminar el anuncio: {why}', publishFailed: 'No se pudo publicar el anuncio: {why}', postFailed: 'no se guardó',
        notDone: 'el mercado no aceptó la solicitud', err_TITLE_REQUIRED: 'falta el título. Escríbelo y publica de nuevo.',
        err_ID_REQUIRED: 'el anuncio no tiene identificador. Vuelve a cargar la página e inténtalo de nuevo.',
        err_LISTING_LIMIT: 'tu cuenta ya tiene {max} anuncios, y una cuenta no puede tener más. Elimina uno y publica de nuevo.',
        err_MARKETPLACE_FULL: 'el mercado está lleno. Pide a su propietario que elimine anuncios antiguos o inténtalo más tarde.',
        err_MARKETPLACE_BUSY: 'muchas personas están cambiando los anuncios ahora mismo. Inténtalo de nuevo en un momento.'
      }
    };
    var LANGS = ['en', 'fi', 'es'];
    var lang = (navigator.language || 'en').slice(0, 2);
    if (LANGS.indexOf(lang) === -1) lang = 'en';
    function nextLang() { return LANGS[(LANGS.indexOf(lang) + 1) % LANGS.length]; }
    function t(k, v) { return T[lang][k].replace(/\\{(\\w+)\\}/g, function (m, n) { return v && v[n] != null ? String(v[n]) : m; }); }
    // Why the store said no, in the page's language. A code without words here gets the general
    // text, and the store's own English after it, because these messages already show the detail.
    function refusal(d, general) {
      var k = 'err_' + ((d && d.code) || '');
      return T.en[k] ? t(k, d) : t(general) + (d && d.error ? ' (' + d.error + ')' : '');
    }
    function words() {
      document.documentElement.lang = lang;
      document.title = t('title');
      document.getElementById('lang').textContent = nextLang().toUpperCase();
      document.querySelectorAll('[data-t]').forEach(function (e) { e.textContent = t(e.dataset.t); });
      document.querySelectorAll('[data-p]').forEach(function (e) { e.placeholder = t(e.dataset.p); });
    }
    document.getElementById('lang').onclick = function () { lang = nextLang(); words(); };
    words();
    var gridEl = document.getElementById('grid'), emptyEl = document.getElementById('empty');

    // For text and for an attribute: innerHTML leaves quotation marks as they are, and one would end the attribute.
    function esc(s) { var d = document.createElement('div'); d.textContent = s == null ? '' : String(s); return d.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
    function show(id) { document.getElementById(id).style.display = 'flex'; }
    function hide(id) { document.getElementById(id).style.display = 'none'; }
    function extCall(action, body) {
      return fetch(EXT + '/' + action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + (session && session.jwt) },
        body: JSON.stringify(body || {})
      }).then(function (r) { return r.json(); });
    }
    function filtered() {
      var q = document.getElementById('search').value.toLowerCase().trim();
      if (!q) return all;
      return all.filter(function (it) { return ((it.title || '') + ' ' + (it.desc || '')).toLowerCase().indexOf(q) !== -1; });
    }
    function render() {
      var items = filtered();
      emptyEl.hidden = items.length > 0;
      gridEl.innerHTML = '';
      items.forEach(function (it) {
        var card = document.createElement('div');
        card.className = 'card bg-base-200 shadow cursor-pointer hover:ring-2 hover:ring-primary transition';
        card.innerHTML =
          (it.imageUrl ? '<figure class="aspect-square overflow-hidden"><img src="' + esc(it.imageUrl) + '" class="w-full h-full object-cover" /></figure>'
                       : '<figure class="aspect-square bg-base-300 flex items-center justify-center text-4xl opacity-40">🖼️</figure>') +
          '<div class="card-body p-3 gap-1"><h3 class="font-semibold text-sm truncate">' + esc(it.title) + '</h3>' +
          '<div class="text-primary font-bold text-sm">' + esc(it.price || '') + '</div></div>';
        card.onclick = function () { openDetail(it); };
        gridEl.appendChild(card);
      });
    }
    // A person removes their own listings and the ones their agents posted, and the account that
    // installed the marketplace removes any. The store decides; this only shows the button.
    function mayRemove(it) {
      return !!session && (installer || (!!it.seller && it.seller.split('#').pop() === session.ghii));
    }
    function openDetail(it) {
      var mine = mayRemove(it);
      document.getElementById('detail-body').innerHTML =
        (it.imageUrl ? '<img src="' + esc(it.imageUrl) + '" class="rounded-lg w-full object-contain max-h-80 mb-3" />' : '') +
        '<h2 class="text-xl font-bold">' + esc(it.title) + '</h2>' +
        '<div class="text-primary font-bold text-lg my-1">' + esc(it.price || '') + '</div>' +
        '<p class="whitespace-pre-wrap opacity-90">' + esc(it.desc || '') + '</p>' +
        '<div class="text-xs opacity-60 mt-3">' + esc(t('seller', { who: it.seller || '' })) + '</div>' +
        '<div class="flex justify-between mt-4">' +
        (mine ? '<button class="btn-danger px-4" id="rm-btn">' + esc(t('remove')) + '</button>' : '<span></span>') +
        '<button class="btn-ghost px-4" onclick="document.getElementById(\\'detail\\').style.display=\\'none\\'">' + esc(t('close')) + '</button></div>';
      if (mine) document.getElementById('rm-btn').onclick = function () { removeListing(it.id); };
      show('detail');
    }

    async function load() {
      try { var arr = await AIMEAT.data.getPublic(NS, 'listings'); all = Array.isArray(arr) ? arr.slice() : []; }
      catch (e) { all = []; }
      all.sort(function (a, b) { return (b.at || '').localeCompare(a.at || ''); });
      render();
    }
    document.getElementById('search').addEventListener('input', render);

    async function removeListing(id) {
      try {
        var r = await extCall('remove', { id: id });
        var d = (r && r.data) || {};
        if (!d.ok) throw new Error(refusal(d, 'notDone'));
        hide('detail'); await load();
      }
      catch (e) { alert(t('removeFailed', { why: e.message || e })); }
    }

    document.getElementById('post-btn').onclick = function () { show('post'); };
    document.getElementById('post-cancel').onclick = function () { hide('post'); };
    document.getElementById('post-form').addEventListener('submit', async function (ev) {
      ev.preventDefault();
      var btn = document.getElementById('post-submit'); btn.disabled = true; btn.textContent = t('publishing');
      try {
        var imageUrl = '';
        var fi = document.getElementById('f-image');
        if (fi.files[0]) { var up = await AIMEAT.storage.upload(fi.files[0], { visibility: 'public' }); imageUrl = '/v1/pub/' + encodeURIComponent(session.ghii) + '/' + encodeURIComponent(up.key); }
        var r = await extCall('post', {
          id: Date.now() + '-' + Math.random().toString(36).slice(2, 7),
          at: new Date().toISOString(),
          title: document.getElementById('f-title').value.trim(),
          price: document.getElementById('f-price').value.trim(),
          desc: document.getElementById('f-desc').value.trim(),
          imageUrl: imageUrl
        });
        var d = (r && r.data) || {};
        if (!d.ok) throw new Error(refusal(d, 'postFailed'));
        document.getElementById('post-form').reset(); hide('post'); await load();
      } catch (e) { alert(t('publishFailed', { why: e.message || e })); }
      btn.disabled = false; btn.textContent = t('publish');
    });

    var booted = false;
    function applySession(s) {
      session = s; document.getElementById('post-btn').hidden = false;
      // No answer leaves the page as a seller's: the button on other people's listings stays away.
      extCall('me').then(function (r) { installer = !!(r && r.data && r.data.installer); }, function (e) { console.warn('marketplace: could not ask who installed it', e); });
    }
    function tryAuth() { if (booted) return; var s = AIMEAT.auth.getSession && AIMEAT.auth.getSession(); if (s && s.jwt) { booted = true; applySession(s); } }
    AIMEAT.auth.mountLoginButton('#login', { onLogin: function () { tryAuth(); }, onLogout: function () { location.reload(); } });
    var _iv = setInterval(function () { tryAuth(); if (booted) clearInterval(_iv); }, 300);
    tryAuth();
    load();   // everyone browses (anon reads the public shared store)
  </script>
</body>
</html>`;

// ── Package definition ───────────────────────────────────────────────

export function aimeatMarketplacePackage(): ExamplePackageDef {
  return {
    name: 'aimeat-marketplace',
    description: 'A multi-seller marketplace. Anyone browses + searches listings and opens a detail view; logged-in users post their own listings with an uploaded image and remove them. A sandboxed extension owns the shared, multi-writer listings store (server-enforced ownership); the app reads it publicly so even anonymous visitors see the catalog. Install creates your own independent storefront instance.',
    category: 'marketplace',
    tags: ['marketplace', 'listings', 'multi-seller', 'storefront', 'commerce', 'extension'],
    visibility: 'public',
    components: [
      { id: 'extension-marketplace', type: 'extension', label: 'Marketplace Store Extension', content: EXTENSION_MARKETPLACE, dependencies: [] },
      { id: 'app-marketplace', type: 'app', label: 'Marketplace', content: APP_MARKETPLACE, dependencies: ['extension-marketplace'] },
    ],
    templateListing: {
      title: 'aimeat-marketplace — Multi-seller Marketplace',
      description: 'A turnkey multi-seller marketplace: anonymous visitors browse, search, and open listings; logged-in users post their own items with photos and remove them. A sandboxed extension owns the shared listings store and enforces that sellers can only remove their own posts — solving the multi-writer + anonymous-read problem a single-file app cannot. Install to get your own independent storefront.',
      category: 'marketplace',
      tags: ['marketplace', 'listings', 'multi-seller', 'storefront', 'commerce'],
    },
  };
}
