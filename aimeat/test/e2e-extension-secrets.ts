// E2E test — Extension secret config (Secretary P5 / S-C, §18)
//
// Verifies the reference `rest-connector` extension (docs/extensions/rest-connector):
//  - a per-instance `type: secret` config field round-trips ENCRYPTED (ciphertext at rest,
//    never plaintext; masked in API responses);
//  - a live action call decrypts the secret inside the sandbox and populates ext: memory;
//  - a scheduled (cron) sync does the same with the instance's decrypted secret;
//  - the SSRF guard rejects internal hosts when the action fetches.
//
// Run via the CI runner: cd aimeat && pnpm exec node --env-file=.env.test.sqlite \
//   --import tsx test/run-e2e-ci.ts --test=extension-secrets
//
// 2026-12-25 — The key goes only to the origin of baseUrl: another port, a user part and a redirect get none.
// 2026-10-09 — the stored form is the bound ciphertext v2:iv:tag:ct (secrets audit 2026-10-09, 1.1).
// 2026-12-25 — A refused address answers 403 URL_NOT_ALLOWED; any error passed before.
// 2026-12-25 — The stored form is read on Postgres too; it was read on SQLite only and passed elsewhere.
// 2026-11-15 — Audit M277: ext:write is proven on instance POST, PATCH and DELETE with two agents.

import { readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { connectAgentByDevice } from './helpers/agent-device.js';
import { resolve } from 'node:path';
import { serverDbUrl, serverSqlitePath } from './helpers/server-db.js';
import { registerOwner, ownerSignIn, OWNER_PASSWORD } from './helpers/owner-login.js';
import { assert, BASE, finish, json, test } from './helpers/harness.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';

const MASK = '••••••••';
const SECRET = 'sk-acme-ABCDE12345';   // last 2 = '45', length 18
const BETA_SECRET = 'sk-beta-key-7777'; // last 2 = '77'

// ─── State ───
let ownerToken = '';
let ownerPrivKey = '';
const ownerName = `secowner${Date.now()}`;

// Load the SHIPPED reference connector from disk (cwd = aimeat → repo root is ..).
const connectorDir = resolve(process.cwd(), '../docs/extensions/rest-connector');
const manifestYaml = readFileSync(resolve(connectorDir, 'extension.yaml'), 'utf-8');
const pullScript = readFileSync(resolve(connectorDir, 'actions/pull.js'), 'utf-8');

console.log('\n=== AIMEAT Extension Secret Config E2E (S-C) ===\n');

// ─── Phase 0: Setup ───
console.log('Phase 0 — Setup');

await test('register owner (operator)', async () => {
  const { status, body } = await json('/v1/admin/setup/register', {
    method: 'POST',
    headers: { 'X-Admin-Password': ADMIN_PW },
    body: JSON.stringify({ name: ownerName, password: OWNER_PASSWORD }),
  });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  ownerPrivKey = body.private_key;
  assert(typeof ownerPrivKey === 'string' && ownerPrivKey.length > 0, 'owner private key');
});

await test('owner auth token', async () => {
  const { body } = await ownerSignIn(BASE, ownerName);
  assert(body.ok === true, `token ok: ${JSON.stringify(body.error)}`);
  ownerToken = body.data?.token;
  assert(typeof ownerToken === 'string', 'owner token');
});

// ─── Phase 1: Install + activate the reference connector ───
console.log('Phase 1 — Install reference connector');

await test('POST /v1/extensions — install rest-connector (from shipped files)', async () => {
  const { status, body } = await json('/v1/extensions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ manifest: manifestYaml, scripts: { 'actions/pull.js': pullScript } }),
  });
  assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.data?.extension?.name === 'rest-connector', 'name');
  assert(body.data?.extension?.instances?.supported === true, 'instances supported');
  const props = body.data?.extension?.instances?.configSchema?.properties;
  assert(props?.apiKey?.type === 'secret', 'apiKey declared as secret in configSchema');
});

await test('POST activate', async () => {
  const { status } = await json('/v1/extensions/rest-connector/activate', {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert(status === 200, `status ${status}`);
});

// ─── Phase 2: Create an instance with a secret — encrypted round-trip ───
console.log('Phase 2 — Secret round-trips encrypted + masked');

await test('POST instance — create acme with secret apiKey; response is MASKED', async () => {
  const { status, body } = await json('/v1/extensions/rest-connector/instances', {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ id: 'acme', config: { apiKey: SECRET, baseUrl: '' } }),
  });
  assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
  const cfg = body.data?.instance?.config ?? {};
  assert(cfg.apiKey === MASK, `apiKey masked in create response, got ${JSON.stringify(cfg.apiKey)}`);
  assert(JSON.stringify(body).indexOf(SECRET) === -1, 'plaintext secret never in create response');
});

await test('GET instance — apiKey masked, plaintext never returned', async () => {
  const { status, body } = await json('/v1/extensions/rest-connector/instances/acme', {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert(status === 200, `status ${status}`);
  assert(body.data?.instance?.config?.apiKey === MASK, 'apiKey masked on GET');
  assert(JSON.stringify(body).indexOf(SECRET) === -1, 'plaintext secret never in GET response');
});

/** One instance's config as the server's own database holds it, read behind the server's back. */
async function storedConfig(extension: string, instance: string): Promise<string | undefined> {
  if (process.env.AIMEAT_DB === 'sqlite') {
    const Database = (await import('better-sqlite3')).default;
    // The path the RUNNER pinned on the server, not the one the env file names: in a four-lane run
    // they are different files, and reading the env file's one finds none of the rows just written.
    const db = new Database(serverSqlitePath(), { readonly: true });
    try {
      return (db.prepare('SELECT config FROM extension_instances WHERE extensionName = ? AND id = ?')
        .get(extension, instance) as { config: string } | undefined)?.config;
    } finally { db.close(); }
  }
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: serverDbUrl() });
  await client.connect();
  try {
    const r = await client.query('SELECT "config"::text AS config FROM "ExtensionInstance" WHERE "extensionName" = $1 AND "instanceId" = $2', [extension, instance]);
    return r.rows[0]?.config;
  } finally { await client.end(); }
}

await test('ciphertext at rest (raw read of the database) — stored as {encrypted}, not plaintext', async () => {
  const config = await storedConfig('rest-connector', 'acme') ?? '';
  assert(config !== '', 'instance row present');
  assert(!config.includes(SECRET), 'raw stored config must NOT contain plaintext secret');
  const parsed = JSON.parse(config);
  assert(typeof parsed.apiKey?.encrypted === 'string', 'apiKey stored as {encrypted}');
  // Bound to its extension, instance and field since 2026-10-09: v2:iv:tag:ct (services/encryption.ts
  // encryptBound; secrets audit 2026-10-09, finding 1.1).
  assert(/^v2:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/.test(parsed.apiKey.encrypted), 'ciphertext is the bound form v2:iv:tag:ct (AES-256-GCM)');
});

// ─── Phase 3: Action decrypts the secret + populates ext: memory ───
console.log('Phase 3 — Action decrypts secret + writes ext: memory');

await test('POST action pull — secret decrypted to plaintext string inside the sandbox', async () => {
  const { status, body } = await json('/v1/ext/rest-connector/acme/pull', {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({}),
  });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  const r = body.data ?? {};
  assert(r.apiKeyType === 'string', `decrypted to a string, got ${r.apiKeyType}`);
  assert(r.apiKeyConfigured === true, 'apiKeyConfigured');
  assert(r.apiKeyLen === SECRET.length, `apiKeyLen ${r.apiKeyLen} === ${SECRET.length}`);
  assert(r.apiKeyTail === SECRET.slice(-2), `apiKeyTail ${r.apiKeyTail} === ${SECRET.slice(-2)}`);
  assert(r.fetched === null, 'no fetch when no url/baseUrl');
});

await test('GET ext: memory — action populated latest', async () => {
  const ns = encodeURIComponent('ext:rest-connector.acme');
  const { status, body } = await json(`/v1/memory/${ns}/latest`);
  assert(status === 200, `status ${status}`);
  assert(body.data?.value?.apiKeyTail === SECRET.slice(-2), 'ext memory carries the synced summary');
  assert(JSON.stringify(body).indexOf(SECRET) === -1, 'ext memory never contains the plaintext secret');
});

// ─── Phase 4: SSRF guard (failure mode) ───
console.log('Phase 4 — SSRF guard rejects internal hosts');

await test('POST action pull with internal url — rejected by SSRF guard', async () => {
  const { status, body } = await json('/v1/ext/rest-connector/acme/pull', {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ url: 'http://169.254.169.254/latest/meta-data' }),
  });
  assert(status === 403 && body.error?.code === 'EXTENSION_REFUSED' && body.error?.details?.reason === 'URL_NOT_ALLOWED',
    `expected 403 EXTENSION_REFUSED URL_NOT_ALLOWED, got ${status}: ${JSON.stringify(body.error)}`);
  assert(/Fetch blocked/.test(body.error.message) && !JSON.stringify(body).includes(SECRET), `the reason, and no secret: ${body.error.message}`);
  const latest = await json(`/v1/memory/${encodeURIComponent('ext:rest-connector.acme')}/latest`);
  assert(latest.body.data?.value?.fetched === null, `the refused call left the last summary: ${JSON.stringify(latest.body.data?.value)}`);
});

// ─── Phase 4b: The key goes to the configured origin and to no other ───
console.log('Phase 4b — The key goes only to the origin of baseUrl');

/** What each request to a listener carried in Authorization, null for none. */
async function listener(redirectTo?: () => string): Promise<{ origin: string; got: Array<string | null>; close: () => void }> {
  const got: Array<string | null> = [];
  const server = http.createServer((req, res) => {
    got.push(req.headers.authorization ?? null);
    if (req.url === '/away' && redirectTo) { res.writeHead(302, { Location: redirectTo() }); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('rows');
  });
  await new Promise<void>(r => server.listen(0, () => r()));
  return { origin: `http://localhost:${(server.address() as AddressInfo).port}`, got, close: () => { server.close(); server.closeAllConnections(); } };
}

await test('the key goes to baseUrl and to another path of its origin, and not to another origin, a user part or a redirect away', async () => {
  const other = await listener();
  const own = await listener(() => `${other.origin}/landed`);
  try {
    const inst = await json('/v1/extensions/rest-connector/instances', {
      method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({ id: 'gamma', config: { apiKey: SECRET, baseUrl: `${own.origin}/data` } }),
    });
    assert(inst.status === 201, `instance status ${inst.status}: ${JSON.stringify(inst.body)}`);
    const pull = async (instance: string, url?: string) => {
      const r = await json(`/v1/ext/rest-connector/${instance}/pull`, {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` }, body: JSON.stringify(url ? { url } : {}),
      });
      assert(!JSON.stringify(r.body).includes(SECRET), 'no secret in the answer');
      return r;
    };
    const bearer = `Bearer ${SECRET}`;

    const base = await pull('gamma');
    assert(base.status === 200 && base.body.data?.keySent === true && base.body.data?.preview === 'rows', `baseUrl: ${base.status} ${JSON.stringify(base.body)}`);
    const path = await pull('gamma', `${own.origin.toUpperCase().replace('HTTP', 'http')}/other?x=1`);
    assert(path.status === 200 && path.body.data?.keySent === true, `another path of the origin: ${path.status} ${JSON.stringify(path.body)}`);
    assert(JSON.stringify(own.got) === JSON.stringify([bearer, bearer]), `both carried the key: ${own.got.length} requests`);

    const away = await pull('gamma', `${other.origin}/data`);
    assert(away.status === 200 && away.body.data?.keySent === false && away.body.data?.preview === 'rows', `another origin: ${away.status} ${JSON.stringify(away.body)}`);
    await pull('gamma', `${own.origin.replace('//', '//x@')}@${other.origin.slice('http://'.length)}/data`);
    const hop = await pull('gamma', `${own.origin}/away`);
    assert(hop.status === 200 && hop.body.data?.keySent === true, `redirect: ${hop.status} ${JSON.stringify(hop.body)}`);
    const without = await pull('acme', `${other.origin}/data`);
    assert(without.status === 200 && without.body.data?.keySent === false, `no baseUrl: ${without.status} ${JSON.stringify(without.body)}`);
    assert(other.got.length >= 3 && other.got.every(a => a !== bearer), `the other origin got no key in ${other.got.length} requests`);
  } finally { own.close(); other.close(); }
});

// ─── Phase 5: Scheduled (cron) sync decrypts the instance secret ───
console.log('Phase 5 — Scheduled sync uses the instance’s decrypted secret');

let betaScheduleId = '';

await test('create instance beta + extension schedule (instance-scoped)', async () => {
  const inst = await json('/v1/extensions/rest-connector/instances', {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ id: 'beta', config: { apiKey: BETA_SECRET } }),
  });
  assert(inst.status === 201, `instance status ${inst.status}: ${JSON.stringify(inst.body)}`);

  const sched = await json('/v1/schedules', {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({
      kind: 'extension', cron: '0 0 * * *',
      extension_name: 'rest-connector', action_id: 'pull', instance_id: 'beta',
      display_name: 'rest-connector beta sync',
    }),
  });
  assert(sched.status === 201, `schedule status ${sched.status}: ${JSON.stringify(sched.body)}`);
  betaScheduleId = sched.body?.data?.schedule?.id;
  assert(typeof betaScheduleId === 'string' && betaScheduleId.length > 0, 'schedule id');
});

await test('trigger schedule — scheduled run writes beta ext: memory with its own decrypted key', async () => {
  const trig = await json(`/v1/schedules/${betaScheduleId}/trigger`, {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert(trig.status === 200, `trigger status ${trig.status}: ${JSON.stringify(trig.body)}`);

  const ns = encodeURIComponent('ext:rest-connector.beta');
  const { status, body } = await json(`/v1/memory/${ns}/latest`);
  assert(status === 200, `beta ext memory status ${status}`);
  assert(body.data?.value?.apiKeyType === 'string', 'scheduled run decrypted the secret');
  assert(body.data?.value?.apiKeyTail === BETA_SECRET.slice(-2),
    `scheduled run used beta's key tail ${body.data?.value?.apiKeyTail} === ${BETA_SECRET.slice(-2)}`);
});

// ─── Phase 6: Idempotent redeploy with a secret config ───
console.log('Phase 6 — Idempotent redeploy (secret IV churn does not falsely "update")');

await test('PUT identical manifest — reports unchanged despite encrypted config', async () => {
  const { status, body } = await json('/v1/extensions/rest-connector', {
    method: 'PUT', headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ manifest: manifestYaml, scripts: { 'actions/pull.js': pullScript } }),
  });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.data?.action === 'unchanged', `expected unchanged, got ${body.data?.action}`);
});

// ─── Phase 7: Who else reaches the secret, and the extension holding it ───
//
// Everything above drives ONE owner, so it proves the secret is masked and encrypted and says
// nothing about whose eyes the mask is for. The class this asks about is not hypothetical: until
// 2026-08-10 any agent holding ext:write could uninstall ANOTHER owner's extension (5befb1ba), and
// the suites of the day were green throughout because none of them had a second principal in it.
console.log('Phase 7 — A second owner, and no owner at all');

const strangerName = `secstranger${Date.now()}`;
let strangerToken = '';

await test('register a second owner — a PLAIN one, not another operator', async () => {
  // POST /v1/ghii, NOT /v1/admin/setup/register. The setup route is how the owner at the top of
  // this file was made, and its test name says "(operator)" for a reason: it grants the operator
  // role. canManageInstalledExt allows an operator to manage anyone's extension BY DESIGN, so a
  // second principal made the same way passes every gate below and reads like a cross-owner hole.
  // The first draft of this block did exactly that and reported a 200 where it expected a refusal.
  const stranger = await registerOwner(BASE, strangerName);
  strangerToken = stranger.token;
  assert(!stranger.roles.includes('operator'), 'the second owner must not be an operator');
});

await test('an unauthenticated caller cannot read the instance', async () => {
  const { status } = await json('/v1/extensions/rest-connector/instances/acme');
  assert(status === 401, `expected 401, got ${status}`);
});

await test('a second owner cannot read the instance, masked or otherwise', async () => {
  const { status, body } = await json('/v1/extensions/rest-connector/instances/acme', {
    headers: { Authorization: `Bearer ${strangerToken}` },
  });
  // 404 and not 403, which is the shape the fix chose: the instance id is the caller's guess, and
  // confirming that somebody else's instance exists answers a question they did not get to ask.
  // Pinned to the one status so that choice cannot drift back without a test noticing.
  assert(status === 404, `expected 404, got ${status}: ${JSON.stringify(body)}`);
  // Belt and braces: whatever the status, the plaintext must not be in the body. A refusal that
  // still echoes the config would be the same defect wearing a 404.
  assert(JSON.stringify(body).indexOf(SECRET) === -1, 'plaintext secret leaked in the refusal');
});

await test('a second owner cannot delete the extension', async () => {
  const { status } = await json('/v1/extensions/rest-connector', {
    method: 'DELETE', headers: { Authorization: `Bearer ${strangerToken}` },
  });
  // 403 and not 404, unlike the instance above: an extension is installed under a name that is
  // node-wide and discoverable, so its existence is not the secret — who may uninstall it is.
  assert(status === 403, `expected 403, got ${status}`);
});

await test('POSITIVE CONTROL: the extension is still there and still the owner\'s', async () => {
  // Without this the three refusals above would pass against a node that had deleted the extension
  // in the previous test, which is the exact failure a denial-only block hides.
  const { status, body } = await json('/v1/extensions/rest-connector/instances/acme', {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert(status === 200, `owner GET ${status}`);
  assert(body.data?.instance?.config?.apiKey === MASK, 'owner still sees the masked secret');
});

// ─── ext:write on the instance routes (M277) ───
// An owner session passes requireScope on its role, so only an agent proves the scope. One of the
// owner's agents without ext:write is refused SCOPE_DENIED on POST, PATCH and DELETE; one with it
// creates, changes and removes its own instance.
console.log('Phase 5 — ext:write on the instance routes');

await test('an agent without ext:write is refused SCOPE_DENIED on instance POST, PATCH and DELETE; one with it succeeds', async () => {
  const narrow = await connectAgentByDevice(BASE, { owner: ownerName, ownerToken, name: `secnarrow${Date.now() % 100000}`, scopes: ['memory:read'] });
  const wide = await connectAgentByDevice(BASE, { owner: ownerName, ownerToken, name: `secwide${Date.now() % 100000}`, scopes: ['ext:write'] });
  const as = (t: string) => ({ Authorization: `Bearer ${t}` });
  const base = '/v1/extensions/rest-connector/instances';
  const tries: Array<[string, string, unknown]> = [
    ['POST', base, { id: 'narrowinst', config: { apiKey: 'sk-narrow-1', baseUrl: '' } }],
    ['PATCH', `${base}/acme`, { config: { baseUrl: 'https://example.com' } }],
    ['DELETE', `${base}/acme`, {}],
  ];
  for (const [method, path, body] of tries) {
    const r = await json(path, { method, headers: as(narrow.token), body: JSON.stringify(body) });
    assert(r.status === 403 && r.body?.error?.code === 'SCOPE_DENIED', `narrow ${method}: ${r.status} ${JSON.stringify(r.body?.error)}`);
  }
  const acme = await json(`${base}/acme`, { headers: as(ownerToken) });
  assert(acme.status === 200 && acme.body.data?.instance?.config?.apiKey === MASK, `acme after the refusals: ${acme.status}`);
  const c = await json(base, { method: 'POST', headers: as(wide.token), body: JSON.stringify({ id: 'wideinst', config: { apiKey: 'sk-wide-1', baseUrl: '' } }) });
  assert(c.status === 201, `wide POST: ${c.status} ${JSON.stringify(c.body?.error)}`);
  const p = await json(`${base}/wideinst`, { method: 'PATCH', headers: as(wide.token), body: JSON.stringify({ config: { apiKey: 'sk-wide-1', baseUrl: 'https://example.com' } }) });
  assert(p.status === 200, `wide PATCH: ${p.status} ${JSON.stringify(p.body?.error)}`);
  const d = await json(`${base}/wideinst`, { method: 'DELETE', headers: as(wide.token) });
  assert(d.status === 200, `wide DELETE: ${d.status} ${JSON.stringify(d.body?.error)}`);
  assert((await json(`${base}/wideinst`, { headers: as(ownerToken) })).status === 404, 'the wide agent\'s instance is gone');
});

// ─── Cleanup ───
console.log('Cleanup');
await test('DELETE rest-connector', async () => {
  const { status } = await json('/v1/extensions/rest-connector', {
    method: 'DELETE', headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert(status === 200, `status ${status}`);
  const gone = await json('/v1/extensions/rest-connector', { headers: { Authorization: `Bearer ${ownerToken}` } });
  assert(gone.status === 404, `still there: ${gone.status}`);
});

finish();
