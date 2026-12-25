/**
 * @file test/e2e-ext-operator-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's limits on extension load, set through PUT /v1/admin/config, end to end
 *   (secaudit2026oct22, round 7). Each limit is "no limit" by default or generous, and the designed
 *   use keeps working under it:
 *     - extensions.namespace_max_mb: past the total, ctx.memory.set refuses a NEW key with a sentence
 *       naming the setting, while an existing key is still updated and read; 0 lifts it (lead 750);
 *     - extensions.max_instances: past the count, POST /v1/extensions/:name/instances answers 409
 *       LIMIT_EXCEEDED naming the setting; 0 lifts it (lead 750);
 *     - extensions.run_slots_per_account and extensions.run_slots: a request-driven run past one
 *       account's share is answered 503 EXTENSION_RUNS_BUSY with Retry-After, naming the setting;
 *       another account keeps its own share; 0 lifts both (lead 817). A run past the node's pool waits
 *       its turn, the account with the fewest runs first, and is answered 503 after ten seconds.
 *   The suite's first account is the operator; every setting it changes is put back at the end.
 *   FIRST FAIL: before the change, PUT /v1/admin/config answers 400 for every path (unknown setting).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-ext-operator-limits
 * @version-history
 *   2026-12-25 — A full pool is handed out in turns; before, the waiting call was answered 503 at once.
 *   2026-12-15 — Rule 2b: the refused and the admitted small.new read through the get action, the
 *     copy list read after each copy and each refusal, and a non-operator PUT shown to leave run_slots.
 *   2026-11-19 — The far side listens on a port the OS picks (FAR_PORT was the node's port + 247, which met another suite's far side on the next CI lane).
 *   v1.1.0 — 2026-10-25 — The run slots (secaudit2026oct22, lead 817).
 *   v1.0.0 — 2026-10-25 — Initial (secaudit2026oct22, leads 750).
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { assert, BASE, expectRefusal, finish, test } from './helpers/harness.js';

const stamp = Date.now().toString(36);

type Body = Record<string, any>;
async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, token?: string, body?: unknown): Promise<{ status: number; body: Body; headers: Headers }> {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  let parsed: Body;
  try { parsed = JSON.parse(text) as Body; } catch { parsed = { _raw: text }; }
  return { status: res.status, body: parsed, headers: res.headers };
}

const EXT = `oplim${stamp}`;
const SCRIPTS = {
  put: `export default async function(ctx, input){
    await ctx.memory.set(input.key, { text: 'x'.repeat(input.kb * 1024) });
    return { written: input.key };
  }`,
  get: `export default async function(ctx, input){
    var v = await ctx.memory.get(input.key);
    return { length: v ? v.text.length : -1 };
  }`,
  // A run that stays in progress until the far side below lets it end: one read lasts at most the run's
  // timeout_ms, so it reads again while the answer is 'wait'.
  wait: `export default async function(ctx, input){
    var r;
    for (var i = 0; i < 18; i++) {
      r = await ctx.fetch('http://localhost:' + input.port + '/turn?run=' + (input.run || ''));
      if (r.text !== 'wait') break;
    }
    return { status: r.status };
  }`,
};
const MANIFEST = JSON.stringify({
  metadata: { name: EXT, version: '1.0.0', description: 'operator limits e2e', author: 'e2e' },
  capabilities: ['network'],
  network: { hosts: ['localhost'] },
  actions: [
    { id: 'put', method: 'POST', path: '/put', script: 'put' },
    { id: 'get', method: 'POST', path: '/get', script: 'get' },
    { id: 'wait', method: 'POST', path: '/wait', script: 'wait' },
  ],
  instances: { supported: true },
  limits: { timeout_ms: 5000, max_api_calls: 20 },
}, null, 2);

console.log('\n=== The operator\'s limits on extension load (secaudit2026oct22, round 7) ===\n');

let op!: RegisteredOwner;
const setSetting = (path: string, value: unknown) => call('PUT', '/v1/admin/config', op.token, { changes: [{ path, value }] });
const put = (key: string, kb: number, instance?: string) =>
  call('POST', instance ? `/v1/ext/${EXT}/${instance}/put` : `/v1/ext/${EXT}/put`, op.token, { key, kb });

await test('Setup: the operator installs an extension that writes its memory and runs as several copies', async () => {
  op = await registerOwner(BASE, `oplim${stamp}`);
  assert(op.roles.includes('operator'), `the suite's first account is the operator: ${JSON.stringify(op.roles)}`);
  const inst = await call('POST', '/v1/extensions', op.token, { manifest: MANIFEST, scripts: SCRIPTS });
  assert(inst.status === 201 || inst.status === 200, `install ${inst.status}: ${JSON.stringify(inst.body?.error)}`);
  const act = await call('POST', `/v1/extensions/${EXT}/activate`, op.token);
  assert(act.status === 200, `activate ${act.status}: ${JSON.stringify(act.body?.error)}`);
});

await test('By default an extension\'s memory has no total: two 600 kB keys are written', async () => {
  for (const key of ['big.one', 'big.two']) {
    const r = await put(key, 600);
    assert(r.status === 200, `${key}: ${r.status} ${JSON.stringify(r.body?.error)}`);
  }
});

await test('The operator sets extensions.namespace_max_mb to 1 through PUT /v1/admin/config', async () => {
  const r = await setSetting('extensions.namespace_max_mb', 1);
  assert(r.status === 200, `PUT ${r.status}: ${JSON.stringify(r.body?.error ?? r.body?.data?.errors)}`);
});

await test('FAILURE: past the total, a NEW key is refused with a sentence that names the setting', async () => {
  const r = await put('small.new', 1);
  expectRefusal(r, 413, 'EXTENSION_REFUSED');
  const msg = String(r.body?.error?.message ?? '');
  assert(msg.includes('extensions.namespace_max_mb'), `the refusal names the setting: ${msg}`);
  const g = await call('POST', `/v1/ext/${EXT}/get`, op.token, { key: 'small.new' });
  assert(g.status === 200 && g.body.data.length === -1, `the refused key was not stored: ${JSON.stringify(g.body?.data ?? g.body?.error)}`);
});

await test('Past the total, an existing key is still updated and read', async () => {
  const w = await put('big.one', 700);
  assert(w.status === 200, `update ${w.status}: ${JSON.stringify(w.body?.error)}`);
  const g = await call('POST', `/v1/ext/${EXT}/get`, op.token, { key: 'big.one' });
  assert(g.status === 200 && g.body.data.length === 700 * 1024, `read back ${g.status}: ${JSON.stringify(g.body?.data ?? g.body?.error)}`);
});

await test('extensions.namespace_max_mb 0 is no limit: the new key is written', async () => {
  const s = await setSetting('extensions.namespace_max_mb', 0);
  assert(s.status === 200, `PUT ${s.status}: ${JSON.stringify(s.body?.error)}`);
  const r = await put('small.new', 1);
  assert(r.status === 200, `${r.status}: ${JSON.stringify(r.body?.error)}`);
  const g = await call('POST', `/v1/ext/${EXT}/get`, op.token, { key: 'small.new' });
  assert(g.status === 200 && g.body.data.length === 1024, `small.new reads back: ${JSON.stringify(g.body?.data ?? g.body?.error)}`);
});

await test('By default an extension may run as several copies', async () => {
  const a = await call('POST', `/v1/extensions/${EXT}/instances`, op.token, { id: 'copy-one' });
  assert(a.status === 201, `first copy ${a.status}: ${JSON.stringify(a.body?.error)}`);
});

await test('FAILURE: with extensions.max_instances 1, a second copy is refused 409 naming the setting', async () => {
  const s = await setSetting('extensions.max_instances', 1);
  assert(s.status === 200, `PUT ${s.status}: ${JSON.stringify(s.body?.error ?? s.body?.data?.errors)}`);
  const b = await call('POST', `/v1/extensions/${EXT}/instances`, op.token, { id: 'copy-two' });
  assert(b.status === 409, `expected 409, got ${b.status}: ${JSON.stringify(b.body)}`);
  assert(b.body?.error?.code === 'LIMIT_EXCEEDED', `code ${b.body?.error?.code}`);
  assert(String(b.body?.error?.message ?? '').includes('Copies per extension'), `names the setting: ${b.body?.error?.message}`);
  assert(b.body?.error?.details?.setting === 'extensions.max_instances', `details name the path: ${JSON.stringify(b.body?.error?.details)}`);
  const list = await call('GET', `/v1/extensions/${EXT}/instances`, op.token);
  assert(!list.body.data.instances.some((i: any) => i.id === 'copy-two'), `the refused copy was not made: ${JSON.stringify(list.body.data.instances.map((i: any) => i.id))}`);
  const run = await put('copy.key', 1, 'copy-one');
  assert(run.status === 200, `the existing copy still runs: ${run.status} ${JSON.stringify(run.body?.error)}`);
});

await test('extensions.max_instances 0 is no limit: the second copy is made', async () => {
  const s = await setSetting('extensions.max_instances', 0);
  assert(s.status === 200, `PUT ${s.status}: ${JSON.stringify(s.body?.error)}`);
  const b = await call('POST', `/v1/extensions/${EXT}/instances`, op.token, { id: 'copy-two' });
  assert(b.status === 201, `${b.status}: ${JSON.stringify(b.body?.error)}`);
  const list = await call('GET', `/v1/extensions/${EXT}/instances`, op.token);
  const ids = list.body.data.instances.map((i: any) => i.id);
  assert(ids.includes('copy-one') && ids.includes('copy-two'), `both copies are listed: ${JSON.stringify(ids)}`);
});

// ── Request-driven runs: the node's pool and one account's share (lead 817) ──
// A far side that holds each answer for 1.5 s, so a run stays in progress while the next request comes,
// and a run named in `held` until the test takes the name out. `seen` names the runs that hold a slot.
// The OS picks a free port: a fixed offset from the node's port met another suite's offset on the
// next lane (CI lanes take neighbouring ports: 20002 + 241 and 20003 + 240 are both 20243).
let FAR_PORT = 0;
const held = new Set<string>();
const seen = new Set<string>();
const far = http.createServer((req, res) => {
  const run = new URL(req.url ?? '/', 'http://localhost').searchParams.get('run') ?? '';
  seen.add(run);
  setTimeout(() => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(held.has(run) ? 'wait' : 'go');
  }, held.has(run) ? 900 : 1500);
});
await new Promise<void>(r => far.listen(0, () => r()));
FAR_PORT = (far.address() as AddressInfo).port;
const waitRun = (token: string, run = '') => call('POST', `/v1/ext/${EXT}/wait`, token, { port: FAR_PORT, run });
const pause = (ms: number) => new Promise(r => setTimeout(r, ms));
/** Start a run that stays in progress until its name leaves `held`; answers once the run holds a slot. */
async function holdSlot(token: string, run: string): Promise<{ done: ReturnType<typeof waitRun> }> {
  held.add(run);
  const done = waitRun(token, run);
  for (let i = 0; i < 100 && !seen.has(run); i++) await pause(50);
  assert(seen.has(run), `the run ${run} started`);
  return { done };
}
let other!: RegisteredOwner;

await test('By default one account runs two waiting actions at once, and both answer', async () => {
  other = await registerOwner(BASE, `oplimb${stamp}`);
  const [a, b] = await Promise.all([waitRun(op.token), waitRun(op.token)]);
  assert(a.status === 200 && b.status === 200, `both run: ${a.status} ${b.status} ${JSON.stringify(a.body?.error ?? b.body?.error)}`);
});

await test('FAILURE: with extensions.run_slots_per_account 1, the account\'s second run at once is answered 503 with Retry-After, naming the setting', async () => {
  const s = await setSetting('extensions.run_slots_per_account', 1);
  assert(s.status === 200, `PUT ${s.status}: ${JSON.stringify(s.body?.error ?? s.body?.data?.errors)}`);
  const { done: first } = await holdSlot(op.token, 'own-share');
  const second = await waitRun(op.token);
  assert(second.status === 503, `expected 503, got ${second.status}: ${JSON.stringify(second.body)}`);
  assert(second.body?.error?.code === 'EXTENSION_RUNS_BUSY', `code ${second.body?.error?.code}`);
  assert(Number(second.headers.get('retry-after')) > 0, `Retry-After: ${second.headers.get('retry-after')}`);
  assert(String(second.body?.error?.message ?? '').includes('extensions.run_slots_per_account'), `names the setting: ${second.body?.error?.message}`);
  // Another account has its own share while the first run is still waiting.
  const theirs = await call('POST', `/v1/ext/${EXT}/get`, other.token, { key: 'big.one' });
  held.clear();
  assert(theirs.status === 200, `another account runs: ${theirs.status} ${JSON.stringify(theirs.body?.error)}`);
  const done = await first;
  assert(done.status === 200, `the first run finishes: ${done.status} ${JSON.stringify(done.body?.error)}`);
  const again = await waitRun(op.token);
  assert(again.status === 200, `after the first run the slot is free: ${again.status} ${JSON.stringify(again.body?.error)}`);
});

await test('with extensions.run_slots 1, another account\'s call waits its turn and answers when the first run ends', async () => {
  const s = await call('PUT', '/v1/admin/config', op.token, { changes: [
    { path: 'extensions.run_slots_per_account', value: 0 }, { path: 'extensions.run_slots', value: 1 }] });
  assert(s.status === 200, `PUT ${s.status}: ${JSON.stringify(s.body?.error ?? s.body?.data?.errors)}`);
  const { done: first } = await holdSlot(op.token, 'pool');
  const waiting = call('POST', `/v1/ext/${EXT}/get`, other.token, { key: 'big.one' });
  await pause(1500);
  held.clear();
  const theirs = await waiting;
  assert(theirs.status === 200, `it waits instead of a 503: ${theirs.status} ${JSON.stringify(theirs.body?.error)}`);
  assert((await first).status === 200, 'the run holding the slot finishes');
});

await test('two accounts keep the pool full and ask for more: a third, with nothing running, gets the next free slot', async () => {
  const third = await registerOwner(BASE, `oplimc${stamp}`);
  const s = await call('PUT', '/v1/admin/config', op.token, { changes: [
    { path: 'extensions.run_slots_per_account', value: 3 }, { path: 'extensions.run_slots', value: 4 }] });
  assert(s.status === 200, `PUT ${s.status}: ${JSON.stringify(s.body?.error ?? s.body?.data?.errors)}`);
  const ended: string[] = [];
  const timed = (who: string, run: ReturnType<typeof waitRun>) => run.then((r) => { ended.push(who); return r; });
  const heavy = await Promise.all([op, op, other, other].map((o, i) => holdSlot(o.token, `heavy${i}`)));
  // Each asks for one more before the third comes, so both are ahead of it in time.
  const more = [timed('more0', waitRun(op.token)), timed('more1', waitRun(other.token))];
  await pause(1500);
  const theirs = call('POST', `/v1/ext/${EXT}/get`, third.token, { key: 'big.one' }).then((r) => { ended.push('third'); return r; });
  await pause(1500);
  // One slot comes free while all three wait.
  held.delete('heavy0');
  const r = await theirs;
  held.clear();
  assert(r.status === 200, `the third account runs: ${r.status} ${JSON.stringify(r.body?.error)}`);
  const all = await Promise.all([...heavy.map(h => h.done), ...more]);
  assert(all.every(x => x.status === 200), `nobody lost a run: ${all.map(x => x.status).join(' ')}`);
  assert(ended.indexOf('third') < ended.indexOf('more0') && ended.indexOf('third') < ended.indexOf('more1'), `the order: ${ended.join(' ')}`);
});

await test('FAILURE: when no run ends in ten seconds, the waiting call is answered 503 naming the node\'s pool', async () => {
  const s = await call('PUT', '/v1/admin/config', op.token, { changes: [
    { path: 'extensions.run_slots_per_account', value: 0 }, { path: 'extensions.run_slots', value: 1 }] });
  assert(s.status === 200, `PUT ${s.status}: ${JSON.stringify(s.body?.error ?? s.body?.data?.errors)}`);
  const { done: first } = await holdSlot(op.token, 'ten-seconds');
  const theirs = await call('POST', `/v1/ext/${EXT}/get`, other.token, { key: 'big.one' });
  held.clear();
  expectRefusal(theirs, 503, 'EXTENSION_RUNS_BUSY');
  assert(Number(theirs.headers.get('retry-after')) > 0, `Retry-After: ${theirs.headers.get('retry-after')}`);
  assert(String(theirs.body?.error?.message ?? '').includes('extensions.run_slots)'), `names the setting: ${theirs.body?.error?.message}`);
  const done = await first;
  assert(done.status === 200, `the run holding the slot finishes: ${done.status} ${JSON.stringify(done.body?.error)}`);
});

await test('extensions.run_slots 0 is no limit: two runs at once both answer', async () => {
  const s = await setSetting('extensions.run_slots', 0);
  assert(s.status === 200, `PUT ${s.status}: ${JSON.stringify(s.body?.error)}`);
  const [a, b] = await Promise.all([waitRun(op.token), waitRun(other.token)]);
  assert(a.status === 200 && b.status === 200, `both run: ${a.status} ${b.status}`);
});

await test('FAILURE: another account changes none of these settings and makes no copy of the operator\'s extension', async () => {
  const put = await call('PUT', '/v1/admin/config', other.token, { changes: [{ path: 'extensions.run_slots', value: 1 }] });
  assert(put.status === 403, `a non-operator PUT /v1/admin/config: expected 403, got ${put.status}`);
  const inst = await call('POST', `/v1/extensions/${EXT}/instances`, other.token, { id: 'not-theirs' });
  assert(inst.status === 403, `another account's copy: expected 403, got ${inst.status} ${JSON.stringify(inst.body?.error)}`);
  const cfg = await call('GET', '/v1/admin/config', op.token);
  assert(cfg.body.data.schema['extensions.run_slots'].value === 0, `run_slots stays 0: ${JSON.stringify(cfg.body.data.schema['extensions.run_slots'])}`);
  const list = await call('GET', `/v1/extensions/${EXT}/instances`, op.token);
  assert(!list.body.data.instances.some((i: any) => i.id === 'not-theirs'), 'no copy was made for the other account');
});

await test('Cleanup: the settings go back to their defaults and the extension is removed', async () => {
  await call('PUT', '/v1/admin/config', op.token, { changes: [
    { path: 'extensions.run_slots', value: 64 }, { path: 'extensions.run_slots_per_account', value: 16 }] });
  for (const path of ['extensions.namespace_max_mb', 'extensions.max_instances', 'extensions.run_slots', 'extensions.run_slots_per_account']) {
    await call('DELETE', `/v1/admin/config/${path}`, op.token);
  }
  await call('DELETE', `/v1/extensions/${EXT}`, op.token);
  far.close();
});

finish();
