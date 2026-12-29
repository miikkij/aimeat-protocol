/**
 * @file src/data/app-templates/components.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reusable component-template bodies (snippets + their lib deps) for the
 *   authoring-template registry. Pure data — patterns the AI drops into an app-shell.
 *   {{app}} = the app's memory namespace. Consumed by ../app-templates.ts.
 * @structure COMP_AUTH_GATED · COMP_PRIVATE_STORE · COMP_SHARED_FEED · COMP_AI_ACTION ·
 *   COMP_DATA_TABLE · COMP_SETTINGS · COMP_DATED_ARCHIVE · COMP_IMAGE_UPLOAD ·
 *   COMP_REALTIME_ROOM · COMP_SEARCH · COMP_LIST_DETAIL · COMP_MARKDOWN ·
 *   COMP_MERMAID_DIAGRAM · COMP_THREE_SCENE · COMP_P5_SKETCH · COMP_PIXI_STAGE · COMP_PHASER_ARCADE ·
 *   COMP_FLOW_EDITOR · COMP_PAID_ONCE
 * @version-history
 *   v1.6.4 — 2026-12-29 — COMP_PUBLIC_INTAKE says a field the page adds is taken by defining the form
 *     again with the same form_id, by whoever defined it: the owner in the page, or the agent with
 *     aimeat_intake_form_define (pitfall review 2026-12-29, intake-form-drops-fields-its-list-lacks).
 *   v1.6.3 — 2026-12-26 — COMP_PHASER_ARCADE's leaderboard names the account whose key holds each score
 *     (r.owner_gaii), not the `by` a player wrote; COMP_LEAFLET_MAP gives bindPopup an element with the
 *     label as text, because a string there is HTML (security review portion 69, F-c3bbf57e89, F-695fb1e0db).
 *   v1.6.2 — 2026-12-21 — COMP_THREE_SCENE and COMP_THREE_WORLD_SCENE catch a renderer that has no
 *     WebGL context and write a message into the container instead (mountScene answers null).
 *   v1.6.1 — 2026-12-11 — COMP_P5_SKETCH is on p5 2 (/lib/p5@2.min.js, an async setup, no
 *     preload()) and is the p5v2 pack's demo. COMP_THREE_SCENE and COMP_PHASER_ARCADE stay for
 *     whoever has their id; the template index no longer lists them, because their packs are
 *     deprecated (app-templates.ts, demonstratesOnlyDeprecated).
 *   v1.6.0 — 2026-12-01 — COMP_PAID_ONCE: one thing sold once to a buyer with no account.
 *   v1.5.2 — 2026-10-25 — COMP_MERMAID_DIAGRAM loads Mermaid 12 from /lib/mermaid@12/.
 *   v1.5.1 — 2026-10-16 — COMP_PRIVATE_STORE, COMP_SETTINGS and COMP_PHASER_ARCADE's saveHighScore
 *     say why their "read, change, write the whole value" is safe: AIMEAT.data.get() throws on a
 *     refused read (aimeat-data v1.7.0), so the set() after it never runs, and an app built from them
 *     must not catch that throw into the default. Unit-tested by running them (QA audit F6-03).
 *   v1.5.0 — 2026-10-09 — COMP_REALTIME_ROOM opens the socket with a single-use ticket (POST
 *     /v1/ws/ticket). It opened with no credential, which a node with anonymous mode off refuses (401),
 *     and the alternative an app would reach for was the JWT in the URL (secrets audit 2026-10-09, d3).
 *   v1.4.0 — 2026-10-01 — COMP_PUBLIC_INTAKE shares the app's own page with ?form=<form id>, the
 *     link the kit's intakeAdmin copies and intakeForm reads. It handed out '/f/<org>/<ws>/<form>',
 *     which no route serves, so a link from an app built on it answered 404.
 *   v1.3.0 — 2026-09-13 — COMP_SHARED_FEED and COMP_PHASER_ARCADE's leaderboard read through
 *     AIMEAT.data.discover(). Both called search() as if it read every user's public keys, which it
 *     never did (it reads the caller's own namespaces), and sorted the { results, total } object it
 *     returns, so the feed threw on load and, fixed by hand, showed each visitor only their own posts
 *     (appdev pitfall search-does-not-read-across-users-use-discover). COMP_DATED_ARCHIVE threw the same
 *     way on search()'s object and now lists by key prefix; COMP_SEARCH's server-side line reads
 *     `.results`.
 *   v1.2.0 — 2026-08-29 — COMP_LEAFLET_MAP: the real-map recipe (leaflet pack) with the two
 *     classic traps and the licence attribution written in.
 *   v1.1.0 — 2026-08-01 — TARGET-058 Phase 5: COMP_AI_ACTION discloses. The component every app
 *     copies its AI call from is the highest-leverage place to put the label call.
 *   v1.0.0 — 2026-07-13 — Extracted from src/data/app-templates.ts (max-file-lines)
 *   v1.1.0 — 2026-07-16 — COMP_MERMAID_DIAGRAM + COMP_THREE_SCENE (library-pack demos)
 *   v1.2.0 — 2026-07-16 — COMP_P5_SKETCH + COMP_PIXI_STAGE + COMP_PHASER_ARCADE (Wave 1 packs)
 *   v1.3.0 — 2026-07-16 — COMP_FLOW_EDITOR (aimeat-flow pack demo)
 */

// ── Component templates ──────────────────────────────────────────────
// Reusable blocks (snippets + their lib deps) the AI drops into an app-shell. Not full pages —
// patterns to copy. {{app}} = the app's memory namespace.

export const COMP_AUTH_GATED = `// auth-gated section — show content only to logged-in users (aimeat-auth).
var gate = document.getElementById('members-only');
function applyAuth(s) { if (gate) gate.style.display = (s && s.jwt) ? '' : 'none'; }
AIMEAT.auth.mountLoginButton('#login', {
  onSession: function (s) { applyAuth(s); },   // a restored session, the silent one on an app address, and a sign-in
  onLogout: function () { applyAuth(null); }
});
applyAuth(null);   // hidden until a session arrives`;

export const COMP_PRIVATE_STORE = `// private-store — a per-owner private collection (aimeat-data). Only the owner can read it.
// get() resolves null only when the key does not exist and THROWS when the read was refused, so a
// failed read never reaches set(): keep the await inside the function that writes, never catch it to [].
async function listItems() { return (await AIMEAT.data.get('{{app}}.items')) || []; }
async function addItem(item) {
  var items = await listItems();
  items.push(Object.assign({ id: Date.now() + '', createdAt: new Date().toISOString() }, item));
  await AIMEAT.data.set('{{app}}.items', items, { visibility: 'private' });
  return items;
}
async function removeItem(id) {
  var items = (await listItems()).filter(function (x) { return x.id !== id; });
  await AIMEAT.data.set('{{app}}.items', items, { visibility: 'private' });
  return items;
}`;

export const COMP_SHARED_FEED = `// shared-feed — a public community feed (aimeat-data). Each user writes their OWN public key; everyone signed in reads them all.
async function post(text) {
  var id = Date.now() + '-' + Math.random().toString(36).slice(2, 7);
  await AIMEAT.data.set('{{app}}.feed.' + id,
    { id: id, text: text, by: AIMEAT.auth.getSession().owner, at: new Date().toISOString() },
    { visibility: 'public' });
}
async function loadFeed() {
  // discover(), not search() or list(): those read only YOUR OWN keys, so every visitor would see only
  // their own posts. discover() lists every user's public keys under the prefix with their values, and
  // your own posts come back too, marked mine: true. Test it with TWO accounts.
  // Listing needs a signed-in visitor: return null here and draw a "sign in to see the feed" state.
  if (!AIMEAT.auth.getSession()) return null;
  var rows = await AIMEAT.data.discover('{{app}}.feed.', { limit: 100 }); // max 200 per call; page with offset
  return rows
    .map(function (r) { return Object.assign({}, r.value, { owner: r.owner_gaii, mine: r.mine }); })
    .sort(function (a, b) { return (b.at || '').localeCompare(a.at || ''); });
}`;

export const COMP_PUBLIC_INTAKE = `// public-intake — let ANYONE (not logged in) submit into your workspace: lead / contact / feedback / RSVP / quiz forms.
// Load: <script src="/v1/libs/aimeat-intake.js"></script>
// Every normal write needs auth, so anonymous submissions ONLY work through Public Intake.
// 1) OWNER (once, logged in) defines a form → gets the link to share. The node serves the form's API
//    address (submit_url), not a page, so the link is THIS app's page with ?form=<form id>; the same
//    page reads it back (linkedFormId) and draws the form for a visitor.
async function setupForm(orgId, ws) {
  var r = await AIMEAT.intake.defineForm({
    organism_id: orgId, ws: ws, namespace: 'crm.contacts',       // a schema-locked workspace namespace (records land here)
    form_id: 'contact-us',                                       // omit → node mints an unguessable token (private link)
    allowed_fields: ['nimi', 'email', 'viesti'], required_fields: ['email'],
    defaults: { tila: 'uusi', lahde: 'public-form' },            // server-applied (must be valid schema fields)
    honeypot_field: 'company_url', mode: 'publish',              // 'draft' = you review before it goes live
    title: 'Contact us', fields: [{ key: 'nimi', label: 'Name' }, { key: 'email', label: 'Email' }, { key: 'viesti', label: 'Message', type: 'textarea' }] });
  var page = String(window.location.href).split(/[?#]/)[0];
  return page + '?form=' + encodeURIComponent(r.form_id);       // share this link
}
function linkedFormId() {                                        // the form id a shared link carries, or ''
  return new URLSearchParams(window.location.search).get('form') || '';
}
// 2) PUBLIC form page (NO login): render from the descriptor, then submit anonymously.
//    On load: var formId = linkedFormId(); if (formId) draw the form instead of the owner view.
async function renderAndSubmit(orgId, ws, formId, values) {
  var form = await AIMEAT.intake.getForm(orgId, ws, formId);     // { title, fields, honeypot_field } — draw these
  // Render form.fields + a HIDDEN input named form.honeypot_field (leave it empty), then on submit:
  return await AIMEAT.intake.submit(orgId, ws, formId, values);  // { ok, id } — works with no session
}
// The node honeypot-screens, rate-limits per IP, sets the owner server-side, allow-lists fields, and
// validates against the namespace schema — write only the allowed fields; extras are dropped.
// The submit answer names a dropped field in ignored_fields. When the page gains a field, define the
// form again with the same form_id and the field in allowed_fields (and fields), as the one who defined
// it: the owner from the page as above, or an agent that defined it with the MCP tool
// aimeat_intake_form_define (anyone else gets CONFLICT). The link stays the same.`;

export const COMP_AI_ACTION = `// ai-action — run the user's own LLM on demand (aimeat-ai; load it + aimeat-auth).
// Declare it in the head too: <meta name="aimeat-ai" content="generates=text; discloses=yes; public-interest=no">
var lastProvenance = null;
async function aiSuggest(promptText, outEl, labelSel) {
  if (!(await AIMEAT.ai.isAvailable())) { outEl.value = 'Log in and add an OpenRouter key to enable AI.'; return; }
  try {
    var r = await AIMEAT.ai.complete({ app_id: '{{app}}', prompt: promptText });
    outEl.value = r.content;
    // Say a model wrote it. One call, official EU label, your theme, the reader's language — and
    // nothing at all when no label is owed (the node decides; you pass the object).
    lastProvenance = r.provenance;
    AIMEAT.ai.disclose(r.provenance, { target: labelSel || '#ai-label' });
  }
  catch (e) { outEl.value = 'AI error: ' + (e.message || e); }
}
// Keep the record with the content when you save it:
//   await AIMEAT.data.set(key, AIMEAT.ai.declare(item, lastProvenance));
// Render into an EDITABLE field so the user reviews before saving. Gate the button on isAvailable().
// Put an empty <div id="ai-label"></div> next to the field for the label to land in.`;

export const COMP_DATA_TABLE = `// data-table — sortable / filterable / paginated table (aimeat-ui-viewers cortex).
// Load: <script src="/v1/cortex/aimeat-ui-viewers/libs/aimeat-ui-viewers.js"></script>
AIMEAT.ui.viewers.DataTable({
  target: document.getElementById('table'),
  sortable: true, filterable: true, pageSize: 10,
  columns: [{ key: 'name', label: 'Name' }, { key: 'value', label: 'Value' }],
  rows: yourRows // [{ name: '…', value: … }]
});`;

export const COMP_SETTINGS = `// settings-panel — read/write the app's settings (aimeat-data).
// get() throws when the read was refused (null means "never saved"), so saveSettings() never writes
// the defaults over settings it could not read. Show the error; do not catch it into the defaults.
async function getSettings() { return (await AIMEAT.data.get('{{app}}.settings')) || { /* defaults */ }; }
async function saveSettings(patch) {
  var s = Object.assign(await getSettings(), patch);
  await AIMEAT.data.set('{{app}}.settings', s, { visibility: 'private' });
  return s;
}
// Bind toggles/selects to saveSettings({ key: value }); re-read on load to populate the form.`;

export const COMP_DATED_ARCHIVE = `// dated-archive — show entries by date, newest first (aimeat-data). Keys like {{app}}.YYYY-MM-DD.*
async function loadArchive() {
  var entries = (await AIMEAT.data.list({ prefix: '{{app}}.' })).items; // [{ key, value, updated_at, … }]
  var byDay = {};
  entries.forEach(function (e) { var d = ((e.value && e.value.date) || (e.key || '').split('.')[1] || ''); (byDay[d] = byDay[d] || []).push(e); });
  return Object.keys(byDay).sort().reverse().map(function (d) { return { date: d, items: byDay[d] }; });
}`;

export const COMP_IMAGE_UPLOAD = `// image-upload — upload an image and get an anon-visible URL (aimeat-storage + aimeat-auth).
// Load: <script src="/v1/libs/aimeat-storage.js"></script>
async function uploadImage(file) {
  var up = await AIMEAT.storage.upload(file, { visibility: 'public' });   // -> { key, ... }
  var ghii = AIMEAT.auth.getSession().ghii;                               // owner@node-id
  return '/v1/pub/' + encodeURIComponent(ghii) + '/' + encodeURIComponent(up.key); // public files load for anon
}
// <input type="file" accept="image/*" onchange="uploadImage(this.files[0]).then(setImageUrl)">`;

export const COMP_REALTIME_ROOM = `// realtime-room — live presence + messages over a shared room (no backend to run).
async function joinRoom(name, onMessage) {
  var room = (await session.fetch('/v1/realtime/rooms', { method: 'POST', body: JSON.stringify({ name: name }) })).data; // { id, ws_url }
  // A WebSocket can't send a header: a single-use ticket stands in for the session (never the JWT in the URL).
  var ticket = (await session.fetch('/v1/ws/ticket', { method: 'POST', body: JSON.stringify({ socket: 'realtime' }) })).data.ticket;
  var ws = new WebSocket(location.origin.replace(/^http/, 'ws') + room.ws_url + '&ticket=' + encodeURIComponent(ticket));
  ws.onmessage = function (e) { onMessage(JSON.parse(e.data)); };
  return { send: function (msg) { ws.send(JSON.stringify(msg)); }, ws: ws };
}
// var room = await joinRoom('lobby', function (m) { /* render presence / messages */ });
// room.send({ type: 'chat', text: '…' });   // for low-latency P2P use AimeatRealtime (/lib/realtime.js)`;

export const COMP_SEARCH = `// search — instant client-side filter, or server-side memory search.
function filterItems(items, q) {
  q = (q || '').toLowerCase().trim();
  if (!q) return items;
  return items.filter(function (it) { return JSON.stringify(it).toLowerCase().indexOf(q) !== -1; });
}
// Bind: input.addEventListener('input', function () { render(filterItems(all, input.value)); });
// Server-side across YOUR stored entries (aimeat-data): var hits = (await AIMEAT.data.search(query)).results; // [{ key, value }]`;

export const COMP_LIST_DETAIL = `// list+detail — master/detail: a list on the left, the selected item's detail on the right.
function renderListDetail(target, items, rowLabel, renderDetail) {
  target.innerHTML = '<div class="flex gap-4"><div id="ld-list" class="w-1/3 flex flex-col gap-1"></div><div id="ld-detail" class="flex-1"></div></div>';
  var listEl = target.querySelector('#ld-list'), detailEl = target.querySelector('#ld-detail');
  items.forEach(function (it) {
    var row = document.createElement('button');
    row.className = 'btn-ghost text-left px-3 py-2 rounded';
    row.textContent = rowLabel(it);
    row.onclick = function () { detailEl.innerHTML = ''; detailEl.appendChild(renderDetail(it)); };
    listEl.appendChild(row);
  });
}
// Or use the cortex: AIMEAT.ui.layout.MainDetail({ target, list, detail }).`;

export const COMP_MARKDOWN = `// markdown — render safe GFM markdown (AI stories, blog posts) to styled HTML (aimeat-markdown).
// Load: <script src="/v1/libs/aimeat-markdown.js"></script>
AIMEAT.md.render(markdownString, '#target');   // replaces #target content with a rendered .md-body
// Or get a node: var node = AIMEAT.md.render(text); someEl.appendChild(node);
// XSS-safe for LLM-authored text (no innerHTML; hrefs/imgs sanitized). Pairs well with aimeat-ai output.`;

export const COMP_MERMAID_DIAGRAM = `// mermaid-diagram — render a text-defined diagram (flowchart/sequence/gantt/mindmap).
// Load the self-hosted pack: <script src="/lib/mermaid@12/mermaid.min.js"></script>  (pack id: mermaid)
var diagramSeq = 0;
function initMermaid() {
  var dark = document.documentElement.getAttribute('data-theme') === 'dark';
  mermaid.initialize({ startOnLoad: false, theme: dark ? 'dark' : 'default', securityLevel: 'strict' });
}
async function renderDiagram(definition, targetEl) {
  initMermaid(); // re-init picks up the current light/dark theme
  try {
    var out = await mermaid.render('mmd-' + (++diagramSeq), definition); // unique id per call
    targetEl.innerHTML = out.svg;
  } catch (e) { targetEl.textContent = 'Diagram error: ' + (e.message || e); }
}
// Save/load the DEFINITION (text), not the SVG: AIMEAT.data.set('{{app}}.diagrams.' + id, { def: definition })
// Example: renderDiagram('flowchart TD\n  A[Idea] --> B{Works?}\n  B -->|yes| C[Ship]\n  B -->|no| A', el);
// For diagrams the user EDITS by dragging nodes, use the aimeat-flow pack instead of mermaid.`;

export const COMP_THREE_SCENE = `// three-scene — a themed, resizable 3D scene (three.js r128 UMD — window.THREE).
// Load the self-hosted pack: <script src="/lib/three.min.js"></script>  (pack id: three — r128 API, no OrbitControls addon)
function mountScene(container) {
  var w = container.clientWidth, h = container.clientHeight || 360;
  var scene = new THREE.Scene();
  var camera = new THREE.PerspectiveCamera(60, w / h, 0.1, 1000); camera.position.set(0, 1.5, 4);
  // A browser without WebGL (the GPU blocked, an old machine) throws here: say so in the page, never a dead canvas.
  var renderer;
  try { renderer = new THREE.WebGLRenderer({ antialias: true }); } catch (e) {
    container.textContent = 'This browser cannot draw 3D. Try another browser or turn on hardware acceleration.';
    return null;
  }
  renderer.setSize(w, h);
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); container.appendChild(renderer.domElement);
  scene.add(new THREE.AmbientLight(0xffffff, 0.6));
  var sun = new THREE.DirectionalLight(0xffffff, 0.8); sun.position.set(3, 5, 2); scene.add(sun);
  var cube = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0xe8564a }));
  scene.add(cube);
  function themeBg() { scene.background = new THREE.Color(document.documentElement.getAttribute('data-theme') === 'dark' ? 0x14141c : 0xfafaf8); }
  themeBg(); addEventListener('storage', function (e) { if (e.key === 'aimeat-theme') themeBg(); });
  addEventListener('resize', function () { w = container.clientWidth; camera.aspect = w / h; camera.updateProjectionMatrix(); renderer.setSize(w, h); });
  (function loop() { requestAnimationFrame(loop); cube.rotation.y += 0.01; renderer.render(scene, camera); })();
  return { scene: scene, camera: camera, renderer: renderer };
}
// r128 gotchas: no bundled OrbitControls — implement pointer-drag orbit yourself; dispose() removed meshes.`;

export const COMP_THREE_WORLD_SCENE = `// three-world-scene — a modern three.js scene with orbit controls and a real sky (three-world pack).
// Load the self-hosted bundle: <script src="/lib/three-world@1.min.js"></script>  (pack id: three-world — three r185 + THREE.Addons)
function mountWorldScene(container) {
  var w = container.clientWidth, h = container.clientHeight || 420;
  var scene = new THREE.Scene();
  var camera = new THREE.PerspectiveCamera(55, w / h, 0.1, 2000); camera.position.set(6, 4, 8);
  // A browser without WebGL (the GPU blocked, an old machine) throws here: say so in the page, never a dead canvas.
  var renderer;
  try { renderer = new THREE.WebGLRenderer({ antialias: true }); } catch (e) {
    container.textContent = 'This browser cannot draw 3D. Try another browser or turn on hardware acceleration.';
    return null;
  }
  renderer.setSize(w, h);
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;   // modern color pipeline (NOT r128 idioms)
  container.appendChild(renderer.domElement);
  var controls = new THREE.Addons.OrbitControls(camera, renderer.domElement); // bundled addon
  controls.enableDamping = true; controls.target.set(0, 1, 0);
  var sky = new THREE.Addons.Sky(); sky.scale.setScalar(1000); scene.add(sky);
  var sun = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - 25), THREE.MathUtils.degToRad(200));
  sky.material.uniforms.sunPosition.value.copy(sun);
  sky.material.uniforms.turbidity.value = 8;
  scene.add(new THREE.HemisphereLight(0xbfd4e6, 0x6b5a45, 0.6));
  var dir = new THREE.DirectionalLight(0xfff2dd, 1.6); dir.position.copy(sun).multiplyScalar(50); scene.add(dir);
  var box = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshStandardMaterial({ color: 0xe8564a, roughness: 0.5 }));
  box.position.y = 1; scene.add(box);
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(60, 60).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x5d8a4a, roughness: 1 })));
  addEventListener('resize', function () { w = container.clientWidth; camera.aspect = w / h; camera.updateProjectionMatrix(); renderer.setSize(w, h); });
  (function loop() { requestAnimationFrame(loop); controls.update(); renderer.render(scene, camera); })();
  return { scene: scene, camera: camera, renderer: renderer, controls: controls };
}
// InstancedMesh for repeated objects (setMatrixAt + setColorAt); RGBELoader (THREE.Addons) for HDR/equirect skyboxes:
//   new THREE.Addons.RGBELoader().load(url, function (tex) { tex.mapping = THREE.EquirectangularReflectionMapping; scene.background = tex; });
// Dispose geometries/materials you remove; cap pixelRatio on mobile.`;

export const COMP_LEAFLET_MAP = `// leaflet-map — a real interactive map on OpenStreetMap tiles (leaflet pack: /lib/leaflet@1/).
// Load BOTH files: <link rel="stylesheet" href="/lib/leaflet@1/leaflet.css">
//                  <script src="/lib/leaflet@1/leaflet.js"></script>
function mountMap(container, points) {
  // THE TRAP: the container needs an explicit height or the map renders 0px tall.
  container.style.height = container.style.height || '420px';
  var m = L.map(container);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    // REQUIRED by the tile licence — never remove the attribution.
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    maxZoom: 19,
  }).addTo(m);
  // Leaflet wants [lat, lon] — most data is (lon, lat); a marker in the ocean means you swapped them.
  // A STRING given to bindPopup is HTML: a label another account wrote would run as script in your app.
  // Give it an element with the label as text; build markup of your own with textContent the same way.
  var markers = (points || []).map(function (p) {
    var text = document.createElement('div');
    text.textContent = p.label || '';
    return L.marker([p.lat, p.lon]).addTo(m).bindPopup(text);
  });
  if (markers.length > 1) m.fitBounds(L.latLngBounds(points.map(function (p) { return [p.lat, p.lon]; })), { padding: [30, 30] });
  else if (markers.length === 1) m.setView([points[0].lat, points[0].lon], 12);
  else m.setView([60.17, 24.94], 11);
  return m; // call m.invalidateSize() if the container was hidden or resized while mounting
}
// Themed pins: L.divIcon({ className: 'my-pin', html: '<span></span>' }) styled in your CSS,
// so markers follow the app's theme instead of Leaflet's blue PNG.
// GeoJSON: L.geoJSON(data, { style: f, onEachFeature: f2 }).addTo(m).`;

export const COMP_P5_SKETCH = `// p5-sketch — an instance-mode p5.js 2 sketch mounted into a container (p5v2 pack: /lib/p5@2.min.js).
// INSTANCE MODE always (global mode pollutes window and collides with AIMEAT libs).
// p5 2 has NO preload(): an image, a font or a sound is awaited inside an async setup().
function mountSketch(el, params) {
  return new p5(function (s) {
    s.setup = async function () {
      s.createCanvas(el.clientWidth, 400).parent(el); s.noStroke();
      // if (params.image) s.art = await s.loadImage(params.image);   // assets: await here, never preload()
    };
    s.windowResized = function () { s.resizeCanvas(el.clientWidth, 400); };
    s.draw = function () {
      s.background(getComputedStyle(document.documentElement).getPropertyValue('--bg') || '#fafaf8');
      for (var i = 0; i < (params.count || 40); i++) {
        var t = s.frameCount * 0.01 + i;
        s.fill(232, 86, 74, 120);
        s.ellipse(s.width / 2 + s.cos(t) * i * 6, s.height / 2 + s.sin(t * 1.3) * i * 4, params.size || 14);
      }
    };
  });
}
// Persist the PARAMETERS (seed/config), not pixels: AIMEAT.data.set('{{app}}.sketch', params)
// Export an image: el.querySelector('canvas').toBlob(function (b) { AIMEAT.storage.upload(b, { key: '{{app}}/art.png', visibility: 'public' }); });`;

export const COMP_PIXI_STAGE = `// pixi-stage — a PixiJS v8 stage (pixi pack: /lib/pixi@8.min.js). NOTE: v8 API — async init, app.canvas.
async function mountStage(el) {
  var app = new PIXI.Application();                       // v8: no options in the constructor
  await app.init({ background: '#14141c', resizeTo: el }); // v8: async init
  el.appendChild(app.canvas);                              // v8: app.canvas (NOT app.view)
  var sprites = [];
  for (var i = 0; i < 200; i++) {
    var g = new PIXI.Graphics().circle(0, 0, 2 + Math.random() * 4).fill(0xe8564a); // v8: shape().fill()
    g.x = Math.random() * app.screen.width; g.y = Math.random() * app.screen.height;
    g.vx = (Math.random() - 0.5) * 2; g.vy = (Math.random() - 0.5) * 2;
    app.stage.addChild(g); sprites.push(g);
  }
  app.ticker.add(function (ticker) {
    sprites.forEach(function (p) {
      p.x = (p.x + p.vx * ticker.deltaTime + app.screen.width) % app.screen.width;
      p.y = (p.y + p.vy * ticker.deltaTime + app.screen.height) % app.screen.height;
    });
  });
  return app; // call app.destroy(true) when removing the view
}
// Textures: await PIXI.Assets.load(url). Rendering only — for physics/input/scenes use the phaser pack.`;

export const COMP_PHASER_ARCADE = `// phaser-arcade — a Phaser 3 arcade shell with an AIMEAT high-score board (phaser pack: /lib/phaser@3.min.js).
// Generated textures (no external assets), FIT scaling, arcade physics; save scores via aimeat-auth + aimeat-data.
function bootGame(el, onGameOver) {
  return new Phaser.Game({
    type: Phaser.AUTO, parent: el,
    scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH, width: 800, height: 600 },
    physics: { default: 'arcade', arcade: { gravity: { y: 0 } } },
    scene: {
      create: function () {
        var g = this.add.graphics(); g.fillStyle(0xe8564a, 1).fillRect(0, 0, 32, 32);
        g.generateTexture('block', 32, 32); g.destroy();          // texture from code, no asset files
        this.score = 0;
        this.scoreText = this.add.text(16, 16, 'Score: 0', { fontSize: '20px', color: '#ffffff' });
        var self = this;
        this.time.addEvent({ delay: 700, loop: true, callback: function () {
          var b = self.physics.add.sprite(Phaser.Math.Between(20, 780), -20, 'block');
          b.setVelocityY(150); b.setInteractive();
          b.on('pointerdown', function () { b.destroy(); self.score += 1; self.scoreText.setText('Score: ' + self.score); });
        } });
      },
      update: function () { /* end conditions -> onGameOver(this.score) */ }
    }
  });
}
async function saveHighScore(score) { // one public key per player -> a leaderboard everyone can read
  var s = AIMEAT.auth.getSession(); if (!s) return;
  var prev = (await AIMEAT.data.get('{{app}}.highscore')) || { score: 0 }; // throws on a refused read, so no write follows it
  if (score > (prev.score || 0)) await AIMEAT.data.set('{{app}}.highscore', { score: score, by: s.owner, at: new Date().toISOString() }, { visibility: 'public' });
}
async function leaderboard() { // every player's public score: discover(), because search() reads only your own keys
  if (!AIMEAT.auth.getSession()) return null; // listing needs a signed-in visitor
  var rows = await AIMEAT.data.discover('{{app}}.highscore', { limit: 200 });
  // The name on the board is the account whose key holds the score (r.owner_gaii, which the server
  // attests), never the "by" a player wrote into their own value: anybody can write any name there.
  return rows.map(function (r) { return Object.assign({}, r.value, { by: String(r.owner_gaii).replace(/@.*$/, ''), owner: r.owner_gaii, mine: r.mine }); })
    .sort(function (a, b) { return (b.score || 0) - (a.score || 0); }).slice(0, 10);
}`;

export const COMP_FLOW_EDITOR = `// flow-editor — an editable drag-and-drop flow/mindmap (aimeat-flow cortex; engine stays internal).
// Load IN ORDER: <link rel="stylesheet" href="/lib/drawflow@0.min.css">
//               <script src="/lib/drawflow@0.min.js"></script>
//               <script src="/v1/cortex/aimeat-flow/libs/aimeat-flow.js"></script>
// Host needs a size: <div id="editor" style="height:420px"></div>  (or a CSS class with a height)
var flow = AIMEAT.flow.create('#editor', {
  preset: 'process',                       // 'process' | 'mindmap' | 'orgchart'
  onChange: function (envelope) { /* enable a dirty-indicator / autosave here */ }
});
var a = flow.addNode({ label: 'Order received', x: 60, y: 140 });
var b = flow.addNode({ label: 'Pack & ship', x: 340, y: 140 });
flow.connect(a, b);                         // users drag nodes, connect ports, dblclick to rename
async function saveFlow() { await flow.save('{{app}}.flow:main'); }     // needs aimeat-auth + aimeat-data + login
async function loadFlow() { await flow.load('{{app}}.flow:main'); }
// Mindmap preset: var root = flow.addNode({ label: 'Idea', outputs: 1 }); flow.addChild(root, 'Branch');
// NEVER touch flow.engine — the wrapper API is the contract, the engine can be swapped.`;

// Sell one thing once, to a buyer with no account (aimeat-commerce products). The owner declares the
// product; the page asks the node whether it is paid. Held to the library's own source by
// test/unit/app-payments-guide.test.ts.
export const COMP_PAID_ONCE = `// paid-once — sell ONE thing once, to a buyer who needs no account (aimeat-commerce).
// Load /v1/libs/aimeat-auth.js and /v1/libs/aimeat-commerce.js with two script tags before this code.
// FIRST the owner declares the product, and the sale stays closed until they open it:
//   aimeat_app_manage { action: "products_set", filename: "{{app}}.html", open: true,
//     products: [{ id: "card", title: "{{what the buyer reads on the card page}}", amount: 5000000, currency: "EUR" }] }
// The money goes to the owner's own Stripe account on Stripe's card page, and the buyer comes back to
// THIS page. Never add a payment link, a payment check, a signing key or a demo unlock of your own.
// Markup: <button id="buy"></button> <p id="note" hidden></p> <section id="paid" hidden>...</section>
//         <input id="gift" readonly hidden />
var PRODUCT = 'card';
// The ONE thing a payment is for, in your app's own words: a stable id, 1 to 200 characters, no space.
function thingId() { return '{{the id of the thing shown now}}'; }
function note(text) { var n = document.getElementById('note'); n.textContent = text; n.hidden = !text; }

async function showState() {
  // What is for sale, from the node: never a price written into the page.
  var shop = await AIMEAT.commerce.products();
  var product = shop.products.filter(function (p) { return p.id === PRODUCT; })[0];
  // One question decides what the page shows.
  var paid = await AIMEAT.commerce.paidPurchase(PRODUCT, thingId());
  var buy = document.getElementById('buy');
  buy.hidden = !!paid;
  buy.disabled = !shop.open || !product;
  buy.textContent = product ? 'Buy · ' + AIMEAT.commerce.fmtMoney(product.amount, product.currency) : 'Not for sale yet';
  document.getElementById('paid').hidden = !paid;
  var gift = document.getElementById('gift');
  gift.hidden = !paid;
  // An address that carries the purchase: whoever opens it holds it (a gift).
  if (paid) gift.value = AIMEAT.commerce.purchaseLink(paid.purchase);
  if (!paid && shop.mode === 'test') note('Test sale: the card page takes test cards only and no money moves.');
  else if (!paid && !shop.open) note('The sale has not opened yet.');
  else note('');
}

document.getElementById('buy').addEventListener('click', function () {
  // Leaves for the card page. On a node that runs the test money rail it resolves paid at once.
  AIMEAT.commerce.buyProduct(PRODUCT, { ref: thingId() })
    .then(function (r) { if (r && r.paid) return showState(); })
    .catch(function (e) { note(e.message); });
});

// On EVERY load: a return from the card page completes here (null on any other load), then the state.
AIMEAT.commerce.finishPurchase()
  .then(function (back) { if (back && back.cancelled) note('The payment was cancelled.'); })
  .catch(function (e) { note(e.message); })
  .then(showState);
// A paid thing the SERVER hands out is gated in the app's extension on ctx.caller.purchases, which
// AIMEAT.data.action(ext, action, input) fills by itself; the page then names ext:invoke in its
// aimeat-scopes, or a signed-in person's call is refused. Before real money: action sale_check.`;
