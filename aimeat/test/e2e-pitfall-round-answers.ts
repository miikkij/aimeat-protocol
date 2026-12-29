/**
 * @file test/e2e-pitfall-round-answers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The answers the pitfall registry round of 2026-12-29 added, read over REST on a running
 *   node: each one tells the builder what a registry entry used to tell them only before the build.
 *
 *     1. POST /v1/extensions/:name/actions/:actionId answers 404 naming the call address and the
 *        pitfall; GET on the same path still reads the script; a caller holding neither ext:invoke
 *        nor ext:write gets 403, and no caller at all 401.
 *     2. An extension whose public action writes memory with the public default installs, with a
 *        warning naming the script; the same extension writing private installs without it.
 *     3. A page with the WebGL renderer outside try, a bottom-fixed bar and an outside checkout link
 *        publishes, and app_hints names each of the three curated entries; each entry opens.
 *     4. In test mode a second registration of the same name answers restarted: true; a first one does not.
 *     5. Activating a cortex that is active answers code_loaded: false, the PUT that ships new code and its pitfall.
 *
 *   FIRST FAIL: before the change test 1 got the node's bare 404, test 2 no warning, test 3 none of
 *   the three hints and test 4 no restarted field.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=pitfall-round-answers
 * @version-history
 *   v1.1.0 — 2026-12-30 — Test 5, moved out of cortex-e2e.ts (that suite is past its line limit).
 *   v1.0.0 — 2026-12-29 — Initial (pitfall registry round, G1 to G3).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { connectAgentByDevice } from './helpers/agent-device.js';

const b64 = (s: string) => Buffer.from(s, 'utf-8').toString('base64');
const stamp = Date.now().toString(36);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

const EXT = `pitround${stamp}`;
const manifest = (name: string) => JSON.stringify({
  metadata: { name, version: '1.0.0', description: 'pitfall round e2e', author: 'alice' },
  actions: [
    { id: 'answer', method: 'POST', path: '/answer', script: 'answer', public: true },
    { id: 'note', method: 'POST', path: '/note', script: 'note' },
  ],
  limits: { timeout_ms: 5000, max_api_calls: 5 },
});
const scripts = (visibility: string) => ({
  answer: `export default async function(ctx, input){ await ctx.memory.set('answer.' + String(input.id || 'x'), input${visibility}); return { ok: true }; }`,
  note: `export default async function(ctx, input){ await ctx.memory.set('note', input); return { ok: true }; }`,
});

const cortexManifest = (name: string, namespace: string) => `apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: ${name}
  namespace: ${namespace}
  description: pitfall round e2e
spec:
  version: "1.0.0"
  components:
    - type: prompt
      name: ask
      content: "Prompt of ${name}"
`;

const PAGE = (filename: string) => [
  '<!DOCTYPE html><html lang="en"><head>',
  '<meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content">',
  `<meta name="aimeat-app" content="${filename}">`,
  '<meta name="aimeat-scopes" content="memory:read memory:write">',
  '<meta name="aimeat-locales" content="en fi">',
  '<link rel="stylesheet" href="/lib/aimeat-theme.css">',
  '<style>.card{background:var(--color-base-200)} .hud{position:fixed;bottom:0;left:0}</style>',
  '</head><body style="overflow-x:clip"><div id="login"></div><div class="card">ok</div><div class="hud">hp</div>',
  '<a href="https://buy.stripe.com/test_alice">Buy</a>',
  '<script src="/v1/libs/aimeat-auth.js"></' + 'script>',
  '<script>',
  'AIMEAT.auth.mountLoginButton("#login", { onLogin: start });',
  'async function start() { const r = new THREE.WebGLRenderer({ antialias: true }); await AIMEAT.data.set("pit.seen", 1); }',
  '</' + 'script></body></html>',
].join('\n');

(async () => {
  console.log('\n── The answers of the pitfall registry round ──');
  const alice = await registerOwner(BASE, `pitalice${stamp}`);

  await test('Setup: alice installs an extension whose public action writes with the public default, and is warned', async () => {
    const r = await json('/v1/extensions', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ manifest: manifest(EXT), scripts: scripts('') }) });
    assert(r.status === 201, `install ${r.status}: ${JSON.stringify(r.body?.error)}`);
    const w: string[] = r.body.data.warnings ?? [];
    assert(w.some(x => x.startsWith('answer:') && /PUBLIC key/.test(x)), `expected the public-key warning for answer: ${JSON.stringify(w)}`);
    assert(!w.some(x => x.startsWith('note:')), `the action that is not public must not be named: ${JSON.stringify(w)}`);
  });

  await test('2. The same extension writing private installs without the warning', async () => {
    const r = await json('/v1/extensions', { method: 'POST', headers: auth(alice.token),
      body: JSON.stringify({ manifest: manifest(`${EXT}p`), scripts: scripts(", { visibility: 'private' }") }) });
    assert(r.status === 201, `install ${r.status}: ${JSON.stringify(r.body?.error)}`);
    assert(!(r.body.data.warnings ?? []).some((x: string) => /PUBLIC key/.test(x)), `no warning expected: ${JSON.stringify(r.body.data.warnings)}`);
  });

  await test('1. POST on the script path answers 404 with the call address and the pitfall', async () => {
    const r = await json(`/v1/extensions/${EXT}/actions/answer`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ id: 1 }) });
    expectRefusal(r, 404, 'NOT_FOUND');
    assert(String(r.body.error.message).includes(`POST /v1/ext/${EXT}/answer`), `the message names the call address: ${r.body.error.message}`);
    assert(r.body.error.details?.call_url === `/v1/ext/${EXT}/answer` && r.body.error.details?.pitfall === 'callext-path',
      `details: ${JSON.stringify(r.body.error.details)}`);
    const entry = await json(r.body.error.details.url);
    assert(entry.status === 200, `the pitfall's address opens: ${entry.status}`);
    const read = await json(`/v1/extensions/${EXT}/actions/answer`, { headers: auth(alice.token) });
    assert(read.status === 200 && typeof read.body.data.action?.scriptContent === 'string', `GET still reads the script: ${read.status}`);
  });

  await test('1b. FAILURE: no caller gets 401, and an agent holding neither ext word gets 403', async () => {
    const anon = await json(`/v1/extensions/${EXT}/actions/answer`, { method: 'POST', body: JSON.stringify({}) });
    assert(anon.status === 401, `no caller: ${anon.status}`);
    const agent = await connectAgentByDevice(BASE, { owner: alice.name, ownerToken: alice.token, name: `pitreader${stamp}`, scopes: ['memory:read'] });
    const r = await json(`/v1/extensions/${EXT}/actions/answer`, { method: 'POST', headers: auth(agent.token), body: JSON.stringify({}) });
    assert(r.status === 403, `an agent without ext:invoke or ext:write: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const invoker = await connectAgentByDevice(BASE, { owner: alice.name, ownerToken: alice.token, name: `pitcaller${stamp}`, scopes: ['ext:invoke'] });
    const taught = await json(`/v1/extensions/${EXT}/actions/answer`, { method: 'POST', headers: auth(invoker.token), body: JSON.stringify({}) });
    expectRefusal(taught, 404, 'NOT_FOUND');
  });

  await test('3. A page with the three traps publishes, and app_hints names each curated entry, which opens', async () => {
    const f = `pitpage${stamp}.html`;
    const r = await json('/v1/apps', { method: 'POST', headers: auth(alice.token),
      body: JSON.stringify({ filename: f, mime_type: 'text/html', content: b64(PAGE(f)), name: 'Pitfall page', description: 'A page the lint reads.' }) });
    assert(r.status === 201, `a warning must not refuse: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const hints = (r.body.data.app_hints ?? []) as Array<{ pitfall: string; url: string }>;
    for (const id of ['webgl-renderer-throws-without-gpu', 'own-fixed-overlay-under-the-node-marks', 'own-payment-check']) {
      const h = hints.find(x => x.pitfall === id);
      assert(!!h && h.url === `/v1/appdev/pitfalls/${id}`, `${id} missing: ${JSON.stringify(hints.map(x => x.pitfall))}`);
      const entry = await json(h!.url);
      assert(entry.status === 200, `${id} entry opens: ${entry.status}`);
    }
  });

  await test('4. In test mode a second registration of one name says the first account was erased; a first one does not', async () => {
    const name = `pitbob${stamp}`;
    const first = await registerOwner(BASE, name);
    assert(first.registration.body.data.restarted === undefined, `a first registration: ${JSON.stringify(first.registration.body.data.restarted)}`);
    const again = await registerOwner(BASE, name);
    assert(again.registration.body.data.restarted === true, `the second registration: ${JSON.stringify(again.registration.body.data)}`);
    assert(/erased/.test(String(again.registration.body.data.restarted_note)) && String(again.registration.body.data.restarted_note).includes('/v1/ghii/login'),
      `the note: ${again.registration.body.data.restarted_note}`);
  });

  await test('5. Activating an active cortex says that no new code was loaded and how new code is shipped', async () => {
    const name = `pitcortex${stamp}`;
    const on = () => json(`/v1/cortex/${name}/activate`, { method: 'POST', headers: auth(alice.token) });
    const made = await json('/v1/cortex', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ manifest: cortexManifest(name, alice.name) }) });
    assert(made.status === 201, `install: ${made.status} ${JSON.stringify(made.body?.error)}`);
    const first = await on();
    assert(first.status === 200 && first.body.data.code_loaded !== false, `the first activation loads the code: ${first.status} ${JSON.stringify(first.body)}`);
    const again = await on();
    assert(again.status === 200 && again.body.data.message === 'Extension is already active', `again: ${again.status} ${JSON.stringify(again.body)}`);
    assert(again.body.data.code_loaded === false && String(again.body.data.next).includes(`PUT /v1/cortex/${name}`)
      && again.body.data.pitfall === 'cortex-register-reactivate', `already-active answer: ${JSON.stringify(again.body.data)}`);
    const entry = await json(again.body.data.url);
    assert(entry.status === 200, `the pitfall's address opens: ${entry.status}`);
    const off = await json(`/v1/cortex/${name}/deactivate`, { method: 'POST', headers: auth(alice.token) });
    assert(off.status === 200, `deactivate: ${off.status}`);
    const stopped = await json(`/v1/cortex/${name}`, { headers: auth(alice.token) });
    assert(stopped.status === 200 && stopped.body.data.status !== 'active', `still active: ${stopped.status} ${JSON.stringify(stopped.body.data?.status)}`);
    const gone = await json(`/v1/cortex/${name}`, { method: 'DELETE', headers: auth(alice.token) });
    assert(gone.status === 200, `delete: ${gone.status} ${JSON.stringify(gone.body?.error)}`);
    const after = await json(`/v1/cortex/${name}`, { headers: auth(alice.token) });
    assert(after.status === 404, `the deleted cortex still answers: ${after.status}`);
  });

  await test('Cleanup: alice removes both extensions', async () => {
    for (const n of [EXT, `${EXT}p`]) {
      const d = await json(`/v1/extensions/${n}`, { method: 'DELETE', headers: auth(alice.token) });
      assert(d.status === 200, `delete ${n}: ${d.status} ${JSON.stringify(d.body?.error)}`);
    }
  });

  finish();
})();
