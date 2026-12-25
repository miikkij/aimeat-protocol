// E2E: a memory delete that can be taken back, and that eventually means delete.
//
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=memory-bin
//
// WHY THIS EXISTS. This node deliberately had no delete at all: a value could be emptied but never
// removed, so nothing could be lost by accident. The cost was real and was paid on 2026-09-03 — an
// agent could write memory through a tool and never clean up after itself, `memory:delete` was a
// permission an owner could grant that reached no tool anywhere, and a crew cleaning up after a test
// had to overwrite six keys with a "retired" marker because there was nothing else it could do.
//
// The delete that replaced that principle keeps its spirit by being undoable for a grace window.
// What has to be proven is therefore both halves: that a deleted record is GONE from every way of
// looking at it, and that it COMES BACK whole until the window closes. Either one alone is a
// feature that lies — a delete that leaves the record findable did not delete, and a bin nothing
// empties is a rename.
//
// THE READS ARE THE POINT. A soft delete is only as good as the places that remember to hide it,
// and this node has many: by key, the bulk list, full-text search, and the ARCHIVE search, which is
// its own trap because archived and deleted are different states that share the exclusion
// machinery. Each is asserted separately.
//
// Version history:
//   2026-12-16 -- 26: a copy deleted while in no section does not return to an earlier delete's place
//     (change-prover).
//   2026-12-16 -- 22 to 25: a workspace document deleted by its key (REST, MCP, CLI handler) or by the
//     workspace's batch delete leaves its section, and its restore puts it back at its place, as the
//     owner and a member read over REST, MCP and the CLI handler; another member's restore is refused
//     and adds nothing (wish-a-restored-workspace-document-returns-to-its-place-in-its-se).
//   2026-10-12 -- 13 and 14 plant the owner's AI key through PUT /v1/ai/providers/:id/key, the route
//     node 4.0.0 keeps, and try the bin on the record it lands in (ai.apikey.provider.<id>); on 3.x
//     the legacy record openrouter.apikey is tried as well, through PUT/DELETE /v1/openrouter/settings
//     (the 4.0.0 sweep).

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`  ✅ ${name}`); }
  catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

async function json(path: string, opts: RequestInit = {}): Promise<{ status: number; body: any }> {
  const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
  const ct = res.headers.get('content-type') ?? '';
  return { status: res.status, body: ct.includes('json') ? await res.json() : { _raw: await res.text() } };
}

import { registerOwner } from './helpers/owner-login.js';
import { removedOn } from './helpers/node-release.js';
import { AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN } from '../src/config-ai-models.js';
import { makeAgent, mcpRpc, openSession, toolJson, type McpSession } from './helpers/mcp-session.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

const ed = await import('@noble/ed25519');
const { createHash } = await import('node:crypto');
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

async function getAgentToken(gaii: string, privB64: string): Promise<string> {
  const ts = new Date().toISOString();
  const sig = await ed.signAsync(new TextEncoder().encode(gaii + ts), Buffer.from(privB64, 'base64'));
  const { body } = await json('/v1/auth/token', {
    method: 'POST',
    body: JSON.stringify({ gaii, timestamp: ts, signature: Buffer.from(sig).toString('base64') }),
  });
  assert(body.ok === true, `agent token: ${JSON.stringify(body.error)}`);
  return body.data.token;
}

const stamp = Date.now();
const ownerA = `mba${stamp}`;
const ownerB = `mbb${stamp}`;
let tokA = '';
let tokB = '';
const KEY = 'bin.subject';
const KEEP = 'bin.bystander';
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

console.log('\n=== AIMEAT: the memory bin ===\n');

console.log('Setup');
await test('Two owners, and two records under the first', async () => {
  tokA = (await registerOwner(BASE, ownerA)).token;
  tokB = (await registerOwner(BASE, ownerB)).token;

  // The word in the value is what the text search will look for. The bystander proves the delete is
  // about ONE record: a filter written slightly wrong takes the neighbour with it.
  for (const [key, value] of [[KEY, { note: 'zibbleflux marker' }], [KEEP, { note: 'zibbleflux marker' }]] as const) {
    const w = await json('/v1/memory', { method: 'POST', headers: auth(tokA), body: JSON.stringify({ key, value, visibility: 'private' }) });
    assert(w.status === 200 || w.status === 201, `write ${key}: ${JSON.stringify(w.body)}`);
  }
});

console.log('\nIt goes');
await test('1. Delete answers with the moment it stops being takeable back', async () => {
  const d = await json(`/v1/memory/${KEY}`, { method: 'DELETE', headers: auth(tokA) });
  assert(d.status === 200, `delete: ${d.status} ${JSON.stringify(d.body)}`);
  assert(d.body.data.deleted === true, 'deleted flag');
  // The one thing a person needs after pressing delete, and the one thing `deleted: true` never told
  // them. Null only when the operator chose an immediate, final delete.
  assert(typeof d.body.data.grace_days === 'number', `grace_days: ${JSON.stringify(d.body.data)}`);
  if (d.body.data.grace_days > 0) {
    assert(!!d.body.data.restorable_until, 'a grace window must say when it closes');
    assert(new Date(d.body.data.restorable_until).getTime() > Date.now(), 'the window closes in the future');
  }
});

await test('2. It is gone by key', async () => {
  const r = await json(`/v1/memory/${KEY}`, { headers: auth(tokA) });
  assert(r.status === 404, `expected 404 by key, got ${r.status}`);
});

await test('3. It is gone from the listing, and the neighbour is not', async () => {
  const l = await json('/v1/memory?prefix=bin.', { headers: auth(tokA) });
  const keys = (l.body.data.items ?? l.body.data.memories ?? []).map((m: any) => m.key);
  assert(!keys.includes(KEY), `the deleted key is still listed: ${JSON.stringify(keys)}`);
  assert(keys.includes(KEEP), `the delete took its neighbour with it: ${JSON.stringify(keys)}`);
});

await test('4. It is gone from text search — the read that does not use the shared filter', async () => {
  // This path routes by CHOOSING an index rather than by adding a predicate, so it is the one read
  // the shared exclusion fragment never touches. It leaked until it was asked to.
  const s = await json('/v1/memory/search?q=zibbleflux', { headers: auth(tokA) });
  const keys = (s.body?.data?.items ?? s.body?.data?.results ?? []).map((m: any) => m.key);
  assert(!keys.includes(KEY), `the deleted key came back from a text search: ${JSON.stringify(keys)}`);
});

await test('5. It is gone from the ARCHIVE search too', async () => {
  // Archived and deleted are different states that share the exclusion machinery. An archive search
  // returning the bin would make the two words mean one thing.
  const s = await json('/v1/memory?prefix=bin.&archived=only', { headers: auth(tokA) });
  const keys = (s.body?.data?.items ?? s.body?.data?.memories ?? []).map((m: any) => m.key);
  assert(!keys.includes(KEY), `the bin surfaced in the archive search: ${JSON.stringify(keys)}`);
});

console.log('\nIt comes back');
await test('6. The bin lists it, with the time it has left', async () => {
  const b = await json('/v1/memory/deleted', { headers: auth(tokA) });
  assert(b.status === 200, `bin: ${b.status} ${JSON.stringify(b.body)}`);
  const row = (b.body.data.items ?? []).find((i: any) => i.key === KEY);
  assert(!!row, `the deleted key is not in the bin: ${JSON.stringify(b.body.data)}`);
  assert(!!row.deleted_at, 'the bin says when it went');
});

await test('7. Another owner sees nothing of it', async () => {
  const b = await json('/v1/memory/deleted', { headers: auth(tokB) });
  const keys = (b.body?.data?.items ?? []).map((i: any) => i.key);
  assert(!keys.includes(KEY), `owner B can see owner A's bin: ${JSON.stringify(keys)}`);
  const r = await json(`/v1/memory/${KEY}/restore`, { method: 'POST', headers: auth(tokB) });
  assert(r.status === 404, `owner B restored someone else's record: ${r.status}`);
});

await test('8. Restore brings it back whole', async () => {
  const r = await json(`/v1/memory/${KEY}/restore`, { method: 'POST', headers: auth(tokA) });
  assert(r.status === 200, `restore: ${r.status} ${JSON.stringify(r.body)}`);
  const back = await json(`/v1/memory/${KEY}`, { headers: auth(tokA) });
  assert(back.status === 200, `after restore the key must read again, got ${back.status}`);
  assert(back.body.data.value?.note === 'zibbleflux marker', `the value came back changed: ${JSON.stringify(back.body.data.value)}`);
});

await test('9. Restoring something that is not in the bin is refused, and says which', async () => {
  const r = await json(`/v1/memory/${KEEP}/restore`, { method: 'POST', headers: auth(tokA) });
  assert(r.status === 404, `expected 404, got ${r.status}`);
  assert(r.body.error?.code === 'NOT_RESTORABLE', `expected NOT_RESTORABLE, got ${r.body.error?.code}`);
});

await test('10. Deleting twice does not restart the clock', async () => {
  const first = await json(`/v1/memory/${KEY}`, { method: 'DELETE', headers: auth(tokA) });
  assert(first.status === 200, `first delete: ${first.status}`);
  // Already in the bin: the second press must not re-stamp it, or a retrying loop could hold a
  // record out of reach for ever and the window would never close.
  const second = await json(`/v1/memory/${KEY}`, { method: 'DELETE', headers: auth(tokA) });
  assert(second.status === 404, `a second delete must find nothing, got ${second.status}`);
});

console.log('\nAnd it eventually means delete');
await test('11. The key ceiling does not count what is in the bin', async () => {
  // Cleaning up must never be the thing that locks an agent out of writing.
  const l = await json('/v1/memory?prefix=bin.', { headers: auth(tokA) });
  const keys = (l.body.data.items ?? l.body.data.memories ?? []).map((m: any) => m.key);
  assert(keys.length === 1 && keys[0] === KEEP, `only the live record counts: ${JSON.stringify(keys)}`);
});

await test('12. Without memory:delete the door is shut, and says so', async () => {
  // THE POINT OF THE WHOLE CHANGE, asserted. `memory:delete` was a permission an owner could grant
  // that no tool anywhere asked for, so granting it did nothing and withholding it protected
  // nothing. Now it decides. An agent holding read and write and NOT delete must be refused, or the
  // word is decoration again.
  const mk = await json('/v1/agents', {
    method: 'POST', headers: auth(tokA),
    body: JSON.stringify({ name: 'nodelete', owner: ownerA, capabilities: ['memory'], scopes: ['memory:read', 'memory:write'] }),
  });
  assert(mk.status === 201, `agent: ${JSON.stringify(mk.body)}`);
  const agentTok = await getAgentToken(mk.body.data.agent.gaii, mk.body.data.private_key);

  const own = await json('/v1/memory', {
    method: 'POST', headers: auth(agentTok),
    body: JSON.stringify({ key: 'bin.agentowned', value: { n: 1 }, visibility: 'private' }),
  });
  assert(own.status === 200 || own.status === 201, `the agent can write: ${JSON.stringify(own.body)}`);

  // Its OWN record, so nothing but the scope can be what refuses this.
  const d = await json('/v1/memory/bin.agentowned', { method: 'DELETE', headers: auth(agentTok) });
  assert(d.status === 403, `expected 403 without memory:delete, got ${d.status} ${JSON.stringify(d.body)}`);
});

console.log('\nA credential record is not removed or put back through the bin');
// Secrets audit 2026-10-09, item 10. `openrouter.apikey` holds the owner's AI key. The generic write
// doors refuse it and name the record's own route; the generic delete and restore did not, so any
// principal holding memory:delete could remove the owner's key, and memory:write could put an old,
// replaced key back from the bin.
// The owner's AI key lives in the record of a provider of their own (ai.apikey.provider.<id>), set
// and removed through PUT/DELETE /v1/ai/providers/:id/key. Node 4.0.0 removes /v1/openrouter/settings;
// before it, the legacy record openrouter.apikey is tried as well, since an upgraded node still has it.
const BIN_PROVIDER = 'bin-probe';
const binProviderKey = async (): Promise<boolean | undefined> => {
  const r = await json('/v1/ai/providers', { headers: auth(tokA) });
  return (r.body?.data?.providers ?? []).find((p: any) => p.id === BIN_PROVIDER)?.auth?.has_key;
};
const legacyGone = await removedOn(BASE, AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN);
/** From 4.0.0 on the legacy record has no route of its own, so there is nothing to try the bin on. */
const assertLegacyGone = async (method: string, body?: unknown): Promise<void> => {
  const r = await json('/v1/openrouter/settings', { method, headers: auth(tokA), ...(body ? { body: JSON.stringify(body) } : {}) });
  assert(r.status === 410 && r.body.error?.code === 'GONE', `${method} /v1/openrouter/settings: ${r.status} ${JSON.stringify(r.body)}`);
  const rec = await json('/v1/memory/openrouter.apikey', { headers: auth(tokA) });
  assert(rec.status === 404, `a legacy key record was written: ${rec.status} ${JSON.stringify(rec.body)}`);
};

await test('13. The generic delete refuses a credential record and names its own route (and the legacy record on 3.x)', async () => {
  const prov = await json(`/v1/ai/providers/${BIN_PROVIDER}`, {
    method: 'PUT', headers: auth(tokA),
    body: JSON.stringify({ title: 'Bin probe', type: 'openrouter', auth: { type: 'key' }, capabilities: { text: { enabled: true, model: 'openrouter/free' } } }),
  });
  assert(prov.status === 200, `the owner adds a provider: ${prov.status} ${JSON.stringify(prov.body?.error)}`);
  const put = await json(`/v1/ai/providers/${BIN_PROVIDER}/key`, {
    method: 'PUT', headers: auth(tokA), body: JSON.stringify({ api_key: 'sk-bin-probe-key-0001' }),
  });
  assert(put.status === 200, `the owner stores a key: ${put.status} ${JSON.stringify(put.body?.error)}`);
  const d = await json(`/v1/memory/ai.apikey.provider.${BIN_PROVIDER}`, { method: 'DELETE', headers: auth(tokA) });
  assert(d.status === 403, `expected 403 for a credential record, got ${d.status} ${JSON.stringify(d.body)}`);
  assert(d.body.error?.code === 'SECRET_RECORD', `expected SECRET_RECORD, got ${d.body.error?.code}`);
  assert(String(d.body.error?.message).includes('DELETE /v1/ai/providers/{id}/key'), `the refusal names the route: ${d.body.error?.message}`);
  assert(await binProviderKey() === true, 'the key is still stored');

  if (legacyGone) return assertLegacyGone('PUT', { apiKey: 'sk-bin-probe-key-0002' });
  const legacyPut = await json('/v1/openrouter/settings', {
    method: 'PUT', headers: auth(tokA), body: JSON.stringify({ apiKey: 'sk-bin-probe-key-0002' }),
  });
  assert(legacyPut.status === 200, `the owner stores a legacy key: ${legacyPut.status} ${JSON.stringify(legacyPut.body?.error)}`);
  const ld = await json('/v1/memory/openrouter.apikey', { method: 'DELETE', headers: auth(tokA) });
  assert(ld.status === 403, `expected 403 for the legacy credential record, got ${ld.status} ${JSON.stringify(ld.body)}`);
  assert(ld.body.error?.code === 'SECRET_RECORD', `expected SECRET_RECORD, got ${ld.body.error?.code}`);
  assert(String(ld.body.error?.message).includes('DELETE /v1/ai/providers/{id}'), `the refusal names the route: ${ld.body.error?.message}`);
  const still = await json('/v1/openrouter/settings', { headers: auth(tokA) });
  assert(still.body.data?.hasApiKey === true, `the legacy key is still stored: ${JSON.stringify(still.body.data)}`);
});

await test('14. The generic restore refuses a credential record the owner removed through its own route (and the legacy record on 3.x)', async () => {
  const del = await json(`/v1/ai/providers/${BIN_PROVIDER}/key`, { method: 'DELETE', headers: auth(tokA) });
  assert(del.status === 200, `the owner removes the key on its own route: ${del.status} ${JSON.stringify(del.body?.error)}`);
  const r = await json(`/v1/memory/ai.apikey.provider.${BIN_PROVIDER}/restore`, { method: 'POST', headers: auth(tokA) });
  assert(r.status === 403, `expected 403 for a credential record, got ${r.status} ${JSON.stringify(r.body)}`);
  assert(r.body.error?.code === 'SECRET_RECORD', `expected SECRET_RECORD, got ${r.body.error?.code}`);
  assert(String(r.body.error?.message).includes('PUT /v1/ai/providers/{id}/key'), `the refusal names the route: ${r.body.error?.message}`);
  assert(await binProviderKey() === false, 'the removed key came back');

  if (legacyGone) return assertLegacyGone('DELETE');
  const ldel = await json('/v1/openrouter/settings', { method: 'DELETE', headers: auth(tokA) });
  assert(ldel.status === 200, `the owner removes the legacy key on its own route: ${ldel.status} ${JSON.stringify(ldel.body?.error)}`);
  const lr = await json('/v1/memory/openrouter.apikey/restore', { method: 'POST', headers: auth(tokA) });
  assert(lr.status === 403, `expected 403 for the legacy credential record, got ${lr.status} ${JSON.stringify(lr.body)}`);
  assert(lr.body.error?.code === 'SECRET_RECORD', `expected SECRET_RECORD, got ${lr.body.error?.code}`);
  assert(String(lr.body.error?.message).includes('PUT /v1/ai/providers/{id}/key'), `the refusal names the route: ${lr.body.error?.message}`);
  const after = await json('/v1/openrouter/settings', { headers: auth(tokA) });
  assert(after.body.data?.hasApiKey === false, `the removed legacy key came back: ${JSON.stringify(after.body.data)}`);
});

console.log('\nAn agent and a record stored under its owner\'s own identity');
// Found 2026-10-12 on production: an agent holding every permission wrote twelve records under its
// owner's identity with owner_scope, and its delete of three older records in the same namespace
// answered 404. The service looked under the caller and under the owner's agents and never under the
// owner's own identity, while the tool description promised that reach. The reach is the write's:
// owner_scope asked per request, and memory:write-as-owner held (services/write-target.ts).
const OWNER_HELD = 'bin.ownerheld';
let delegateTok = '';
let plainTok = '';
await test('15. Setup: a record under the owner, an agent that may act under the owner, and one that may not', async () => {
  const w = await json('/v1/memory', { method: 'POST', headers: auth(tokA), body: JSON.stringify({ key: OWNER_HELD, value: { note: 'owner wrote this' }, visibility: 'private' }) });
  assert(w.status === 201, `owner write: ${w.status} ${JSON.stringify(w.body)}`);
  const delegate = await json('/v1/agents', {
    method: 'POST', headers: auth(tokA),
    body: JSON.stringify({ name: 'bindelegate', owner: ownerA, capabilities: ['memory'], scopes: ['memory:read', 'memory:write', 'memory:delete', 'memory:write-as-owner'] }),
  });
  assert(delegate.status === 201, `delegate agent: ${JSON.stringify(delegate.body)}`);
  delegateTok = await getAgentToken(delegate.body.data.agent.gaii, delegate.body.data.private_key);
  const plain = await json('/v1/agents', {
    method: 'POST', headers: auth(tokA),
    body: JSON.stringify({ name: 'binplain', owner: ownerA, capabilities: ['memory'], scopes: ['memory:read', 'memory:write', 'memory:delete'] }),
  });
  assert(plain.status === 201, `plain agent: ${JSON.stringify(plain.body)}`);
  plainTok = await getAgentToken(plain.body.data.agent.gaii, plain.body.data.private_key);
});

await test('16. Without memory:write-as-owner the owner\'s record stays, and the refusal names the permission', async () => {
  const d = await json(`/v1/memory/${OWNER_HELD}?owner_scope=true`, { method: 'DELETE', headers: auth(plainTok) });
  assert(d.status === 404, `expected 404, got ${d.status} ${JSON.stringify(d.body)}`);
  assert(String(d.body.error?.message).includes('memory:write-as-owner'), `the refusal names the permission: ${d.body.error?.message}`);
  const still = await json(`/v1/memory/${OWNER_HELD}`, { headers: auth(tokA) });
  assert(still.status === 200, `the owner's record must still read, got ${still.status}`);
});

await test('17. With the permission and no owner_scope the request reaches the agent\'s own records only', async () => {
  const d = await json(`/v1/memory/${OWNER_HELD}`, { method: 'DELETE', headers: auth(delegateTok) });
  assert(d.status === 404, `expected 404 without owner_scope, got ${d.status} ${JSON.stringify(d.body)}`);
  const still = await json(`/v1/memory/${OWNER_HELD}`, { headers: auth(tokA) });
  assert(still.status === 200, `the owner's record must still read, got ${still.status}`);
});

await test('18. With the permission and owner_scope the agent removes the owner\'s record', async () => {
  const d = await json(`/v1/memory/${OWNER_HELD}?owner_scope=true`, { method: 'DELETE', headers: auth(delegateTok) });
  assert(d.status === 200, `expected 200, got ${d.status} ${JSON.stringify(d.body)}`);
  const gone = await json(`/v1/memory/${OWNER_HELD}`, { headers: auth(tokA) });
  assert(gone.status === 404, `the owner must read it as gone, got ${gone.status}`);
  // The owner's bin holds it, so the person can take back what their agent removed.
  const bin = await json('/v1/memory/deleted', { headers: auth(tokA) });
  assert((bin.body.data.items ?? []).some((i: any) => i.key === OWNER_HELD), `the owner's bin lists it: ${JSON.stringify(bin.body.data)}`);
});

await test('19. Restore has the same reach: refused without the permission, done with it', async () => {
  const no = await json(`/v1/memory/${OWNER_HELD}/restore?owner_scope=true`, { method: 'POST', headers: auth(plainTok) });
  assert(no.status === 404, `expected 404 without the permission, got ${no.status} ${JSON.stringify(no.body)}`);
  const yes = await json(`/v1/memory/${OWNER_HELD}/restore?owner_scope=true`, { method: 'POST', headers: auth(delegateTok) });
  assert(yes.status === 200, `expected 200 with the permission, got ${yes.status} ${JSON.stringify(yes.body)}`);
  const back = await json(`/v1/memory/${OWNER_HELD}`, { headers: auth(tokA) });
  assert(back.status === 200 && back.body.data.value?.note === 'owner wrote this', `the record came back whole: ${back.status} ${JSON.stringify(back.body.data?.value)}`);
});

await test('20. A reserved key under the owner needs memory:write-reserved as well', async () => {
  // `profile.` is one of the prefixes the server reads and trusts (utils/reserved-keys.ts). The write
  // under the owner refuses it to an agent without memory:write-reserved, so the delete does too.
  const w = await json('/v1/memory', { method: 'POST', headers: auth(tokA), body: JSON.stringify({ key: 'profile.binprobe', value: { n: 1 }, visibility: 'private' }) });
  assert(w.status === 201, `owner writes a reserved key: ${w.status} ${JSON.stringify(w.body)}`);
  const d = await json('/v1/memory/profile.binprobe?owner_scope=true', { method: 'DELETE', headers: auth(delegateTok) });
  assert(d.status === 404, `expected 404 for a reserved key, got ${d.status} ${JSON.stringify(d.body)}`);
  const still = await json('/v1/memory/profile.binprobe', { headers: auth(tokA) });
  assert(still.status === 200, `the reserved record must still read, got ${still.status}`);
});

await test('21. The permission reaches the agent\'s own owner and nobody else', async () => {
  const w = await json('/v1/memory', { method: 'POST', headers: auth(tokB), body: JSON.stringify({ key: OWNER_HELD, value: { note: 'owner B wrote this' }, visibility: 'private' }) });
  assert(w.status === 201, `owner B write: ${w.status} ${JSON.stringify(w.body)}`);
  // Owner A's copy is removed first, so the only record of this name left is owner B's.
  const own = await json(`/v1/memory/${OWNER_HELD}?owner_scope=true`, { method: 'DELETE', headers: auth(delegateTok) });
  assert(own.status === 200, `the agent removes its own owner's copy: ${own.status}`);
  const other = await json(`/v1/memory/${OWNER_HELD}?owner_scope=true`, { method: 'DELETE', headers: auth(delegateTok) });
  assert(other.status === 404, `expected 404 for another owner's record, got ${other.status} ${JSON.stringify(other.body)}`);
  const still = await json(`/v1/memory/${OWNER_HELD}`, { headers: auth(tokB) });
  assert(still.status === 200 && still.body.data.value?.note === 'owner B wrote this', `owner B's record is untouched: ${still.status}`);
});

// ── A workspace document restored from the bin goes back to its place in its section ──
// A delete of a document's last copy takes it out of its space's section index
// (services/workspace/records-delete-op.ts afterRecordsGone); a restore brought back the row only, so
// the document came back in no section. Every door that deletes a document copy is tried: the key
// over REST, over MCP and through the CLI handler, and the workspace's batch delete.
console.log('\nA workspace document comes back to its section');
let wsOrg = '';
let wsId = '';
let aMcp!: McpSession;
let bMcp!: McpSession;
let aAgentTok = '';
const docKey = (id: string) => `organism.${wsOrg}.w.${wsId}.shared.pages.${id}.latest`;
const chapter = (sections: any): string[] => ((sections?.page ?? []) as any[]).find(s => s.id === 'luku')?.documents ?? [];
const cliCall = async (token: string, name: string, input: Record<string, unknown>) => {
  const tool = CONNECT_CLI_TOOLS.find(t => t.name === name);
  assert(!!tool, `${name} is not in the CLI dispatch table`);
  return await tool!.handler({ client: new AimeatClient(BASE, token), config: {} as never, agentPath: 'e2e' }, input) as any;
};
/** The chapter as each reader reads it: the owner and the member, over REST, node MCP and the CLI handler. */
const chapterEverywhere = async (): Promise<Record<string, string[]>> => {
  const rest = async (tok: string) => chapter((await json(`/v1/organisms/${wsOrg}/workspace?ws=${wsId}`, { headers: auth(tok) })).body.data?.sections);
  const mcp = async (s: McpSession) => chapter(toolJson(await mcpRpc(s, 'tools/call', { name: 'aimeat_workspace_read', arguments: { organism_id: wsOrg, ws: wsId } })).sections);
  return {
    ownerRest: await rest(tokA), memberRest: await rest(tokB), ownerMcp: await mcp(aMcp), memberMcp: await mcp(bMcp),
    ownerCli: chapter((await cliCall(aAgentTok, 'aimeat_workspace_read', { organism_id: wsOrg, ws: wsId })).data?.sections),
  };
};
const assertChapter = (seen: Record<string, string[]>, want: string[], what: string) => {
  for (const [reader, docs] of Object.entries(seen)) assert(docs.join() === want.join(), `${what}: ${reader} reads ${JSON.stringify(docs)}, not ${JSON.stringify(want)}`);
};

await test('22. Setup: a document space with a section of five published documents; B is a contributor', async () => {
  const o = await json('/v1/organisms', { method: 'POST', headers: auth(tokA), body: JSON.stringify({ name: `Bin sections ${stamp}`, description: 'x', type: 'project', join_policy: 'open', visibility: 'private' }) });
  assert(o.status === 201, `organism ${o.status} ${JSON.stringify(o.body?.error)}`);
  wsOrg = o.body.data.organism.id;
  assert((await json(`/v1/organisms/${wsOrg}/join`, { method: 'POST', headers: auth(tokB), body: '{}' })).status === 201, 'B joins');
  const w = await json(`/v1/organisms/${wsOrg}/workspaces`, { method: 'POST', headers: auth(tokA), body: JSON.stringify({ name: 'Sivut', manifest: { manifestVersion: '1', name: 'Sivut', kind: 'project',
    objectTypes: [{ name: 'page', namespace: 'shared.pages', mode: 'document', backing: 'memory', writeRole: 'member', schemaRef: 'schema:page@1' }] } }) });
  assert(w.status === 201, `workspace ${w.status} ${JSON.stringify(w.body?.error)}`);
  wsId = w.body.data.ws;
  const g = await json(`/v1/organisms/${wsOrg}/workspace-access/grant`, { method: 'POST', headers: auth(tokA), body: JSON.stringify({ ws: wsId, grantee: ownerB, role: 'contributor' }) });
  assert(g.status === 200, `grant ${g.status} ${JSON.stringify(g.body?.error)}`);
  for (const id of ['p1', 'p2', 'p3', 'p4', 'p5', 'loose']) {
    const d = await json(`/v1/organisms/${wsOrg}/workspace/drafts`, { method: 'POST', headers: auth(tokA), body: JSON.stringify({ ws: wsId, space: 'page', id, value: { title: id, markdown: `Sivu ${id}.` } }) });
    assert(d.status === 200, `draft ${id} ${d.status} ${JSON.stringify(d.body?.error)}`);
    const p = await json(`/v1/organisms/${wsOrg}/publish`, { method: 'POST', headers: auth(tokA), body: JSON.stringify({ ws: wsId, namespace: 'shared.pages', id }) });
    assert(p.status === 200, `publish ${id} ${p.status} ${JSON.stringify(p.body?.error)}`);
  }
  const s = await json(`/v1/organisms/${wsOrg}/workspace/sections/page?ws=${wsId}`, { method: 'PUT', headers: auth(tokA),
    body: JSON.stringify({ sections: [{ id: 'luku', name: 'Luku', parentId: null, documents: ['p1', 'p2', 'p3', 'p4', 'p5'] }, { id: 'muut', name: 'Muut', parentId: null, documents: [] }] }) });
  assert(s.status === 200, `sections ${s.status} ${JSON.stringify(s.body?.error)}`);
  const words = ['memory:read', 'memory:write', 'memory:delete', 'memory:write-as-owner', 'organism:read'];
  const aAgent = await makeAgent(BASE, { name: ownerA, token: tokA }, words);
  aAgentTok = aAgent.token;
  aMcp = await openSession(BASE, aAgent.token, 'bin-sections-a');
  bMcp = await openSession(BASE, (await makeAgent(BASE, { name: ownerB, token: tokB }, words)).token, 'bin-sections-b');
  assertChapter(await chapterEverywhere(), ['p1', 'p2', 'p3', 'p4', 'p5'], 'before any delete');
});

await test('23. Deleted by its key over REST, the document leaves its section; B\'s restore is refused and adds nothing; A\'s restore puts it back at its place', async () => {
  const del = await json(`/v1/memory/${encodeURIComponent(docKey('p2'))}`, { method: 'DELETE', headers: auth(tokA) });
  assert(del.status === 200, `delete ${del.status} ${JSON.stringify(del.body?.error)}`);
  assertChapter(await chapterEverywhere(), ['p1', 'p3', 'p4', 'p5'], 'after the delete');
  // B holds the contributor role, but the binned copy is A's: B's restore finds nothing of B's.
  const byB = await json(`/v1/memory/${encodeURIComponent(docKey('p2'))}/restore`, { method: 'POST', headers: auth(tokB) });
  assert(byB.status === 404 && byB.body.error?.code === 'NOT_RESTORABLE', `B restores A's document ${byB.status} ${JSON.stringify(byB.body?.error)}`);
  const byBMcp = await mcpRpc(bMcp, 'tools/call', { name: 'aimeat_memory_restore', arguments: { key: docKey('p2'), owner_scope: true } });
  assert(byBMcp.result?.isError === true, `B's agent restores A's document over MCP: ${JSON.stringify(byBMcp.result?.content?.[0]?.text).slice(0, 200)}`);
  assertChapter(await chapterEverywhere(), ['p1', 'p3', 'p4', 'p5'], 'after the refused restores');
  const back = await json(`/v1/memory/${encodeURIComponent(docKey('p2'))}/restore`, { method: 'POST', headers: auth(tokA) });
  assert(back.status === 200, `restore ${back.status} ${JSON.stringify(back.body?.error)}`);
  assertChapter(await chapterEverywhere(), ['p1', 'p2', 'p3', 'p4', 'p5'], 'after the restore');
});

await test('24. Over MCP and through the CLI handler: deleted by its key, restored, back at its place', async () => {
  const del = await mcpRpc(aMcp, 'tools/call', { name: 'aimeat_memory_delete', arguments: { key: docKey('p4'), owner_scope: true } });
  assert(del.result?.isError !== true, `MCP delete ${JSON.stringify(del.result?.content?.[0]?.text).slice(0, 200)}`);
  assertChapter(await chapterEverywhere(), ['p1', 'p2', 'p3', 'p5'], 'after the MCP delete');
  const back = await mcpRpc(aMcp, 'tools/call', { name: 'aimeat_memory_restore', arguments: { key: docKey('p4'), owner_scope: true } });
  assert(back.result?.isError !== true, `MCP restore ${JSON.stringify(back.result?.content?.[0]?.text).slice(0, 200)}`);
  assertChapter(await chapterEverywhere(), ['p1', 'p2', 'p3', 'p4', 'p5'], 'after the MCP restore');
  const cliDel = await cliCall(aAgentTok, 'aimeat_memory_delete', { key: docKey('p1'), owner_scope: true });
  assert(cliDel.ok === true, `CLI delete ${JSON.stringify(cliDel).slice(0, 200)}`);
  assertChapter(await chapterEverywhere(), ['p2', 'p3', 'p4', 'p5'], 'after the CLI delete');
  const cliBack = await cliCall(aAgentTok, 'aimeat_memory_restore', { key: docKey('p1'), owner_scope: true });
  assert(cliBack.ok === true, `CLI restore ${JSON.stringify(cliBack).slice(0, 200)}`);
  assertChapter(await chapterEverywhere(), ['p1', 'p2', 'p3', 'p4', 'p5'], 'after the CLI restore');
});

await test('25. The workspace\'s batch delete, then a restore of the published copy: back at its place; a document in no section stays in none', async () => {
  const del = await json(`/v1/organisms/${wsOrg}/workspace/records/delete`, { method: 'POST', headers: auth(tokA), body: JSON.stringify({ ws: wsId, namespace: 'shared.pages', ids: ['p3', 'loose'] }) });
  assert(del.status === 200 && del.body.data.deleted.length === 2, `batch delete ${del.status} ${JSON.stringify(del.body?.error ?? del.body?.data)}`);
  assertChapter(await chapterEverywhere(), ['p1', 'p2', 'p4', 'p5'], 'after the batch delete');
  for (const id of ['p3', 'loose']) {
    const back = await json(`/v1/memory/${encodeURIComponent(docKey(id))}/restore`, { method: 'POST', headers: auth(tokA) });
    assert(back.status === 200, `restore ${id} ${back.status} ${JSON.stringify(back.body?.error)}`);
  }
  assertChapter(await chapterEverywhere(), ['p1', 'p2', 'p3', 'p4', 'p5'], 'after the restore');
  const all = (await json(`/v1/organisms/${wsOrg}/workspace?ws=${wsId}`, { headers: auth(tokA) })).body.data?.sections?.page ?? [];
  assert(!JSON.stringify(all).includes('loose'), `a document that was in no section was filed: ${JSON.stringify(all)}`);
});

await test('26. Deleted, written again in no section, deleted again: its restore leaves it in no section, not at the first delete\'s place', async () => {
  const del = await json(`/v1/memory/${encodeURIComponent(docKey('p5'))}`, { method: 'DELETE', headers: auth(tokA) });
  assert(del.status === 200, `first delete ${del.status} ${JSON.stringify(del.body?.error)}`);
  const d = await json(`/v1/organisms/${wsOrg}/workspace/drafts`, { method: 'POST', headers: auth(tokA), body: JSON.stringify({ ws: wsId, space: 'page', id: 'p5', value: { title: 'p5', markdown: 'Sivu p5 uudestaan.' } }) });
  assert(d.status === 200, `draft again ${d.status} ${JSON.stringify(d.body?.error)}`);
  const p = await json(`/v1/organisms/${wsOrg}/publish`, { method: 'POST', headers: auth(tokA), body: JSON.stringify({ ws: wsId, namespace: 'shared.pages', id: 'p5' }) });
  assert(p.status === 200, `publish again ${p.status} ${JSON.stringify(p.body?.error)}`);
  assertChapter(await chapterEverywhere(), ['p1', 'p2', 'p3', 'p4'], 'written again, in no section');
  const again = await json(`/v1/memory/${encodeURIComponent(docKey('p5'))}`, { method: 'DELETE', headers: auth(tokA) });
  assert(again.status === 200, `second delete ${again.status} ${JSON.stringify(again.body?.error)}`);
  const back = await json(`/v1/memory/${encodeURIComponent(docKey('p5'))}/restore`, { method: 'POST', headers: auth(tokA) });
  assert(back.status === 200, `restore ${back.status} ${JSON.stringify(back.body?.error)}`);
  assertChapter(await chapterEverywhere(), ['p1', 'p2', 'p3', 'p4'], 'after the restore of the copy that was in no section');
});

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total\n`);
process.exit(failed > 0 ? 1 : 0);
