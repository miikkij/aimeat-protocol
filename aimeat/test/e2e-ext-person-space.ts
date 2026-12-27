/**
 * @file test/e2e-ext-person-space.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An extension's own space in a person's memory, and the person's permission for anything
 *   else of theirs it uses (ctx.person; services/extension/internal/person-data.ts, person-permission.ts).
 *
 *   WHO IS HERE. alice and bob, two strangers who use carol's extension. carol, who made it and also
 *   sells one of its actions. dave, who later installs the extension's short name, and a second carol,
 *   who registers the first one's account name after its erasure. An agent and an app of alice's. gail,
 *   who uses several extensions of one short name: the operator's plain one, her own, dave's, erin's and
 *   frank's, whose account name somebody else registers later.
 *
 *   WHAT IT PROVES. Nothing is read or stored before the person allows it, and the refusal names the page.
 *   Allowed, the extension writes, reads back, lists and deletes in alice's memory under ext.space., always
 *   private, and bob's space is another one. A declared and allowed read answers; an undeclared one is
 *   refused; an agent and an app of alice's without memory:read get no read through the extension. Each
 *   read is on the trail with its action and key. A purchased action (ctx.buy) reaches the buyer's data
 *   the same way, and ctx.files.read there still refuses a private file. A new version asks for what it
 *   added and keeps what was allowed. A withdrawal stops the next call and keeps the records, which alice
 *   deletes as a choice of its own. Another installer of the name reads nothing of the earlier one's, also
 *   after a new permission. Two writes with one ifVersion: one lands. The export carries the space, the
 *   permission and the trail, and the erasure ends them. An extension without the block is as it was.
 *   A plain name and `<account>/<name>` are two extensions: the permission, the space and every address
 *   that reads or changes them reach the one that is named.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-ext-person-space
 * @version-history
 *   v1.0.1 — 2026-12-26 — The buying extension is stored under its account's name, and the question names it so.
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-25).
 */
import { randomBytes } from 'node:crypto';
import { approveApp, appTokenByGrant } from './helpers/app-grant.js';
import { BASE, assert, expectHiddenFromOther, finish, json, test } from './helpers/harness.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';
import { registerOwner, setupOperator } from './helpers/owner-login.js';

const stamp = Date.now().toString(36) + randomBytes(2).toString('hex');
const EXT = `persondata${stamp}`;
const PLAIN = `personplain${stamp}`;
const BUYER = `personbuyer${stamp}`;
const SHOP = `person-shop-${stamp}.html`;
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

// One action that calls any ctx.person method and answers what came back, and one that lets it throw.
const RUN = `export default async function (ctx, input) {
  if (input.op === 'has') return { has: !!ctx.person };
  if (input.op === 'files') { try { const f = await ctx.files.read(input.args[0]); return { ok: true, size: f.size }; } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
  try { const value = await ctx.person[input.op](...(input.args || [])); return { ok: true, value: value === undefined ? null : value }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
}`;
const STRICT = `export default async function (ctx) { await ctx.person.set('strict', 1); return { done: true }; }`;
const BUY = `export default async function (ctx, input) { return await ctx.buy(input.ref, 'run', input.input); }`;

const PERSON_DATA = {
  space: { purpose: 'Remembers your city between visits' },
  reads: [
    { kind: 'memory', pattern: 'trip.*', purpose: 'Reads the trips you plan with it' },
    { kind: 'file', pattern: 'receipts/**', purpose: 'Reads the receipts you ask it to sum up' },
  ],
};
const manifest = (name: string, extra: Record<string, unknown> = {}, version = '1.0.0') => JSON.stringify({
  metadata: { name, version, description: 'A trip helper', author: 'e2e' },
  actions: [{ id: 'run', method: 'POST', path: '/run', script: 'run' }, { id: 'strict', method: 'POST', path: '/strict', script: 'strict' }],
  config: { public_access: { default: true } },
  limits: { timeout_ms: 8000, max_api_calls: 20 },
  ...extra,
}, null, 2);

const install = async (token: string, name: string, body: string, scripts: Record<string, string> = { run: RUN, strict: STRICT }) => {
  const r = await json('/v1/extensions', { method: 'POST', headers: auth(token), body: JSON.stringify({ manifest: body, scripts }) });
  if (r.status !== 201) return r;
  const on = await json(`/v1/extensions/${encodeURIComponent(name)}/activate`, { method: 'POST', headers: auth(token) });
  assert(on.status === 200, `activate ${name}: ${on.status} ${JSON.stringify(on.body?.error)}`);
  return r;
};
interface Ran { ok: boolean; value?: any; error?: string }
const runOn = async (name: string, token: string, op: string, ...args: unknown[]): Promise<Ran> => {
  const r = await json(`/v1/ext/${name}/run`, { method: 'POST', headers: auth(token), body: JSON.stringify({ op, args }) });
  assert(r.status === 200, `${name} ${op}: ${r.status} ${JSON.stringify(r.body?.error)}`);
  return r.body.data as Ran;
};
const run = (token: string, op: string, ...args: unknown[]): Promise<Ran> => runOn(EXT, token, op, ...args);
const refused = (r: Ran, code: string) => assert(!r.ok && !!r.error?.startsWith(`${code}:`), `expected ${code}, got ${JSON.stringify(r)}`);
const page = (token: string, name = EXT) => json(`/v1/extension-permissions/${encodeURIComponent(name)}`, { headers: auth(token) });
const allow = async (token: string, areas: string[], asked?: string, name = EXT) => {
  const seen = asked ?? (await page(token, name)).body?.data?.asked;
  return json(`/v1/extension-permissions/${encodeURIComponent(name)}`, { method: 'PUT', headers: auth(token), body: JSON.stringify({ areas, asked: seen }) });
};
const remember = async (token: string, key: string, value: unknown) => {
  const r = await json('/v1/memory', { method: 'POST', headers: auth(token), body: JSON.stringify({ key, value, visibility: 'private' }) });
  assert(r.status === 201, `memory ${key}: ${r.status} ${JSON.stringify(r.body?.error)}`);
};
const spaceKeys = async (token: string): Promise<string[]> => {
  const r = await json('/v1/memory?prefix=ext.space.', { headers: auth(token) });
  assert(r.status === 200 && Array.isArray(r.body.data.items), `the memory list: ${r.status} ${JSON.stringify(r.body?.error)}`);
  return r.body.data.items.map((e: any) => String(e.key));
};
const SPACE = 'space';
const TRIPS = 'memory:trip.*';
const RECEIPTS = 'file:receipts/**';
const RECEIPT = Buffer.from('coffee 3.20').toString('base64');

console.log('\n=== An extension\'s own space in a person\'s memory, and the person\'s permission ===\n');

const seed = await setupOperator(BASE, process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw', `pspop${stamp}`);
const alice = await registerOwner(BASE, `pspalice${stamp}`);
const bob = await registerOwner(BASE, `pspbob${stamp}`);
const carol = await registerOwner(BASE, `pspcarol${stamp}`);
const dave = await registerOwner(BASE, `pspdave${stamp}`);
const readerAgent = await makeAgent(BASE, alice, ['ext:invoke', 'memory:read', 'consent:read-as-owner']);
let secondCarol: typeof carol | null = null;
const poorAgent = await makeAgent(BASE, alice, ['ext:invoke']);

await test('1. The declaration is held to its form: a pattern that covers everything, a reserved key, a secret and an empty purpose are refused', async () => {
  const bad: Array<[Record<string, unknown>, RegExp]> = [
    [{ reads: [{ kind: 'memory', pattern: '**', purpose: 'All of it' }] }, /covers everything/],
    [{ reads: [{ kind: 'memory', pattern: '*.notes', purpose: 'All of it' }] }, /covers everything/],
    [{ reads: [{ kind: 'memory', pattern: 'ext.**', purpose: 'Other extensions' }] }, /covers keys no extension reads/],
    [{ reads: [{ kind: 'memory', pattern: 'organism.**', purpose: 'Workspaces' }] }, /covers keys no extension reads/],
    [{ reads: [{ kind: 'file', pattern: 'receipts/*', purpose: 'Receipts' }] }, /Write receipts\/\*\*/],
    [{ space: { purpose: ' ' } }, /purpose must say/],
    [{ space: { purpose: 'x' }, writes: [] }, /unknown field "writes"/],
    [{}, /declares nothing/],
  ];
  for (const [person_data, why] of bad) {
    const r = await install(carol.token, `${EXT}x`, manifest(`${EXT}x`, { person_data }));
    assert(r.status === 400 && r.body.error?.code === 'INVALID_MANIFEST' && why.test(r.body.error.message), `${JSON.stringify(person_data)}: ${r.status} ${JSON.stringify(r.body?.error)}`);
  }
  assert((await json(`/v1/extensions/${EXT}x`)).status === 404, 'no refused extension is installed');
});

await test('2. The extension is installed and its details say what it asks for; one without the block says it declared nothing', async () => {
  const r = await install(carol.token, EXT, manifest(EXT, { person_data: PERSON_DATA }));
  assert(r.status === 201, `install: ${r.status} ${JSON.stringify(r.body?.error)}`);
  const shown = (await json(`/v1/extensions/${EXT}`)).body.data.extension.person_data;
  assert(shown?.space?.purpose === PERSON_DATA.space.purpose && shown.reads.length === 2, `person_data: ${JSON.stringify(shown)}`);
  assert((await install(carol.token, PLAIN, manifest(PLAIN))).status === 201, 'the plain extension installs');
  const plain = (await json(`/v1/extensions/${PLAIN}`)).body.data.extension;
  assert('person_data' in plain && plain.person_data === null, `the plain one declares nothing: ${JSON.stringify(plain.person_data)}`);
  const has = await json(`/v1/ext/${PLAIN}/run`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ op: 'has' }) });
  assert(has.status === 200 && has.body.data.has === false, `the plain one has no ctx.person: ${JSON.stringify(has.body?.data ?? has.body?.error)}`);
});

await test('3. Before the permission nothing is read or stored, and the refusal names the page where alice allows it', async () => {
  await remember(alice.token, 'trip.rome', { days: 4 });
  await remember(alice.token, 'diary.today', 'private words');
  const put = await json('/v1/storage', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ key: 'receipts/coffee.txt', data: RECEIPT, mime_type: 'text/plain', visibility: 'private' }) });
  assert(put.status === 201, `the receipt: ${put.status} ${JSON.stringify(put.body?.error)}`);
  for (const [op, args] of [['set', ['city', 'Turku']], ['get', ['city']], ['list', []], ['delete', ['city']], ['read', ['trip.rome']], ['readFile', ['receipts/coffee.txt']]] as Array<[string, unknown[]]>) {
    const r = await run(alice.token, op, ...args);
    refused(r, 'PERSON_PERMISSION');
    assert(r.error!.includes(`/v1/extension-allow?extension=${EXT}`), `${op} names the page: ${r.error}`);
  }
  assert((await spaceKeys(alice.token)).length === 0, 'nothing was stored');
  const thrown = await json(`/v1/ext/${EXT}/strict`, { method: 'POST', headers: auth(alice.token), body: '{}' });
  assert(thrown.status === 403 && thrown.body.error?.details?.reason === 'PERSON_PERMISSION', `a refusal the script lets through: ${thrown.status} ${JSON.stringify(thrown.body?.error)}`);
  const status = await run(alice.token, 'status');
  assert(status.ok && status.value.allowed === false && status.value.areas.length === 3 && status.value.areas.every((a: any) => !a.allowed), `status: ${JSON.stringify(status)}`);
});

await test('4. The page says which extension asks, who installed it, what for and why; bob\'s account is asked nothing', async () => {
  const v = (await page(alice.token)).body.data;
  assert(v.extension === EXT && v.installer === carol.name && v.state === 'none' && v.waiting?.via === 'call', `the page: ${JSON.stringify(v)}`);
  assert(v.areas.map((a: any) => a.id).join() === [SPACE, TRIPS, RECEIPTS].join(), `areas: ${JSON.stringify(v.areas)}`);
  assert(v.areas[1].purpose === PERSON_DATA.reads[0].purpose, 'with the reason of each');
  const bobs = (await json('/v1/extension-permissions', { headers: auth(bob.token) })).body.data;
  assert(bobs.total === 0, `bob: ${JSON.stringify(bobs)}`);
});

await test('5. Only alice signed in allows it: her agent, an app of hers and a changed page are refused', async () => {
  const asked = (await page(alice.token)).body.data.asked as string;
  const byAgent = await allow(readerAgent.token, [SPACE], asked);
  assert(byAgent.status === 403 && byAgent.body.error?.code === 'ACCESS_DENIED', `the agent: ${byAgent.status} ${JSON.stringify(byAgent.body?.error)}`);
  const app = await appTokenByGrant(BASE, { owner: alice.name, ownerToken: alice.token, filename: `psp-app-${stamp}.html`, scope: 'ext:invoke memory:read memory:write' });
  const byApp = await allow(app, [SPACE], asked);
  assert(byApp.status === 403, `the app: ${byApp.status} ${JSON.stringify(byApp.body?.error)}`);
  const stale = await allow(alice.token, [SPACE], 'something-else');
  assert(stale.status === 409 && stale.body.error?.code === 'ASK_CHANGED', `a page that changed: ${stale.status} ${JSON.stringify(stale.body?.error)}`);
  const foreign = await allow(alice.token, [SPACE, 'memory:diary.*'], asked);
  assert(foreign.status === 400, `an area nobody declared: ${foreign.status}`);
  refused(await run(alice.token, 'get', 'city'), 'PERSON_PERMISSION');
});

await test('6. Alice allows the space and the trips, not the receipts: the space works, the trip is read, the receipt is not', async () => {
  const r = await allow(alice.token, [SPACE, TRIPS]);
  assert(r.status === 200 && r.body.data.state === 'partial', `allow: ${r.status} ${JSON.stringify(r.body?.error ?? r.body.data)}`);
  assert(r.body.data.waiting === null, `a partial answer is an answer, so nothing waits: ${JSON.stringify(r.body.data.waiting)}`);
  const set = await run(alice.token, 'set', 'city', { name: 'Turku' });
  assert(set.ok && set.value.ok === true && set.value.version === 1, `set: ${JSON.stringify(set)}`);
  const got = await run(alice.token, 'getVersioned', 'city');
  assert(got.value?.value?.name === 'Turku' && got.value.version === 1, `getVersioned: ${JSON.stringify(got)}`);
  assert((await run(alice.token, 'read', 'trip.rome')).value?.days === 4, 'the declared and allowed trip is read');
  assert((await run(alice.token, 'read', 'trip.oslo')).value === null, 'a trip that is not there is null');
  refused(await run(alice.token, 'readFile', 'receipts/coffee.txt'), 'PERSON_PERMISSION');
  refused(await run(alice.token, 'read', 'diary.today'), 'PERSON_DATA_UNDECLARED');
  refused(await run(alice.token, 'read', `ext.space.${EXT}`), 'PERSON_DATA_UNDECLARED');
  refused(await run(alice.token, 'set', '../city', 1), 'INVALID_KEY');
});

await test('7. The record is alice\'s own, private, under one reserved prefix, and the memory service made it', async () => {
  const keys = await spaceKeys(alice.token);
  assert(keys.length === 1 && new RegExp(`^ext\\.space\\.[a-z0-9~-]*${EXT}\\.[0-9a-f]{12}\\.city$`).test(keys[0]!), `the key: ${JSON.stringify(keys)}`);
  const rec = (await json(`/v1/memory/${encodeURIComponent(keys[0]!)}`, { headers: auth(alice.token) })).body.data;
  assert(rec.visibility === 'private' && rec.value.name === 'Turku', `the record: ${JSON.stringify(rec)}`);
  const stranger = await json(`/v1/memory/${encodeURIComponent(alice.ghii)}/${encodeURIComponent(keys[0]!)}`, { headers: auth(bob.token) });
  expectHiddenFromOther(stranger, 'bob reads the record');
});

await test('8. Bob is asked himself, his space is his own, and neither he nor carol reaches alice\'s', async () => {
  refused(await run(bob.token, 'get', 'city'), 'PERSON_PERMISSION');
  assert((await allow(bob.token, [SPACE])).status === 200, 'bob allows the space');
  assert((await run(bob.token, 'get', 'city')).value === null, 'bob\'s space is empty');
  await run(bob.token, 'set', 'city', { name: 'Oulu' });
  assert((await run(alice.token, 'get', 'city')).value.name === 'Turku', 'alice\'s is unchanged');
  assert((await spaceKeys(carol.token)).length === 0, 'the maker of the extension holds none of it');
  refused(await run(bob.token, 'read', 'trip.rome'), 'PERSON_PERMISSION');
});

await test('9. No credential gets more through the extension: an agent and an app without memory:read use the space and read no trip', async () => {
  assert((await run(poorAgent.token, 'get', 'city')).value.name === 'Turku', 'the space works for any credential of hers');
  refused(await run(poorAgent.token, 'read', 'trip.rome'), 'SCOPE_DENIED');
  const poorApp = (await approveApp(BASE, { app: `${alice.name}/psp-app-${stamp}.html`, scope: 'ext:invoke', token: alice.token })).access_token;
  refused(await run(poorApp, 'read', 'trip.rome'), 'SCOPE_DENIED');
  assert((await run(alice.token, 'read', 'trip.rome')).value?.days === 4, 'alice herself still reads it');
});

await test('10. Every read is on the trail with its action, its key and its time; her agent sees it over MCP and changes nothing', async () => {
  const v = (await page(alice.token)).body.data;
  assert(v.reads.count >= 3 && typeof v.reads.last_at === 'string', `the count: ${JSON.stringify(v.reads)}`);
  assert(v.recent_reads.some((r: any) => r.key === 'trip.rome' && r.action === 'run' && r.allowed && r.at), `the reads: ${JSON.stringify(v.recent_reads)}`);
  assert(v.recent_reads.some((r: any) => r.key === 'storage:receipts/coffee.txt' && !r.allowed), 'and the refused one');
  assert(v.spaces.length === 1 && v.spaces[0].current && v.spaces[0].keys === 1, `the space: ${JSON.stringify(v.spaces)}`);
  const session = await openSession(BASE, readerAgent.token);
  const list = await callTool(session, 'aimeat_extension_permissions', {});
  assert(!list.isError && list.data?.extensions?.[0]?.extension === EXT, `the tool: ${list.text}`);
  const one = await callTool(session, 'aimeat_extension_permissions', { extension: EXT });
  assert(!one.isError && one.data?.recent_reads?.length > 0 && String(one.data.allow_url).includes('/v1/extension-allow'), `the tool, one: ${one.text}`);
  const poor = await callTool(await openSession(BASE, poorAgent.token), 'aimeat_extension_permissions', {});
  assert(poor.isError, 'an agent without the word is refused');
  const poorList = await json('/v1/extension-permissions', { headers: auth(poorAgent.token) });
  assert(poorList.status === 403, `and so over REST: ${poorList.status}`);
  const spaceByAgent = await json(`/v1/extension-permissions/${EXT}/space`, { method: 'DELETE', headers: auth(readerAgent.token) });
  assert(spaceByAgent.status === 403, `the agent deletes the space: ${spaceByAgent.status}`);
  const consent = (await json('/v1/consent?status=active', { headers: auth(alice.token) })).body.data.consents.find((c: any) => c.purpose === 'extension_person_data');
  const byAgent = await json(`/v1/extension-permissions/${EXT}`, { method: 'DELETE', headers: auth(readerAgent.token) });
  assert(!!consent && byAgent.status === 403, `the agent withdraws: ${byAgent.status}`);
});

await test('11. Two writes from the same version: one lands, the other is told the version that is there', async () => {
  const at = (await run(alice.token, 'getVersioned', 'city')).value.version as number;
  const both = await Promise.all(['Rauma', 'Kemi'].map(name => run(alice.token, 'set', 'city', { name }, { ifVersion: at })));
  const won = both.filter(r => r.value.ok);
  const lost = both.filter(r => !r.value.ok);
  assert(won.length === 1 && lost.length === 1 && lost[0]!.value.version === at + 1, `the two writes: ${JSON.stringify(both)}`);
  assert((await run(alice.token, 'getVersioned', 'city')).value.version === at + 1, 'one write was stored');
});

await test('12. A purchased action works with the BUYER\'s data on the same permission, and ctx.files.read there still refuses a private file', async () => {
  const agg = await json('/v1/admin/capabilities/aggregate', { method: 'POST', headers: auth(seed.token) });
  assert(agg.status === 200, `aggregate: ${agg.status} ${JSON.stringify(agg.body?.error)}`);
  const tool = await json('/v1/memory', {
    method: 'POST', headers: auth(carol.token),
    body: JSON.stringify({ key: `apps.${SHOP}.tools`, visibility: 'public', value: { version: 1, tools: [{
      name: 'run', description: 'The trip helper, sold', action_id: `ext:${EXT}:run`, tollMorsels: 1, exchange: true,
      inputSchema: { type: 'object', properties: { op: { type: 'string' }, args: { type: 'array' } } }, outputSchema: { type: 'object' },
      usageTerms: { derivatives: true, resale: false, attribution: false, note: 'e2e' },
    }] } }),
  });
  assert(tool.status === 201, `the listing: ${tool.status} ${JSON.stringify(tool.body?.error)}`);
  const offer = (await json('/v1/exchange/offerings', { headers: auth(alice.token) })).body.data.offerings.find((o: any) => o.providerOwner === carol.name && o.action === 'run');
  assert(!!offer, 'the action is on sale');
  const contract = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ offering_id: offer.offeringId, cap_units: 50 }) });
  assert(contract.status === 201, `the contract: ${contract.status} ${JSON.stringify(contract.body?.error)}`);
  const buyer = `${alice.name}/${BUYER}`;
  const buyerAt = `/v1/extensions/${encodeURIComponent(buyer)}`;
  const inst = await json(buyerAt, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ manifest: JSON.stringify({
    metadata: { name: BUYER, version: '1.0.0', description: 'buys the trip helper', author: 'e2e' },
    actions: [{ id: 'buy', method: 'POST', path: '/buy', script: 'buy' }],
    config: { public_access: { default: true } }, limits: { timeout_ms: 8000, max_api_calls: 5 },
  }), scripts: { buy: BUY } }) });
  const on = await json(`${buyerAt}/activate`, { method: 'POST', headers: auth(alice.token) });
  assert(on.status === 200, `activate the buying extension: ${on.status} ${JSON.stringify(on.body?.error)}`);
  assert(inst.status === 201, `the buying extension: ${inst.status} ${JSON.stringify(inst.body?.error)}`);
  const buy = async (op: string, ...args: unknown[]): Promise<Ran> => {
    const r = await json(`/v1/ext/${encodeURIComponent(buyer)}/buy`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ ref: `${carol.name}/${SHOP}`, input: { op, args } }) });
    assert(r.status === 200 && r.body.data.ok === true, `buy ${op}: ${r.status} ${JSON.stringify(r.body?.error ?? r.body.data)}`);
    return r.body.data.result as Ran;
  };
  assert((await buy('read', 'trip.rome')).value?.days === 4, 'the allowed trip is the buyer\'s');
  assert((await buy('get', 'city')).ok, 'and so is the space');
  refused(await buy('readFile', 'receipts/coffee.txt'), 'PERSON_PERMISSION');
  const v = (await page(alice.token)).body.data;
  assert(v.waiting?.via === 'purchase' && v.waiting.buyer === buyer, `the page says a purchase asks: ${JSON.stringify(v.waiting)}`);
  assert((await allow(alice.token, [SPACE, TRIPS, RECEIPTS])).status === 200, 'alice allows the receipts too');
  const file = await buy('readFile', 'receipts/coffee.txt');
  assert(file.ok && file.value.size === Buffer.from(RECEIPT, 'base64').length, `the receipt in a purchased run: ${JSON.stringify(file).slice(0, 300)}`);
  const direct = await buy('files', `${alice.ghii}/receipts/coffee.txt`);
  assert(direct.ok === false, `ctx.files.read in a purchased run is refused as before: ${JSON.stringify(direct)}`);
  assert((await page(alice.token)).body.data.state === 'allowed', 'nothing waits any more');
});

await test('13. A new version that asks for more asks for the added part only; what was allowed goes on', async () => {
  const more = { ...PERSON_DATA, space: { purpose: 'Remembers your city and your language' }, reads: [...PERSON_DATA.reads, { kind: 'memory', pattern: 'budget.*', purpose: 'Reads your travel budget' }] };
  const up = await json(`/v1/extensions/${EXT}`, { method: 'PUT', headers: auth(carol.token), body: JSON.stringify({ manifest: manifest(EXT, { person_data: more }, '1.1.0'), scripts: { run: RUN, strict: STRICT } }) });
  assert(up.status === 200, `the update: ${up.status} ${JSON.stringify(up.body?.error)}`);
  await remember(alice.token, 'budget.2027', 900);
  assert((await run(alice.token, 'read', 'trip.rome')).value?.days === 4, 'the trip is read as before');
  assert((await run(alice.token, 'get', 'city')).ok, 'the space works as before');
  refused(await run(alice.token, 'read', 'budget.2027'), 'PERSON_PERMISSION');
  const v = (await page(alice.token)).body.data;
  assert(v.state === 'partial' && v.areas.filter((a: any) => !a.allowed).map((a: any) => a.id).join() === 'memory:budget.*', `asked: ${JSON.stringify(v.areas)}`);
  assert(v.areas[0].purpose === more.space.purpose && v.areas[0].allowed_purpose === PERSON_DATA.space.purpose, 'the changed reason is shown beside the old one');
});

await test('14. The withdrawal stops the next call, keeps the records, and the deletion is a choice of its own', async () => {
  const kept = (await spaceKeys(alice.token)).length;
  const w = await json(`/v1/extension-permissions/${EXT}`, { method: 'DELETE', headers: auth(alice.token) });
  assert(w.status === 200, `withdraw: ${w.status} ${JSON.stringify(w.body?.error)}`);
  refused(await run(alice.token, 'get', 'city'), 'PERSON_PERMISSION');
  refused(await run(alice.token, 'read', 'trip.rome'), 'PERSON_PERMISSION');
  assert((await spaceKeys(alice.token)).length === kept && kept === 1, 'the record stays');
  const v = (await page(alice.token)).body.data;
  assert(v.state === 'none' && !!v.withdrawn_at && v.reads.count > 0, `after the withdrawal: ${JSON.stringify(v)}`);
  assert((await run(bob.token, 'get', 'city')).value.name === 'Oulu', 'bob\'s permission is his own');
  assert((await allow(alice.token, [SPACE])).status === 200, 'she allows the space again');
  assert((await run(alice.token, 'get', 'city')).value !== null, 'and the record is there');
  const part = v.spaces[0].part as string;
  await run(alice.token, 'set', 'extra', 1);
  const gone = await json(`/v1/extension-permissions/${EXT}/space?part=${part}`, { method: 'DELETE', headers: auth(alice.token) });
  assert(gone.status === 200 && gone.body.data.deleted === 2, `delete the space: ${gone.status} ${JSON.stringify(gone.body?.error ?? gone.body.data)}`);
  assert((await spaceKeys(alice.token)).length === 0 && (await run(alice.token, 'get', 'city')).value === null, 'the space is empty and the permission still holds');
  assert((await spaceKeys(bob.token)).length === 1, 'bob\'s record is untouched');
  await run(alice.token, 'set', 'city', { name: 'Turku', from: 'carol' });
});

await test('15. The export carries the space, the permission with its areas, and the trail', async () => {
  const x = await json(`/v1/owners/${alice.name}/export`, { headers: auth(alice.token) });
  assert(x.status === 200, `export: ${x.status}`);
  const text = JSON.stringify(x.body.data ?? x.body);
  assert(text.includes('ext.space.') && text.includes('"from":"carol"'), 'the space');
  const given = ((x.body.data ?? x.body).ghii_consents_granted as any[]).filter(c => c.purpose === 'extension_person_data');
  assert(given.length === 2 && given.some(c => c.status === 'active' && c.areas.length === 1 && c.areas[0].kind === 'space'), `the permission: ${JSON.stringify(given)}`);
  assert(text.includes(`"accessor_gaii":"ext:${EXT}:run"`), 'the trail');
});

// ── One short name, several extensions (services/component-address/address.ts) ─────────
const withdraw = (token: string, name: string) => json(`/v1/extension-permissions/${encodeURIComponent(name)}`, { method: 'DELETE', headers: auth(token) });
const dropSpace = (token: string, name: string, part: string) => json(`/v1/extension-permissions/${encodeURIComponent(name)}/space?part=${part}`, { method: 'DELETE', headers: auth(token) });
const installs = async (token: string, name: string): Promise<string> => {
  const r = await install(token, name, manifest(name, { person_data: PERSON_DATA }));
  assert(r.status === 201, `install ${name}: ${r.status} ${JSON.stringify(r.body?.error)}`);
  return r.body.data.extension.full_name as string;
};
const rows = async (token: string): Promise<Record<string, any>> => {
  const r = await json('/v1/extension-permissions', { headers: auth(token) });
  assert(r.status === 200, `the list: ${r.status}`);
  return Object.fromEntries(r.body.data.extensions.map((e: any) => [e.extension, e]));
};
const gail = await registerOwner(BASE, `pspgail${stamp}`);
const erin = await registerOwner(BASE, `psperin${stamp}`);
const frank = await registerOwner(BASE, `pspfrank${stamp}`);
let secondFrank: typeof frank | null = null;

await test('16. A plain name and an account\'s own extension of that name are two extensions: neither has the other\'s permission or space', async () => {
  const NOTES = `notes${stamp}`;
  const DAVES = `${dave.name}/${NOTES}`;
  const GAILS = `${gail.name}/${NOTES}`;
  await installs(seed.token, NOTES);
  assert(await installs(dave.token, NOTES) === DAVES && await installs(gail.token, NOTES) === GAILS, 'the two others are stored under their account\'s name');
  assert((await allow(gail.token, [SPACE], undefined, NOTES)).status === 200, 'gail allows the plain one');
  assert((await runOn(NOTES, gail.token, 'set', 'note', 'plain')).ok, 'and it writes');
  for (const name of [DAVES, GAILS]) {
    const r = await runOn(name, gail.token, 'get', 'note');
    refused(r, 'PERSON_PERMISSION');
    assert(r.error!.includes(`extension=${encodeURIComponent(name)}`), `the refusal names ${name}: ${r.error}`);
    const v = (await page(gail.token, name)).body.data;
    assert(v.extension === name && v.state === 'none' && v.spaces.length === 0, `its page is its own: ${JSON.stringify(v)}`);
    assert((await allow(gail.token, [SPACE], undefined, name)).status === 200, `gail allows ${name}`);
    assert((await runOn(name, gail.token, 'get', 'note')).value === null, `${name} sees an empty space`);
    assert((await runOn(name, gail.token, 'set', 'note', name)).ok, `${name} writes its own`);
  }
  const plain = (await page(gail.token, NOTES)).body.data;
  assert(plain.extension === NOTES && plain.installer === seed.name && plain.spaces.length === 1 && plain.spaces[0].keys === 1, `the plain one's page: ${JSON.stringify(plain)}`);
  assert((await withdraw(gail.token, DAVES)).status === 200, 'gail withdraws dave\'s');
  refused(await runOn(DAVES, gail.token, 'get', 'note'), 'PERSON_PERMISSION');
  assert((await runOn(NOTES, gail.token, 'get', 'note')).value === 'plain' && (await runOn(GAILS, gail.token, 'get', 'note')).value === GAILS, 'the two others go on with their own');
  const davesPart = (await page(gail.token, DAVES)).body.data.spaces[0].part as string;
  assert((await dropSpace(gail.token, DAVES, davesPart)).body.data.deleted === 1, 'and she deletes what dave\'s kept');
  assert((await spaceKeys(gail.token)).length === 2, 'the others\' records stay');

  // Uninstalled, and another account installs the same name: that one is stored as erin's.
  assert((await json(`/v1/extensions/${NOTES}`, { method: 'DELETE', headers: auth(seed.token) })).status === 200, 'the plain one is uninstalled');
  const ERINS = await installs(erin.token, NOTES);
  assert(ERINS === `${erin.name}/${NOTES}`, `erin's is stored as ${ERINS}`);
  refused(await runOn(ERINS, gail.token, 'get', 'note'), 'PERSON_PERMISSION');
  assert((await allow(gail.token, [SPACE], undefined, ERINS)).status === 200, 'gail allows erin\'s');
  assert((await runOn(ERINS, gail.token, 'list')).value.length === 0, 'erin\'s sees an empty space');
  const left = (await rows(gail.token))[NOTES];
  assert(left?.installed === false && left.spaces[0].keys === 1 && left.installer === seed.name, `the uninstalled one keeps a row of its own: ${JSON.stringify(left)}`);
});

await test('17. Frank\'s account is erased, erin and another frank install the same name: each starts with no permission and an empty space, and the first one\'s stay apart',async () => {
  const LOG = `log${stamp}`;
  await installs(frank.token, LOG);
  assert((await allow(gail.token, [SPACE], undefined, LOG)).status === 200, 'gail allows frank\'s');
  assert((await runOn(LOG, gail.token, 'set', 'line', 'for frank')).ok, 'and it writes');
  assert((await json(`/v1/owners/${frank.name}`, { method: 'DELETE', headers: auth(frank.token) })).status === 200, 'frank erases his account');

  // The erased account's plain name is nobody's: whoever installs it next has it under their own account,
  // also the one who is called frank now (services/component-address/address.ts).
  secondFrank = await registerOwner(BASE, frank.name);
  for (const who of [erin, secondFrank]) {
    const name = await installs(who.token, LOG);
    assert(name === `${who.name}/${LOG}`, `${who.name}'s install: ${name}`);
    refused(await runOn(name, gail.token, 'get', 'line'), 'PERSON_PERMISSION');
    const v = (await page(gail.token, name)).body.data;
    assert(v.extension === name && v.installed && v.state === 'none' && v.spaces.length === 0, `its page shows nothing of the first frank's: ${JSON.stringify(v)}`);
    assert((await allow(gail.token, [SPACE], undefined, name)).status === 200, `gail allows ${name}`);
    assert((await runOn(name, gail.token, 'list')).value.length === 0, 'and it sees an empty space');
    assert((await runOn(name, gail.token, 'set', 'line', name)).ok, 'and writes its own');
  }
  const first = (await page(gail.token, LOG)).body.data;
  assert(first.extension === LOG && !first.installed && first.spaces.length === 1 && first.spaces[0].keys === 1, `the plain name's page is the first frank's: ${JSON.stringify(first)}`);
  assert((await dropSpace(gail.token, LOG, first.spaces[0].part)).body.data.deleted === 1 && (await withdraw(gail.token, LOG)).body.data.extension === LOG, 'gail deletes what it kept and withdraws it');
  for (const who of [erin, secondFrank]) {
    assert((await runOn(`${who.name}/${LOG}`, gail.token, 'get', 'line')).value === `${who.name}/${LOG}`, `${who.name}'s goes on with its own`);
  }
});

await test('18. Gail has her own extension of a name the operator takes later: the page, the permission, the withdrawal and the deletion reach the one that asked', async () => {
  const TRACK = `track${stamp}`;
  const GAILS = `${gail.name}/${TRACK}`;
  const naming = (value: string) => json('/v1/admin/config', { method: 'PUT', headers: auth(seed.token), body: JSON.stringify({ changes: [{ path: 'extensions.component_names', value }] }) });
  const set = await naming('own');
  assert(set.status === 200, `the setting: ${set.status} ${JSON.stringify(set.body?.error)}`);
  try {
    assert(await installs(gail.token, TRACK) === GAILS, 'gail installs hers');
    assert((await allow(gail.token, [SPACE], undefined, GAILS)).status === 200 && (await runOn(GAILS, gail.token, 'set', 'line', 'hers')).ok, 'hers writes');
    const OPS = await installs(seed.token, TRACK);
    assert(OPS === `${seed.name}/${TRACK}`, `the operator holds the plain name: ${OPS}`);

    const asked = await runOn(OPS, gail.token, 'get', 'line');
    refused(asked, 'PERSON_PERMISSION');
    const link = new URL(/https?:\/\/\S+\/v1\/extension-allow\?\S+?(?=[.,)]?(?:\s|$))/.exec(asked.error!)![0]).searchParams.get('extension')!;
    const v = (await page(gail.token, link)).body.data;
    assert(v.installer === seed.name && v.state === 'none' && v.waiting?.via === 'call', `the refusal's page is the operator's extension: ${link} ${JSON.stringify(v)}`);
    assert((await allow(gail.token, [SPACE], undefined, link)).status === 200, 'gail allows it');
    assert((await runOn(OPS, gail.token, 'set', 'line', 'the operator\'s')).ok, 'and the operator\'s writes');
    const full = (await page(gail.token, OPS)).body.data;
    assert(full.extension === v.extension && full.state === 'partial' && full.areas[0].allowed, `its full name opens the same page: ${JSON.stringify(full)}`);

    const w = await withdraw(gail.token, v.extension);
    assert(w.status === 200 && w.body.data.extension === v.extension, `the withdrawal: ${w.status} ${JSON.stringify(w.body?.data ?? w.body?.error)}`);
    refused(await runOn(OPS, gail.token, 'get', 'line'), 'PERSON_PERMISSION');
    assert((await runOn(GAILS, gail.token, 'get', 'line')).value === 'hers', 'hers goes on');
    const d = await dropSpace(gail.token, v.extension, full.spaces[0].part);
    assert(d.status === 200 && d.body.data.deleted === 1, `the deletion: ${d.status} ${JSON.stringify(d.body?.data ?? d.body?.error)}`);

    // The operator's is uninstalled. Its plain name goes on meaning the row gail has of it, never hers.
    assert((await allow(gail.token, [SPACE], undefined, v.extension)).status === 200, 'allowed once more');
    assert((await json(`/v1/extensions/${encodeURIComponent(OPS)}`, { method: 'DELETE', headers: auth(seed.token) })).status === 200, 'the operator uninstalls it');
    const gone = (await page(gail.token, v.extension)).body.data;
    assert(gone.extension === v.extension && gone.installed === false, `the uninstalled one's page: ${JSON.stringify(gone)}`);
    const left = await withdraw(gail.token, v.extension);
    assert(left.status === 200 && left.body.data.extension === v.extension, `its withdrawal: ${left.status} ${JSON.stringify(left.body?.data ?? left.body?.error)}`);
    const none = await withdraw(gail.token, `nothing${stamp}`);
    assert(none.status === 404, `a name nobody has: ${none.status}`);
    assert((await runOn(GAILS, gail.token, 'get', 'line')).value === 'hers', 'and hers still goes on');
  } finally { await naming('shared'); }
});

await test('19. Carol\'s account and extensions are gone, the records stay alice\'s. Who takes the name reads none of them, also after a new permission', async () => {
  // A name somebody uninstalled stays theirs, so another account's install of it is stored as
  // `<account>/<name>`. That stored name comes back when another person registers the account name.
  const DIARY = `diary${stamp}`;
  const FULL = `${carol.name}/${DIARY}`;
  assert((await install(dave.token, DIARY, manifest(DIARY))).status === 201, 'dave installs the short name first');
  assert((await json(`/v1/extensions/${DIARY}`, { method: 'DELETE', headers: auth(dave.token) })).status === 200, 'and uninstalls it');
  const own = await install(carol.token, DIARY, manifest(DIARY, { person_data: PERSON_DATA }));
  assert(own.status === 201, `carol installs one: ${own.status} ${JSON.stringify(own.body?.error)}`);
  assert((await allow(alice.token, [SPACE], undefined, FULL)).status === 200, 'alice allows it');
  assert((await runOn(FULL, alice.token, 'set', 'mood', 'for carol')).ok, 'and it writes');

  const rm = await json(`/v1/owners/${carol.name}`, { method: 'DELETE', headers: auth(carol.token) });
  assert(rm.status === 200, `carol erases her account: ${rm.status} ${JSON.stringify(rm.body?.error)}`);
  const left = (await page(alice.token)).body.data;
  assert(left.installed === false && left.spaces[0]?.keys === 1 && left.installer === carol.name, `after it: ${JSON.stringify(left)}`);
  assert((await spaceKeys(alice.token)).length === 2, 'both records are still alice\'s');

  // dave's install of the short name is stored under his own name, so it is another extension with a space of its own.
  const DAVES = `${dave.name}/${EXT}`;
  assert((await install(dave.token, EXT, manifest(EXT, { person_data: PERSON_DATA }))).status === 201, 'dave installs the short name');
  refused(await runOn(DAVES, alice.token, 'get', 'city'), 'PERSON_PERMISSION');
  assert((await allow(alice.token, [SPACE], undefined, DAVES)).status === 200, 'alice allows dave\'s');
  assert((await runOn(DAVES, alice.token, 'get', 'city')).value === null, 'dave\'s extension sees an empty space');

  // Somebody else is carol now, with the same stored extension name.
  const second = await registerOwner(BASE, carol.name);
  secondCarol = second;
  assert(second.name === carol.name, 'the account name is free again');
  assert((await install(second.token, DIARY, manifest(DIARY, { person_data: PERSON_DATA }))).status === 201, 'the same extension name again');
  refused(await runOn(FULL, alice.token, 'get', 'mood'), 'PERSON_PERMISSION');
  const asks = (await page(alice.token, FULL)).body.data;
  assert(asks.state === 'none' && asks.installed === true, `the page asks from the start: ${JSON.stringify(asks)}`);
  assert((await allow(alice.token, [SPACE], undefined, FULL)).status === 200, 'alice allows the new one');
  assert((await runOn(FULL, alice.token, 'get', 'mood')).value === null && (await runOn(FULL, alice.token, 'list')).value.length === 0, 'the new one sees an empty space');
  await runOn(FULL, alice.token, 'set', 'mood', 'for the second');
  const v = (await page(alice.token, FULL)).body.data;
  assert(v.spaces.length === 2 && v.spaces[0].current && !v.spaces[1].current && v.spaces.every((s: any) => s.keys === 1), `two parts, and which one is in use: ${JSON.stringify(v.spaces)}`);
  assert((await spaceKeys(alice.token)).length === 3, 'the first carol\'s records are still hers to keep or delete');
});

await test('20. The erasure of the account ends the space and the permission; bob\'s stay', async () => {
  const gone = await json(`/v1/owners/${alice.name}`, { method: 'DELETE', headers: auth(alice.token) });
  assert(gone.status === 200, `erase: ${gone.status} ${JSON.stringify(gone.body?.error)}`);
  const again = await registerOwner(BASE, `pspalice2${stamp}`);
  assert((await spaceKeys(again.token)).length === 0, 'a new account holds nothing');
  const read = await json(`/v1/ext/${EXT}/run`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ op: 'get', args: ['city'] }) });
  assert(read.status === 401, `the erased account's token: ${read.status}`);
  assert((await spaceKeys(bob.token)).length === 1, 'bob\'s record is there');
});

for (const o of [bob, dave, erin, gail, secondFrank, secondCarol].filter(p => p !== null)) await json(`/v1/owners/${o.name}`, { method: 'DELETE', headers: auth(o.token) });
finish();
