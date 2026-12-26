/**
 * @file digital-signage-package.ts
 * @description Installable package for "digital-signage" — the AGENT-FACED digital signage system
 *   (Template 3, documents edition). Installing it from Profile > Packages registers a per-instance
 *   copy of BOTH apps (admin + kiosk); the owner launches the admin and configures WHICH organism +
 *   workspace it manages (the admin guides creating a private one if none exists). Content lives as
 *   shared workspace DOCUMENTS (one screen = one public document), edited identically by the app and
 *   by any MCP agent, and read by the kiosk with no login. Nothing is seeded into the installer's
 *   memory — signage data lives in the owner's OWN organism (per-user isolation).
 *
 *   GENERATED FILE — do not edit by hand. Edit the sources packages/digital-signage/*.html and re-run
 *   `node packages/build-digital-signage-pkg.mjs`.
 * @version-history
 *   v2.1.0 - 2026-12-26 - The kiosk shows HTML that is not plain markup in a closed frame; the admin page
 *     gives out the address of its own kiosk and asks before it opens a workspace of another account.
 *   v2.0.1 - 2026-12-26 - Text from a record is escaped for attributes too.
 *   v2.0.0 — 2026-07-11 — Rebuilt from the legacy memory-key package to the agent-faced document model
 *     (TARGET-029). Two apps, no CSM/memory/cortex seeding, per-user organism.
 */
import type { ExamplePackageDef } from './example-packages.js';
import { WORKSPACE_CHOICE } from './package-workspace-choice.js';

const APP_ADMIN = `<!-- AIMEAT App Manifest
name: Signage Admin
version: 2.2.0
description: Manage digital signage screens — same public workspace documents an agent edits (Template 3)
entry: index.html
-->
<!--
  @file app-signage-admin.html
  @description The HUMAN face of the agent-faced digital signage app (Template 3, documents edition).
    A screen is ONE workspace document (space "screen", doc id = human-readable slug) whose body is a
    JSON payload { config, views, announcement }. This app lets the owner create/edit screens, mark them
    public (PUT /workspace/share), copy the no-login kiosk URL, and copy the AGENT PROMPT that lets any
    MCP agent edit the SAME documents. There is no signage-specific backend: both faces write the same
    workspace documents through the workspace's own membership/contributor/publish gate.
    Per-user isolation: each owner runs signage in THEIR OWN organism + workspace. The app cannot create
    the organism (role 'app' can't) — a prompt-driven setup step guides the owner/agent to provision it.
  @structure boot -> start -> (setup guide | pickWorkspace) -> manageScreens -> editScreen
  @usage published app; launch with #aimeat-ws=<org>/<ws> or pick a workspace.
  @version-history
    v2.1.1 - 2026-12-26 - Text from a record is escaped for attributes too.
    v2.0.0 — 2026-07-11 — Rewritten from the memory-key admin panel to the workspace-document,
      agent-faced model (per-user org, public kiosk document, generated agent prompt + setup prompt).
    v2.1.0 - 2026-12-23 - The page in English, Finnish and Spanish, with a language button; the kiosk
      URL carries the language. The two AI prompts stay English.
    v2.2.0 - 2026-12-26 - The page declares the permissions it uses, so a new installation opens its
      workspace. The rotation time is a number. The kiosk address is the one of the kiosk installed
      with this page, or of the account's own signage-kiosk.html. A workspace that another account
      made is opened after one question, and the answer is remembered.
-->
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <!-- The memory words are for one record: the workspaces of other accounts that this person said yes to. -->
  <meta name="aimeat-scopes" content="memory:read memory:write organism:read organism:write">
  <title>Signage Admin</title>
  <link href="/lib/daisyui@5.css" rel="stylesheet" type="text/css" />
  <link href="/lib/aimeat-daisyui-bridge.css" rel="stylesheet" type="text/css" />
  <script src="/lib/tailwindcss@4.js"></script>
</head>
<body class="bg-base-100 min-h-screen flex flex-col">
  <nav class="navbar bg-base-200 shadow-sm px-4">
    <div class="flex-1"><span class="text-lg font-bold">🖥️ <span id="title">Signage Admin</span></span>
      <span id="ws-name" class="ml-3 text-sm opacity-70"></span></div>
    <div class="flex-none gap-2">
      <button id="agent-prompt" class="btn btn-outline btn-sm" style="display:none">🤖 Copy agent prompt</button>
      <button id="lang" class="btn btn-ghost btn-sm px-2 shrink-0">FI</button>
      <span id="header-auth"></span>
    </div>
  </nav>
  <div id="app" class="flex-1 p-4 max-w-4xl mx-auto w-full"><p id="loading">Loading…</p></div>
  <script>
    'use strict';
    const SPACE = 'screen';           // document space name in the manifest
    const CONTRACT = 'signage';       // manifest objectType contract that marks the signage space
    let CTX = null;                   // { orgId, wsId }
    let NAMESPACE = null;             // the space namespace (e.g. shared.screen)
    let KIOSK = null;                 // the node's address of the kiosk app, or null when there is none

    // ── words: en / fi / es ───────────────────────────────────────────────
    const T = {
      en: {
        title: 'Signage Admin', loading: 'Loading…', signIn: 'Sign in to manage your signage.',
        pick: 'Pick a signage workspace', setupTitle: 'Set up your signage',
        setupText: 'Signage is stored in a space of your own, so no one else can see or edit it. ' +
          'This app cannot create that space for you. Paste the prompt below once into your AI that is connected to AIMEAT (Claude, for example), ' +
          'and it makes your private signage workspace. Then reload this page.',
        copySetup: 'Copy setup prompt', copyAgent: 'Copy agent prompt', copied: 'Copied',
        noSpace: 'This workspace has no signage document space. See the setup prompt in /llms.txt.',
        screens: 'Screens', noScreens: 'No screens yet. Create one below.', view: '1 view', views: '{n} views',
        edit: 'Edit', copyKiosk: 'Copy kiosk URL', makePublic: 'Make public', isPublic: 'Public',
        newScreen: 'New screen', editing: 'Edit: {name}',
        fName: 'Screen name', fNameHint: 'e.g. Lobby', fSlug: 'Readable id (slug)', fSlugHint: 'e.g. lobby',
        fSeconds: 'Rotation seconds', fViews: 'Views', save: 'Save + publish', cancel: 'Cancel',
        notJson: 'Views must be a JSON array.', screen: 'Screen', saving: 'Saving…', saved: 'Saved + published (public).',
        saveFailed: 'Save failed: {why}', needRights: 'You need contributor rights on this workspace.',
        noKiosk: 'The kiosk page for this page was not found. Install the Digital Signage package again, or publish the Signage Kiosk page under the name signage-kiosk.html.',
        wsTitle: 'Open a workspace that another account made?',
        wsText: 'The workspace {place} was made by {who}. What you add is saved there, and {who} can read and change it. Open it only if you share these screens.',
        wsYes: 'Yes, open it', wsYesHint: 'You are asked this once.', wsNo: 'No, set up my own', wsNoHint: 'That workspace stays as it is.',
        wsMadeBy: 'made by {who}', wsOther: 'another account',
      },
      fi: {
        title: 'Infonäyttöjen hallinta', loading: 'Ladataan…', signIn: 'Kirjaudu sisään, niin voit hallita infonäyttöjäsi.',
        pick: 'Valitse infonäyttöjen työtila', setupTitle: 'Ota infonäytöt käyttöön',
        setupText: 'Näyttöjen sisältö tallennetaan omaan tilaasi, joten kukaan muu ei voi nähdä tai muokata sitä. ' +
          'Tämä sovellus ei voi luoda tilaa puolestasi. Liitä alla oleva ohje kerran tekoälyyn, joka on yhdistetty AIMEATiin (esimerkiksi Claude), ' +
          'niin se tekee sinulle yksityisen työtilan. Lataa sitten tämä sivu uudelleen.',
        copySetup: 'Kopioi käyttöönotto-ohje', copyAgent: 'Kopioi ohje tekoälylle', copied: 'Kopioitu',
        noSpace: 'Tässä työtilassa ei ole paikkaa infonäyttöjen dokumenteille. Käyttöönotto-ohje on osoitteessa /llms.txt.',
        screens: 'Näytöt', noScreens: 'Näyttöjä ei vielä ole. Luo ensimmäinen alta.', view: '1 näkymä', views: '{n} näkymää',
        edit: 'Muokkaa', copyKiosk: 'Kopioi näytön osoite', makePublic: 'Tee julkiseksi', isPublic: 'Julkinen',
        newScreen: 'Uusi näyttö', editing: 'Muokkaa: {name}',
        fName: 'Näytön nimi', fNameHint: 'esim. Aula', fSlug: 'Tunnus osoitteessa', fSlugHint: 'esim. aula',
        fSeconds: 'Näkymä vaihtuu (sekuntia)', fViews: 'Näkymät', save: 'Tallenna ja julkaise', cancel: 'Peruuta',
        notJson: 'Näkymien pitää olla JSON-taulukko.', screen: 'Näyttö', saving: 'Tallennetaan…', saved: 'Tallennettu ja julkaistu. Näyttö on julkinen.',
        saveFailed: 'Tallennus epäonnistui: {why}', needRights: 'Tarvitset muokkausoikeuden tähän työtilaan.',
        noKiosk: 'Tämän sivun näyttösivua ei löytynyt. Asenna Digital Signage -paketti uudelleen tai julkaise Signage Kiosk -sivu nimellä signage-kiosk.html.',
        wsTitle: 'Avataanko toisen tilin tekemä työtila?',
        wsText: 'Työtilan {place} on tehnyt {who}. Kun lisäät jotain, se tallentuu sinne, ja {who} voi lukea ja muuttaa sitä. Avaa työtila vain, jos näytöt ovat teille yhteisiä.',
        wsYes: 'Kyllä, avaa se', wsYesHint: 'Tätä kysytään sinulta kerran.', wsNo: 'Ei, teen oman', wsNoHint: 'Tämä työtila jää ennalleen.',
        wsMadeBy: 'tekijä {who}', wsOther: 'toinen tili',
      },
      es: {
        title: 'Administración de pantallas', loading: 'Cargando…', signIn: 'Inicia sesión para administrar tus pantallas.',
        pick: 'Elige un espacio de trabajo de pantallas', setupTitle: 'Configura tus pantallas',
        setupText: 'El contenido de las pantallas se guarda en un espacio tuyo, así que nadie más puede verlo ni editarlo. ' +
          'Esta aplicación no puede crear ese espacio por ti. Pega una vez las instrucciones de abajo en tu IA conectada a AIMEAT (por ejemplo, Claude) ' +
          'y ella creará tu espacio de trabajo privado. Después vuelve a cargar esta página.',
        copySetup: 'Copiar instrucciones de configuración', copyAgent: 'Copiar instrucciones para la IA', copied: 'Copiado',
        noSpace: 'Este espacio de trabajo no tiene un lugar para los documentos de las pantallas. Consulta las instrucciones de configuración en /llms.txt.',
        screens: 'Pantallas', noScreens: 'Todavía no hay pantallas. Crea una abajo.', view: '1 vista', views: '{n} vistas',
        edit: 'Editar', copyKiosk: 'Copiar dirección de la pantalla', makePublic: 'Hacer pública', isPublic: 'Pública',
        newScreen: 'Nueva pantalla', editing: 'Editar: {name}',
        fName: 'Nombre de la pantalla', fNameHint: 'p. ej., Recepción', fSlug: 'Identificador en la dirección', fSlugHint: 'p. ej., recepcion',
        fSeconds: 'Segundos por vista', fViews: 'Vistas', save: 'Guardar y publicar', cancel: 'Cancelar',
        notJson: 'Las vistas deben ser una lista JSON.', screen: 'Pantalla', saving: 'Guardando…', saved: 'Guardada y publicada. La pantalla es pública.',
        saveFailed: 'No se pudo guardar: {why}', needRights: 'Necesitas permiso para editar en este espacio de trabajo.',
        noKiosk: 'No se encontró la página de pantalla de esta página. Instala de nuevo el paquete Digital Signage o publica la página Signage Kiosk con el nombre signage-kiosk.html.',
        wsTitle: '¿Abrir un espacio de trabajo que creó otra cuenta?',
        wsText: 'El espacio de trabajo {place} lo creó {who}. Lo que agregues se guarda allí, y {who} puede leerlo y cambiarlo. Ábrelo solo si comparten estas pantallas.',
        wsYes: 'Sí, abrirlo', wsYesHint: 'Se te pregunta una sola vez.', wsNo: 'No, crear el mío', wsNoHint: 'Ese espacio de trabajo queda como está.',
        wsMadeBy: 'creado por {who}', wsOther: 'otra cuenta',
      },
    };
    const LANGS = Object.keys(T);
    let lang = (navigator.language || 'en').slice(0, 2);
    if (!LANGS.includes(lang)) lang = 'en';
    const nextLang = () => LANGS[(LANGS.indexOf(lang) + 1) % LANGS.length];
    function t(k, v) { return T[lang][k].replace(/\\{(\\w+)\\}/g, (m, n) => (v && v[n] != null ? String(v[n]) : m)); }
    let redraw = null;                // draws the page on show again, in the language chosen now
    function show(draw) { redraw = draw; draw(); }
    function words() {
      document.documentElement.lang = lang;
      document.title = document.getElementById('title').textContent = t('title');
      document.getElementById('agent-prompt').textContent = '🤖 ' + t('copyAgent');
      document.getElementById('lang').textContent = nextLang().toUpperCase();
      const loading = document.getElementById('loading');
      if (loading) loading.textContent = t('loading');
    }
    document.getElementById('lang').onclick = () => { lang = nextLang(); words(); if (redraw) redraw(); };

    const $app = () => document.getElementById('app');
    function loadScript(src) { return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); }); }
    // For text and for an attribute: innerHTML leaves quotation marks as they are, and one would end the attribute.
    function esc(s) { const d = document.createElement('div'); d.textContent = String(s ?? ''); return d.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
    function slugify(s) { return String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || ('screen-' + Date.now()); }

${WORKSPACE_CHOICE}    const WS_KEY = 'digital-signage';   // the person's answers are at digital-signage.workspace in their memory

    async function boot() {
      await loadScript('/v1/libs/aimeat-auth.js');
      await loadScript('/v1/libs/aimeat-organism.js');
      AIMEAT.auth.mountLoginButton('#header-auth', { onLogin: start, onLogout: () => location.reload() });
      let started = false;
      const startOnce = () => { if (!started) { started = true; start(); } };
      AIMEAT.auth.on('login', startOnce);
      const session = await AIMEAT.auth.login();
      if (session) startOnce(); else if (!started) show(() => { $app().innerHTML = '<p class="opacity-70">' + esc(t('signIn')) + '</p>'; });
    }

    // Find the signage workspace: the one the address names, else any accessible workspace whose
    // manifest declares a document space with contract 'signage'. If none, show the setup guide.
    async function start() {
      const linked = await wsLinked(location.hash);
      return choose(linked ? [linked] : await findSignage());
    }

    const findSignage = () => wsFind((o) => o.contract === CONTRACT && o.mode === 'document');

    async function choose(found) {
      const next = wsNext(found, await wsKept(WS_KEY));
      if (next === 'open') return openWorkspace(found[0].org, found[0].ws);
      show(next === 'none' ? renderSetup : next === 'ask' ? () => renderAsk(found[0]) : () => renderPick(found));
    }

    async function openChosen(c) { await wsKeep(WS_KEY, c); await openWorkspace(c.org, c.ws); }

    // A yes opens it and is remembered; a no goes on to what else there is, or to the setup guide.
    function renderAsk(c) {
      $app().innerHTML = wsQuestion(c);
      document.getElementById('ws-yes').onclick = () => openChosen(c);
      document.getElementById('ws-no').onclick = async () => choose((await findSignage()).filter((x) => x.org !== c.org || x.ws !== c.ws));
    }

    function renderPick(candidates) {
      const el = $app(); el.innerHTML = '<h2 class="text-lg font-bold mb-2">' + esc(t('pick')) + '</h2>';
      for (const c of candidates) {
        const btn = document.createElement('button');
        btn.className = 'btn btn-outline btn-block justify-start mb-2';
        btn.textContent = c.label + wsMadeBy(c);
        btn.onclick = () => openChosen(c);
        el.appendChild(btn);
      }
    }

    // Prompt-driven setup: the app (role 'app') cannot create an organism, so guide the owner/agent.
    function renderSetup() {
      const el = $app();
      el.innerHTML = '<h2 class="text-lg font-bold mb-2">' + esc(t('setupTitle')) + '</h2>' +
        '<p class="opacity-70 mb-3 text-sm">' + esc(t('setupText')) + '</p>' +
        '<div class="mockup-code text-xs whitespace-pre-wrap p-3" id="setup-box"></div>' +
        '<button class="btn btn-primary btn-sm mt-3" id="copy-setup">📋 ' + esc(t('copySetup')) + '</button>';
      document.getElementById('setup-box').textContent = setupPrompt();
      document.getElementById('copy-setup').onclick = async (e) => {
        await navigator.clipboard.writeText(setupPrompt());
        e.target.textContent = '✓ ' + t('copied'); setTimeout(() => { e.target.textContent = '📋 ' + t('copySetup'); }, 1500);
      };
    }

    async function openWorkspace(orgId, wsId) {
      CTX = { orgId, wsId };
      const ws = await AIMEAT.organism.read(orgId, wsId);
      document.getElementById('ws-name').textContent = ws.manifest?.name || wsId;
      const ot = (ws.manifest?.objectTypes || []).find(o => o.contract === CONTRACT && o.mode === 'document')
        || (ws.manifest?.objectTypes || []).find(o => o.mode === 'document');
      if (!ot) { show(() => { $app().innerHTML = '<p>' + esc(t('noSpace')) + '</p>'; }); return; }
      NAMESPACE = ot.namespace;
      const space = ws.spaces.find(s => s.name === ot.name);
      const screens = (space?.items || []).map(i => ({ id: i.id || i.value?.id, value: i.value }))
        .filter(s => s.id);
      // Found before the button is there: a copy that waited for the node after the press is refused by some browsers.
      KIOSK = await findKiosk();
      show(() => renderScreens(screens));
      const btn = document.getElementById('agent-prompt');
      btn.style.display = '';
      btn.onclick = async () => { await navigator.clipboard.writeText(agentPrompt()); btn.textContent = '✓ ' + t('copied'); setTimeout(() => { btn.textContent = '🤖 ' + t('copyAgent'); }, 1500); };
    }

    function renderScreens(screens) {
      const el = $app(); el.innerHTML = '<h2 class="text-lg font-bold mb-3">' + esc(t('screens')) + '</h2>';
      if (screens.length === 0) el.innerHTML += '<p class="opacity-60 text-sm mb-3">' + esc(t('noScreens')) + '</p>';
      for (const s of screens) {
        const payload = parsePayload(s.value?.markdown || '');
        const card = document.createElement('div');
        card.className = 'card bg-base-200 mb-2 p-3';
        card.innerHTML = '<div class="flex items-center justify-between">' +
          '<div><span class="font-semibold">' + esc(s.value?.title || s.id) + '</span>' +
          ' <span class="badge badge-sm ml-2">' + esc(t(payload.views.length === 1 ? 'view' : 'views', { n: payload.views.length })) + '</span>' +
          ' <span class="opacity-50 text-xs ml-2">' + esc(s.id) + '</span></div></div>';
        const row = document.createElement('div'); row.className = 'flex gap-2 mt-2 flex-wrap';
        const bEdit = document.createElement('button'); bEdit.className = 'btn btn-outline btn-xs'; bEdit.textContent = t('edit');
        bEdit.onclick = () => editScreen(s.id, s.value?.title || s.id, payload);
        const bKiosk = document.createElement('button'); bKiosk.className = 'btn btn-ghost btn-xs'; bKiosk.textContent = '📺 ' + t('copyKiosk');
        const note = document.createElement('div'); note.className = 'text-sm text-error mt-2';
        bKiosk.onclick = async () => {
          if (!KIOSK) { note.textContent = t('noKiosk'); return; }
          await navigator.clipboard.writeText(kioskUrl(s.id)); bKiosk.textContent = '✓ ' + t('copied'); setTimeout(() => { bKiosk.textContent = '📺 ' + t('copyKiosk'); }, 1500);
        };
        const bPub = document.createElement('button'); bPub.className = 'btn btn-success btn-xs'; bPub.textContent = t('makePublic');
        bPub.onclick = async () => { await markPublic(s.id); bPub.textContent = '✓ ' + t('isPublic'); };
        row.append(bEdit, bKiosk, bPub); card.appendChild(row); card.appendChild(note);
        el.appendChild(card);
      }
      const add = document.createElement('button'); add.className = 'btn btn-primary btn-sm mt-3'; add.textContent = '+ ' + t('newScreen');
      add.onclick = () => editScreen(null, '', { config: defaultConfig(), views: [], announcement: null });
      el.appendChild(add);
    }

    function defaultConfig() { return { rotationEnabled: true, rotationIntervalSec: 8, theme: 'dark', accentColor: '#1a1a2e' }; }

    // The screen editor: name + config + a simple views list. Views are edited as JSON for power,
    // with add/remove helpers — the same shape an agent writes, so the two faces stay identical.
    function editScreen(docId, title, payload) {
      const el = $app();
      const isNew = !docId;
      // A change of language draws the form again and puts back what was typed.
      redraw = () => {
        const typed = ['f-title', 'f-slug', 'f-interval', 'f-views'].map((id) => [id, document.getElementById(id)?.value]);
        editScreen(docId, title, payload);
        for (const [id, value] of typed) if (value != null) document.getElementById(id).value = value;
      };
      el.innerHTML = '<h2 class="text-lg font-bold mb-3">' + esc(isNew ? t('newScreen') : t('editing', { name: title })) + '</h2>';
      const form = document.createElement('div'); form.className = 'flex flex-col gap-3';
      form.innerHTML =
        '<label class="text-sm">' + esc(t('fName')) + '<input id="f-title" class="input input-bordered w-full mt-1" value="' + esc(title) + '" placeholder="' + esc(t('fNameHint')) + '" /></label>' +
        (isNew ? '<label class="text-sm">' + esc(t('fSlug')) + '<input id="f-slug" class="input input-bordered w-full mt-1" placeholder="' + esc(t('fSlugHint')) + '" /></label>' : '') +
        '<label class="text-sm">' + esc(t('fSeconds')) + '<input id="f-interval" type="number" min="3" class="input input-bordered w-full mt-1" value="' + (Number(payload.config?.rotationIntervalSec) || 8) + '" /></label>' +
        '<label class="text-sm">' + esc(t('fViews')) + ' (JSON: [{ name, type: image|html|url, content, weight, activeFrom, activeUntil }])' +
        '<textarea id="f-views" class="textarea textarea-bordered w-full mt-1 font-mono text-xs" rows="10">' + esc(JSON.stringify(payload.views || [], null, 2)) + '</textarea></label>' +
        '<div class="flex gap-2"><button id="f-save" class="btn btn-primary btn-sm">' + esc(t('save')) + '</button>' +
        '<button id="f-cancel" class="btn btn-ghost btn-sm">' + esc(t('cancel')) + '</button></div>' +
        '<div id="f-msg" class="text-sm"></div>';
      el.appendChild(form);
      document.getElementById('f-cancel').onclick = () => openWorkspace(CTX.orgId, CTX.wsId);
      document.getElementById('f-save').onclick = async () => {
        const msg = document.getElementById('f-msg');
        let views;
        try { views = JSON.parse(document.getElementById('f-views').value || '[]'); if (!Array.isArray(views)) throw 0; }
        catch { msg.className = 'text-sm text-error'; msg.textContent = t('notJson'); return; }
        const name = document.getElementById('f-title').value.trim() || t('screen');
        const id = docId || slugify(document.getElementById('f-slug')?.value || name);
        const config = { ...defaultConfig(), ...(payload.config || {}), rotationIntervalSec: Math.max(3, Number(document.getElementById('f-interval').value) || 8) };
        const body = { config, views, announcement: payload.announcement || null };
        const markdown = '\`\`\`json\\n' + JSON.stringify(body, null, 2) + '\\n\`\`\`';
        msg.className = 'text-sm opacity-70'; msg.textContent = t('saving');
        try {
          const written = await AIMEAT.organism.writeDraft(CTX.orgId, CTX.wsId, NAMESPACE, id, { title: name, markdown });
          const realId = (written && (written.id || written.instanceId)) || id;
          await AIMEAT.organism.publish(CTX.orgId, CTX.wsId, NAMESPACE, realId);
          await markPublic(realId);
          msg.className = 'text-sm text-success'; msg.textContent = t('saved');
          setTimeout(() => openWorkspace(CTX.orgId, CTX.wsId), 700);
        } catch (e) {
          msg.className = 'text-sm text-error';
          msg.textContent = t('saveFailed', { why: e && e.message || 'error' }) + (e && e.code === 'CONSENT_REQUIRED' ? '. ' + t('needRights') : '');
        }
      };
    }

    // Mark one screen document public via the share meta (creator/admin only — server enforces).
    async function markPublic(docId) {
      const session = AIMEAT.auth.getSession();
      await session.fetch('/v1/organisms/' + encodeURIComponent(CTX.orgId) + '/workspace/share?ws=' + encodeURIComponent(CTX.wsId), {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ docs: { [SPACE + '/' + docId]: true } }),
      });
    }

    function parsePayload(markdown) {
      let text = String(markdown || '').trim();
      const fence = /\`\`\`json\\s*([\\s\\S]*?)\`\`\`/i.exec(text);
      if (fence) text = fence[1].trim();
      try { const d = JSON.parse(text); return { config: d.config || defaultConfig(), views: Array.isArray(d.views) ? d.views : [], announcement: d.announcement || null }; }
      catch { return { config: defaultConfig(), views: [], announcement: null }; }
    }

    // The kiosk of THIS admin page. A package installs both apps under one name with two endings; a pair
    // published by hand has the kiosk at signage-kiosk.html of the same account. An app's file name is
    // free for every account, and its short address goes to the first who takes it, so the address given
    // out is the node's own one, which names the account and leads on to the app's short address.
    async function findKiosk() {
      const session = AIMEAT.auth.getSession();
      let self = null;
      try { self = JSON.parse(document.getElementById('aimeat-app-ref').textContent); } catch { return null; }
      if (!self || !self.owner || !self.app_id) return null;
      const pair = String(self.app_id).replace(/-app-admin(\\.html)?$/, '-app-kiosk$1');
      for (const name of [pair !== self.app_id ? pair : null, 'signage-kiosk.html']) {
        if (!name) continue;
        const path = '/v1/apps/' + encodeURIComponent(self.owner) + '/' + encodeURIComponent(name);
        const res = await session.fetch(path + '/config').catch(() => null);
        // A refusal other than "no such app" is an app that asks for a sign-in or a code: it is there.
        if (!res || (res.ok === false && (!res.error || res.error.code === 'NOT_FOUND'))) continue;
        const node = window.__AIMEAT_SDK_CFG__ && window.__AIMEAT_SDK_CFG__.baseUrl;
        return String(node || location.origin).replace(/\\/+$/, '') + path;
      }
      return null;
    }

    function kioskUrl(docId) {
      return KIOSK + '?mode=inline&org=' + encodeURIComponent(CTX.orgId) +
        '&ws=' + encodeURIComponent(CTX.wsId) + '&screen=' + encodeURIComponent(docId) + '&lang=' + lang;
    }

    // The AGENT face is a prompt, not code. Any MCP agent edits the SAME screen documents.
    function agentPrompt() {
      return [
        'You manage digital signage that is stored in an AIMEAT workspace. Use your AIMEAT MCP tools.',
        '',
        'Workspace: organism_id "' + CTX.orgId + '", ws "' + CTX.wsId + '", document space "' + SPACE + '".',
        'A SCREEN is ONE document in that space. Its markdown body is a \`\`\`json fenced payload:',
        '  { "config": { "rotationEnabled": true, "rotationIntervalSec": 8, "theme": "dark", "accentColor": "#1a1a2e" },',
        '    "views": [ { "name": "...", "type": "image|html|url", "content": "<url or HTML>", "weight": 1,',
        '                "activeFrom": "<ISO or omit>", "activeUntil": "<ISO or omit>" } ],',
        '    "announcement": { "body": "...", "priority": "normal|urgent|emergency" } }',
        '',
        'To update a screen:',
        '1. Read it: aimeat_workspace_read { organism_id, ws, ids: ["<screen doc id>"] } (list all with aimeat_workspace_read { organism_id, ws }).',
        '2. Parse the \`\`\`json payload from the document markdown. Change ONLY what was asked (e.g. one view\\'s HTML/content).',
        '3. Write it back: aimeat_workspace_write { organism_id, ws, space: "' + SPACE + '", id: "<screen doc id>",',
        '     value: { title: "<screen name>", markdown: "\`\`\`json\\\\n<the updated payload>\\\\n\`\`\`" } }.',
        '4. Publish: aimeat_workspace_publish { organism_id, ws, namespace: "' + NAMESPACE + '", id: "<screen doc id>" }.',
        '   The published + public document is what the kiosk TV shows. If publish is gated, leave the draft and say so.',
        '',
        'Rules: keep every existing view/field you were not asked to change; the payload MUST stay valid JSON inside the \`\`\`json fence.',
      ].join('\\n');
    }

    // Setup prompt: guides the owner/agent to provision their OWN signage organism + workspace.
    // Gives the EXACT manifest so the agent passes it verbatim (aimeat_workspace_create validates it).
    function setupPrompt() {
      const manifest = {
        manifestVersion: '1.0', id: 'screens', name: 'Screens', kind: 'signage', status: 'active',
        objectTypes: [{
          name: SPACE, schemaRef: 'shared.' + SPACE, namespace: 'shared.' + SPACE,
          backing: 'memory', writeRole: 'member', mode: 'document', contract: CONTRACT,
        }],
      };
      return [
        'Set up a private Digital Signage workspace for me on AIMEAT. Use your AIMEAT MCP tools.',
        '',
        '1. Create an organism I own, name "My Signage", visibility private (aimeat_organism_create).',
        '   It is private to me — no one else can see or edit my signage.',
        '2. In that organism, create a workspace (aimeat_workspace_create) with:',
        '     name: "Screens"',
        '     manifest: ' + JSON.stringify(manifest),
        '3. Grant contributor (read+write) on that workspace to any agent that should edit signage',
        '   (aimeat_workspace_member_grant, role "contributor") — including yourself if you will edit it.',
        '4. Tell me the organism_id and the ws id, so I can open the Signage admin at',
        '   #aimeat-ws=<organism_id>/<ws>.',
        '',
        'Each screen will be one document in the "' + SPACE + '" space; the admin app and you both edit the',
        'SAME documents, and each screen is published publicly so a kiosk TV displays it without logging in.',
      ].join('\\n');
    }

    words();
    boot();
  </script>
</body>
</html>
`;

const APP_KIOSK = `<!-- AIMEAT App Manifest
name: Signage Kiosk
version: 2.2.0
description: Full-screen digital signage display — reads one public screen document, no login
entry: index.html
-->
<!--
  @file app-signage-kiosk.html
  @description The KIOSK face of the agent-faced digital signage app (Template 3, documents edition).
    A screen is ONE public workspace document (space "screen", doc id = human-readable slug). Its
    body carries a JSON payload { config, views:[...] }. This page fetches that document over the
    NO-AUTH public endpoint (GET /v1/organisms/:id/workspace/public/document) and rotates the views
    full-screen. There is NO login and NO signage-specific backend: the editable source of truth is
    the same document the admin app + any MCP agent write via aimeat_workspace_write + publish, marked
    public via PUT /workspace/share. The TV only reads.
  @structure boot() -> load(screen) -> render(payload) -> rotate(); polls for changes.
  @usage  https://<node>/apps/signage-kiosk.html?org=<organismId>&ws=<wsId>&screen=<slug>
          (hash form also works: #org=..&ws=..&screen=..)
  @version-history
    v2.0.0 — 2026-07-11 — Rewritten for the workspace-document model (was memory-key kiosk). Public
      document read, client-side rotation, per-view active window + weight, emergency override.
    v2.0.1 — 2026-09-14 — The poll re-renders only when the screen changed. Every poll used to
      restart the rotation at the first view, so a 30 s poll showed only the first 30 / interval views.
    v2.1.0 - 2026-12-23 - The status texts in English, Finnish and Spanish. The language is the
      address's \`lang\` (the admin app adds it), else the browser's.
    v2.2.0 - 2026-12-26 - An HTML view of plain markup stands in the page as before; any other HTML
      view is shown whole in a closed frame, where its scripts run and cannot reach this page. A web
      page view takes a web address or a data address only.
-->
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Signage</title>
  <style>
    :root { --bg: #101018; --fg: #f5f5fa; --accent: #1a1a2e; --dim: #8a8a9a; }
    * { margin: 0; padding: 0; box-sizing: border-box; }
    html, body { width: 100%; height: 100%; overflow: hidden; background: var(--bg); color: var(--fg);
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
    #stage { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; }
    .view { position: absolute; inset: 0; opacity: 0; transition: opacity .6s ease; display: flex;
      align-items: center; justify-content: center; }
    .view.on { opacity: 1; }
    .view img { max-width: 100%; max-height: 100%; object-fit: contain; }
    .view iframe { width: 100%; height: 100%; border: 0; }
    .view .html { width: 100%; height: 100%; overflow: hidden; }
    #banner { position: fixed; left: 0; right: 0; bottom: 0; background: var(--accent);
      padding: 1.2rem 2rem; font-size: 1.6rem; display: none; }
    #banner.urgent { background: #8a5a10; }
    #banner.emergency { background: #7a1515; display: block; }
    #status { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center;
      flex-direction: column; gap: 1rem; text-align: center; padding: 2rem; }
    #status .muted { color: var(--dim); font-size: 1rem; max-width: 40rem; }
    #clock { position: fixed; top: 1.2rem; right: 1.6rem; font-size: 1.4rem; color: var(--dim); }
  </style>
</head>
<body>
  <div id="stage"></div>
  <div id="clock"></div>
  <div id="banner"></div>
  <div id="status">
    <div style="font-size:2rem" id="status-title">Signage</div>
    <div class="muted" id="status-msg">Loading…</div>
  </div>
  <script>
    'use strict';

    // ── config: which screen to show ──────────────────────────────────────
    function params() {
      const q = new URLSearchParams(location.search);
      const h = new URLSearchParams((location.hash || '').replace(/^#/, ''));
      const get = (k) => q.get(k) || h.get(k) || '';
      return { org: get('org'), ws: get('ws'), screen: get('screen'), lang: get('lang') };
    }
    const CFG = params();

    // ── words: en / fi / es. A TV has nobody to press a language button, so the address decides. ──
    const T = {
      en: {
        title: 'Signage', loading: 'Loading…',
        noViews: 'No active views for this screen.',
        notPublic: 'This screen is not published publicly yet. In the Signage admin, mark it public.',
        failed: 'Could not load the screen ({why}). Check org / ws / screen.',
        noAddress: 'Missing screen address. Open the kiosk URL with ?org=<id>&ws=<ws>&screen=<slug> (copy it from the Signage admin).',
      },
      fi: {
        title: 'Infonäyttö', loading: 'Ladataan…',
        noViews: 'Tällä näytöllä ei ole nyt näytettävää.',
        notPublic: 'Tätä näyttöä ei ole vielä julkaistu. Tee siitä julkinen infonäyttöjen hallinnassa.',
        failed: 'Näyttöä ei voitu ladata ({why}). Tarkista osoitteen kohdat org, ws ja screen.',
        noAddress: 'Näytön osoite puuttuu. Avaa osoite, jossa on ?org=<id>&ws=<ws>&screen=<tunnus>. Voit kopioida sen infonäyttöjen hallinnasta.',
      },
      es: {
        title: 'Pantalla informativa', loading: 'Cargando…',
        noViews: 'Esta pantalla no tiene nada que mostrar ahora.',
        notPublic: 'Esta pantalla todavía no es pública. Hazla pública en la administración de pantallas.',
        failed: 'No se pudo cargar la pantalla ({why}). Revisa org, ws y screen en la dirección.',
        noAddress: 'Falta la dirección de la pantalla. Abre la dirección con ?org=<id>&ws=<ws>&screen=<id> (cópiala desde la administración de pantallas).',
      },
    };
    const lang = [CFG.lang, (navigator.language || '').slice(0, 2)].find((l) => Object.keys(T).includes(l)) || 'en';
    const t = (k) => T[lang][k];
    const POLL_MS = 30000;   // re-fetch the screen document to pick up edits
    const SPACE = 'screen';  // the document space name in the manifest

    const $ = (id) => document.getElementById(id);
    function showStatus(msg) { $('status').style.display = 'flex'; $('status-msg').textContent = msg; }
    function hideStatus() { $('status').style.display = 'none'; }

    // ── fetch the public screen document (NO AUTH) ────────────────────────
    async function fetchScreen() {
      const url = '/v1/organisms/' + encodeURIComponent(CFG.org) + '/workspace/public/document'
        + '?ws=' + encodeURIComponent(CFG.ws) + '&type=' + encodeURIComponent(SPACE)
        + '&id=' + encodeURIComponent(CFG.screen);
      const r = await fetch(url, { headers: { accept: 'application/json' } });
      if (!r.ok) throw new Error(r.status === 404 ? 'not-public' : ('http-' + r.status));
      const body = await r.json();
      const doc = body && body.data && body.data.document;
      if (!doc) throw new Error('no-doc');
      return parsePayload(doc.markdown || '');
    }

    // The screen document body is the JSON payload, optionally wrapped in a \`\`\`json fence.
    function parsePayload(markdown) {
      let text = markdown.trim();
      const fence = /\`\`\`json\\s*([\\s\\S]*?)\`\`\`/i.exec(text);
      if (fence) text = fence[1].trim();
      let data;
      try { data = JSON.parse(text); } catch { return { config: {}, views: [] }; }
      return { config: data.config || {}, views: Array.isArray(data.views) ? data.views : [],
        announcement: data.announcement || null };
    }

    // ── render + rotate ───────────────────────────────────────────────────
    let rotateTimer = null, clockTimer = null;

    function activeViews(views) {
      const now = Date.now();
      const inWindow = (v) => (!v.activeFrom || Date.parse(v.activeFrom) <= now)
        && (!v.activeUntil || Date.parse(v.activeUntil) >= now);
      // weight = how many rotation slots a view gets (min 1).
      const list = [];
      for (const v of views.filter(inWindow)) {
        const w = Math.max(1, Number(v.weight) || 1);
        for (let i = 0; i < w; i++) list.push(v);
      }
      return list;
    }

    // Plain markup: an HTML view made of these alone stands in the page itself. The address names which
    // screen is shown, so anybody can have written the HTML, and this page can be a signed-in app.
    const PLAIN_TAGS = new Set(['div', 'span', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li',
      'table', 'caption', 'colgroup', 'col', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
      'strong', 'em', 'b', 'i', 'small', 'br', 'hr', 'figure', 'figcaption', 'blockquote',
      'section', 'article', 'header', 'footer', 'img', 'a']);
    // No \`id\`: this page finds its own banner, clock and status by theirs.
    const PLAIN_ATTRS = new Set(['class', 'style', 'alt', 'title', 'width', 'height', 'colspan', 'rowspan', 'lang', 'dir']);

    function addressOf(value) { try { return new URL(value, location.href); } catch { return null; } }

    function plainAttribute(tag, name, value) {
      if (PLAIN_ATTRS.has(name)) return true;
      // data-aimeat… are the names of the node's own marks in a served page.
      if (name.startsWith('data-')) return !name.startsWith('data-aimeat');
      const address = (tag === 'img' && name === 'src') || (tag === 'a' && name === 'href') ? addressOf(value) : null;
      if (!address) return false;
      return address.protocol === 'https:' || (tag === 'img' && address.protocol === 'data:' && /^image\\//i.test(address.pathname));
    }

    /** The parsed nodes of an HTML view of plain markup, or null when anything in it is something else.
     *  A document of DOMParser is inert: nothing in it runs or loads. */
    function plainNodes(html) {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      if (doc.head.childNodes.length || [doc.documentElement, doc.head, doc.body].some((el) => el.attributes.length)) return null;
      for (const el of doc.body.querySelectorAll('*')) {
        if (el.namespaceURI !== 'http://www.w3.org/1999/xhtml' || !PLAIN_TAGS.has(el.localName)) return null;
        for (const a of el.attributes) if (!plainAttribute(el.localName, a.name, a.value)) return null;
      }
      return [...doc.body.childNodes];
    }

    /** Any other HTML, whole and unchanged, in a frame without this page's origin: its scripts run, and
     *  reach neither this page nor its sign-in. The frame starts with this page's fonts and colours. */
    function closedFrame(html) {
      const page = getComputedStyle(document.documentElement);
      const vars = ['--bg', '--fg', '--accent', '--dim'].map((n) => n + ': ' + page.getPropertyValue(n).trim() + ';').join(' ');
      const f = document.createElement('iframe');
      f.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups');
      f.setAttribute('allow', 'autoplay *');
      f.srcdoc = '<!DOCTYPE html><style>:root { ' + vars + ' } * { margin: 0; padding: 0; box-sizing: border-box; } '
        + 'html, body { width: 100%; height: 100%; overflow: hidden; color: var(--fg); '
        + 'font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }</style>' + html;
      return f;
    }

    /** A web page in a frame. One of this page's own address gets no origin of its own, or its scripts
     *  could reach this page. An address that is no web page, a script among them, shows nothing. */
    function pageFrame(value) {
      const address = value ? addressOf(value) : null;
      if (!address || !['https:', 'http:', 'data:'].includes(address.protocol)) return null;
      const f = document.createElement('iframe');
      const elsewhere = address.protocol !== 'data:' && address.origin !== location.origin;
      f.setAttribute('sandbox', elsewhere ? 'allow-scripts allow-same-origin' : 'allow-scripts');
      f.src = address.href;
      return f;
    }

    function makeView(v) {
      const el = document.createElement('div');
      el.className = 'view';
      if (v.type === 'image') {
        const img = document.createElement('img'); img.src = v.content || ''; img.alt = v.name || '';
        el.appendChild(img);
      } else if (v.type === 'url') {
        const f = pageFrame(v.content);
        if (f) el.appendChild(f);
      } else { // html
        const html = String(v.content || '');
        const nodes = plainNodes(html);
        if (!nodes) { el.appendChild(closedFrame(html)); return el; }
        const box = document.createElement('div'); box.className = 'html';
        for (const n of nodes) box.appendChild(document.importNode(n, true));
        el.appendChild(box);
      }
      return el;
    }

    function render(payload) {
      hideStatus();
      const cfg = payload.config || {};
      if (cfg.accentColor) document.documentElement.style.setProperty('--accent', cfg.accentColor);
      if (cfg.theme === 'light') { document.documentElement.style.setProperty('--bg', '#f5f5fa');
        document.documentElement.style.setProperty('--fg', '#101018'); }

      // Emergency / priority banner from an optional announcement.
      const banner = $('banner');
      const a = payload.announcement;
      if (a && a.body) { banner.textContent = a.body; banner.className = a.priority || 'normal';
        banner.style.display = (a.priority === 'emergency' || a.priority === 'urgent') ? 'block' : 'none'; }
      else { banner.style.display = 'none'; }

      const stage = $('stage'); stage.innerHTML = '';
      const views = activeViews(payload.views);
      if (views.length === 0) { showStatus(t('noViews')); return; }

      const nodes = views.map(makeView);
      nodes.forEach((n) => stage.appendChild(n));
      let i = 0;
      const interval = Math.max(3, Number(cfg.rotationIntervalSec) || 8) * 1000;
      const step = () => {
        nodes.forEach((n) => n.classList.remove('on'));
        nodes[i % nodes.length].classList.add('on');
        i++;
      };
      clearInterval(rotateTimer);
      step();
      if (cfg.rotationEnabled !== false && nodes.length > 1) rotateTimer = setInterval(step, interval);
    }

    function startClock() {
      clearInterval(clockTimer);
      const tick = () => { $('clock').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); };
      tick(); clockTimer = setInterval(tick, 15000);
    }

    // What the stage shows: the payload plus which views are inside their active window right now.
    // A poll that returns the same signature leaves the stage and the rotation alone; re-rendering
    // restarts the rotation at the first view, so a 30 s poll would show only 30 / interval views.
    function signature(payload) {
      const now = Date.now();
      const active = payload.views.map((v) => (!v.activeFrom || Date.parse(v.activeFrom) <= now)
        && (!v.activeUntil || Date.parse(v.activeUntil) >= now));
      return JSON.stringify(payload) + '|' + active.join(',');
    }

    // ── boot + poll ───────────────────────────────────────────────────────
    let shown = null;  // signature of what the stage shows; null after an error or before the first load

    async function load() {
      try {
        const payload = await fetchScreen();
        const sig = signature(payload);
        if (sig === shown) return;
        render(payload);
        shown = sig;
      } catch (e) {
        shown = null;
        const msg = e && e.message;
        if (msg === 'not-public') showStatus(t('notPublic'));
        else showStatus(t('failed').replace('{why}', () => msg || 'error'));
      }
    }

    function boot() {
      document.documentElement.lang = lang;
      document.title = $('status-title').textContent = t('title');
      $('status-msg').textContent = t('loading');
      if (!CFG.org || !CFG.ws || !CFG.screen) {
        showStatus(t('noAddress'));
        return;
      }
      startClock();
      load();
      setInterval(load, POLL_MS);
    }

    boot();
  </script>
</body>
</html>
`;

export function digitalSignagePackage(): ExamplePackageDef {
  return {
    name: 'digital-signage',
    description: 'Agent-faced digital signage: manage screens from the admin app OR from any AI chat/agent, and display them on a kiosk TV with no login. Each screen is one shared workspace document; content is stored in your own private organism.',
    category: 'iot',
    tags: ['signage', 'kiosk', 'display', 'agent-faced', 'announcements'],
    visibility: 'public',
    components: [
      { id: 'app-admin', type: 'app', label: 'Signage Admin', content: APP_ADMIN, dependencies: [] },
      { id: 'app-kiosk', type: 'app', label: 'Signage Kiosk', content: APP_KIOSK, dependencies: [] },
    ],
    templateListing: {
      title: 'Digital Signage (agent-faced)',
      description: 'Two apps: a Signage Admin to create and edit screens (also editable by any AIMEAT agent — same documents), and a full-screen Kiosk that shows a screen with no login. Each screen is one public workspace document in your own private organism; the admin guides you to create it on first run.',
      category: 'iot',
      tags: ['signage', 'kiosk', 'display', 'agent-faced'],
    },
  };
}
