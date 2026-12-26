/**
 * @file businesslauncher-app-shop.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shop front of the BUSINESSLAUNCHER package, inlined for install.
 *
 *   GENERATED FILE — do not edit by hand. Edit packages/businesslauncher/app-shop.html and re-run
 *   `node packages/build-businesslauncher-pkg.mjs`.
 * @version-history
 *   v1.2.0 - 2026-12-26 - Words for the most holds that one account can have open.
 *   v1.1.1 - 2026-12-26 - Text from a record is escaped for attributes too.
 *   v1.1.0 - 2026-12-23 - What the shop engine refuses is said in the page's language, from the refusal's code.
 *   v1.0.0 — 2026-08-23 — Initial (TARGET-070).
 */
export const APP_SHOP = `<!DOCTYPE html>
<!-- AIMEAT App Manifest
name: Shop
version: 1.3.0
description: The shop front — what is for sale, what is left, the terms, and a way to get in touch. Opens without an account.
entry: index.html
-->
<!--
  @file app-shop.html
  @description The PUBLIC face of a BUSINESSLAUNCHER shop. Everything a visitor needs to decide is
    readable with no account: the catalogue, how many are left, the delivery and privacy terms, and
    a contact form. Signing in is asked for at exactly one moment — taking a hold on something.

    IT READS, IT DOES NOT DECIDE. The shelf number on a card is a display value from a public
    mirror; the record that decides a sale is private and is read inside the same compare-and-swap
    that takes the units. So a card can be a moment out of date and still never oversell: the
    refusal comes from the shop, not from this page.

    Everything goes through AIMEAT.shop (the cortex lib). This app never calls /v1/ext/ itself.
  @structure boot -> loadPublic -> renderGrid -> openItem -> hold | renderPage | contact
  @usage published app; the address a person gives out is their company's front page.
  @version-history
    v1.3.0 - 2026-12-26 - Words for the most holds that one account can have open. The page asks for
      ext:invoke, which a hold needs since node 4.0.
    v1.2.1 - 2026-12-26 - Text from a record is escaped for attributes too.
    v1.2.0 - 2026-12-23 - A hold the shop refuses says why in the page's language, from the refusal's code.
    v1.1.0 - 2026-12-23 - Spanish beside English and Finnish, and the language button goes through the three;
      approved wording of the empty shop and the hold button.
    v1.0.0 — 2026-08-23 — Initial (TARGET-070).
-->
<html lang="en" data-theme="dark">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <!-- The reads need no session at all. The scopes are for the moment a buyer takes a hold, which is
       a call to the shop's engine (ext:invoke). -->
  <meta name="aimeat-scopes" content="memory:read ext:invoke" />
  <title>Shop</title>
  <link href="/lib/daisyui@5.css" rel="stylesheet" type="text/css" />
  <link href="/lib/aimeat-daisyui-bridge.css" rel="stylesheet" type="text/css" />
  <script src="/lib/tailwindcss@4.js"></script>
  <!-- The node paints two permanent marks over the bottom corners of every served app and tells the
       app how tall that strip is. Reserving the space is the app's job, and reading the variable is
       the contract: a hardcoded number is wrong on the next viewport. The fallback matches today's
       geometry so the file also lays out correctly opened straight from disk. -->
  <style>
    .chrome-clear { padding-bottom: calc(var(--aimeat-chrome-bottom, 56px) + 12px); }
  </style>
</head>
<body class="bg-base-100 text-base-content min-h-screen flex flex-col">
  <!-- Two rows on a phone, one on a desktop. Crammed into a single row at 390 the shop's own name
       collapsed to one letter and the sign-in control wrapped onto two lines: the name is the first
       thing the page has to say, so it gets the row and the search drops below it.
       The bar is full width, its CONTENT is not: it shares the same max-w-5xl column as the grid and
       the footer. Left at page padding it started at x=16 while the products started at x=144, and
       the shop's own name did not line up with anything it named. -->
  <header class="bg-base-200 shadow-sm sticky top-0 z-40">
    <div class="max-w-5xl mx-auto px-4 py-2 flex items-center gap-2">
      <span id="shop-name" class="text-lg font-bold truncate flex-1 min-w-0">Shop</span>
      <button id="lang" class="btn btn-ghost btn-sm px-2 shrink-0">FI</button>
      <span id="login" class="shrink-0"></span>
    </div>
    <div id="search-row" class="max-w-5xl mx-auto px-4 pb-2" hidden>
      <input id="search" class="input input-bordered input-sm w-full max-w-md" placeholder="Search" />
    </div>
  </header>

  <main class="flex-1 w-full max-w-5xl mx-auto p-4">
    <div id="notice" class="alert mb-4" hidden></div>
    <div id="grid" class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4"></div>
    <div id="empty" class="text-center opacity-60 py-16" hidden></div>
  </main>

  <!-- The bottom strip belongs to the node's own marks. Without the reserve the "Updated" date sat
       under the badge on a phone and under it again at 1280, where the badge is far wider. -->
  <footer class="bg-base-200 mt-8 px-4 py-6 text-sm chrome-clear">
    <div class="max-w-5xl mx-auto flex flex-wrap gap-4 items-center">
      <button data-page="delivery" class="btn btn-ghost px-2 page-link" hidden></button>
      <button data-page="terms" class="btn btn-ghost px-2 page-link" hidden></button>
      <button data-page="privacy" class="btn btn-ghost px-2 page-link" hidden></button>
      <button id="contact-btn" class="btn btn-ghost px-2" hidden></button>
      <span id="updated" class="opacity-60 ml-auto"></span>
    </div>
  </footer>

  <!-- One overlay, three uses: an item, a policy page, the contact form. -->
  <div id="overlay" class="fixed inset-0 bg-black/60 z-50 items-center justify-center p-4" style="display:none">
    <div class="card bg-base-200 max-w-lg w-full max-h-[90vh] overflow-y-auto">
      <div id="overlay-body" class="card-body gap-3"></div>
    </div>
  </div>

  <script src="/v1/libs/aimeat-auth.js"></script>
  <script src="/v1/libs/aimeat-data.js"></script>
  <!-- The policy pages are markdown, written by a person or by their agent. Rendered as plain text
       the reader sees "# Ehdot" with the hash still on it. This lib is the node's own safe renderer
       (no innerHTML, hrefs sanitised), which matters because the text is not always hand-written. -->
  <script src="/v1/libs/aimeat-markdown.js"></script>
  <script src="/v1/libs/aimeat-intake.js"></script>
  <script src="/v1/cortex/businesslauncher-shop/libs/businesslauncher-shop.js"></script>
  <script>
  (function () {
    'use strict';

    var T = {
      en: {
        shop: 'Shop', search: 'Search', empty: 'The shop has no products yet.',
        left: 'left', soldOut: 'Sold out', hold: 'Hold during payment',
        holding: 'Held for you', signIn: 'Sign in and hold', signingIn: 'Opening sign-in…', close: 'Close',
        contact: 'Get in touch', send: 'Send', sent: 'Thank you. We will be in touch.',
        name: 'Your name', email: 'Your email', message: 'What would you like to ask?',
        delivery: 'Delivery', terms: 'Terms', privacy: 'Privacy',
        writtenBy: 'Written by', updated: 'Updated', offline: 'This shop is not set up yet.',
        holdFailed: 'This could not be held for you. Try again in a moment.',
        err_NOT_SIGNED_IN: 'You are not signed in any more. Sign in and try again.',
        err_SKU_REQUIRED: 'This product has no product code, so it cannot be held. Please tell the shop.',
        err_NOTHING_STOCKED: 'The shop has not entered its stock yet, so nothing can be held.',
        err_NOT_ENOUGH_LEFT: 'There are not enough of these left. Left now: {left}.',
        err_EXPIRY_PAST: 'The hold would already have ended. Check the clock on your device and try again.',
        err_INVENTORY_BUSY: 'Many people are buying right now. Try again.',
        err_TOO_MANY_HOLDS: 'You already have {max} open holds in this shop. You can make a new one when one of them ends.',
      },
      fi: {
        shop: 'Kauppa', search: 'Hae', empty: 'Kaupassa ei ole vielä myytäviä tuotteita.',
        left: 'jäljellä', soldOut: 'Loppu', hold: 'Varaa maksun ajaksi',
        holding: 'Varattu sinulle', signIn: 'Kirjaudu ja varaa', signingIn: 'Avataan kirjautuminen…', close: 'Sulje',
        contact: 'Ota yhteyttä', send: 'Lähetä', sent: 'Kiitos. Palaamme asiaan.',
        name: 'Nimesi', email: 'Sähköpostisi', message: 'Mitä haluaisit kysyä?',
        delivery: 'Toimitusehdot', terms: 'Ehdot', privacy: 'Tietosuoja',
        writtenBy: 'Kirjoittanut', updated: 'Päivitetty', offline: 'Tätä kauppaa ei ole vielä otettu käyttöön.',
        holdFailed: 'Varaus ei onnistunut. Yritä hetken päästä uudelleen.',
        err_NOT_SIGNED_IN: 'Et ole enää kirjautunut sisään. Kirjaudu ja yritä uudelleen.',
        err_SKU_REQUIRED: 'Tuotteella ei ole tuotekoodia, joten sitä ei voi varata. Kerro tästä kauppiaalle.',
        err_NOTHING_STOCKED: 'Kauppa ei ole vielä merkinnyt varastosaldoja, joten mitään ei voi varata.',
        err_NOT_ENOUGH_LEFT: 'Tuotetta ei ole tarpeeksi jäljellä. Jäljellä nyt: {left}.',
        err_EXPIRY_PAST: 'Varaus olisi jo päättynyt. Tarkista laitteesi kellonaika ja yritä uudelleen.',
        err_INVENTORY_BUSY: 'Moni on juuri nyt ostamassa. Yritä uudelleen.',
        err_TOO_MANY_HOLDS: 'Sinulla on jo {max} avointa varausta tässä kaupassa. Voit tehdä uuden, kun jokin niistä päättyy.',
      },
      es: {
        shop: 'Tienda', search: 'Buscar', empty: 'La tienda todavía no tiene productos.',
        left: 'disponibles', soldOut: 'Agotado', hold: 'Reservar durante el pago',
        holding: 'Reservado para ti', signIn: 'Iniciar sesión y reservar', signingIn: 'Abriendo el inicio de sesión…', close: 'Cerrar',
        contact: 'Contacto', send: 'Enviar', sent: 'Gracias. Te responderemos pronto.',
        name: 'Tu nombre', email: 'Tu correo electrónico', message: '¿Qué quieres preguntar?',
        delivery: 'Entrega', terms: 'Términos', privacy: 'Privacidad',
        writtenBy: 'Escrito por', updated: 'Actualizado', offline: 'Esta tienda todavía no está configurada.',
        holdFailed: 'No se pudo hacer la reserva. Inténtalo de nuevo en un momento.',
        err_NOT_SIGNED_IN: 'Tu sesión ya no está iniciada. Inicia sesión e inténtalo de nuevo.',
        err_SKU_REQUIRED: 'Este producto no tiene código, así que no se puede reservar. Avísale a la tienda.',
        err_NOTHING_STOCKED: 'La tienda todavía no indicó sus existencias, así que no se puede reservar nada.',
        err_NOT_ENOUGH_LEFT: 'No quedan suficientes unidades. Disponibles ahora: {left}.',
        err_EXPIRY_PAST: 'La reserva ya habría terminado. Revisa la hora de tu dispositivo e inténtalo de nuevo.',
        err_INVENTORY_BUSY: 'Muchas personas están comprando en este momento. Inténtalo de nuevo.',
        err_TOO_MANY_HOLDS: 'Ya tienes {max} reservas abiertas en esta tienda. Podrás hacer otra cuando termine una.',
      },
    };
    var LANGS = ['en', 'fi', 'es'];
    var lang = (navigator.language || 'en').slice(0, 2);
    if (LANGS.indexOf(lang) === -1) lang = 'en';
    /** The language the button changes to: the next of the three. */
    function nextLang() { return LANGS[(LANGS.indexOf(lang) + 1) % LANGS.length]; }
    function t(k, v) {
      var s = (T[lang] && T[lang][k]) || T.en[k] || k;
      return s.replace(/\\{(\\w+)\\}/g, function (m, n) { return v && v[n] != null ? String(v[n]) : m; });
    }
    /** Why the shop said no, in the page's language. The shop's own \`error\` is English and written
     *  for an AI, so it is never shown: a code without words here, or no code, gets the general text. */
    function refusal(res, general) {
      var k = 'err_' + ((res && res.code) || '');
      return T.en[k] ? t(k, res) : t(general);
    }

    var session = null, shop = null, cat = null, avail = {}, pages = null, items = [];
    var $ = function (id) { return document.getElementById(id); };
    // For text and for an attribute: innerHTML leaves quotation marks as they are, and one would end the attribute.
    function esc(s) { var d = document.createElement('div'); d.textContent = s == null ? '' : String(s); return d.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
    function money(n, currency) {
      if (n == null || isNaN(Number(n))) return '';
      return (Number(n) / 100).toFixed(2) + ' ' + (currency || '');
    }

    function openOverlay(html) { $('overlay-body').innerHTML = html; $('overlay').style.display = 'flex'; }
    function closeOverlay() { $('overlay').style.display = 'none'; }
    $('overlay').onclick = function (e) { if (e.target === $('overlay')) closeOverlay(); };

    function unitsFor(sku) { var n = avail && avail[sku]; return typeof n === 'number' ? n : null; }

    // A shop whose photos are not taken yet is not a broken shop, and a grid of grey boxes with a dot
    // in them says it is. The product's own initials are always there and read as a choice.
    function monogram(name) {
      // Words that start with a digit are sizes and counts, not names: "Paahtopavut 500 g" gave "P5",
      // which reads as a product code rather than as initials.
      var parts = String(name || '').trim().split(/\\s+/).filter(function (w) { return /^[^\\W\\d_]/.test(w); });
      if (!parts.length) return '';
      return (parts[0].charAt(0) + (parts[1] ? parts[1].charAt(0) : '')).toUpperCase();
    }

    function render() {
      // A search box over nothing is furniture. It appears when there is something to search.
      $('search-row').hidden = items.length === 0;
      var q = $('search').value.toLowerCase().trim();
      var shown = items.filter(function (it) {
        if (!q) return true;
        return ((it.name || '') + ' ' + (it.description || '')).toLowerCase().indexOf(q) !== -1;
      });
      $('empty').hidden = shown.length > 0;
      $('empty').textContent = cat ? t('empty') : t('offline');
      var grid = $('grid');
      grid.innerHTML = '';
      shown.forEach(function (it) {
        var left = unitsFor(it.sku);
        var card = document.createElement('div');
        card.className = 'card bg-base-200 shadow cursor-pointer hover:ring-2 hover:ring-primary transition';
        card.innerHTML =
          (it.image
            ? '<figure class="aspect-square overflow-hidden"><img src="' + esc(it.image) + '" alt="" class="w-full h-full object-cover" /></figure>'
            : '<figure class="aspect-square bg-base-300 flex items-center justify-center text-4xl font-bold opacity-30">' + esc(monogram(it.name)) + '</figure>') +
          '<div class="card-body p-3 gap-1">' +
          '<h3 class="font-semibold text-sm truncate">' + esc(it.name) + '</h3>' +
          '<div class="text-primary font-bold text-sm">' + esc(money(it.priceMinor, cat && cat.currency)) + '</div>' +
          '<div class="text-xs opacity-70">' + (left === null ? '' : (left > 0 ? left + ' ' + t('left') : t('soldOut'))) + '</div>' +
          '</div>';
        card.onclick = function () { openItem(it); };
        grid.appendChild(card);
      });
    }

    function openItem(it) {
      var left = unitsFor(it.sku);
      var canHold = left === null || left > 0;
      openOverlay(
        (it.image ? '<img src="' + esc(it.image) + '" alt="" class="rounded-lg w-full object-contain max-h-72" />' : '') +
        '<h2 class="text-xl font-bold">' + esc(it.name) + '</h2>' +
        '<div class="text-primary font-bold text-lg">' + esc(money(it.priceMinor, cat && cat.currency)) + '</div>' +
        '<p class="whitespace-pre-wrap opacity-90">' + esc(it.description || '') + '</p>' +
        '<div id="item-left" class="text-sm opacity-70">' + (left === null ? '' : (left > 0 ? left + ' ' + t('left') : t('soldOut'))) + '</div>' +
        '<div id="hold-msg" class="text-sm"></div>' +
        '<div class="flex gap-2 justify-end pt-2">' +
        '<button id="ov-close" class="btn btn-ghost px-4">' + esc(t('close')) + '</button>' +
        (canHold ? '<button id="ov-hold" class="btn btn-primary px-4">' + esc(session ? t('hold') : t('signIn')) + '</button>' : '') +
        '</div>'
      );
      $('ov-close').onclick = closeOverlay;
      if (canHold) {
        $('ov-hold').onclick = function () { takeHold(it); };
      }
    }

    async function takeHold(it) {
      var msg = $('hold-msg');
      if (!session) {
        // AIMEAT.auth.signIn() is the interactive sign-in: the silent bridge first and then the
        // consent popup on an app origin, the sign-in modal anywhere else. This click is the user
        // gesture the popup needs. AIMEAT.auth.login() would only restore a session that already
        // exists. The 'login' handler in boot() repaints once the visitor is in. A node too old to
        // have signIn gets the pill's own button pressed, as before.
        msg.className = 'text-sm opacity-70';
        msg.textContent = t('signingIn');
        if (AIMEAT.auth.signIn) {
          AIMEAT.auth.signIn().catch(function () { return null; });
        } else {
          var pill = document.getElementById('aimeat-login-btn');
          if (pill) { pill.click(); } else if (AIMEAT.auth.showLoginModal) { AIMEAT.auth.showLoginModal(); }
        }
        return;
      }
      $('ov-hold').disabled = true;
      var res = await AIMEAT.shop.reserve(session, { sku: it.sku, qty: 1, minutes: 15 })
        .catch(function (err) { return { ok: false, error: String(err && err.message || err) }; });
      if (res && res.ok) {
        msg.className = 'text-sm text-success';
        // The reservation id is for the shop, not for the buyer. What a buyer needs to know is how
        // long the thing is theirs.
        msg.textContent = t('holding');
        // The shelf moved, so the page should say so rather than keep the number it opened with —
        // in the panel they are looking at as well as on the cards behind it.
        await loadAvailability();
        var leftNow = unitsFor(it.sku);
        var leftEl = $('item-left');
        if (leftEl) leftEl.textContent = leftNow === null ? '' : (leftNow > 0 ? leftNow + ' ' + t('left') : t('soldOut'));
        render();
      } else {
        msg.className = 'text-sm text-error';
        msg.textContent = refusal(res, 'holdFailed');
        $('ov-hold').disabled = false;
      }
    }

    function openPage(name) {
      var page = pages && pages[name];
      if (!page) return;
      openOverlay(
        '<h2 class="text-xl font-bold">' + esc(page.title || name) + '</h2>' +
        '<div id="page-body" class="opacity-90"></div>' +
        '<div class="text-xs opacity-60 pt-2">' + esc(t('writtenBy')) + ': ' + esc(page.writtenBy || '') + '</div>' +
        '<div class="flex justify-end pt-2"><button id="ov-close" class="btn btn-ghost px-4">' + esc(t('close')) + '</button></div>'
      );
      // Rendered, not printed: a reader should not see the markdown syntax. Falls back to plain
      // text if the lib did not load, because unreadable prose beats a blank page.
      if (window.AIMEAT && AIMEAT.md && AIMEAT.md.render) {
        AIMEAT.md.render(page.markdown, '#page-body');
      } else {
        $('page-body').className = 'opacity-90 whitespace-pre-wrap';
        $('page-body').textContent = page.markdown;
      }
      $('ov-close').onclick = closeOverlay;
    }

    function openContact() {
      var form = shop && shop.contact;
      if (!form) return;
      openOverlay(
        '<h2 class="text-xl font-bold">' + esc(t('contact')) + '</h2>' +
        '<input id="c-name" class="input input-bordered" placeholder="' + esc(t('name')) + '" />' +
        '<input id="c-email" type="email" class="input input-bordered" placeholder="' + esc(t('email')) + '" />' +
        '<textarea id="c-msg" rows="4" class="textarea textarea-bordered" placeholder="' + esc(t('message')) + '"></textarea>' +
        '<div id="c-result" class="text-sm"></div>' +
        '<div class="flex gap-2 justify-end pt-2">' +
        '<button id="ov-close" class="btn btn-ghost px-4">' + esc(t('close')) + '</button>' +
        '<button id="c-send" class="btn btn-primary px-4">' + esc(t('send')) + '</button></div>'
      );
      $('ov-close').onclick = closeOverlay;
      $('c-send').onclick = async function () {
        $('c-send').disabled = true;
        try {
          // Public Intake is the ONE anonymous-write path on this node, and the submission lands as
          // a record owned by the shop rather than by whoever filled the form in.
          await AIMEAT.intake.submit(form.org, form.ws, form.formId, {
            name: $('c-name').value, email: $('c-email').value, message: $('c-msg').value,
          });
          $('c-result').className = 'text-sm text-success';
          $('c-result').textContent = t('sent');
        } catch (err) {
          $('c-result').className = 'text-sm text-error';
          $('c-result').textContent = String(err && err.message || err);
          $('c-send').disabled = false;
        }
      };
    }

    async function loadAvailability() {
      var a = await AIMEAT.shop.availability();
      avail = (a && a.units) || {};
    }

    async function boot() {
      $('lang').textContent = nextLang().toUpperCase();
      $('lang').onclick = function () { lang = nextLang(); paint(); };
      $('search').oninput = render;

      shop = await AIMEAT.shop.shop();
      var meta = shop;
      if (meta && meta.name) $('shop-name').textContent = meta.name;

      cat = await AIMEAT.shop.catalog();
      items = (cat && Array.isArray(cat.items)) ? cat.items : [];
      pages = await AIMEAT.shop.pages();
      await loadAvailability();

      // The sign-in control, on the first screen a visitor sees. Without it the page can only TELL
      // somebody to sign in and give them nothing to press: the app-origin bridge restores a
      // session silently when there is one, and the interactive path needs a real click.
      AIMEAT.auth.mountLoginButton('#login', { compact: true });

      // A session may already exist (the app-origin bridge). Not having one is normal and costs
      // the visitor nothing until they reach for a hold.
      try { session = await AIMEAT.auth.login(); } catch (err) { session = null; }
      AIMEAT.auth.on('login', function (s) { session = s; paint(); });

      paint();
    }

    function paint() {
      document.documentElement.lang = lang;
      $('lang').textContent = nextLang().toUpperCase();
      $('search').placeholder = t('search');
      if (!(shop && shop.name)) $('shop-name').textContent = t('shop');
      $('updated').textContent = cat && cat.updated ? t('updated') + ' ' + String(cat.updated).slice(0, 10) : '';
      Array.prototype.forEach.call(document.querySelectorAll('.page-link'), function (btn) {
        var name = btn.getAttribute('data-page');
        var has = !!(pages && pages[name]);
        btn.hidden = !has;
        if (has) { btn.textContent = t(name); btn.onclick = function () { openPage(name); }; }
      });
      var contactBtn = $('contact-btn');
      // Where an enquiry goes is a property of the SHOP, not of a product list: a shop can take
      // enquiries before it has anything to sell, and republishing a catalogue must not silently
      // change the address a message is sent to.
      contactBtn.hidden = !(shop && shop.contact);
      contactBtn.textContent = t('contact');
      contactBtn.onclick = openContact;
      render();
    }

    boot();
  })();
  </script>
</body>
</html>
`;
