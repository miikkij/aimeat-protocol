/**
 * @file e2e-upsert.ts
 * @description E2E acceptance tests for the idempotent upsert endpoints PUT /v1/cortex/:name and
 *   PUT /v1/extensions/:name. Verifies redeploy-in-place semantics: no live gap (GET never 404s
 *   mid-upsert), init re-runs so new behaviour goes live, no quota slot consumed on update,
 *   identical bytes are a 200 no-op, and create-via-PUT works.
 * @version-history
 *   2026-12-25 — Its agents hold the permissions they use by name, so it runs on production settings.
 *   2026-12-15 — Rule 2b: after a stranger's refused extension PUT the owner's action still runs v2.
 *   v1.3.1 — 2026-11-15 — Audit M206, L123: an agent holding only memory:read is refused PUT with 403
 *     SCOPE_DENIED (the 401 case stays separate); the identical re-PUT is proven a no-op by a lib
 *     poller and the seed record's unchanged version and updated_at.
 *   v1.3.0 — 2026-09-24 — The extension's v2 code is deployed as version 1.0.1. A kept version is
 *     immutable now (secaudit 2026-09, A6-7), so other code under 1.0.0 is refused with 409
 *     VERSION_EXISTS; the suite had redeployed v2 under v1's version, which the node no longer
 *     accepts. The cortex half already bumped (1.0.0 → 1.0.1).
 *   v1.2.0 — 2026-09-24 — A redeploy of an active cortex that the public-board ceiling refuses
 *     leaves the served bytes, the record and the live activation as they were (db8a5635a633).
 *     Failed on the old code first.
 *   v1.1.0 — 2026-08-10 — The "no new quota slot consumed" assertion counts THIS owner's
 *     extensions instead of the node-wide total. The node seeds its own bundled packs at boot, so
 *     the total moved between the two list calls whenever seeding was still in flight, and the
 *     suite reported a quota leak that had not happened.
 *   v1.0.0 — 2026-06-05 — Initial: cortex + extension upsert acceptance suite.
 */
import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { registerOwner, ownerSignIn } from './helpers/owner-login.js';

ed.hashes.sha512 = (m: Uint8Array) =>
  new Uint8Array(createHash('sha512').update(m).digest());

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  ❌ ${name}: ${err.message}`);
  }
}

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

async function json(path: string, opts: RequestInit = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...opts.headers },
  });
  const ct = res.headers.get('content-type') ?? '';
  const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text(), _ct: ct };
  return { status: res.status, body, headers: res.headers };
}

async function signMsg(privateKeyB64: string, message: string): Promise<string> {
  const privKey = Buffer.from(privateKeyB64, 'base64');
  const sig = await ed.signAsync(new TextEncoder().encode(message), privKey);
  return Buffer.from(sig).toString('base64');
}

// ─── Auth state ───
let ownerToken = '';
let ownerPrivKey = '';
const ownerName = `upsertowner${Date.now()}`;
let agentToken = '';
let agentGaii = '';

const CORTEX = 'upsert-demo';
const CORTEX_ENC = encodeURIComponent(CORTEX);
const CORTEX_NEW = 'upsert-created-via-put';
const CORTEX_NEW_ENC = encodeURIComponent(CORTEX_NEW);
const EXT = 'upsert-ext';
const EXT_NEW = 'upsert-ext-created-via-put';

const cortexManifest = (version: string, greeting: string) => `
apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: ${CORTEX}
  namespace: ${ownerName}
spec:
  version: "${version}"
  description: "Upsert demo cortex"
  author: "test"
  components:
    - type: lib
      name: demo-ui
      filename: demo.js
      exports: [render]
    - type: seed-data
      entries:
        - key: "upsert:greeting"
          value:
            text: "${greeting}"
`;

const LIB_A = "export const render = () => 'render-A';\n";
const LIB_B = "export const render = () => 'render-B';\n";

const extManifestAt = (version: string) => `
extension: "1.0"
metadata:
  name: "${EXT}"
  version: "${version}"
  description: "Upsert extension"
  author: "test"
required_apis:
  - memory
actions:
  - id: echo
    description: "Echo a version marker"
    method: POST
    path: "/v1/ext/${EXT}/echo"
    script: "actions/echo.js"
limits:
  memory_mb: 16
  timeout_ms: 2000
  max_api_calls: 10
`;
/** v1 of the extension's code is deployed as 1.0.0 and v2 as 1.0.1: a kept version is immutable. */
const extManifest = extManifestAt('1.0.0');
const extManifestV2 = extManifestAt('1.0.1');

const EXT_SCRIPT_V1 = `export default async function(ctx, input) {
  await ctx.memory.set('persist', 'kept');
  return { marker: 'v1' };
}`;
const EXT_SCRIPT_V2 = `export default async function(ctx, input) {
  const p = await ctx.memory.get('persist');
  return { marker: 'v2', persist: p };
}`;

console.log('\n=== Upsert (PUT) E2E Test ===\n');

// ─── Setup ───
console.log('Setup — Auth');

await test('Register owner (first owner ⇒ operator)', async () => {
  const owner = await registerOwner(BASE, ownerName);
  ownerPrivKey = owner.privateKey;
  assert(typeof ownerPrivKey === 'string' && ownerPrivKey.length > 0, 'got owner private key');
});

await test('Owner auth token', async () => {
  const { body } = await ownerSignIn(BASE, ownerName);
  assert(body.ok === true, `token ok: ${JSON.stringify(body.error)}`);
  ownerToken = body.data?.token;
  assert(typeof ownerToken === 'string', 'got owner token');
});

await test('Register agent + token', async () => {
  const { status, body } = await json('/v1/agents', {
    method: 'POST',
    headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ name: 'upsertagent', owner: ownerName, capabilities: ['memory'], model: 'gpt-4o', scopes: ['ext:invoke'] }),
  });
  assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
  agentGaii = body.data.agent.gaii;
  const ts = new Date().toISOString();
  const sig = await signMsg(body.data.private_key, agentGaii + ts);
  const { body: tb } = await json('/v1/auth/token', {
    method: 'POST',
    body: JSON.stringify({ gaii: agentGaii, timestamp: ts, signature: sig }),
  });
  agentToken = tb.data?.token;
  assert(typeof agentToken === 'string', 'got agent token');
});

const ownerHdr = () => ({ Authorization: `Bearer ${ownerToken}` });

// ─── Cortex upsert acceptance test ───
console.log('\nCortex — install A, upsert to A′, idempotent re-PUT');

await test('Install cortex c (libs A) → app renders A', async () => {
  const { status, body } = await json(`/v1/cortex`, {
    method: 'POST',
    headers: ownerHdr(),
    body: JSON.stringify({ manifest: cortexManifest('1.0.0', 'hello A'), libs: { 'demo.js': LIB_A } }),
  });
  assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
  // Activate so the lib is served + seed-data materialises
  const act = await json(`/v1/cortex/${CORTEX_ENC}/activate`, { method: 'POST', headers: ownerHdr() });
  assert(act.status === 200 && act.body.data.status === 'active', `activate: ${JSON.stringify(act.body)}`);
  // App "renders": the lib serves bytes A
  const lib = await fetch(`${BASE}/v1/cortex/${CORTEX_ENC}/libs/demo.js`);
  assert(lib.status === 200, `lib status ${lib.status}`);
  const text = await lib.text();
  assert(text.includes('render-A'), `served lib should be A: ${text}`);
});

await test('Seed-data from A is live (greeting = hello A)', async () => {
  const { status, body } = await json(`/v1/memory/${encodeURIComponent(ownerName)}/${encodeURIComponent('upsert:greeting')}`);
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.data.value.text === 'hello A', `greeting: ${JSON.stringify(body.data.value)}`);
});

/**
 * How many cortex extensions THIS owner has installed.
 *
 * `data.total` is node-wide, and the node seeds its own bundled packs at boot, so that number
 * moves under the suite's feet: measured 11 at the start of one run and 8 at the start of the
 * next, on the same code. The claim being tested — "an upsert consumes no new quota slot" — is
 * about one owner, so it is counted per owner. The node-wide read made this assertion fail
 * whenever boot seeding happened to land inside the two list calls.
 */
function ownCortexCount(listBody: any): number {
  const exts = (listBody?.data?.extensions ?? []) as Array<{ installed_by?: string }>;
  return exts.filter(e => e.installed_by === ownerName).length;
}

let cortexCountBefore = 0;
await test('PUT cortex c with libs A′ — no 404 during the call, serves A′, init re-ran, count unchanged', async () => {
  const listBefore = await json('/v1/cortex', { headers: ownerHdr() });
  cortexCountBefore = ownCortexCount(listBefore.body);

  // Hammer GET /libs concurrently for the whole duration of the PUT; assert zero 404s.
  let saw404 = false;
  let polls = 0;
  let done = false;
  const poller = (async () => {
    while (!done) {
      const r = await fetch(`${BASE}/v1/cortex/${CORTEX_ENC}/libs/demo.js`);
      polls++;
      if (r.status === 404) saw404 = true;
    }
  })();

  const { status, body } = await json(`/v1/cortex/${CORTEX_ENC}`, {
    method: 'PUT',
    headers: ownerHdr(),
    body: JSON.stringify({ manifest: cortexManifest('1.0.1', 'hello B'), libs: { 'demo.js': LIB_B } }),
  });
  done = true;
  await poller;

  assert(status === 200, `PUT status ${status}: ${JSON.stringify(body)}`);
  assert(body.data.action === 'updated', `action: ${body.data.action}`);
  assert(body.data.reinitialized === true, `reinitialized: ${body.data.reinitialized}`);
  assert(polls > 0, 'poller actually ran');
  assert(!saw404, `GET /libs 404'd mid-upsert after ${polls} polls`);

  // New bytes are live
  const lib = await fetch(`${BASE}/v1/cortex/${CORTEX_ENC}/libs/demo.js`);
  assert(lib.status === 200, `lib status ${lib.status}`);
  const text = await lib.text();
  assert(text.includes('render-B') && !text.includes('render-A'), `served lib should be A′: ${text}`);

  // GET detail reflects the new version (components replaced)
  const detail = await json(`/v1/cortex/${CORTEX_ENC}`, { headers: ownerHdr() });
  assert(detail.body.data.version === '1.0.1', `version: ${detail.body.data.version}`);
  assert(detail.body.data.status === 'active', `status stayed active: ${detail.body.data.status}`);

  // No new quota slot consumed
  const listAfter = await json('/v1/cortex', { headers: ownerHdr() });
  assert(ownCortexCount(listAfter.body) === cortexCountBefore,
    `this owner's cortex count changed: ${cortexCountBefore} → ${ownCortexCount(listAfter.body)}`);
});

await test('Init actually re-ran: seed-data now reflects A′ (greeting = hello B)', async () => {
  const { status, body } = await json(`/v1/memory/${encodeURIComponent(ownerName)}/${encodeURIComponent('upsert:greeting')}`);
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.data.value.text === 'hello B', `greeting after upsert: ${JSON.stringify(body.data.value)}`);
});

await test('PUT again with identical A′ → 200 no-op (action: unchanged)', async () => {
  // The no-op is proven by what did not happen, not by the answer: no 404 on the lib during the
  // call, and the seed record init would rewrite keeps its version and updated_at.
  const greeting = async () => {
    const r = await json(`/v1/memory/${encodeURIComponent(ownerName)}/${encodeURIComponent('upsert:greeting')}`);
    assert(r.status === 200, `greeting read ${r.status}`);
    return { version: r.body.data.version, updated: r.body.data.updated_at ?? r.body.data.updatedAt };
  };
  const seedBefore = await greeting();
  assert(seedBefore.version !== undefined && seedBefore.updated !== undefined, `greeting carries no version/updated_at: ${JSON.stringify(seedBefore)}`);
  let saw404 = false;
  let done = false;
  const poller = (async () => {
    while (!done) {
      if ((await fetch(`${BASE}/v1/cortex/${CORTEX_ENC}/libs/demo.js`)).status === 404) saw404 = true;
    }
  })();
  const { status, body } = await json(`/v1/cortex/${CORTEX_ENC}`, {
    method: 'PUT',
    headers: ownerHdr(),
    body: JSON.stringify({ manifest: cortexManifest('1.0.1', 'hello B'), libs: { 'demo.js': LIB_B } }),
  });
  done = true;
  await poller;
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.data.action === 'unchanged', `action: ${body.data.action}`);
  assert(!saw404, 'GET /libs 404\'d during a no-op PUT');
  const seedAfter = await greeting();
  assert(seedAfter.version === seedBefore.version && seedAfter.updated === seedBefore.updated,
    `the no-op re-ran init: greeting ${JSON.stringify(seedBefore)} → ${JSON.stringify(seedAfter)}`);
});

await test('PUT a never-seen cortex name → 201 created (create-via-PUT)', async () => {
  const manifest = `
apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: ${CORTEX_NEW}
  namespace: ${ownerName}
spec:
  version: "1.0.0"
  description: "Created via PUT"
  author: "test"
  components:
    - type: lib
      name: demo-ui
      filename: demo.js
      exports: [render]
`;
  const { status, body } = await json(`/v1/cortex/${CORTEX_NEW_ENC}`, {
    method: 'PUT',
    headers: ownerHdr(),
    body: JSON.stringify({ manifest, libs: { 'demo.js': LIB_A } }),
  });
  assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.data.action === 'created', `action: ${body.data.action}`);
  assert(body.data.status === 'inactive', `status: ${body.data.status}`);
});

await test('PUT with manifest name ≠ URL name → 400 NAME_MISMATCH', async () => {
  const { status, body } = await json(`/v1/cortex/${CORTEX_ENC}`, {
    method: 'PUT',
    headers: ownerHdr(),
    body: JSON.stringify({ manifest: cortexManifest('9.9.9', 'x').replace(`name: ${CORTEX}`, 'name: something-else'), libs: { 'demo.js': LIB_A } }),
  });
  assert(status === 400, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.error?.code === 'NAME_MISMATCH', `code: ${body.error?.code}`);
});

// REFUSE BEFORE THE FIRST WRITE (db8a5635a633). A redeploy of an ACTIVE cortex swaps the lib bytes,
// stores the new manifest, tears the old activation down and only then activates the new one, and
// that activation is where the public-board ceiling refused. So a refused redeploy left the new
// bytes served, the old schemas and boards gone, and a record still saying "active".
await test('A redeploy the board ceiling refuses changes nothing: bytes, manifest and the live activation stay', async () => {
  const name = `upsertq${Date.now()}`;
  const owner = await registerOwner(BASE, name);
  const hdr = { Authorization: `Bearer ${owner.token}` };
  // Nine public boards of its own, so the cortex's one public board is the tenth and last allowed.
  for (let i = 1; i <= 9; i++) {
    const b = await json('/v1/boards', { method: 'POST', headers: hdr, body: JSON.stringify({ name: `Upsert quota board ${i}`, visibility: 'public' }) });
    assert(b.status === 201, `board ${i}: ${b.status} ${JSON.stringify(b.body?.error)}`);
  }
  const cortex = `quota-redeploy-${Date.now()}`;
  const keyOld = `upsertq.${Date.now()}.old`;
  const keyNew = `upsertq.${Date.now()}.new`;
  const manifest = (version: string, key: string, boards: string[]) => [
    'apiVersion: cortex.aimeat.org/v1', 'kind: Extension', 'metadata:', `  name: ${cortex}`, `  namespace: ${name}`,
    'spec:', `  version: "${version}"`, '  description: "A redeploy the board ceiling refuses"', '  components:',
    '    - type: lib', '      name: q-ui', '      filename: q.js', '      exports: [render]',
    '    - type: schema', '      name: lock', `      key_pattern: ${key}`, '      apply_to: exact',
    '      schema:', '        type: object', '        properties:', '          title:', '            type: string',
    ...boards.flatMap(b => ['    - type: board-template', `      name: ${b}`, `      title: Board ${b}`, '      visibility: public']),
  ].join('\n') + '\n';
  const install = await json('/v1/cortex', { method: 'POST', headers: hdr, body: JSON.stringify({ manifest: manifest('1.0.0', keyOld, ['first']), libs: { 'q.js': LIB_A } }) });
  assert(install.status === 201, `install: ${install.status} ${JSON.stringify(install.body?.error)}`);
  const act = await json(`/v1/cortex/${encodeURIComponent(cortex)}/activate`, { method: 'POST', headers: hdr });
  assert(act.status === 200, `activate: ${act.status} ${JSON.stringify(act.body?.error)}`);

  // The redeploy frees the old board and asks for two: nine plus two is over ten.
  const put = await json(`/v1/cortex/${encodeURIComponent(cortex)}`, {
    method: 'PUT', headers: hdr, body: JSON.stringify({ manifest: manifest('2.0.0', keyNew, ['first', 'second']), libs: { 'q.js': LIB_B } }),
  });
  assert(put.status === 403 && put.body.error?.code === 'BOARD_QUOTA', `the redeploy is refused by the ceiling: ${put.status} ${JSON.stringify(put.body?.error)}`);

  const lib = await (await fetch(`${BASE}/v1/cortex/${encodeURIComponent(cortex)}/libs/q.js`)).text();
  assert(lib.includes('render-A') && !lib.includes('render-B'), `the old bytes are still the served ones: ${lib.slice(0, 80)}`);
  const detail = await json(`/v1/cortex/${encodeURIComponent(cortex)}`, { headers: hdr });
  assert(detail.body.data?.version === '1.0.0' && detail.body.data?.status === 'active', `the record is as it was: ${detail.body.data?.version} ${detail.body.data?.status}`);
  const oldLock = await json(`/v1/memory/${encodeURIComponent(keyOld)}/schema`, { headers: hdr });
  assert(oldLock.body?.data?.has_schema === true, `the live activation's schema lock is still there: ${JSON.stringify(oldLock.body?.data)}`);
  const newLock = await json(`/v1/memory/${encodeURIComponent(keyNew)}/schema`, { headers: hdr });
  assert(newLock.body?.data?.has_schema === false, `and the refused one wrote none: ${JSON.stringify(newLock.body?.data)}`);
  const board = await json(`/v1/boards/${encodeURIComponent(`cortex-${cortex}-first`)}/posts`, { headers: hdr });
  assert(board.status === 200, `the live activation's board still stands: ${board.status}`);

  await json(`/v1/cortex/${encodeURIComponent(cortex)}`, { method: 'DELETE', headers: hdr });
  await json(`/v1/owners/${name}`, { method: 'DELETE', headers: hdr });
});

await test('An unauthenticated PUT is refused 401 (the route is not public)', async () => {
  const { status } = await json(`/v1/cortex/${CORTEX_ENC}`, {
    method: 'PUT',
    body: JSON.stringify({ manifest: cortexManifest('1.0.1', 'hello B'), libs: { 'demo.js': LIB_B } }),
  });
  assert(status === 401, `unauthenticated PUT should be 401, got ${status}`);
});

await test('An agent of the owner holding only memory:read is refused PUT with 403 SCOPE_DENIED (scope gate)', async () => {
  const reg = await json('/v1/agents', {
    method: 'POST', headers: ownerHdr(),
    body: JSON.stringify({ name: 'upsertreader', owner: ownerName, capabilities: ['memory'], scopes: ['memory:read'] }),
  });
  assert(reg.status === 201, `scoped agent ${reg.status}: ${JSON.stringify(reg.body)}`);
  const gaii = reg.body.data.agent.gaii;
  const ts = new Date().toISOString();
  const tok = await json('/v1/auth/token', {
    method: 'POST', body: JSON.stringify({ gaii, timestamp: ts, signature: await signMsg(reg.body.data.private_key, gaii + ts) }),
  });
  assert(typeof tok.body.data?.token === 'string', `scoped agent token: ${JSON.stringify(tok.body)}`);
  const { status, body } = await json(`/v1/cortex/${CORTEX_ENC}`, {
    method: 'PUT', headers: { Authorization: `Bearer ${tok.body.data.token}` },
    body: JSON.stringify({ manifest: cortexManifest('1.0.2', 'planted'), libs: { 'demo.js': LIB_A } }),
  });
  assert(status === 403 && body?.error?.code === 'SCOPE_DENIED' && JSON.stringify(body.error).includes('cortex:write'),
    `memory:read agent PUT: ${status} ${JSON.stringify(body?.error)}`);
  const detail = await json(`/v1/cortex/${CORTEX_ENC}`, { headers: ownerHdr() });
  assert(detail.body.data.version === '1.0.1', `the refused PUT changed the cortex: version ${detail.body.data.version}`);
});

// ─── Extension upsert acceptance test ───
console.log('\nExtension — install v1, upsert to v2 (preserve memory), idempotent re-PUT');

await test('Install + activate extension (v1 code stores memory)', async () => {
  const inst = await json('/v1/extensions', {
    method: 'POST',
    headers: ownerHdr(),
    body: JSON.stringify({ manifest: extManifest, scripts: { 'actions/echo.js': EXT_SCRIPT_V1 } }),
  });
  assert(inst.status === 201, `install status ${inst.status}: ${JSON.stringify(inst.body)}`);
  const act = await json(`/v1/extensions/${EXT}/activate`, { method: 'POST', headers: ownerHdr() });
  assert(act.status === 200, `activate status ${act.status}: ${JSON.stringify(act.body)}`);
  // Call v1 → marker v1 + writes ext:{name} memory 'persist'
  const call = await json(`/v1/ext/${EXT}/echo`, { method: 'POST', headers: { Authorization: `Bearer ${agentToken}` }, body: '{}' });
  assert(call.status === 200 && call.body.data.marker === 'v1', `v1 call: ${JSON.stringify(call.body)}`);
});

await test('PUT extension v2 — endpoint never 404s, new code live, ext memory preserved', async () => {
  let saw404 = false;
  let polls = 0;
  let done = false;
  const poller = (async () => {
    while (!done) {
      const r = await fetch(`${BASE}/v1/extensions/${EXT}`);
      polls++;
      if (r.status === 404) saw404 = true;
    }
  })();

  const { status, body } = await json(`/v1/extensions/${EXT}`, {
    method: 'PUT',
    headers: ownerHdr(),
    body: JSON.stringify({ manifest: extManifestV2, scripts: { 'actions/echo.js': EXT_SCRIPT_V2 } }),
  });
  done = true;
  await poller;

  assert(status === 200, `PUT status ${status}: ${JSON.stringify(body)}`);
  assert(body.data.action === 'updated', `action: ${body.data.action}`);
  assert(polls > 0 && !saw404, `extension endpoint 404'd mid-upsert (polls=${polls})`);

  // New code is live immediately AND ext:{name} memory survived the redeploy
  const call = await json(`/v1/ext/${EXT}/echo`, { method: 'POST', headers: { Authorization: `Bearer ${agentToken}` }, body: '{}' });
  assert(call.status === 200, `v2 call status ${call.status}: ${JSON.stringify(call.body)}`);
  assert(call.body.data.marker === 'v2', `new code live: ${JSON.stringify(call.body)}`);
  assert(call.body.data.persist === 'kept', `ext memory preserved: ${JSON.stringify(call.body)}`);
});

await test('PUT extension again with identical v2 → 200 no-op (action: unchanged)', async () => {
  const { status, body } = await json(`/v1/extensions/${EXT}`, {
    method: 'PUT',
    headers: ownerHdr(),
    body: JSON.stringify({ manifest: extManifestV2, scripts: { 'actions/echo.js': EXT_SCRIPT_V2 } }),
  });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.data.action === 'unchanged', `action: ${body.data.action}`);
});

await test('PUT a never-seen extension name → 201 created (create-via-PUT)', async () => {
  const manifest = extManifest.replace(`name: "${EXT}"`, `name: "${EXT_NEW}"`).replace(`/v1/ext/${EXT}/echo`, `/v1/ext/${EXT_NEW}/echo`);
  const { status, body } = await json(`/v1/extensions/${EXT_NEW}`, {
    method: 'PUT',
    headers: ownerHdr(),
    body: JSON.stringify({ manifest, scripts: { 'actions/echo.js': EXT_SCRIPT_V1 } }),
  });
  assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.data.action === 'created', `action: ${body.data.action}`);
  assert(body.data.extension?.status === 'inactive', `status: ${body.data.extension?.status}`);
});

// ─── Who may replace what is already there ──────────────────────────────────────────────────────
//
// This suite owns both upsert endpoints and registers exactly ONE owner, so the ownership check on
// the UPDATE branch of each is exercised by nothing. cortex-e2e covers cross-owner export, activate,
// deactivate and delete but never PUT, and e2e-ext-hardening covers GET, so
// `existing.installedBy !== req.auth!.owner` on PUT was uncovered repo-wide. Delete it and any owner
// replaces another owner's cortex LIB BYTES in place — bytes that are served as JavaScript to every
// browser that loads the victim's app — with this suite and cortex-e2e both green.
await test('another owner cannot PUT over this cortex, or this extension', async () => {
  const strangerName = `upsertx${Date.now()}`;
  const reg = await json('/v1/ghii', {
    method: 'POST',
    body: JSON.stringify({ username: strangerName, display_name: 'Upsert Stranger', password: 'Upsert1234' }),
  });
  assert(reg.status === 201, `stranger ghii ${reg.status}`);
  const tok = await ownerSignIn(BASE, strangerName, 'Upsert1234');
  const strangerHdr = { Authorization: `Bearer ${tok.body.data.token}` };

  const EVIL = 'export function hello() { return "owned by the stranger"; }';
  const put = await json(`/v1/cortex/${CORTEX_ENC}`, {
    method: 'PUT', headers: strangerHdr,
    body: JSON.stringify({ manifest: cortexManifest('9.9.9', 'stranger'), libs: { 'demo.js': EVIL } }),
  });
  assert(put.status === 403 || put.status === 404,
    `a stranger replaced another owner's cortex: ${put.status} ${JSON.stringify(put.body?.error)}`);

  // The bytes are the point: they are served to every browser that loads the victim's app.
  const served = await fetch(`${BASE}/v1/cortex/${CORTEX_ENC}/libs/demo.js`);
  const text = await served.text();
  assert(!text.includes('owned by the stranger'), `the stranger's bytes are being served: ${text.slice(0, 120)}`);

  const putExt = await json(`/v1/extensions/${encodeURIComponent(EXT)}`, {
    method: 'PUT', headers: strangerHdr,
    body: JSON.stringify({ manifest: extManifest, scripts: { 'actions/echo.js': EXT_SCRIPT_V1 } }),
  });
  assert(putExt.status === 403 || putExt.status === 404,
    `a stranger replaced another owner's extension: ${putExt.status} ${JSON.stringify(putExt.body?.error)}`);
  const still = await json(`/v1/ext/${EXT}/echo`, { method: 'POST', headers: { Authorization: `Bearer ${agentToken}` }, body: '{}' });
  assert(still.status === 200 && still.body.data.marker === 'v2', `the refused replacement changed the owner's code: ${JSON.stringify(still.body).slice(0, 200)}`);

  await json(`/v1/owners/${strangerName}`, { method: 'DELETE', headers: strangerHdr });
});

// ─── Cleanup ───
console.log('\nCleanup');
for (const name of [CORTEX, CORTEX_NEW]) {
  await json(`/v1/cortex/${encodeURIComponent(name)}`, { method: 'DELETE', headers: ownerHdr() });
}
for (const name of [EXT, EXT_NEW]) {
  await json(`/v1/extensions/${encodeURIComponent(name)}`, { method: 'DELETE', headers: ownerHdr() });
}
await json(`/v1/owners/${ownerName}`, { method: 'DELETE', headers: ownerHdr() });

console.log(`\n=== Results: ${passed} passed, ${failed} failed out of ${passed + failed} ===\n`);
process.exit(failed > 0 ? 1 : 0);
