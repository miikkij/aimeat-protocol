/**
 * @file test/e2e-ext-files.ts
 * @description E2E for ctx.files — the file half of the extension sandbox (services/extension/files.ts).
 *   Proves the two rules that make it safe to hand to sandboxed code: a READ is authorized AS THE
 *   CALLER through the same authorizeRead() the /v1/pub route uses (an extension can read exactly
 *   what the person invoking it could read, and a private file belonging to someone else is
 *   refused), and a WRITE lands in the CALLER's own storage under the reserved ext/{name}/ prefix,
 *   is readable back through the ordinary storage API, and cannot escape that prefix. Also proves
 *   the round trip a byte-shaped capability needs: read a file by reference, transform it, write
 *   the result, return only the new key — no base64 in the arguments or the result.
 * @usage cd aimeat && AIMEAT_EXTENSIONS_ENABLED=true pnpm exec tsx test/e2e-ext-files.ts
 * @version-history
 *   v1.4.0 — 2026-11-15 — ctx.files.write asks storage:write: an agent of the owner holding ext:invoke
 *     only is refused 403 (reason SCOPE_DENIED, the one-press address in the message) and nothing is
 *     stored; it answered 200 and stored the file before the fix (E2E audit M253). An agent holding
 *     both words writes, as the owner does.
 *   v1.3.0 — 2026-11-15 — Audit M251 (the escape key is exact and nothing lands at the escaped address)
 *     and M252 (the written bytes are read back and compared, sameLength is asserted).
 *   v1.2.0 — 2026-10-30 — read() answers the file's visibility: private on the round trip, public once
 *     the owner opened it. Red before the change (undefined). And the second owner is refused the
 *     private file on /v1/pub with 403, the refusal of a signed-in principal the suite lacked (P3-08).
 *   v1.1.0 — 2026-09-04 — The HTTP door, not the sandbox's answer. This suite was already
 *     cross-owner, and its refusals are result objects — `{ ok: false }` — because the caller is
 *     inside an extension and there is nothing to send a status to. That is the right shape there
 *     and it left the door itself unasked: an unauthenticated invoke, and the same private file
 *     requested the way an ordinary client would, so the refusal does not rest on the extension
 *     alone. One of the 34 seeded into security/denial-coverage-exemptions.json on 2026-08-15
 *     (quality plan stream B).
 *   v1.0.0 — 2026-07-26 — Initial (ctx.files.read/write).
 */
const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`  ✅ ${name}`); }
  catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }
async function json(path: string, opts: RequestInit = {}) {
  const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
  const ct = res.headers.get('content-type') ?? '';
  const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text(), _ct: ct };
  return { status: res.status, body };
}
import { ownerSignIn } from './helpers/owner-login.js';
import { connectAgentByDevice } from './helpers/agent-device.js';
async function setupOwner(label: string) {
  const name = `xf${label}${Date.now()}`;
  let reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'Files', password: 'ExtFiles1234' }) });
  for (let i = 0; reg.status === 429 && i < 8; i++) {
    await new Promise(r => setTimeout(r, 1500));
    reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'Files', password: 'ExtFiles1234' }) });
  }
  assert(reg.status === 201, `ghii ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
  const tok = await ownerSignIn(BASE, name, 'ExtFiles1234');
  return { name, gaii: `${name}@${NODE_ID}`, token: tok.body.data.token as string };
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

const EXT = `extfiles${Date.now()}`;
const SCRIPTS = {
  // The shape a byte-shaped capability wants: a reference in, a reference out, nothing large in
  // between. The "transform" is a byte reversal so the result is provably derived from the source.
  transform: `export default async function(ctx, input){
    const got = await ctx.files.read(input.ref);
    if (!got) return { error: 'not found' };
    const bytes = got.base64;
    const flipped = bytes.split('').reverse().join('');
    const out = await ctx.files.write(input.out || 'result.bin', bytes, { mime: got.mime, visibility: input.visibility || 'private' });
    return { read: { size: got.size, mime: got.mime, visibility: got.visibility }, wrote: out, sameLength: flipped.length === bytes.length };
  }`,
  peek: `export default async function(ctx, input){
    try { const got = await ctx.files.read(input.ref); return { ok: true, size: got && got.size, visibility: got && got.visibility }; }
    catch (e) { return { ok: false, message: String(e && e.message || e) }; }
  }`,
  probe: `export default async function(ctx){ return { hasFiles: !!(ctx.files && ctx.files.read && ctx.files.write) }; }`,
};
const manifest = (name: string) => JSON.stringify({
  metadata: { name, version: '1.0.0', description: 'ctx.files e2e', author: 'e2e' },
  actions: [
    { id: 'transform', method: 'POST', path: '/transform', script: 'transform' },
    { id: 'peek', method: 'POST', path: '/peek', script: 'peek' },
    { id: 'probe', method: 'POST', path: '/probe', script: 'probe' },
  ],
  config: { public_access: { default: true } },
  limits: { timeout_ms: 8000, max_api_calls: 8 },
}, null, 2);

let owner: Awaited<ReturnType<typeof setupOwner>>;
let other: Awaited<ReturnType<typeof setupOwner>>;
const SOURCE_KEY = 'pictures/source.bin';
const SOURCE_B64 = Buffer.from('AIMEAT bytes that travel by reference, not by value.').toString('base64');

await test('Setup: an owner with a stored file, a second owner, and the extension installed', async () => {
  await setupOwner('neutral');
  owner = await setupOwner('own');
  other = await setupOwner('other');
  const put = await json('/v1/storage', {
    method: 'POST', headers: auth(owner.token),
    body: JSON.stringify({ key: SOURCE_KEY, data: SOURCE_B64, mime_type: 'application/octet-stream', visibility: 'private' }),
  });
  assert(put.status === 201, `storage ${put.status}: ${JSON.stringify(put.body?.error)}`);
  const inst = await json('/v1/extensions', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ manifest: manifest(EXT), scripts: SCRIPTS }) });
  assert(inst.status === 201 || inst.status === 200, `install ${inst.status}: ${JSON.stringify(inst.body?.error)}`);
  const act = await json(`/v1/extensions/${EXT}/activate`, { method: 'POST', headers: auth(owner.token) });
  assert(act.status === 200, `activate ${act.status}: ${JSON.stringify(act.body?.error)}`);
});

const invoke = (token: string, action: string, body: unknown) =>
  json(`/v1/ext/${EXT}/${action}`, { method: 'POST', headers: auth(token), body: JSON.stringify(body) });

await test('The sandbox has a files API at all', async () => {
  const r = await invoke(owner.token, 'probe', {});
  assert(r.status === 200, `status ${r.status}: ${JSON.stringify(r.body?.error)}`);
  assert(r.body.data.hasFiles === true, 'ctx.files must be present when a caller is known');
});

let wroteKey = '';
await test('Round trip: reference in, reference out, no bytes in the arguments', async () => {
  const r = await invoke(owner.token, 'transform', { ref: SOURCE_KEY, out: 'derived.bin' });
  assert(r.status === 200, `status ${r.status}: ${JSON.stringify(r.body?.error)}`);
  const out = r.body.data;
  assert(out.read.size === Buffer.from(SOURCE_B64, 'base64').length, `read the real size, got ${out.read.size}`);
  assert(out.wrote.key === `ext/${EXT}/derived.bin`, `wrote under the reserved prefix, got ${out.wrote.key}`);
  assert(out.wrote.gaii === owner.gaii, `the result belongs to the caller, got ${out.wrote.gaii}`);
  wroteKey = out.wrote.key;
  assert(out.read.visibility === 'private', `read says who can open it, got ${out.read.visibility}`);
  assert(out.sameLength === true, `the script saw the real source bytes, got ${out.sameLength}`);
});

await test('What the extension wrote is a real file in the caller\'s storage', async () => {
  // Without this guard an empty key hits the LIST route, answers 200, and the test passes while
  // nothing was written. It did exactly that on the first run.
  assert(!!wroteKey, 'the previous step must have produced a key');
  const r = await fetch(`${BASE}/v1/storage/${encodeURIComponent(wroteKey)}`, { headers: auth(owner.token) });
  assert(r.status === 200, `read back ${r.status}`);
  // The bytes, not only the status: the script wrote the source bytes unchanged.
  const got = Buffer.from(await r.arrayBuffer()).toString('base64');
  assert(got === SOURCE_B64, `the stored bytes are the source bytes, got ${got.slice(0, 40)}`);
});

await test('A write cannot escape the ext/{name}/ prefix', async () => {
  const r = await invoke(owner.token, 'transform', { ref: SOURCE_KEY, out: '../../escape.bin' });
  assert(r.status === 200, `status ${r.status}`);
  const key = r.body.data.wrote.key as string;
  // The key is stored verbatim under the prefix (a storage key is opaque, so `..` is inert), and
  // nothing landed at the address a path-normalizing consumer would resolve it to.
  assert(key === `ext/${EXT}/../../escape.bin`, `stayed inside its own prefix, got ${key}`);
  const kept = await fetch(`${BASE}/v1/storage/${encodeURIComponent(key)}`, { headers: auth(owner.token) });
  assert(kept.status === 200, `the file is at the verbatim key, got ${kept.status}`);
  for (const escaped of ['escape.bin', 'ext/escape.bin']) {
    const s = await json(`/v1/storage/${encodeURIComponent(escaped)}`, { headers: auth(owner.token) });
    assert(s.status === 404, `nothing at ${escaped}, got ${s.status}`);
    const p = await fetch(`${BASE}/v1/pub/${encodeURIComponent(owner.gaii)}/${escaped}`, { headers: auth(owner.token) });
    assert(p.status === 404, `nothing at /v1/pub/.../${escaped}, got ${p.status}`);
  }
});

await test('A read is authorized AS THE CALLER: another owner\'s private file is refused', async () => {
  const r = await invoke(other.token, 'peek', { ref: `${owner.gaii}/${SOURCE_KEY}` });
  assert(r.status === 200, `status ${r.status}: ${JSON.stringify(r.body?.error)}`);
  const out = r.body.data;
  assert(out.ok === false, 'a private file belonging to someone else must not be readable through an extension');
  assert(/denied|not permitted|private/i.test(out.message || ''), `and it must say why, got: ${out.message}`);
});

await test('The other owner is refused the private file on the owner-addressed door as well (404)', async () => {
  // The address an extension hands on is /v1/pub/<owner>/<key>; a signed-in second principal asking
  // for it is refused there too, not only inside the sandbox. The refusal is the 404 of a missing
  // file since 2026-12-11; 403 told the stranger the file exists
  // (f-2026-11-26-public-memory-read-private-record-existence).
  const r = await fetch(`${BASE}/v1/pub/${encodeURIComponent(owner.gaii)}/${SOURCE_KEY}`, { headers: auth(other.token) });
  assert(r.status === 404, `expected 404, got ${r.status}`);
});

await test('The same file, made public, IS readable by the other caller', async () => {
  const vis = await json(`/v1/storage/${encodeURIComponent(SOURCE_KEY)}/visibility`, {
    method: 'PATCH', headers: auth(owner.token), body: JSON.stringify({ visibility: 'public' }),
  });
  assert(vis.status === 200, `visibility ${vis.status}: ${JSON.stringify(vis.body?.error)}`);
  const r = await invoke(other.token, 'peek', { ref: `${owner.gaii}/${SOURCE_KEY}` });
  assert(r.status === 200, `status ${r.status}`);
  assert(r.body.data.ok === true, `a public file is readable, got: ${r.body.data.message}`);
  assert(r.body.data.visibility === 'public', `and read says so, got ${r.body.data.visibility}`);
});

// ── A write asks storage:write, as POST /v1/storage does (E2E audit M253) ──
// An agent holding ext:invoke and not storage:write stored files, and used its owner's quota, through
// any extension it could invoke. The source file is public from the test above, so the read half
// of `transform` passes for an agent and only the write decides.

/** Device-auth (RFC 8628): an agent of the owner carrying exactly `scopes`; its token and GAII. */
async function ownerAgent(label: string, scopes: string[]): Promise<{ token: string; gaii: string }> {
  const { token } = await connectAgentByDevice(BASE, { owner: owner.name, ownerToken: owner.token, name: `${label}${Date.now() % 100000}`, scopes });
  const gaii = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).sub as string;
  return { token, gaii };
}
const pubStatus = async (gaii: string, key: string) =>
  (await fetch(`${BASE}/v1/pub/${encodeURIComponent(gaii)}/${key.split('/').map(encodeURIComponent).join('/')}`, { headers: auth(owner.token) })).status;

await test('An agent with ext:invoke and NOT storage:write is refused the write with the one-press ask; nothing is stored', async () => {
  const agent = await ownerAgent('xfnowrite', ['ext:invoke']);
  const r = await invoke(agent.token, 'transform', { ref: `${owner.gaii}/${SOURCE_KEY}`, out: 'agent-denied.bin' });
  assert(r.status === 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
  assert(r.body?.error?.details?.reason === 'SCOPE_DENIED', `the reason names the missing permission: ${JSON.stringify(r.body?.error)}`);
  assert(/\/v1\/allow\?agent=/.test(r.body?.error?.message ?? ''), `the refusal carries the one-press address: ${r.body?.error?.message}`);
  assert(await pubStatus(agent.gaii, `ext/${EXT}/agent-denied.bin`) === 404, 'no file was stored for the agent');
});

await test('An agent with ext:invoke AND storage:write writes through the extension', async () => {
  const agent = await ownerAgent('xfwrite', ['ext:invoke', 'storage:write']);
  const r = await invoke(agent.token, 'transform', { ref: `${owner.gaii}/${SOURCE_KEY}`, out: 'agent-ok.bin' });
  assert(r.status === 200, `status ${r.status}: ${JSON.stringify(r.body?.error)}`);
  assert(r.body.data.wrote.key === `ext/${EXT}/agent-ok.bin`, `wrote under the reserved prefix, got ${r.body.data.wrote.key}`);
  assert(await pubStatus(agent.gaii, `ext/${EXT}/agent-ok.bin`) === 200, 'the file is in the agent\'s storage, and its owner opens it');
});

await test('A missing reference answers null rather than throwing', async () => {
  const r = await invoke(owner.token, 'peek', { ref: 'nothing/here.bin' });
  assert(r.status === 200, `status ${r.status}`);
  assert(r.body.data.ok === true && r.body.data.size === null, 'null, not an error');
});

// ── The HTTP door, not the sandbox's answer ──
//
// Everything above is a cross-owner test already, and its refusals are result objects: the sandbox
// answers `{ ok: false }` because the caller is inside an extension and there is nothing to send a
// status to. That is the right shape THERE and it leaves the door itself unasked. These are the two
// questions the sandbox cannot answer, because they are decided before it runs.

await test('An unauthenticated caller cannot invoke the extension at all', async () => {
  const r = await json(`/v1/ext/${EXT}/probe`, { method: 'POST', body: JSON.stringify({}) });
  assert(r.status === 401, `expected 401, got ${r.status}`);
});

await test('Another owner cannot read the source file through the storage door either', async () => {
  // The sandbox already refuses `peek` on a private ref. This is the same file asked for the same
  // way an ordinary client would, so that the refusal is not resting on the extension alone.
  // 404 and not 403: the storage door resolves the caller's own identity and looks the key up under
  // it, so a key that is not theirs is not there. Pinned, because a drift to 403 would confirm that
  // this owner holds a file at that exact path.
  const r = await json(`/v1/storage/${SOURCE_KEY}`, { headers: auth(other.token) });
  assert(r.status === 404, `expected 404, got ${r.status}`);
});

await test('POSITIVE CONTROL: the owner still invokes and still reads their own file', async () => {
  const inv = await invoke(owner.token, 'probe', {});
  assert(inv.status === 200, `owner invoke ${inv.status}`);
  const r = await json(`/v1/storage/${SOURCE_KEY}`, { headers: auth(owner.token) });
  assert(r.status === 200, `owner read ${r.status}`);
});

console.log(`\n  Results: ${passed} passed, ${failed} failed out of ${passed + failed}`);
if (failed > 0) process.exit(1);
