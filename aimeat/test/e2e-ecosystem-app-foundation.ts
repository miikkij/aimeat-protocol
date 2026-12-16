/**
 * @file e2e-ecosystem-app-foundation.ts
 * @description E2E tests for the ecosystem-apps foundation (GEAI principal, chunk 1). Covers the
 *   "hello integration" handshake (hello → owner approve → token pickup), the GEAI writing into its
 *   own eco: memory namespace, the owner seeing that write via owner-scope aggregation, the stored
 *   EcosystemAppRecord (status active, scopes, pinned publicKey), and failure modes (scope enforced,
 *   poll-before-approval). Also unit-asserts the gaii.ts GEAI/GAII discrimination. Additive: the
 *   agent path is unaffected (regression covered by e2e-agent-onboarding).
 * @version-history
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-12-15 — Rule 2b: the record is read back after the refreshed GEAI's refused delete.
 *   2026-11-15 — Phase 10: a hello declaring a memory area and an organism area shows and stores only
 *     the organism area, and the app still writes and reads its own namespace (audit 2026-11 L045).
 *     Phase 9's ticked area is an organism area: the memory area it ticked is no longer shown, a
 *     behaviour change the developer approved on 2026-11-15.
 *   2026-11-15 — Audit M262, M263: another owner cannot approve a hello, a second approve is 409, and
 *     a denied hello polls to access_denied with no app record.
 *   2026-10-25 — Phase 9: the Outside apps row's approval sends the data areas left ticked, and an
 *     unticked organisms-wide area is not granted (secaudit2026oct22, lead 2378, the portal part).
 *   2026-10-25 — owner_scope on PUT and restore stays inside the ecosystem app's own namespace, and a
 *     sibling agent keeps the reach (secaudit2026oct22, memory-key-route:owner-scope-ecosystem-not-excluded).
 *   v1.5.0 — 2026-10-09 — The app pins a real Ed25519 key, and a refresh needs a fresh signature by
 *     it: no proof and a foreign key are refused, the pinned key's proof renews the credential with
 *     its `auth_time` and the date of the next approval (secrets audit 2026-10-09, S-2).
 *   v1.4.0 — 2026-08-17 — E2E quality, ecosystem-app-foundation :195 and :203. Every approval in the file
 *     echoed the hello, so the suite was equally true of a node that grants whatever the app asked for
 *     and ignores the owner entirely — which is the opposite of what the consent screen promises.
 *     Phase 3b approves LESS than was requested and follows it through: the token carries only the
 *     granted scope, the withheld one is refused 403 at the door, the granted one still works, and the
 *     stored record says what the owner decided. And the device code, a one-shot that nothing in the
 *     corpus had ever sent twice, is now redeemed twice — after waiting out the poll interval, because
 *     a fast repeat is answered by that guard before the one-shot is reached, and the test passes
 *     against a redeemable code if you skip the wait.
 *   v1.0.0 — 2026-06-14 — Initial creation (ecosystem-apps foundation, chunk 1).
 *   v1.1.0 — 2026-06-15 — Add Phase 5 for GET /v1/ecosystem-apps/:app/data — owner lists the memory
 *     an app wrote (happy path) + 404 for an app the owner never connected.
 *   v1.2.0 — 2026-06-16 — Add Phase 6 for the app's OWN bilingual Markdown `setup:{fi,en}` guide:
 *     hello with a manifest carrying `setup` → approve → GET /v1/ecosystem-apps returns `setup`
 *     (happy path), and an app connected WITHOUT a setup guide returns `setup: null` (fallback case).
 *   v1.3.0 — 2026-06-16 — Add Phase 7 for the app's `automation.recommended_agents` (name + match_tags
 *     + bilingual why): hello with a manifest carrying recommended_agents → approve → GET returns them
 *     intact (happy path), and a recommendation entry MISSING the required `why` fails static validation.
 */

// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=ecosystem-app-foundation

import {
  parseGAII, isValidGAII, isGEAI, parseGEAI, isValidGEAI, buildGEAI,
  parseGaiiLoose, isSameOwner, resolveIdentity,
} from '../src/utils/gaii.js';
import { generateKeyPair, sign as signWith } from '../src/auth/keypair.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void> | void) {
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

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

async function json(path: string, opts: RequestInit = {}, retries = 5): Promise<{ status: number; body: any }> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const res = await fetch(`${BASE}${path}`, {
      ...opts,
      headers: { 'Content-Type': 'application/json', ...opts.headers },
    });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text(), _ct: ct };
    if (res.status === 429 && attempt < retries) {
      const retryAfter = Number(res.headers.get('Retry-After') || '5');
      await sleep(retryAfter * 1000 + 500);
      continue;
    }
    return { status: res.status, body };
  }
  throw new Error('unreachable');
}

import { registerOwner } from './helpers/owner-login.js';
// The Outside apps row's own body builder (pure, no imports), so this asserts what the page sends.
import { chosenAreas } from '../public/views/profile/ecosystem-tab.helpers.js';
import { makeAgent } from './helpers/mcp-session.js';
import { sameJson } from './helpers/same-json.js';

const GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

// ─── State ───
const ownerName = `ecoowner${Date.now()}`;
let ownerToken = '';
let geai = '';
let geaiToken = '';
const APP = 'zendesk';
// The app's own Ed25519 keypair. The public half is pinned at hello; the private half signs the
// proof a refresh needs (secrets audit 2026-10-09, S-2).
const APP_KEYS = await generateKeyPair();
const APP_PUBKEY = APP_KEYS.publicKey;
const MEM_KEY = 'service.zendesk.refined';

console.log('\n=== AIMEAT Ecosystem-App Foundation E2E Test ===\n');
console.log(`Base: ${BASE}`);
console.log(`Node: ${NODE_ID}\n`);

// ─── Phase 0: identity unit assertions (gaii.ts) ───
console.log('Phase 0 — Identity helpers (gaii.ts)');

await test('parseGAII rejects an eco: identity', () => {
  const sample = `eco:${APP}#teppo@${NODE_ID}`;
  assert(parseGAII(sample) === null, 'parseGAII must return null for eco: strings');
  assert(isValidGAII(sample) === false, 'isValidGAII must be false for eco: strings');
});

await test('parseGEAI / isGEAI / buildGEAI round-trip', () => {
  const built = buildGEAI(APP, 'teppo', NODE_ID);
  assert(built === `eco:${APP}#teppo@${NODE_ID}`, `buildGEAI shape: ${built}`);
  assert(isGEAI(built) === true, 'isGEAI true for a GEAI');
  assert(isValidGEAI(built) === true, 'isValidGEAI true for a valid GEAI');
  const p = parseGEAI(built);
  assert(p !== null && p.app === APP && p.owner === 'teppo' && p.node === NODE_ID, `parseGEAI parts: ${JSON.stringify(p)}`);
});

await test('parseGaiiLoose / isSameOwner are GEAI-aware', () => {
  const g = `eco:${APP}#teppo@${NODE_ID}`;
  const loose = parseGaiiLoose(g);
  assert(loose.owner === 'teppo', `loose owner should be teppo, got ${loose.owner}`);
  assert(loose.agent === APP, `loose agent should be the bare app name, got ${loose.agent}`);
  assert(isSameOwner(`teppo@${NODE_ID}`, g) === true, 'isSameOwner(ghii, geai) must hold for same owner');
});

await test('resolveIdentity returns the GEAI verbatim for ecosystem-role sessions', () => {
  const sub = `eco:${APP}#teppo@${NODE_ID}`;
  const r = resolveIdentity({ sub, owner: 'teppo', roles: ['ecosystem'] }, NODE_ID);
  assert(r === sub, `ecosystem session must resolve to its sub verbatim, got ${r}`);
  // And an owner session still resolves to GHII (unchanged behavior)
  const ro = resolveIdentity({ sub: 'teppo', owner: 'teppo', roles: ['owner'] }, NODE_ID);
  assert(ro === `teppo@${NODE_ID}`, `owner session must resolve to GHII, got ${ro}`);
});

// ─── Setup: owner ───
console.log('\nSetup — Owner');

await test('Register owner', async () => {
  ownerToken = (await registerOwner(BASE, ownerName)).token;
  assert(typeof ownerToken === 'string' && ownerToken.length > 0, 'got owner token');
});

// ─── Phase 1: hello integration handshake (happy path) ───
console.log('\nPhase 1 — Hello integration handshake');

let deviceCode = '';
let userCode = '';

await test('App says hello → pending request created', async () => {
  const { status, body } = await json('/v1/ecosystem-apps/hello', {
    method: 'POST',
    body: JSON.stringify({
      owner: ownerName,
      app: APP,
      display_name: 'Zendesk',
      public_key: APP_PUBKEY,
      scopes: ['memory:read', 'memory:write'],
      data_areas: [{ area: 'memory', pattern: 'service.zendesk.*', rights: ['read', 'write'] }],
      bound_ref: 'zendesk-acct-12345',
    }),
  });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.ok === true, `hello failed: ${JSON.stringify(body.error)}`);
  deviceCode = body.data.device_code;
  userCode = body.data.user_code;
  assert(typeof deviceCode === 'string' && deviceCode.length > 0, 'got device_code');
  assert(typeof userCode === 'string' && userCode.length > 0, 'got user_code');
});

await test('Owner lists pending → sees the request', async () => {
  const { status, body } = await json('/v1/ecosystem-apps/pending', {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  const reqs = body.data.requests as any[];
  const found = reqs.find(r => r.user_code === userCode);
  assert(!!found, `pending request ${userCode} not listed`);
  assert(found.app === APP, `app mismatch: ${found.app}`);
});

await test('Owner approves with scopes + data-areas', async () => {
  const { status, body } = await json(`/v1/ecosystem-apps/${userCode}/approve`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ action: 'approve', scopes: ['memory:read', 'memory:write'] }),
  });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.data.status === 'approved', `expected approved, got ${body.data.status}`);
  geai = body.data.geai;
  assert(geai === `eco:${APP}#${ownerName}@${NODE_ID}`, `unexpected geai: ${geai}`);
});

await test('App polls token → receives the GEAI credential (once)', async () => {
  const { status, body } = await json('/v1/ecosystem-apps/token', {
    method: 'POST',
    body: JSON.stringify({ device_code: deviceCode, grant_type: GRANT }),
  });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  geaiToken = body.access_token;
  assert(typeof geaiToken === 'string' && geaiToken.length > 0, 'got GEAI access_token');
  assert(body.geai === geai, `token geai mismatch: ${body.geai}`);
  assert(Array.isArray(body.scopes) && body.scopes.includes('memory:write'), 'scopes include memory:write');
});

/**
 * The device code is a one-shot. Nothing in the corpus had ever sent one twice: every eco suite polls
 * exactly once, so a code that stayed live after redemption would go unnoticed — and this endpoint is
 * unauthenticated, which makes the one-shot the only thing between a leaked device_code and a second
 * live GEAI bearer for somebody else's app.
 */
await test('The same device code cannot be redeemed twice', async () => {
  // The poll-interval guard stands in FRONT of the redemption branch and answers a fast repeat with
  // 400 slow_down, so a second poll sent immediately never reaches the one-shot at all: measured, a
  // node with the credential left redeemable passes that version of this test. The interval has to be
  // waited out for the assertion to be about what it says it is.
  const first = await json('/v1/ecosystem-apps/token', {
    method: 'POST', body: JSON.stringify({ device_code: deviceCode, grant_type: GRANT }),
  });
  const wait = Number((first.body?.error_description ?? '').match(/Wait (\d+)/)?.[1] ?? 5) + 1;
  await new Promise(r => setTimeout(r, wait * 1000));

  const second = await json('/v1/ecosystem-apps/token', {
    method: 'POST', body: JSON.stringify({ device_code: deviceCode, grant_type: GRANT }),
  });
  const carried = second.body?.access_token ?? second.body?.token ?? second.body?.geai;
  assert(!carried, `a second redemption of the same device code handed out a credential: ${JSON.stringify(second.body)}`);
  assert(second.status === 400, `a second redemption should be refused, got ${second.status}: ${JSON.stringify(second.body)}`);
  assert(second.body?.error === 'expired_token',
    `the refusal must be the one-shot, not the poll interval: ${JSON.stringify(second.body)}`);
});

// ─── Phase 2: GEAI writes its own namespace; owner sees it via aggregation ───
console.log('\nPhase 2 — GEAI memory write + owner aggregation');

await test('GEAI writes a memory entry (scope-enforced, eco: namespace)', async () => {
  const { status, body } = await json('/v1/memory', {
    method: 'POST',
    headers: { Authorization: `Bearer ${geaiToken}` },
    body: JSON.stringify({ key: MEM_KEY, value: { ticket: 'resolved' }, visibility: 'private' }),
  });
  assert(status === 200 || status === 201, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.ok === true, `write failed: ${JSON.stringify(body.error)}`);
});

await test('GEAI reads its own entry back under the eco: namespace', async () => {
  // getMemory is keyed by the resolved identity (the GEAI's eco: sub). A 200 here means the entry
  // lives in the GEAI's OWN namespace — a different principal would 404.
  const { status, body } = await json(`/v1/memory/${encodeURIComponent(MEM_KEY)}`, {
    headers: { Authorization: `Bearer ${geaiToken}` },
  });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.data.value?.ticket === 'resolved', `value round-trip failed: ${JSON.stringify(body.data.value)}`);
});

await test('Owner sees the GEAI entry via owner-scope aggregation', async () => {
  const { status, body } = await json('/v1/memory', {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  const items = body.data.items as any[];
  const found = items.find(i => i.key === MEM_KEY && i.owner_gaii === geai);
  assert(!!found, `owner aggregation must include the GEAI write under ${geai}`);
});

// ─── Phase 3: stored record assertions ───
console.log('\nPhase 3 — EcosystemAppRecord');

await test('Owner lists ecosystem apps → record is active with the right grant', async () => {
  const { status, body } = await json('/v1/ecosystem-apps', {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  const apps = body.data.ecosystem_apps as any[];
  const rec = apps.find(a => a.geai === geai);
  assert(!!rec, `ecosystem app ${geai} not listed`);
  assert(rec.status === 'active', `expected status active, got ${rec.status}`);
  assert(rec.scopes.includes('memory:write'), 'record scopes include memory:write');
  assert(rec.public_key === APP_PUBKEY, 'record pinned the app publicKey (TOFU)');
});

// ─── Phase 3b: the owner's NARROWING is the whole consent screen ───
console.log('\nPhase 3b — The owner grants less than the app asked for');

/**
 * Every approval in this file echoes the hello. So each one is consistent with a node that ignores
 * the owner's list entirely and grants whatever the app requested, which is the opposite of what the
 * consent screen promises: the app proposes, the person decides. The record assertion in Phase 3
 * cannot separate the two either, because it checks a scope that was both asked for AND granted.
 */
const NARROW_APP = 'narrowdesk';
let narrowUserCode = '';
let narrowGeaiToken = '';

await test('An app asks for read+write and the owner approves read only', async () => {
  const hello = await json('/v1/ecosystem-apps/hello', {
    method: 'POST',
    body: JSON.stringify({
      owner: ownerName, app: NARROW_APP, display_name: 'Narrowdesk', public_key: APP_PUBKEY,
      scopes: ['memory:read', 'memory:write'],
      data_areas: [{ area: 'memory', pattern: 'service.narrowdesk.*', rights: ['read', 'write'] }],
      bound_ref: 'narrow-acct-1',
    }),
  });
  assert(hello.status === 200, `hello ${hello.status}: ${JSON.stringify(hello.body)}`);
  narrowUserCode = hello.body.data.user_code;
  const narrowDeviceCode = hello.body.data.device_code;

  const approve = await json(`/v1/ecosystem-apps/${narrowUserCode}/approve`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ action: 'approve', scopes: ['memory:read'] }),
  });
  assert(approve.status === 200, `approve ${approve.status}: ${JSON.stringify(approve.body)}`);
  assert(approve.body.data.status === 'approved', `expected approved, got ${approve.body.data.status}`);

  const token = await json('/v1/ecosystem-apps/token', {
    method: 'POST',
    body: JSON.stringify({ device_code: narrowDeviceCode, grant_type: GRANT }),
  });
  assert(token.status === 200, `token ${token.status}: ${JSON.stringify(token.body)}`);
  narrowGeaiToken = token.access_token ?? token.body.access_token;
  assert(typeof narrowGeaiToken === 'string' && narrowGeaiToken.length > 0, 'got the narrowed GEAI token');
  const scopes = (token.body.scopes ?? token.scopes) as string[];
  assert(Array.isArray(scopes) && scopes.includes('memory:read'), `the granted scope is missing: ${JSON.stringify(scopes)}`);
  assert(!scopes.includes('memory:write'), `the app was handed the scope the owner withheld: ${JSON.stringify(scopes)}`);
});

await test('…and the withheld scope is refused at the door, while the granted one works', async () => {
  const write = await json('/v1/memory', {
    method: 'POST',
    headers: { Authorization: `Bearer ${narrowGeaiToken}` },
    body: JSON.stringify({ key: `service.${NARROW_APP}.attempt`, value: { x: 1 }, visibility: 'private' }),
  });
  assert(write.status === 403, `the withheld scope must be refused, got ${write.status}: ${JSON.stringify(write.body)}`);
  assert(write.body.error?.code === 'SCOPE_DENIED', `expected SCOPE_DENIED, got ${write.body.error?.code}`);

  // The other half: the narrowing removed ONE scope rather than breaking the grant.
  const read = await json('/v1/memory', { headers: { Authorization: `Bearer ${narrowGeaiToken}` } });
  assert(read.status === 200, `the granted scope must still work, got ${read.status}`);
});

await test('…and the stored record says what the owner decided, not what the app asked', async () => {
  const { status, body } = await json('/v1/ecosystem-apps', { headers: { Authorization: `Bearer ${ownerToken}` } });
  assert(status === 200, `list ${status}`);
  const rec = (body.data.ecosystem_apps as any[]).find(a => String(a.geai).startsWith(`eco:${NARROW_APP}#`));
  assert(!!rec, `the narrowed app is not listed: ${JSON.stringify((body.data.ecosystem_apps as any[]).map(a => a.geai))}`);
  assert(rec.scopes.includes('memory:read'), `record is missing the granted scope: ${JSON.stringify(rec.scopes)}`);
  assert(!rec.scopes.includes('memory:write'), `the record kept the scope the owner withheld: ${JSON.stringify(rec.scopes)}`);
});

// ─── Phase 4: failure modes ───
console.log('\nPhase 4 — Failure modes');

// A20 (E2E test-quality audit). The scope test below proves the fence holds on the way in. Nothing
// asked whether the GEAI could change what it IS. POST /v1/auth/refresh kept an agent at ['agent']
// across a refresh for exactly this reason, and its `else` handed the OWNER's roles to every other
// principal — so one call with the GEAI's own bearer returned a token for the same sub carrying
// ['owner'] and no scopes at all, after which requireScope waves it through (owner sessions bypass
// scopes), requireRole('owner') passes, and so does requireOwnerPrincipal — the gate on the
// account's password. Against the pre-fix source this fails: the refreshed token's roles are
// ['owner'] and the delete below succeeds with it.
await test('A GEAI refresh cannot turn it into the owner', async () => {
  const r = await json('/v1/auth/refresh', {
    method: 'POST',
    headers: { Authorization: `Bearer ${geaiToken}` },
    body: JSON.stringify({}),
  });
  // Refusing the refresh outright is also a correct answer; what must not happen is an upgrade.
  if (r.status === 200) {
    const refreshed = r.body.data?.token;
    assert(typeof refreshed === 'string' && refreshed.length > 0, 'a 200 must carry a token');
    const claims = JSON.parse(Buffer.from(refreshed.split('.')[1], 'base64url').toString());
    assert(!(claims.roles ?? []).includes('owner'),
      `the refreshed GEAI token carries owner: ${JSON.stringify(claims.roles)}`);
    assert(!(claims.roles ?? []).includes('operator'),
      `the refreshed GEAI token carries operator: ${JSON.stringify(claims.roles)}`);
    assert((claims.roles ?? []).includes('ecosystem'),
      `the refreshed token must stay an ecosystem principal, got ${JSON.stringify(claims.roles)}`);
    assert(Array.isArray(claims.scopes) && !claims.scopes.includes('memory:delete'),
      `the refreshed token must keep the approved scopes, got ${JSON.stringify(claims.scopes)}`);

    // The measurable consequence: the scope it was never granted must still be refused.
    const del = await json(`/v1/memory/${encodeURIComponent(MEM_KEY)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${refreshed}` },
    });
    assert(del.status === 403, `the refreshed GEAI deleted a record it has no scope for (${del.status})`);
  } else {
    assert(r.status === 401 || r.status === 403, `unexpected refresh status ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
  }
  // On either branch the record is still there.
  const kept = await json(`/v1/memory/${encodeURIComponent(MEM_KEY)}`, { headers: { Authorization: `Bearer ${geaiToken}` } });
  assert(kept.status === 200 && kept.body.data.value?.ticket === 'resolved', `the record after the refused delete: ${kept.status}`);
});

// S-2 (secrets audit 2026-10-09). The app's key is pinned at hello, and nothing ever checked it: a
// refresh took only the bearer, so a stolen ninety-day token renewed itself for ever. A refresh now
// needs a fresh signature by the pinned key over `<geai><timestamp>`, the agent renewal's message.
const refreshEco = (body: Record<string, unknown>) => json('/v1/auth/refresh', {
  method: 'POST', headers: { Authorization: `Bearer ${geaiToken}` }, body: JSON.stringify(body),
});

await test('A GEAI refresh without proof of its pinned key is refused', async () => {
  const r = await refreshEco({});
  assert(r.status === 401, `a bearer alone renewed the GEAI credential: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  assert(r.body.error?.code === 'ECO_KEY_PROOF_REQUIRED', `code: ${JSON.stringify(r.body.error)}`);
});

await test('A GEAI refresh signed by another key is refused', async () => {
  const other = await generateKeyPair();
  const timestamp = new Date().toISOString();
  const r = await refreshEco({ timestamp, signature: await signWith(other.privateKey, geai + timestamp) });
  assert(r.status === 401, `a foreign key renewed the GEAI credential: ${r.status}`);
  assert(r.body.error?.code === 'ECO_KEY_PROOF_INVALID', `code: ${JSON.stringify(r.body.error)}`);
});

await test('A GEAI refresh signed by the pinned key is renewed, as an ecosystem principal, inside its approval', async () => {
  const timestamp = new Date().toISOString();
  const r = await refreshEco({ timestamp, signature: await signWith(APP_KEYS.privateKey, geai + timestamp) });
  assert(r.status === 200, `the pinned key's proof was refused: ${r.status} ${JSON.stringify(r.body.error)}`);
  const claims = JSON.parse(Buffer.from(String(r.body.data.token).split('.')[1], 'base64url').toString());
  assert(JSON.stringify(claims.roles) === '["ecosystem"]', `roles: ${JSON.stringify(claims.roles)}`);
  assert(typeof claims.auth_time === 'number', `the renewed token carries when the owner approved: ${JSON.stringify(claims)}`);
  assert(typeof r.body.data.reapprove_by === 'string', `the answer says when the owner must approve again: ${JSON.stringify(r.body.data)}`);
  const use = await json('/v1/memory', { headers: { Authorization: `Bearer ${r.body.data.token}` } });
  assert(use.status === 200, `the renewed token works: ${use.status}`);
});

await test('GEAI denied a scope it was not granted (memory:delete) → 403', async () => {
  // The GEAI has memory:read + memory:write but NOT memory:delete. It reaches the route (role OK
  // via requireExternalPrincipal) but requireScope denies — proving scopes are enforced, not bypassed.
  const { status, body } = await json(`/v1/memory/${encodeURIComponent(MEM_KEY)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${geaiToken}` },
  });
  assert(status === 403, `expected 403, got ${status}: ${JSON.stringify(body)}`);
  assert(body.error?.code === 'SCOPE_DENIED', `expected SCOPE_DENIED, got ${body.error?.code}`);
});

// secaudit2026oct22 (memory-key-route:owner-scope-ecosystem-not-excluded). An ecosystem app works in
// its own eco: namespace; ?owner_scope=true on PUT and restore must not reach the records of its
// owner's agents, as it already does not on GET and on the list. A sibling agent keeps that reach.
await test('owner_scope on PUT and restore does not reach the owner\'s agents for an ecosystem app; a sibling agent keeps it', async () => {
  const owner = { name: ownerName, token: ownerToken };
  const writer = await makeAgent(BASE, owner, ['memory:read', 'memory:write', 'memory:delete']);
  const sibling = await makeAgent(BASE, owner, ['memory:read', 'memory:write']);
  const asAgent = (t: string) => ({ Authorization: `Bearer ${t}` });
  const KEY = 'probe.r6e.agentrec';
  const BIN = 'probe.r6e.binned';
  for (const k of [KEY, BIN]) {
    const w = await json('/v1/memory', { method: 'POST', headers: asAgent(writer.token), body: JSON.stringify({ key: k, value: { from: 'agent' }, visibility: 'private' }) });
    assert(w.status === 200 || w.status === 201, `agent write ${k}: ${w.status} ${JSON.stringify(w.body?.error)}`);
  }
  const del = await json(`/v1/memory/${encodeURIComponent(BIN)}`, { method: 'DELETE', headers: asAgent(writer.token) });
  assert(del.status === 200, `agent delete: ${del.status} ${JSON.stringify(del.body?.error)}`);

  const probe = await json(`/v1/memory/${encodeURIComponent(KEY)}?owner_scope=true`, {
    method: 'PUT', headers: asAgent(geaiToken), body: JSON.stringify({ value: { from: 'eco' }, version: 99 }),
  });
  assert(probe.status === 404, `an ecosystem app's owner_scope PUT reached an agent's record: ${probe.status} ${JSON.stringify(probe.body)}`);
  const put = await json(`/v1/memory/${encodeURIComponent(KEY)}?owner_scope=true`, {
    method: 'PUT', headers: asAgent(geaiToken), body: JSON.stringify({ value: { from: 'eco' }, version: 1 }),
  });
  assert(put.status === 404, `an ecosystem app's owner_scope PUT wrote an agent's record: ${put.status} ${JSON.stringify(put.body)}`);
  const restore = await json(`/v1/memory/${encodeURIComponent(BIN)}/restore?owner_scope=true`, { method: 'POST', headers: asAgent(geaiToken) });
  assert(restore.status === 404, `an ecosystem app's owner_scope restore reached an agent's bin: ${restore.status} ${JSON.stringify(restore.body)}`);
  const still = await json(`/v1/memory/${encodeURIComponent(KEY)}`, { headers: asAgent(writer.token) });
  assert(still.status === 200 && still.body.data.value?.from === 'agent', `the agent's record changed: ${JSON.stringify(still.body?.data?.value)}`);

  // The designed same-owner reach: a sibling agent updates the record with owner_scope.
  const sib = await json(`/v1/memory/${encodeURIComponent(KEY)}?owner_scope=true`, {
    method: 'PUT', headers: asAgent(sibling.token), body: JSON.stringify({ value: { from: 'sibling' }, version: 1 }),
  });
  assert(sib.status === 200, `a sibling agent's owner_scope PUT was refused: ${sib.status} ${JSON.stringify(sib.body?.error)}`);
  // The ecosystem app still updates its own record.
  const own = await json(`/v1/memory/${encodeURIComponent(MEM_KEY)}`, { headers: asAgent(geaiToken) });
  const ownPut = await json(`/v1/memory/${encodeURIComponent(MEM_KEY)}?owner_scope=true`, {
    method: 'PUT', headers: asAgent(geaiToken), body: JSON.stringify({ value: { ticket: 'resolved' }, version: own.body.data.version }),
  });
  assert(ownPut.status === 200, `the ecosystem app could not update its own record: ${ownPut.status} ${JSON.stringify(ownPut.body?.error)}`);
});

await test('Polling token before approval → authorization_pending', async () => {
  // A fresh hello whose request is never approved.
  const hello = await json('/v1/ecosystem-apps/hello', {
    method: 'POST',
    body: JSON.stringify({ owner: ownerName, app: 'pendingapp', public_key: APP_PUBKEY }),
  });
  assert(hello.body.ok === true, `hello failed: ${JSON.stringify(hello.body.error)}`);
  const { status, body } = await json('/v1/ecosystem-apps/token', {
    method: 'POST',
    body: JSON.stringify({ device_code: hello.body.data.device_code, grant_type: GRANT }),
  });
  assert(status === 400, `expected 400, got ${status}`);
  assert(body.error === 'authorization_pending', `expected authorization_pending, got ${body.error}`);
});

const helloAs = (app: string) => json('/v1/ecosystem-apps/hello', { method: 'POST', body: JSON.stringify({ owner: ownerName, app, public_key: APP_PUBKEY, scopes: ['memory:read'] }) });
const decide = (code: string, token: string, action: string) => json(`/v1/ecosystem-apps/${code}/approve`, {
  method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ action, scopes: ['memory:read'] }),
});

await test('Only the named account approves a hello, and a processed request answers 409 ALREADY_PROCESSED (M262)', async () => {
  const other = await registerOwner(BASE, `ecoother${Date.now()}`);
  const hello = await helloAs('claimdesk');
  assert(hello.status === 200, `hello: ${hello.status}`);
  const theirs = await decide(hello.body.data.user_code, other.token, 'approve');
  assert(theirs.status === 403 && theirs.body?.error?.code === 'ACCESS_DENIED', `another owner's approve: ${theirs.status} ${JSON.stringify(theirs.body?.error)}`);
  const mine = await decide(hello.body.data.user_code, ownerToken, 'approve');
  assert(mine.status === 200 && mine.body.data.geai === `eco:claimdesk#${ownerName}@${NODE_ID}`, `rightful approve: ${mine.status} ${JSON.stringify(mine.body?.data ?? mine.body?.error)}`);
  const again = await decide(hello.body.data.user_code, ownerToken, 'approve');
  assert(again.status === 409 && again.body?.error?.code === 'ALREADY_PROCESSED', `second approve: ${again.status} ${JSON.stringify(again.body?.error)}`);
  await json(`/v1/owners/${encodeURIComponent(other.name)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${other.token}` } });
});

await test('A denied hello polls to access_denied with no credential, and no app record is made (M263)', async () => {
  const hello = await helloAs('denydesk');
  const denied = await decide(hello.body.data.user_code, ownerToken, 'deny');
  assert(denied.status === 200 && denied.body.data.status === 'denied', `deny: ${denied.status} ${JSON.stringify(denied.body)}`);
  const tok = await json('/v1/ecosystem-apps/token', { method: 'POST', body: JSON.stringify({ device_code: hello.body.data.device_code, grant_type: GRANT }) });
  assert(tok.status === 400 && tok.body.error === 'access_denied' && !tok.body.access_token, `poll after deny: ${tok.status} ${JSON.stringify(tok.body)}`);
  const apps = (await json('/v1/ecosystem-apps', { headers: { Authorization: `Bearer ${ownerToken}` } })).body.data.ecosystem_apps as any[];
  assert(!apps.some(a => String(a.geai).startsWith('eco:denydesk#')), 'a denied app is listed');
});

// ─── Phase 5: owner lists the memory the app wrote (GET /:app/data) ───
console.log('\nPhase 5 — Owner lists the app\'s written data');

await test('Owner GET /v1/ecosystem-apps/:app/data → sees the GEAI write', async () => {
  const { status, body } = await json(`/v1/ecosystem-apps/${encodeURIComponent(APP)}/data`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.ok === true, `data list failed: ${JSON.stringify(body.error)}`);
  const items = body.data.items as any[];
  const found = items.find(i => i.key === MEM_KEY);
  assert(!!found, `app data must include the written key ${MEM_KEY}`);
  assert(found.value?.ticket === 'resolved', `value mismatch: ${JSON.stringify(found.value)}`);
  assert(found.visibility === 'private', `visibility mismatch: ${found.visibility}`);
  assert(typeof body.data.total === 'number' && body.data.total >= 1, `total should be >= 1, got ${body.data.total}`);
});

await test('Owner GET data for an app they never connected → 404', async () => {
  const { status, body } = await json('/v1/ecosystem-apps/neverconnected/data', {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert(status === 404, `expected 404, got ${status}: ${JSON.stringify(body)}`);
  assert(body.error?.code === 'NOT_FOUND', `expected NOT_FOUND, got ${body.error?.code}`);
});

// ─── Phase 6: the app's OWN bilingual Markdown setup guide (manifest `setup:{fi,en}`) ───
console.log('\nPhase 6 — App-provided setup guide (manifest setup:{fi,en})');

const SETUP_APP = 'feedbackdesk';
const SETUP_FI = '# Näin asennat\n\nLiitä **agenttisi** ja valitse organismi.';
const SETUP_EN = '# How to set up\n\nConnect your **agent** and pick an organism.';
let setupDeviceCode = '';
let setupUserCode = '';

await test('App says hello WITH a manifest carrying setup:{fi,en} → pending request created', async () => {
  const { status, body } = await json('/v1/ecosystem-apps/hello', {
    method: 'POST',
    body: JSON.stringify({
      owner: ownerName,
      app: SETUP_APP,
      display_name: 'Feedback Desk',
      public_key: APP_PUBKEY,
      scopes: ['memory:read', 'memory:write'],
      manifest: {
        app: SETUP_APP,
        scopes: ['memory:read', 'memory:write'],
        setup: { fi: SETUP_FI, en: SETUP_EN },
      },
    }),
  });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.ok === true, `hello failed: ${JSON.stringify(body.error)}`);
  // The manifest is well-formed → static validation must pass (so approval isn't blocked).
  assert(body.data.validation?.ok === true, `manifest validation should pass: ${JSON.stringify(body.data.validation)}`);
  setupDeviceCode = body.data.device_code;
  setupUserCode = body.data.user_code;
  assert(!!setupDeviceCode && !!setupUserCode, 'got device + user codes');
});

await test('Owner approves the setup-bearing app', async () => {
  const { status, body } = await json(`/v1/ecosystem-apps/${setupUserCode}/approve`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ action: 'approve', scopes: ['memory:read', 'memory:write'] }),
  });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.data.status === 'approved', `expected approved, got ${body.data.status}`);
});

await test('GET /v1/ecosystem-apps returns the app\'s setup guide (both locales)', async () => {
  const { status, body } = await json('/v1/ecosystem-apps', {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  const apps = body.data.ecosystem_apps as any[];
  const rec = apps.find(a => a.app === SETUP_APP);
  assert(!!rec, `ecosystem app ${SETUP_APP} not listed`);
  assert(!!rec.setup, `setup must be present, got ${JSON.stringify(rec.setup)}`);
  assert(rec.setup.fi === SETUP_FI, `setup.fi mismatch: ${rec.setup.fi}`);
  assert(rec.setup.en === SETUP_EN, `setup.en mismatch: ${rec.setup.en}`);
});

await test('An app connected WITHOUT a setup guide returns setup: null (fallback case)', async () => {
  // The original APP (zendesk) was connected in Phase 1 with NO manifest → no setup guide.
  const { status, body } = await json('/v1/ecosystem-apps', {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  const apps = body.data.ecosystem_apps as any[];
  const rec = apps.find(a => a.app === APP);
  assert(!!rec, `ecosystem app ${APP} not listed`);
  assert(rec.setup === null, `setup must be null for an app with no guide, got ${JSON.stringify(rec.setup)}`);
});

// ─── Phase 7: the app's recommended agents (manifest `automation.recommended_agents`) ───
console.log('\nPhase 7 — App-declared recommended agents (automation.recommended_agents)');

const REC_APP = 'feedbackrec';
const REC_AGENTS = [{
  name: 'feedback-wisdom',
  match_tags: ['feedback-analysis', 'consumes:feedback-stats@1'],
  why: {
    fi: 'Lukee tämän appin feedback-statsit ja tuottaa niistä suositukset.',
    en: "Reads this app's feedback stats and turns them into recommendations.",
  },
}];
let recUserCode = '';

await test('App says hello WITH automation.recommended_agents → pending request created', async () => {
  const { status, body } = await json('/v1/ecosystem-apps/hello', {
    method: 'POST',
    body: JSON.stringify({
      owner: ownerName,
      app: REC_APP,
      display_name: 'Feedback Rec',
      public_key: APP_PUBKEY,
      scopes: ['memory:read', 'memory:write'],
      manifest: {
        app: REC_APP,
        scopes: ['memory:read', 'memory:write'],
        automation: {
          schedulable: [{ id: 'publish-stats', produces: 'feedback-stats@1', produces_key: 'feedback.stats', cadences: ['weekly'] }],
          recommended_agents: REC_AGENTS,
        },
      },
    }),
  });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.ok === true, `hello failed: ${JSON.stringify(body.error)}`);
  // The manifest (incl. recommended_agents) is well-formed → static validation must pass.
  assert(body.data.validation?.ok === true, `manifest validation should pass: ${JSON.stringify(body.data.validation)}`);
  recUserCode = body.data.user_code;
  assert(!!recUserCode, 'got user code');
});

await test('Owner approves the recommendation-bearing app', async () => {
  const { status, body } = await json(`/v1/ecosystem-apps/${recUserCode}/approve`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ action: 'approve', scopes: ['memory:read', 'memory:write'] }),
  });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.data.status === 'approved', `expected approved, got ${body.data.status}`);
});

await test('GET /v1/ecosystem-apps returns automation.recommended_agents (name + match_tags + bilingual why)', async () => {
  const { status, body } = await json('/v1/ecosystem-apps', {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  const rec = (body.data.ecosystem_apps as any[]).find(a => a.app === REC_APP);
  assert(!!rec, `ecosystem app ${REC_APP} not listed`);
  const recs = rec.automation?.recommended_agents;
  assert(Array.isArray(recs) && recs.length === 1, `recommended_agents must round-trip, got ${JSON.stringify(rec.automation)}`);
  assert(recs[0].name === 'feedback-wisdom', `name mismatch: ${recs[0].name}`);
  assert(Array.isArray(recs[0].match_tags) && recs[0].match_tags.includes('feedback-analysis'), `match_tags mismatch: ${JSON.stringify(recs[0].match_tags)}`);
  assert(recs[0].why?.fi === REC_AGENTS[0].why.fi && recs[0].why?.en === REC_AGENTS[0].why.en, `why mismatch: ${JSON.stringify(recs[0].why)}`);
});

await test('Failure mode: a recommended_agents entry MISSING `why` fails static validation', async () => {
  const { status, body } = await json('/v1/ecosystem-apps/hello', {
    method: 'POST',
    body: JSON.stringify({
      owner: ownerName,
      app: 'feedbackbad',
      display_name: 'Feedback Bad',
      public_key: APP_PUBKEY,
      scopes: ['memory:read'],
      manifest: {
        app: 'feedbackbad',
        scopes: ['memory:read'],
        // `why` is REQUIRED on each recommended_agents entry — omit it to trip manifest_schema.
        automation: { recommended_agents: [{ name: 'x' }] },
      },
    }),
  });
  assert(status === 200, `hello itself should respond 200, got ${status}: ${JSON.stringify(body)}`);
  assert(body.data.validation?.ok === false, `validation should FAIL for a why-less recommendation: ${JSON.stringify(body.data.validation)}`);
  const schemaCheck = (body.data.validation?.checks as any[]).find(c => c.name === 'manifest_schema');
  assert(schemaCheck && schemaCheck.ok === false, `manifest_schema check should be false: ${JSON.stringify(body.data.validation?.checks)}`);
});

// ─── Phase 8: a hello for an app already connected (secaudit2026oct22, rehello-repins-live-binding-key) ───
console.log('\nPhase 8 — A reconnect of a connected app, with the same key and with a new one');

/** hello → (pending row) → approve → token for `app`, signed with `publicKey`. */
async function connectApp(app: string, publicKey: string): Promise<{ pending: any; token: string }> {
  const hello = await json('/v1/ecosystem-apps/hello', {
    method: 'POST',
    body: JSON.stringify({ owner: ownerName, app, display_name: `Desk ${app}`, public_key: publicKey, scopes: ['memory:read', 'memory:write'] }),
  });
  assert(hello.status === 200, `hello: ${hello.status} ${JSON.stringify(hello.body?.error)}`);
  const list = await json('/v1/ecosystem-apps/pending', { headers: { Authorization: `Bearer ${ownerToken}` } });
  const pending = (list.body.data.requests as any[]).find(r => r.user_code === hello.body.data.user_code);
  const ok = await json(`/v1/ecosystem-apps/${hello.body.data.user_code}/approve`, {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ action: 'approve', scopes: ['memory:read', 'memory:write'] }),
  });
  assert(ok.status === 200, `approve: ${ok.status} ${JSON.stringify(ok.body?.error)}`);
  const tok = await json('/v1/ecosystem-apps/token', { method: 'POST', body: JSON.stringify({ device_code: hello.body.data.device_code, grant_type: GRANT }) });
  assert(typeof tok.body.access_token === 'string', `token: ${JSON.stringify(tok.body)}`);
  return { pending, token: tok.body.access_token as string };
}
const memRead = (token: string) => json('/v1/memory?prefix=eco&limit=1', { headers: { Authorization: `Bearer ${token}` } });

await test('A reconnect with the pinned key is marked as one, and the earlier credential keeps working (yearly re-approval)', async () => {
  const first = await connectApp('deskapp', APP_PUBKEY);
  assert(first.pending.reconnect === false && first.pending.key_changed === false, `a new app is no reconnect: ${JSON.stringify(first.pending)}`);
  const again = await connectApp('deskapp', APP_PUBKEY);
  assert(again.pending.reconnect === true && again.pending.key_changed === false, `same-key reconnect: ${JSON.stringify(again.pending)}`);
  assert((await memRead(first.token)).status === 200, 'the earlier credential still works after a same-key reconnect');
  assert((await memRead(again.token)).status === 200, 'the new credential works');
});

await test('A reconnect with a new key says so with both fingerprints, and approving it ends the earlier credential (key-loss recovery)', async () => {
  const before = await connectApp('deskapp2', APP_PUBKEY);
  const other = (await generateKeyPair()).publicKey;
  const after = await connectApp('deskapp2', other);
  assert(after.pending.reconnect === true && after.pending.key_changed === true, `key-change reconnect: ${JSON.stringify(after.pending)}`);
  assert(typeof after.pending.pinned_key_fingerprint === 'string' && typeof after.pending.key_fingerprint === 'string'
    && after.pending.pinned_key_fingerprint !== after.pending.key_fingerprint, `fingerprints: ${JSON.stringify(after.pending)}`);
  const old = await memRead(before.token);
  assert(old.status === 401, `the credential from before the key change must end, got ${old.status}`);
  assert((await memRead(after.token)).status === 200, 'the credential for the new key works');
});

// secaudit2026oct26, token-pickup-without-pinned-key-proof: a same-key hello carries no proof that
// the requester holds the pinned key, so the owner is told whether the request proved it.
await test('A same-key reconnect without a signature by the pinned key is marked unproven for the owner', async () => {
  await connectApp('deskapp3', APP_PUBKEY);
  const hello = await json('/v1/ecosystem-apps/hello', {
    method: 'POST',
    body: JSON.stringify({ owner: ownerName, app: 'deskapp3', display_name: 'Desk deskapp3', public_key: APP_PUBKEY, scopes: ['memory:read'] }),
  });
  assert(hello.status === 200, `hello: ${hello.status}`);
  const list = await json('/v1/ecosystem-apps/pending', { headers: { Authorization: `Bearer ${ownerToken}` } });
  const row = (list.body.data.requests as any[]).find(r => r.user_code === hello.body.data.user_code);
  assert(row?.reconnect === true && row?.key_changed === false, `same-key reconnect: ${JSON.stringify(row)}`);
  assert(row?.key_proven === false, `an unsigned same-key reconnect must read as unproven: ${JSON.stringify(row)}`);
  await json(`/v1/ecosystem-apps/${hello.body.data.user_code}/approve`, { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` }, body: JSON.stringify({ action: 'deny' }) });
});

await test('A same-key reconnect signed by the pinned key reads as proven and keeps the earlier credential', async () => {
  const first = await connectApp('deskapp4', APP_PUBKEY);
  const signedAt = new Date().toISOString();
  const signature = await signWith(APP_KEYS.privateKey, `aimeat-eco-hello:v1\n${ownerName}\ndeskapp4\n${signedAt}`);
  const hello = await json('/v1/ecosystem-apps/hello', {
    method: 'POST',
    body: JSON.stringify({ owner: ownerName, app: 'deskapp4', display_name: 'Desk deskapp4', public_key: APP_PUBKEY, scopes: ['memory:read', 'memory:write'], proof: { signed_at: signedAt, signature } }),
  });
  assert(hello.status === 200, `hello: ${hello.status}`);
  const list = await json('/v1/ecosystem-apps/pending', { headers: { Authorization: `Bearer ${ownerToken}` } });
  const row = (list.body.data.requests as any[]).find(r => r.user_code === hello.body.data.user_code);
  assert(row?.reconnect === true && row?.key_changed === false && row?.key_proven === true, `a signed reconnect reads as proven: ${JSON.stringify(row)}`);
  const ok = await json(`/v1/ecosystem-apps/${hello.body.data.user_code}/approve`, {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` }, body: JSON.stringify({ action: 'approve', scopes: ['memory:read', 'memory:write'] }),
  });
  assert(ok.status === 200, `approve: ${ok.status}`);
  assert((await memRead(first.token)).status === 200, 'the earlier credential still works after a proven reconnect');
});

// ─── Phase 9: the portal's approval sends the data areas the owner left ticked (secaudit2026oct22, lead 2378) ───
console.log('\nPhase 9 — The Outside apps row lists the data areas, and its approval sends the ticked ones');

await test('An organisms-wide area the owner unticks on the row is not granted; the ticked one is', async () => {
  // The ticked area was a memory one until 2026-11-15, when memory areas stopped being shown or
  // stored (audit 2026-11 L045, Phase 10); a narrower organism area takes its place.
  const asked = [
    { area: 'organisms', pattern: '*', rights: ['read'] },
    { area: 'organisms', pattern: 'org-areadesk-team', rights: ['read', 'write'] },
  ];
  const hello = await json('/v1/ecosystem-apps/hello', {
    method: 'POST',
    body: JSON.stringify({ owner: ownerName, app: 'areadesk', display_name: 'Areadesk', public_key: APP_PUBKEY, scopes: ['memory:read', 'organism:read'], data_areas: asked }),
  });
  assert(hello.status === 200, `hello ${hello.status}`);
  const list = await json('/v1/ecosystem-apps/pending', { headers: { Authorization: `Bearer ${ownerToken}` } });
  const row = (list.body.data.requests as any[]).find(r => r.user_code === hello.body.data.user_code);
  // Compared field by field: PostgreSQL's jsonb keeps the areas but not the order of their keys.
  const shown = (row?.requested_data_areas ?? []) as Array<{ area: string; pattern: string; rights: string[] }>;
  assert(shown.length === asked.length && asked.every((a, i) => shown[i].area === a.area && shown[i].pattern === a.pattern
    && sameJson(shown[i].rights, a.rights)), `the row has the areas to show: ${JSON.stringify(shown)}`);
  // Exactly the body the Outside apps row sends: the Read only preset and the areas left ticked.
  const ok = await json(`/v1/ecosystem-apps/${row.user_code}/approve`, {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ action: 'approve', scopes: ['memory:read', 'organism:read'], data_areas: chosenAreas(row, [false, true]) }),
  });
  assert(ok.status === 200, `approve ${ok.status}: ${JSON.stringify(ok.body?.error)}`);
  const apps = (await json('/v1/ecosystem-apps', { headers: { Authorization: `Bearer ${ownerToken}` } })).body.data.ecosystem_apps as any[];
  const rec = apps.find(a => String(a.geai).startsWith('eco:areadesk#'));
  const areas = (rec?.data_areas ?? []) as Array<{ area: string; pattern: string }>;
  assert(!areas.some(a => a.area === 'organisms' && a.pattern === '*'), `the unticked organisms area was granted: ${JSON.stringify(areas)}`);
  assert(areas.some(a => a.area === 'organisms' && a.pattern === 'org-areadesk-team'), `the ticked organism area is missing: ${JSON.stringify(areas)}`);
});

// ─── Phase 10: a memory area is not something the owner approves (audit 2026-11 L045) ───
console.log('\nPhase 10 — A memory area is accepted, and neither shown nor stored as approved');

await test('A hello declaring a memory area and an organism area: the approval shows and stores only the organism area, and the app still writes its own namespace', async () => {
  // A GEAI writes its own namespace with no grant and reaches no other memory, so a memory area
  // limits nothing; the approval presented it as a limit (audit 2026-11 L045).
  const memoryArea = { area: 'memory', pattern: 'service.memdesk.*', rights: ['read', 'write'] };
  const organismArea = { area: 'organisms', pattern: 'org-memdesk-team', rights: ['read'] };
  const hello = await json('/v1/ecosystem-apps/hello', {
    method: 'POST',
    body: JSON.stringify({ owner: ownerName, app: 'memdesk', display_name: 'Memdesk', public_key: APP_PUBKEY, scopes: ['memory:read', 'memory:write', 'organism:read'], data_areas: [memoryArea, organismArea] }),
  });
  assert(hello.status === 200 && hello.body.ok === true, `a hello with a memory area is accepted: ${hello.status} ${JSON.stringify(hello.body.error)}`);
  const list = await json('/v1/ecosystem-apps/pending', { headers: { Authorization: `Bearer ${ownerToken}` } });
  const row = (list.body.data.requests as any[]).find(r => r.user_code === hello.body.data.user_code);
  const shown = (row?.requested_data_areas ?? []) as Array<{ area: string; pattern: string }>;
  assert(shown.length === 1 && shown[0].area === 'organisms' && shown[0].pattern === organismArea.pattern,
    `the approval shows only the organism area: ${JSON.stringify(shown)}`);

  // The owner's body names the memory area too, as an older portal or an AI may send it: still not stored.
  const ok = await json(`/v1/ecosystem-apps/${row.user_code}/approve`, {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ action: 'approve', scopes: ['memory:read', 'memory:write', 'organism:read'], data_areas: [memoryArea, organismArea] }),
  });
  assert(ok.status === 200, `approve ${ok.status}: ${JSON.stringify(ok.body?.error)}`);
  const apps = (await json('/v1/ecosystem-apps', { headers: { Authorization: `Bearer ${ownerToken}` } })).body.data.ecosystem_apps as any[];
  const rec = apps.find(a => String(a.geai).startsWith('eco:memdesk#'));
  const areas = (rec?.data_areas ?? []) as Array<{ area: string; pattern: string }>;
  assert(areas.length === 1 && areas[0].area === 'organisms' && areas[0].pattern === organismArea.pattern,
    `only the organism area is stored as approved: ${JSON.stringify(areas)}`);

  const token = await json('/v1/ecosystem-apps/token', { method: 'POST', body: JSON.stringify({ device_code: hello.body.data.device_code, grant_type: GRANT }) });
  const memdeskToken = token.body.access_token as string;
  assert(token.status === 200 && typeof memdeskToken === 'string', `token: ${token.status} ${JSON.stringify(token.body)}`);
  const write = await json('/v1/memory', {
    method: 'POST', headers: { Authorization: `Bearer ${memdeskToken}` },
    body: JSON.stringify({ key: 'service.memdesk.note', value: { kept: true }, visibility: 'private' }),
  });
  assert(write.status === 201, `the app writes a new key in its own namespace with no memory area: ${write.status} ${JSON.stringify(write.body.error)}`);
  const read = await json(`/v1/memory/${encodeURIComponent('service.memdesk.note')}`, { headers: { Authorization: `Bearer ${memdeskToken}` } });
  assert(read.status === 200 && read.body.data.value?.kept === true, `and reads it back: ${read.status} ${JSON.stringify(read.body.error)}`);
});

// ─── Summary ───
console.log('\n' + '─'.repeat(48));
console.log(`Ecosystem-App Foundation E2E: ${passed} passed, ${failed} failed of ${passed + failed}`);
if (failed > 0) process.exit(1);
console.log('✅ All tests passed!\n');
