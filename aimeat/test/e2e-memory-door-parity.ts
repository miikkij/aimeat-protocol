/**
 * @file e2e-memory-door-parity.ts
 * @description The memory doors beside the main ones answer what the main ones answer
 *   (secaudit2026oct26, round 8, group memory-a). Each case has two halves: the side door refuses
 *   what the main door refuses, and the legitimate use of the same door keeps its old answer.
 *     1. POST /v1/memory/bulk-delete asks the bin's per-key rules: a credential record is refused when
 *        named and left in place when a prefix matches it, for every caller; an app grant does not
 *        remove a reserved owner key. The owner's and the app's ordinary bulk deletes count as before.
 *     2. PUT /v1/memory/:key?owner_scope=true: an agent without memory:read-as-owner does not change
 *        the visibility of a sibling's private record (it read it as absent); it still edits the
 *        value, and an agent with the tick still relabels.
 *     3. PATCH /v1/memory/:key with owner_scope: an agent holding Full access but not
 *        memory:read-as-owner gets no value of the owner's private record in the answer and does not
 *        relabel it; the merge is still stored. An agent with the tick sees the value as before.
 *     4. POST, PUT and PATCH of one record refuse the tags a batch write refuses (more than 20), with
 *        nothing written; 20 tags are stored and read back.
 *     6. DELETE /v1/memory/:key and POST /v1/memory/:key/restore: an app grant does not remove or put
 *        back a reserved owner key; it still removes and restores its ordinary records, and the owner
 *        in person still removes the reserved key.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=memory-door-parity
 * @version-history
 *   2026-12-27 -- 4: the tag limit of a batch write also holds for a write of one record.
 *   2026-12-15 -- Rule 2b: bulk deletes, the owner's restore, the relabels and the merged PATCH values
 *     are read back with GET /v1/memory/:key.
 *   2026-12-15 -- 2a, 2c, 3a and 3c: the hidden record answers 403 READ_AS_OWNER_REQUIRED with no value,
 *     not 404. The 404 asserted the answer that told an agent its own owner_scope record was not there
 *     (seventh chat walk).
 *   2026-10-27 -- Initial (secaudit2026oct26: bulk-delete-skips-bin-refusals,
 *     put-owner-scope-sibling-relabel-bypasses-read-as-owner, owner-scope-patch-answers-value-without-read-as-owner,
 *     memory-bin:app-grant-delete-restore-skips-reserved-owner-keys).
 */
import { createHash, randomBytes } from 'node:crypto';
import { registerOwner } from './helpers/owner-login.js';
import { assert, BASE, finish, json, test } from './helpers/harness.js';

const stamp = Date.now() % 1_000_000;
const owner = `mdp${stamp}`;
const FILENAME = 'door-parity.html';
const REDIRECT = 'http://localhost:9911/callback';

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

const ed = await import('@noble/ed25519');
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());
async function agentToken(gaii: string, privB64: string): Promise<string> {
  const ts = new Date().toISOString();
  const sig = await ed.signAsync(new TextEncoder().encode(gaii + ts), Buffer.from(privB64, 'base64'));
  const { body } = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp: ts, signature: Buffer.from(sig).toString('base64') }) });
  assert(body.ok === true, `agent token: ${JSON.stringify(body.error)}`);
  return body.data.token;
}

let ownerTok = '';
let appTok = '';
const agents: Record<string, { gaii: string; tok: string }> = {};

async function makeAgent(name: string, scopes: string[]): Promise<void> {
  const r = await json('/v1/agents', { method: 'POST', headers: auth(ownerTok), body: JSON.stringify({ name, owner, capabilities: ['memory'], scopes }) });
  assert(r.status === 201, `agent ${name}: ${r.status} ${JSON.stringify(r.body)}`);
  agents[name] = { gaii: r.body.data.agent.gaii, tok: await agentToken(r.body.data.agent.gaii, r.body.data.private_key) };
}

/** The owner's approval of the app, through the PKCE code exchange, as e2e-app-grants.ts runs it. */
async function grantAppToken(scope: string): Promise<string> {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const q = new URLSearchParams({ app: `${owner}/${FILENAME}`, response_type: 'code', scope, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256' });
  const res = await fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
  const rid = decodeURIComponent(/req=([^&]+)/.exec(res.headers.get('location') ?? '')![1]);
  const con = await json('/v1/app-grants/authorize-consent', { method: 'POST', headers: auth(ownerTok), body: JSON.stringify({ request_id: rid }) });
  const code = new URL(con.body.data.redirect_url).searchParams.get('code') ?? '';
  const tok = await json('/v1/app-grants/token', { method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT }) });
  assert(!!tok.body?.data?.access_token, `app token: ${JSON.stringify(tok.body)}`);
  return tok.body.data.access_token;
}

const PROVIDER = 'parity-probe';
const providerHasKey = async (): Promise<boolean | undefined> => {
  const r = await json('/v1/ai/providers', { headers: auth(ownerTok) });
  return (r.body?.data?.providers ?? []).find((p: any) => p.id === PROVIDER)?.auth?.has_key;
};
const write = async (tok: string, key: string, value: unknown, visibility = 'private') => {
  const w = await json('/v1/memory', { method: 'POST', headers: auth(tok), body: JSON.stringify({ key, value, visibility }) });
  assert(w.status === 201, `write ${key}: ${w.status} ${JSON.stringify(w.body)}`);
};

console.log('\n=== AIMEAT: the memory doors beside the main ones ===\n');

await test('Setup: an owner with a published app, an app grant, an AI key and four agents', async () => {
  ownerTok = (await registerOwner(BASE, owner)).token;
  const pub = await json('/v1/apps', {
    method: 'POST', headers: auth(ownerTok),
    body: JSON.stringify({ filename: FILENAME, content: b64('<!DOCTYPE html><html><body>parity</body></html>'), name: 'Door Parity', description: 'door parity app', category: 'utility' }),
  });
  assert(pub.status === 201, `publish: ${pub.status} ${JSON.stringify(pub.body)}`);
  appTok = await grantAppToken('memory:read memory:write memory:delete');
  const prov = await json(`/v1/ai/providers/${PROVIDER}`, {
    method: 'PUT', headers: auth(ownerTok),
    body: JSON.stringify({ title: 'Parity probe', type: 'openrouter', auth: { type: 'key' }, capabilities: { text: { enabled: true, model: 'openrouter/free' } } }),
  });
  assert(prov.status === 200, `provider: ${prov.status} ${JSON.stringify(prov.body?.error)}`);
  const key = await json(`/v1/ai/providers/${PROVIDER}/key`, { method: 'PUT', headers: auth(ownerTok), body: JSON.stringify({ api_key: 'sk-parity-probe-0001' }) });
  assert(key.status === 200, `key: ${key.status} ${JSON.stringify(key.body?.error)}`);
  assert(await providerHasKey() === true, 'the key is stored');
  await makeAgent('maker', ['memory:read', 'memory:write', 'memory:delete']);
  await makeAgent('peer', ['memory:read', 'memory:write', 'memory:delete']);
  await makeAgent('full', ['*']);
  await makeAgent('ticked', ['*', 'memory:read-as-owner']);
});

console.log('\n1. Bulk delete asks the bin\'s rules');

await test('1a. Usage: the owner bulk-deletes an ordinary prefix and the count is the records\' count', async () => {
  for (const k of ['bulkp.one', 'bulkp.two', 'bulkp.three']) await write(ownerTok, k, { n: k });
  const d = await json('/v1/memory/bulk-delete', { method: 'POST', headers: auth(ownerTok), body: JSON.stringify({ prefix: 'bulkp.' }) });
  assert(d.status === 200 && d.body.data.deleted === 3, `deleted: ${d.status} ${JSON.stringify(d.body)}`);
  for (const k of ['bulkp.one', 'bulkp.two', 'bulkp.three']) {
    const r = await json(`/v1/memory/${k}`, { headers: auth(ownerTok) });
    assert(r.status === 404, `${k} still reads after the bulk delete: ${r.status}`);
  }
});

await test('1b. Usage: an app grant bulk-deletes its ordinary records by key and by prefix', async () => {
  for (const k of ['appdata.a', 'appdata.b', 'appdata.c']) await write(appTok, k, { n: k });
  const byKey = await json('/v1/memory/bulk-delete', { method: 'POST', headers: auth(appTok), body: JSON.stringify({ keys: ['appdata.a'] }) });
  assert(byKey.status === 200 && byKey.body.data.deleted === 1, `by key: ${byKey.status} ${JSON.stringify(byKey.body)}`);
  const byPrefix = await json('/v1/memory/bulk-delete', { method: 'POST', headers: auth(appTok), body: JSON.stringify({ prefix: 'appdata.' }) });
  assert(byPrefix.status === 200 && byPrefix.body.data.deleted === 2, `by prefix: ${byPrefix.status} ${JSON.stringify(byPrefix.body)}`);
});

await test('1c. An app grant naming the owner\'s AI key record is refused with SECRET_RECORD, and the key stays', async () => {
  const d = await json('/v1/memory/bulk-delete', { method: 'POST', headers: auth(appTok), body: JSON.stringify({ keys: [`ai.apikey.provider.${PROVIDER}`] }) });
  assert(d.status === 403 && d.body.error?.code === 'SECRET_RECORD', `expected 403 SECRET_RECORD, got ${d.status} ${JSON.stringify(d.body)}`);
  assert(await providerHasKey() === true, 'the key is still stored');
});

await test('1d. A prefix that matches the AI key record leaves it in place, for the app and the owner alike', async () => {
  const app = await json('/v1/memory/bulk-delete', { method: 'POST', headers: auth(appTok), body: JSON.stringify({ prefix: 'ai.apikey.' }) });
  assert(app.status === 200 && app.body.data.deleted === 0, `app: ${app.status} ${JSON.stringify(app.body)}`);
  const own = await json('/v1/memory/bulk-delete', { method: 'POST', headers: auth(ownerTok), body: JSON.stringify({ prefix: 'ai.apikey.' }) });
  assert(own.status === 200 && own.body.data.deleted === 0, `owner: ${own.status} ${JSON.stringify(own.body)}`);
  assert(await providerHasKey() === true, 'the key is still stored');
});

await test('1e. An app grant does not bulk-delete a reserved owner key, named or by prefix; the owner still does', async () => {
  await write(ownerTok, `profile.${owner}.parity`, { n: 1 });
  const named = await json('/v1/memory/bulk-delete', { method: 'POST', headers: auth(appTok), body: JSON.stringify({ keys: [`profile.${owner}.parity`] }) });
  assert(named.status === 403 && named.body.error?.code === 'RESERVED_KEY', `named: ${named.status} ${JSON.stringify(named.body)}`);
  const pre = await json('/v1/memory/bulk-delete', { method: 'POST', headers: auth(appTok), body: JSON.stringify({ prefix: `profile.${owner}.par` }) });
  assert(pre.status === 200 && pre.body.data.deleted === 0, `prefix: ${pre.status} ${JSON.stringify(pre.body)}`);
  const still = await json(`/v1/memory/profile.${owner}.parity`, { headers: auth(ownerTok) });
  assert(still.status === 200, `the reserved record still reads: ${still.status}`);
  const own = await json('/v1/memory/bulk-delete', { method: 'POST', headers: auth(ownerTok), body: JSON.stringify({ keys: [`profile.${owner}.parity`] }) });
  assert(own.status === 200 && own.body.data.deleted === 1, `owner: ${own.status} ${JSON.stringify(own.body)}`);
  const gone = await json(`/v1/memory/profile.${owner}.parity`, { headers: auth(ownerTok) });
  assert(gone.status === 404, `the owner's bulk delete left the key: ${gone.status}`);
});

console.log('\n6. The bin routes refuse a reserved owner key to an app grant');

await test('6a. Usage: an app grant deletes and restores its ordinary record', async () => {
  await write(appTok, 'appbin.note', { n: 1 });
  const d = await json('/v1/memory/appbin.note', { method: 'DELETE', headers: auth(appTok) });
  assert(d.status === 200, `delete: ${d.status} ${JSON.stringify(d.body)}`);
  const r = await json('/v1/memory/appbin.note/restore', { method: 'POST', headers: auth(appTok) });
  assert(r.status === 200, `restore: ${r.status} ${JSON.stringify(r.body)}`);
});

await test('6b. An app grant does not delete a reserved owner key: 403 RESERVED_KEY, and the record stays', async () => {
  await write(ownerTok, `profile.${owner}.binprobe`, { n: 2 });
  const d = await json(`/v1/memory/profile.${owner}.binprobe`, { method: 'DELETE', headers: auth(appTok) });
  assert(d.status === 403 && d.body.error?.code === 'RESERVED_KEY', `expected 403 RESERVED_KEY, got ${d.status} ${JSON.stringify(d.body)}`);
  const still = await json(`/v1/memory/profile.${owner}.binprobe`, { headers: auth(ownerTok) });
  assert(still.status === 200, `the reserved record still reads: ${still.status}`);
});

await test('6c. The owner in person deletes it; an app grant does not put it back, the owner does', async () => {
  const d = await json(`/v1/memory/profile.${owner}.binprobe`, { method: 'DELETE', headers: auth(ownerTok) });
  assert(d.status === 200, `owner delete: ${d.status} ${JSON.stringify(d.body)}`);
  const app = await json(`/v1/memory/profile.${owner}.binprobe/restore`, { method: 'POST', headers: auth(appTok) });
  assert(app.status === 403 && app.body.error?.code === 'RESERVED_KEY', `app restore: ${app.status} ${JSON.stringify(app.body)}`);
  const gone = await json(`/v1/memory/profile.${owner}.binprobe`, { headers: auth(ownerTok) });
  assert(gone.status === 404, `still in the bin: ${gone.status}`);
  const own = await json(`/v1/memory/profile.${owner}.binprobe/restore`, { method: 'POST', headers: auth(ownerTok) });
  assert(own.status === 200, `owner restore: ${own.status} ${JSON.stringify(own.body)}`);
  const back = await json(`/v1/memory/profile.${owner}.binprobe`, { headers: auth(ownerTok) });
  assert(back.status === 200, `the restored key does not read: ${back.status}`);
});

console.log('\n2. PUT with owner_scope and a sibling\'s private record');

/** A same-owner record only its visibility hides: 403 READ_AS_OWNER_REQUIRED, the word named, and no value. */
function refusedAsOwner(r: { status: number; body: any }, what: string): void {
  assert(r.status === 403 && r.body?.error?.code === 'READ_AS_OWNER_REQUIRED' && String(r.body.error.message).includes('memory:read-as-owner'),
    `${what}: expected 403 READ_AS_OWNER_REQUIRED, got ${r.status} ${JSON.stringify(r.body?.error)}`);
  assert(r.body.data == null && !/parity-(sibling|owner)-value/.test(JSON.stringify(r.body)), `${what}: the refusal carries a value: ${JSON.stringify(r.body)}`);
}

let sibVersion = 0;
await test('2a. Setup: the maker agent keeps a private record; its sibling reads it as absent', async () => {
  await write(agents.maker.tok, 'sib.secret', { word: 'parity-sibling-value' });
  const r = await json(`/v1/memory/sib.secret?agent=${encodeURIComponent(agents.maker.gaii)}`, { headers: auth(agents.peer.tok) });
  refusedAsOwner(r, 'the sibling may not read it');
  const own = await json('/v1/memory/sib.secret', { headers: auth(agents.maker.tok) });
  sibVersion = own.body.data.version;
});

await test('2b. Usage: the sibling still edits the value of the private record', async () => {
  const p = await json('/v1/memory/sib.secret?owner_scope=true', { method: 'PUT', headers: auth(agents.peer.tok), body: JSON.stringify({ value: { word: 'parity-sibling-value', edited: true }, version: sibVersion }) });
  assert(p.status === 200, `edit: ${p.status} ${JSON.stringify(p.body)}`);
  sibVersion = p.body.data.version;
  assert(p.body.data.visibility === 'private', `the level is kept: ${p.body.data.visibility}`);
});

await test('2c. The sibling without memory:read-as-owner does not relabel it, and still reads it as absent', async () => {
  const p = await json('/v1/memory/sib.secret?owner_scope=true', { method: 'PUT', headers: auth(agents.peer.tok), body: JSON.stringify({ visibility: 'owner', version: sibVersion }) });
  assert(p.status === 403 && p.body.error?.code === 'SCOPE_DENIED', `expected 403 SCOPE_DENIED, got ${p.status} ${JSON.stringify(p.body)}`);
  assert(String(p.body.error?.message).includes('memory:read-as-owner'), `the refusal names the permission: ${p.body.error?.message}`);
  const r = await json(`/v1/memory/sib.secret?agent=${encodeURIComponent(agents.maker.gaii)}`, { headers: auth(agents.peer.tok) });
  refusedAsOwner(r, 'still not readable to the sibling');
});

await test('2d. Usage: an agent with memory:read-as-owner relabels the sibling\'s record, and the owner in person does too', async () => {
  const p = await json('/v1/memory/sib.secret?owner_scope=true', { method: 'PUT', headers: auth(agents.ticked.tok), body: JSON.stringify({ visibility: 'owner', version: sibVersion }) });
  assert(p.status === 200 && p.body.data.visibility === 'owner', `ticked agent: ${p.status} ${JSON.stringify(p.body)}`);
  const relabelled = await json(`/v1/memory/sib.secret?agent=${encodeURIComponent(agents.maker.gaii)}`, { headers: auth(ownerTok) });
  assert(relabelled.body.data?.visibility === 'owner', `the relabel does not read back: ${relabelled.status} ${relabelled.body.data?.visibility}`);
  const o = await json('/v1/memory/sib.secret', { method: 'PUT', headers: auth(ownerTok), body: JSON.stringify({ visibility: 'private', version: p.body.data.version }) });
  assert(o.status === 200 && o.body.data.visibility === 'private', `owner: ${o.status} ${JSON.stringify(o.body)}`);
  const restored = await json(`/v1/memory/sib.secret?agent=${encodeURIComponent(agents.maker.gaii)}`, { headers: auth(ownerTok) });
  assert(restored.body.data?.visibility === 'private', `the owner's relabel does not read back: ${restored.status} ${restored.body.data?.visibility}`);
});

console.log('\n3. PATCH with owner_scope and the owner\'s private record');

await test('3a. Setup: the owner keeps a private record; the Full access agent reads it as absent', async () => {
  await write(ownerTok, 'probe.private', { secret: 'parity-owner-value', shared: 1 });
  const r = await json('/v1/memory/probe.private?owner_scope=true', { headers: auth(agents.full.tok) });
  refusedAsOwner(r, 'not readable to the agent');
});

await test('3b. The Full access agent\'s PATCH is stored, and its answer carries no value of the record', async () => {
  const p = await json('/v1/memory/probe.private', { method: 'PATCH', headers: auth(agents.full.tok), body: JSON.stringify({ owner_scope: true, patch: { agentNote: 'added' } }) });
  assert(p.status === 200, `patch: ${p.status} ${JSON.stringify(p.body)}`);
  assert(p.body.data.value === null, `no value for a record the agent reads as absent: ${JSON.stringify(p.body.data.value)}`);
  assert(!JSON.stringify(p.body).includes('parity-owner-value'), 'the private value is not in the answer');
  const o = await json('/v1/memory/probe.private', { headers: auth(ownerTok) });
  assert(o.body.data.value?.agentNote === 'added' && o.body.data.value?.secret === 'parity-owner-value', `the merge is stored: ${JSON.stringify(o.body.data.value)}`);
});

await test('3c. The Full access agent does not relabel the owner\'s private record through PATCH', async () => {
  const p = await json('/v1/memory/probe.private', { method: 'PATCH', headers: auth(agents.full.tok), body: JSON.stringify({ owner_scope: true, patch: {}, visibility: 'owner' }) });
  assert(p.status === 403 && p.body.error?.code === 'SCOPE_DENIED', `expected 403 SCOPE_DENIED, got ${p.status} ${JSON.stringify(p.body)}`);
  const r = await json('/v1/memory/probe.private?owner_scope=true', { headers: auth(agents.full.tok) });
  refusedAsOwner(r, 'still not readable to the agent');
});

await test('3d. Usage: an agent with memory:read-as-owner gets the merged value, and an owner-level record echoes to the Full access agent', async () => {
  const t = await json('/v1/memory/probe.private', { method: 'PATCH', headers: auth(agents.ticked.tok), body: JSON.stringify({ owner_scope: true, patch: { tickNote: 'x' } }) });
  assert(t.status === 200 && t.body.data.value?.secret === 'parity-owner-value', `ticked: ${t.status} ${JSON.stringify(t.body.data?.value)}`);
  await write(ownerTok, 'probe.ownerlevel', { shown: 'yes' }, 'owner');
  const f = await json('/v1/memory/probe.ownerlevel', { method: 'PATCH', headers: auth(agents.full.tok), body: JSON.stringify({ owner_scope: true, patch: { more: 1 } }) });
  assert(f.status === 200 && f.body.data.value?.shown === 'yes' && f.body.data.value?.more === 1, `owner-level: ${f.status} ${JSON.stringify(f.body.data?.value)}`);
  const priv = await json('/v1/memory/probe.private', { headers: auth(ownerTok) });
  assert(priv.body.data?.value?.tickNote === 'x' && priv.body.data?.value?.secret === 'parity-owner-value', `the merged patch does not read back: ${JSON.stringify(priv.body.data?.value)}`);
  const lvl = await json('/v1/memory/probe.ownerlevel', { headers: auth(ownerTok) });
  assert(lvl.body.data?.value?.more === 1 && lvl.body.data?.value?.shown === 'yes', `the owner-level patch does not read back: ${JSON.stringify(lvl.body.data?.value)}`);
});

await test('3e. Usage: the app grant and the owner in person get the merged value of a private record', async () => {
  const a = await json('/v1/memory/probe.private', { method: 'PATCH', headers: auth(appTok), body: JSON.stringify({ patch: { appNote: 'y' } }) });
  assert(a.status === 200 && a.body.data.value?.secret === 'parity-owner-value', `app: ${a.status} ${JSON.stringify(a.body.data?.value)}`);
  const o = await json('/v1/memory/probe.private', { method: 'PATCH', headers: auth(ownerTok), body: JSON.stringify({ patch: { ownerNote: 'z' }, visibility: 'owner' }) });
  assert(o.status === 200 && o.body.data.value?.secret === 'parity-owner-value' && o.body.data.visibility === 'owner', `owner: ${o.status} ${JSON.stringify(o.body.data)}`);
  const r = await json('/v1/memory/probe.private', { headers: auth(ownerTok) });
  const v = r.body.data?.value ?? {};
  assert(v.appNote === 'y' && v.ownerNote === 'z' && r.body.data?.visibility === 'owner', `both patches do not read back: ${JSON.stringify(r.body.data)}`);
});

console.log('\n4. The tag limit of a batch write holds for one record');

const tagList = (n: number) => Array.from({ length: n }, (_, i) => `tag-${i}`);
const TAGGED = 'probe.tagged';
const readTagged = async () => (await json(`/v1/memory/${TAGGED}`, { headers: auth(ownerTok) }));

await test('4a. Usage: a record with 20 tags is stored, and the tags read back', async () => {
  const w = await json('/v1/memory', { method: 'POST', headers: auth(ownerTok), body: JSON.stringify({ key: TAGGED, value: { n: 1 }, visibility: 'private', tags: tagList(20) }) });
  assert(w.status === 201, `20 tags: ${w.status} ${JSON.stringify(w.body)}`);
  const r = await readTagged();
  assert(r.body.data?.tags?.length === 20, `the tags do not read back: ${JSON.stringify(r.body.data?.tags)}`);
});

await test('4b. 21 tags are refused on POST, PUT and PATCH, for the owner and for the agent, and nothing is written', async () => {
  const body = { value: { n: 2 }, tags: tagList(21) };
  for (const tok of [ownerTok, agents.maker.tok]) {
    const fresh = await json('/v1/memory', { method: 'POST', headers: auth(tok), body: JSON.stringify({ key: 'probe.toomany', ...body }) });
    assert(fresh.status === 400, `POST: ${fresh.status} ${JSON.stringify(fresh.body)}`);
    const absent = await json('/v1/memory/probe.toomany', { headers: auth(tok) });
    assert(absent.status === 404, `the refused POST wrote the record: ${absent.status}`);
  }
  const put = await json(`/v1/memory/${TAGGED}`, { method: 'PUT', headers: auth(ownerTok), body: JSON.stringify(body) });
  assert(put.status === 400, `PUT: ${put.status} ${JSON.stringify(put.body)}`);
  const patch = await json(`/v1/memory/${TAGGED}`, { method: 'PATCH', headers: auth(ownerTok), body: JSON.stringify({ patch: { n: 2 }, tags: tagList(21) }) });
  assert(patch.status === 400, `PATCH: ${patch.status} ${JSON.stringify(patch.body)}`);
  const r = await readTagged();
  assert(r.body.data?.value?.n === 1 && r.body.data?.tags?.length === 20, `a refused write changed the record: ${JSON.stringify(r.body.data)}`);
});

await test('4c. Usage: a write that names no tags keeps the 20 the record has', async () => {
  const p = await json(`/v1/memory/${TAGGED}`, { method: 'PATCH', headers: auth(ownerTok), body: JSON.stringify({ patch: { more: true } }) });
  assert(p.status === 200, `PATCH: ${p.status} ${JSON.stringify(p.body)}`);
  const r = await readTagged();
  assert(r.body.data?.value?.more === true && r.body.data?.tags?.length === 20, `the record: ${JSON.stringify(r.body.data)}`);
});

finish();
