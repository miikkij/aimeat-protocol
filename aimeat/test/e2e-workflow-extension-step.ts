/**
 * @file test/e2e-workflow-extension-step.ts
 * @description A workflow can call one of its owner's own extension actions — server-side, in the
 *   sandbox, with no agent online and no model in the path.
 *
 *   WHAT THIS CLOSES. A workflow step could reach an AGENT (a task the agent must be online to pick
 *   up), a HUMAN (park and ask) and ANOTHER NODE'S APP (a GEAI over the tunnel). It could not reach
 *   the deterministic capability sitting on the same node, even though an HTTP caller, an MCP client
 *   and a cron already could. A pipeline whose fetch-and-normalise half lives in an extension had to
 *   route it through an agent that did nothing but relay — which needs the agent to be online and
 *   puts a model in the path of work that has no judgement in it.
 *
 *   THE THREE THINGS THAT MAKE IT SAFE, one test each:
 *     - Test 4: it produces, and the bytes land under the OWNER — the same permanent address a
 *       scheduled run or an agent would write to.
 *     - Test 5: a script that returns WITHOUT delivering what the success_signal names is RED. The
 *       sandbox returning is not the same as the step succeeding, and conflating the two is the
 *       covering fallback this target exists to remove.
 *     - Tests 6 and 7: a stranger's extension is refused at SAVE, and a step with no success_signal
 *       is refused at save too — the second because such a step would green on any return at all.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=workflow-extension-step
 * @version-history
 *   2026-12-16 -- Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-12-15 -- Rule 2b: the three refused saves read 404 on the owner's GET /v1/workflows/:id.
 *   2026-12-12 -- Test 11: a refused read answers 404 NOT_FOUND since 2026-12-11 (the memory read's existence fix); it asserted 403.
 *   2026-12-08 -- Test 13e drops the principal through helpers/run-record.ts (runs are table rows now).
 *   v1.3.0 -- 2026-10-21 -- Test 13e: a run with no recorded principal (started before 2026-10-20) is
 *     not asked again; the owner's run of a workflow its deleted agent saved dispatches as before.
 *   v1.2.0 -- 2026-10-20 -- Tests 13a to 13d (secaudit 2026-10, v64): an agent saves and starts a run
 *     whose extension step waits behind a human-input step; the owner deletes the agent (13a) or takes
 *     ext:invoke away (13b), answers, and the step is not dispatched: the run ends refused, the result
 *     record is never written, and the owner is told once. 13c and 13d are the controls: an agent that
 *     keeps its permissions, and "Run as me" on the refused run. 13a and 13b asserted the hole closed:
 *     with the dispatch check commented out both failed (the step ran green as the owner GHII).
 *   v1.1.0 -- 2026-09-15 -- 6b asserts the bridge's refusal of an undefined argument (3cc14fae6)
 *     instead of the file it used to write under the key "undefined". It had pinned that defect on
 *     purpose and kept the nightly sweep red on both backends once the defect was fixed.
 *   v1.0.0 -- 2026-08-15 -- Initial (TARGET-063 A3).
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
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function json(path: string, opts: RequestInit = {}) {
  const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
  const ct = res.headers.get('content-type') ?? '';
  const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text(), _ct: ct };
  return { status: res.status, body };
}

import { ownerSignIn } from './helpers/owner-login.js';
async function setupOwner(label: string) {
  const name = `wfx${label}${Date.now()}`;
  let reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'WfExt', password: 'WfExtStep1234' }) });
  for (let i = 0; reg.status === 429 && i < 8; i++) {
    await sleep(1500);
    reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'WfExt', password: 'WfExtStep1234' }) });
  }
  assert(reg.status === 201, `ghii ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
  const tok = await ownerSignIn(BASE, name, 'WfExtStep1234');
  return { name, gaii: `${name}@${NODE_ID}`, token: tok.body.data.token as string };
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { createStorage, type StorageProvider } from '../src/storage/storage-factory.js';
import { pinnedSqlitePath, serverDbUrl } from './helpers/server-db.js';
import { dropRunFields } from './helpers/run-record.js';
import { sameJson } from './helpers/same-json.js';
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

/** An agent of `who` holding exactly `scopes`, signed in with its own key. */
async function mintAgent(who: { name: string; token: string }, name: string, scopes: string[]): Promise<{ name: string; token: string }> {
  const reg = await json('/v1/agents', { method: 'POST', headers: auth(who.token), body: JSON.stringify({ name, owner: who.name, capabilities: ['memory'], scopes }) });
  assert(reg.status === 201, `create ${name}: ${reg.status} ${JSON.stringify(reg.body?.error)}`);
  const gaii = reg.body.data.agent.gaii as string;
  const timestamp = new Date().toISOString();
  const sig = Buffer.from(await ed.signAsync(new TextEncoder().encode(gaii + timestamp), Buffer.from(reg.body.data.private_key, 'base64'))).toString('base64');
  const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp, signature: sig }) });
  assert(tok.body.ok === true, `token for ${name}: ${JSON.stringify(tok.body.error)}`);
  return { name, token: tok.body.data.token as string };
}

console.log('\n=== Workflow extension step E2E (TARGET-063 A3) ===\n');

const EXT = `wfext${Date.now()}`;
/** Where the ENGINE lands the action's return value — the owner's namespace, so a signal can read it. */
const RESULT_KEY = 'pkg.produce.result';
/** Where the extension writes for ITSELF: `ext:{name}`, which owner-scope reads never reach. */
const OUT_MEMORY_KEY = 'pkg.rows';
const CSV = 'date,hits\n2026-08-15,42\n';

const SCRIPTS = {
  // Deterministic production. Writes BOTH a memory record (which the success_signal reads) and a
  // stored file (which is the actual artefact) — the two halves a data package needs.
  produce: `export default async function(ctx, input){
    if (!ctx.files) throw new Error('ctx.files unavailable on this road');
    var out = await ctx.files.write(input.key, input.b64, { mime: 'text/csv', visibility: 'public' });
    await ctx.memory.set('${OUT_MEMORY_KEY}', { note: 'this lands in ext: and the workflow CANNOT see it' });
    return { rows: 1, window: input.window, wrote: out.key, owner: out.owner, callerGaii: ctx.caller.gaii, callerRoles: ctx.caller.roles };
  }`,
  // Returns cleanly and produces NOTHING. The step must go red on its success_signal, not green on
  // the mere fact that the sandbox came back.
  emptyhanded: `export default async function(){ return { looksFine: true }; }`,
  // Throws the way a producer whose source is down throws.
  boom: `export default async function(){ throw new Error('SOURCE_UNAVAILABLE: the upstream register did not answer'); }`,
  // Calls ctx.files.write with an ABSENT key. The host bridge used to stringify it into the key
  // "undefined" and write a file; since 3cc14fae6 it refuses the call. See test 6b.
  sloppy: `export default async function(ctx, input){ var out = await ctx.files.write(input.key, input.b64, { mime: 'text/csv' }); return { wrote: out.key }; }`,
  probe: `export default async function(ctx){ return { gaii: ctx.caller.gaii, roles: ctx.caller.roles, hasFiles: !!ctx.files, hasWallet: !!(ctx.wallet && ctx.wallet.consume) }; }`,
  // A REAL producer's shape: an envelope with the table inside it, which is why a datapackage step
  // names a path rather than assuming the value is the array.
  rows: `export default async function(ctx, input){
    var n = input.n || 3;
    var out = [];
    for (var i = 0; i < n; i++) out.push({ vnr: '00' + (1000 + i), company: 'Firma ' + (i % 2), days: i * 7, active: i % 2 === 0 });
    return { ok: true, total: out.length, results: out };
  }`,
  // A REAL producer's nesting: an object and an array inside every row, which is what a Table
  // Schema cannot describe and what the step's `columns` mapping exists to flatten.
  nested: `export default async function(){
    return { ok: true, results: [
      { date: '2026-08-16', buyer: { name: 'Tampereen kaupunki', businessId: '0211675-2' },
        detail: { cpvLabel: 'IT services', lotCount: 12 }, cpvCodes: ['72000000', '72200000'] },
      { date: '2026-08-15', buyer: { name: 'Espoon kaupunki', businessId: '0101263-6' },
        detail: { cpvLabel: 'Software', lotCount: 3 }, cpvCodes: ['48000000'] }
    ] };
  }`,
  // A PAGING producer, the shape every real registry has: a hard cap per call, a total, and a
  // `truncated` flag that tells the caller it did not get everything.
  paged: `export default async function(ctx, input){
    var TOTAL = 12, CAP = 5;
    var offset = input.offset || 0;
    var limit = Math.min(input.limit || CAP, CAP);
    var out = [];
    for (var i = offset; i < Math.min(offset + limit, TOTAL); i++) out.push({ n: i, label: 'row ' + i });
    return { ok: true, total: TOTAL, returned: out.length, offset: offset, truncated: offset + out.length < TOTAL, results: out };
  }`,
  // ONE SUBJECT PER CALL, which is how kumppani answers: ask about a company, get that company.
  one: `export default async function(ctx, input){
    // 'gone' stands for the subject a register cannot answer about — the case a fan-in must fail on
    // rather than skip.
    if (!input.id || input.id === 'gone') throw new Error('NOT_IN_REGISTER: ' + input.id);
    return { ok: true, companies: [{ id: input.id, name: 'Firma ' + input.id, ok: true }] };
  }`,
  // THREE LISTS in one answer, each with its own label field — the aiuutiset shape.
  three: `export default async function(){
    return { ok: true,
      topics:  [{ topic: 'Mallit', total: 63 }, { topic: 'Agentit', total: 25 }],
      actors:  [{ actor: 'OpenAI', total: 15 }],
      sources: [{ source: 'arXiv', total: 30 }] };
  }`,
  // The same envelope with a word where a number belongs: the quality gate's case.
  badrows: `export default async function(){
    return { ok: true, total: 2, results: [
      { vnr: '001000', company: 'Firma 0', days: 7, active: true },
      { vnr: '001001', company: 'Firma 1', days: 'seitseman', active: false }
    ] };
  }`,
};

const manifest = (name: string) => JSON.stringify({
  metadata: { name, version: '1.0.0', description: 'workflow extension step e2e', author: 'e2e' },
  actions: [
    { id: 'produce', method: 'POST', path: '/produce', script: 'produce' },
    { id: 'emptyhanded', method: 'POST', path: '/emptyhanded', script: 'emptyhanded' },
    { id: 'boom', method: 'POST', path: '/boom', script: 'boom' },
    { id: 'sloppy', method: 'POST', path: '/sloppy', script: 'sloppy' },
    { id: 'probe', method: 'POST', path: '/probe', script: 'probe' },
    { id: 'rows', method: 'POST', path: '/rows', script: 'rows' },
    { id: 'badrows', method: 'POST', path: '/badrows', script: 'badrows' },
    { id: 'nested', method: 'POST', path: '/nested', script: 'nested' },
    { id: 'paged', method: 'POST', path: '/paged', script: 'paged' },
    { id: 'one', method: 'POST', path: '/one', script: 'one' },
    { id: 'three', method: 'POST', path: '/three', script: 'three' },
  ],
  config: { public_access: { default: true } },
  limits: { timeout_ms: 8000, max_api_calls: 4 },
}, null, 2);

let owner: Awaited<ReturnType<typeof setupOwner>>;
let stranger: Awaited<ReturnType<typeof setupOwner>>;

/** Poll a run until it leaves the running/waiting states, or give up. */
async function settle(wfId: string, runId: string, token: string, tries = 40): Promise<any> {
  for (let i = 0; i < tries; i++) {
    const { body } = await json(`/v1/workflows/${wfId}/runs/${runId}`, { headers: auth(token) });
    const run = body.data?.run ?? body.data;
    if (run && !['running', 'waiting-step'].includes(run.status)) return run;
    await sleep(250);
  }
  const { body } = await json(`/v1/workflows/${wfId}/runs/${runId}`, { headers: auth(token) });
  return body.data?.run ?? body.data;
}

await test('1. Setup: owner installs the producing extension; a stranger installs their own', async () => {
  owner = await setupOwner('own');
  stranger = await setupOwner('str');
  for (const who of [owner, stranger]) {
    const inst = await json('/v1/extensions', { method: 'POST', headers: auth(who.token), body: JSON.stringify({ manifest: manifest(who === owner ? EXT : `${EXT}s`), scripts: SCRIPTS }) });
    assert(inst.status === 201 || inst.status === 200, `install ${inst.status}: ${JSON.stringify(inst.body?.error)}`);
    const act = await json(`/v1/extensions/${who === owner ? EXT : `${EXT}s`}/activate`, { method: 'POST', headers: auth(who.token) });
    assert(act.status === 200, `activate ${act.status}: ${JSON.stringify(act.body?.error)}`);
  }
});

await test('2. A workflow with an extension step SAVES', async () => {
  const def = {
    title: { en_US: 'Deterministic producer' }, description: { en_US: 'extension step only' },
    trigger: { kind: 'manual' }, vars: [{ name: 'window', type: 'string', description: { en_US: 'window' }, default: '7d' }],
    on_step_fail: 'inspect',
    steps: [{
      id: 'produce', description: { en_US: 'Produce the package' },
      required_to_function: 'none',
      // The gate asserts the SHAPE of the result, not merely that something arrived: `rows` must be
      // at least 1. A producer that came back with an empty result is red.
      success_signal: { kind: 'deterministic', key: RESULT_KEY, op: 'json_field', path: 'rows', min: 1 },
      action: {
        kind: 'extension', extension: EXT, action: 'produce',
        input: { key: 'rows.csv', b64: Buffer.from(CSV).toString('base64'), window: '{window}' },
        result_to_key: RESULT_KEY,
      },
    }],
  };
  const r = await json('/v1/workflows/prod-wf', { method: 'PUT', headers: auth(owner.token), body: JSON.stringify(def) });
  assert(r.status === 200 || r.status === 201, `save ${r.status}: ${JSON.stringify(r.body?.error ?? r.body?.data?.errors)}`);
});

await test('3. …and needs no agent to be online (no agent exists on this owner at all)', async () => {
  const agents = await json('/v1/agents', { headers: auth(owner.token) });
  const list = agents.body?.data?.agents ?? [];
  assert(list.length === 0, `this owner has ${list.length} agents — the point is that the step runs with none`);
});

await test('4. THE FIX: the run executes the extension server-side and goes green', async () => {
  const r = await json('/v1/workflows/prod-wf/run', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ mode: 'full' }) });
  assert(r.status === 200 || r.status === 202, `run ${r.status}: ${JSON.stringify(r.body?.error)}`);
  const runId = r.body.data.run?.runId ?? r.body.data.runId;
  const run = await settle('prod-wf', runId, owner.token);
  assert(run.steps.produce.state === 'green', `step state ${run.steps.produce.state} (${JSON.stringify(run.steps.produce.outputObserved ?? {})})`);
  assert(run.status === 'done', `run status ${run.status}`);

  // The artefact is a real file under the OWNER — the same address a scheduled run would use.
  const key = `ext/${EXT}/rows.csv`;
  const back = await json(`/v1/storage/${encodeURIComponent(key)}`, { headers: auth(owner.token) });
  assert(back.status === 200, `read back ${back.status}: ${JSON.stringify(back.body?.error)}`);
  assert(back.body._raw === CSV, 'the produced bytes');

  // The engine landed the action's RETURN VALUE in the owner's namespace, which is what the signal
  // read. Its contents also answer the two remaining questions.
  const res = await json(`/v1/memory/${encodeURIComponent(RESULT_KEY)}`, { headers: auth(owner.token) });
  assert(res.status === 200, `result key ${res.status}: ${JSON.stringify(res.body?.error)}`);
  const v = res.body.data.value;
  assert(v.window === '7d', `input {window} must arrive templated, got ${JSON.stringify(v.window)}`);
  assert(v.owner === owner.gaii, `files landed under the owner, got ${v.owner}`);
  assert(v.callerGaii === owner.gaii, `the sandbox's caller is the run's owner, got ${v.callerGaii}`);
  assert(Array.isArray(v.callerRoles) && v.callerRoles.includes('operator'), `roles say nobody is present, got ${JSON.stringify(v.callerRoles)}`);
});

await test('4b. What the extension wrote for ITSELF stays invisible to the workflow', async () => {
  // The reason result_to_key exists. `ext:{name}` is a namespace of its own; owner scope is the
  // owner GHII plus their agents and ecosystem apps (services/owner/memory.ts). A signal aimed at
  // the ext key can only ever read nothing, so a step gated that way would be permanently red.
  const inExt = await json(`/v1/memory/${encodeURIComponent(`ext:${EXT}`)}/${encodeURIComponent(OUT_MEMORY_KEY)}`);
  assert(inExt.status === 200, `the extension DID write it, under ext: — ${inExt.status}`);
  const inOwner = await json(`/v1/memory/${encodeURIComponent(OUT_MEMORY_KEY)}`, { headers: auth(owner.token) });
  assert(inOwner.status === 404, `…and it is NOT in the owner's scope, got ${inOwner.status}`);
});

await test('5. A script that returns EMPTY-HANDED is RED, not green', async () => {
  const def = {
    title: { en_US: 'Empty-handed producer' }, description: { en_US: 'returns cleanly, delivers nothing' },
    trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
    steps: [{
      id: 'produce', description: { en_US: 'Produce nothing' },
      required_to_function: 'none',
      // The result key IS written (the script returned `{looksFine:true}`), so a bare `nonempty`
      // gate would pass. The gate asks the question that matters instead — did it produce rows? —
      // and the answer is no.
      success_signal: { kind: 'deterministic', key: 'pkg.empty.result', op: 'json_field', path: 'rows', min: 1 },
      action: { kind: 'extension', extension: EXT, action: 'emptyhanded', result_to_key: 'pkg.empty.result' },
    }],
  };
  const put = await json('/v1/workflows/empty-wf', { method: 'PUT', headers: auth(owner.token), body: JSON.stringify(def) });
  assert(put.status === 200 || put.status === 201, `save ${put.status}: ${JSON.stringify(put.body?.data?.errors ?? put.body?.error)}`);

  const r = await json('/v1/workflows/empty-wf/run', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ mode: 'full' }) });
  const runId = r.body.data.run?.runId ?? r.body.data.runId;
  const run = await settle('empty-wf', runId, owner.token);
  assert(run.steps.produce.state === 'output-red', `expected output-red, got ${run.steps.produce.state} — the sandbox returning is NOT the step succeeding`);
  assert(run.status !== 'done', `a run whose only step is red must not report done, got ${run.status}`);
});

await test('6. A THROWN error is red, and no result is written', async () => {
  const def = {
    title: { en_US: 'Broken producer' }, description: { en_US: 'the source is down' },
    trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
    steps: [{
      id: 'produce', description: { en_US: 'Produce' }, required_to_function: 'none',
      action: { kind: 'extension', extension: EXT, action: 'boom', result_to_key: 'pkg.throw.result' },
    }],
  };
  const put = await json('/v1/workflows/throw-wf', { method: 'PUT', headers: auth(owner.token), body: JSON.stringify(def) });
  assert(put.status === 200 || put.status === 201, `save ${put.status}: ${JSON.stringify(put.body?.data?.errors ?? put.body?.error)}`);
  const r = await json('/v1/workflows/throw-wf/run', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ mode: 'full' }) });
  const runId = r.body.data.run?.runId ?? r.body.data.runId;
  const run = await settle('throw-wf', runId, owner.token);
  assert(run.steps.produce.state === 'output-red', `expected output-red, got ${run.steps.produce.state}`);
  // A throw must leave no version behind, not a half-result.
  const res = await json(`/v1/memory/${encodeURIComponent('pkg.throw.result')}`, { headers: auth(owner.token) });
  assert(res.status === 404, `a failed run must write no result, got ${res.status}`);
});

await test('6b. The host bridge refuses an absent argument instead of writing a file named "undefined"', async () => {
  // This assertion used to pin the DEFECT. registerAsyncHostFn read every argument with
  // vm.getString(), so `ctx.files.write(undefined, undefined)` sent the four characters "undefined",
  // wrote a real file under that key, and returned normally, which a workflow step records as a
  // success. It was pinned on purpose, with a note that the change which made the bridge pass real
  // types must not arrive by accident.
  //
  // It arrived on purpose: 3cc14fae6 (2026-09-13) refuses an undefined or null argument before the
  // host does any work, with a message naming the call and the argument. The nightly sweep went red
  // on this line on both backends every night from then until the assertion was turned round, which
  // is the tripwire doing its job rather than a regression. Green again because the SOURCE was broken
  // and is fixed (testing rule: which of three a green test was).
  const r = await json(`/v1/ext/${EXT}/sloppy`, { method: 'POST', headers: auth(owner.token), body: '{}' });
  assert(r.status === 500 && r.body?.error?.code === 'EXTENSION_ERROR', `the action should fail, got ${r.status} ${JSON.stringify(r.body)}`);
  const msg = String(r.body?.error?.message ?? '');
  assert(/ctx\.files\.write: argument 1 is undefined/.test(msg), `the refusal should name the call and the argument, got: ${msg}`);
  // And nothing was written under the key the old bridge would have invented.
  const ghost = await json(`/v1/storage/${encodeURIComponent(`ext/${EXT}/undefined`)}`, { headers: auth(owner.token) });
  assert(ghost.status === 404, `a file keyed "undefined" exists: ${ghost.status}`);
});

await test('6c. The fence holds when the extension disappears AFTER the workflow was saved', async () => {
  // A saved workflow outlives the extension record it names. Three places refuse, and the outermost
  // one wins: startRun re-validates the definition before creating a run at all, so the run is
  // refused with the reason instead of starting and going red — nothing is written and there is no
  // half-finished run to explain. The two inner checks (validateWorkflow at save, and the shared
  // runner at execute) remain as defence in depth.
  const gone = `${EXT}gone`;
  const inst = await json('/v1/extensions', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ manifest: manifest(gone), scripts: SCRIPTS }) });
  assert(inst.status === 201 || inst.status === 200, `install ${inst.status}`);
  await json(`/v1/extensions/${gone}/activate`, { method: 'POST', headers: auth(owner.token) });
  const def = {
    title: { en_US: 'Vanishing capability' }, description: { en_US: 'saved, then deleted' },
    trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
    steps: [{
      id: 'produce', description: { en_US: 'Produce' }, required_to_function: 'none',
      action: { kind: 'extension', extension: gone, action: 'emptyhanded', result_to_key: 'pkg.gone.result' },
    }],
  };
  const put = await json('/v1/workflows/gone-wf', { method: 'PUT', headers: auth(owner.token), body: JSON.stringify(def) });
  assert(put.status === 200 || put.status === 201, `save ${put.status}: ${JSON.stringify(put.body?.data?.errors)}`);
  const del = await json(`/v1/extensions/${gone}`, { method: 'DELETE', headers: auth(owner.token) });
  assert(del.status === 200, `delete ${del.status}`);

  const r = await json('/v1/workflows/gone-wf/run', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ mode: 'full' }) });
  assert(r.status === 400, `expected the run to be refused up front, got ${r.status}: ${JSON.stringify(r.body?.data)}`);
  const errs = JSON.stringify(r.body?.error?.details ?? r.body?.error ?? r.body);
  assert(/not found/i.test(errs), `and to say why, got: ${errs}`);
  // Refused BEFORE any run record exists — no half-finished run for the owner to interpret.
  const runs = await json('/v1/workflows/gone-wf/runs', { headers: auth(owner.token) });
  assert((runs.body?.data?.runs ?? []).length === 0, 'a refused start leaves no run behind');
});

await test('7. A STRANGER\'S extension is refused at SAVE, not at 06:00 in a run log', async () => {
  const def = {
    title: { en_US: 'Borrowed capability' }, description: { en_US: 'points at someone else' },
    trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
    steps: [{
      id: 'produce', description: { en_US: 'Produce' }, required_to_function: 'none',
      action: { kind: 'extension', extension: `${EXT}s`, action: 'produce', result_to_key: 'pkg.borrow.result' },
    }],
  };
  const r = await json('/v1/workflows/borrow-wf', { method: 'PUT', headers: auth(owner.token), body: JSON.stringify(def) });
  assert(r.status === 400, `expected 400, got ${r.status}: ${JSON.stringify(r.body?.data ?? r.body)}`);
  const errs = JSON.stringify(r.body?.error?.details ?? r.body?.data?.errors ?? r.body?.error ?? r.body);
  assert(/not found/i.test(errs), `and it must say so without confirming the extension exists, got: ${errs}`);
  const stored = await json('/v1/workflows/borrow-wf', { headers: auth(owner.token) });
  assert(stored.status === 404, `the refused workflow was saved: ${stored.status}`);
});

await test('8. An extension step with neither result_to_key nor success_signal is refused at save', async () => {
  // Such a step has nothing left to green on but "the script returned", which is exactly the
  // covering fallback this target removes.
  const def = {
    title: { en_US: 'Ungated producer' }, description: { en_US: 'no gate at all' },
    trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
    steps: [{
      id: 'produce', description: { en_US: 'Produce' }, required_to_function: 'none',
      action: { kind: 'extension', extension: EXT, action: 'produce' },
    }],
  };
  const r = await json('/v1/workflows/ungated-wf', { method: 'PUT', headers: auth(owner.token), body: JSON.stringify(def) });
  assert(r.status === 400, `expected 400, got ${r.status}: ${JSON.stringify(r.body?.data ?? r.body)}`);
  const errs = JSON.stringify(r.body?.error?.details ?? r.body?.data?.errors ?? r.body?.error ?? r.body);
  assert(/result_to_key|success_signal/i.test(errs), `and it must name the reason, got: ${errs}`);
});

await test('9. The identity a workflow extension step runs under, vs the REST road', async () => {
  // The answer to "with what identity and grant does it run", as an assertion rather than a comment.
  const def = {
    title: { en_US: 'Identity probe' }, description: { en_US: 'who am I' },
    trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
    steps: [{
      id: 'probe', description: { en_US: 'Probe' }, required_to_function: 'none',
      action: { kind: 'extension', extension: EXT, action: 'probe', result_to_key: 'pkg.probe.result' },
    }],
  };
  const put = await json('/v1/workflows/probe-wf', { method: 'PUT', headers: auth(owner.token), body: JSON.stringify(def) });
  assert(put.status === 200 || put.status === 201, `save ${put.status}: ${JSON.stringify(put.body?.data?.errors)}`);
  const r = await json('/v1/workflows/probe-wf/run', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ mode: 'full' }) });
  const runId = r.body.data.run?.runId ?? r.body.data.runId;
  const run = await settle('probe-wf', runId, owner.token);
  assert(run.steps.probe.state === 'green', `probe state ${run.steps.probe.state}`);

  const wf = (await json(`/v1/memory/${encodeURIComponent('pkg.probe.result')}`, { headers: auth(owner.token) })).body.data.value;
  const rest = (await json(`/v1/ext/${EXT}/probe`, { method: 'POST', headers: auth(owner.token), body: '{}' })).body.data;

  // SAME on both roads: the principal is the owner, and files are available.
  assert(wf.gaii === owner.gaii && rest.gaii === owner.gaii, `caller: wf=${wf.gaii} rest=${rest.gaii}`);
  assert(wf.hasFiles === true && rest.hasFiles === true, 'both roads can write bytes');
  // DIFFERENT, and deliberately: the workflow road says nobody is at a screen, so an IAM gate
  // written for a person does not open for an unattended run…
  assert(wf.roles.includes('operator') && !wf.roles.includes('owner'), `workflow roles: ${JSON.stringify(wf.roles)}`);
  assert(rest.roles.includes('owner'), `REST roles: ${JSON.stringify(rest.roles)}`);
  // …and nobody's balance is available to spend when nobody is present.
  assert(wf.hasWallet === false, 'an unattended run gets no wallet');
  assert(rest.hasWallet === true, 'a person invoking their own extension can spend their own balance');
});

// ── What a SECOND principal gets. The stranger's-extension case (test 7) is answered with a 400 at
// save, on purpose: it is a definition that does not validate, and the wording never confirms whose
// extension it was. The two fences that answer with a status code are these.

await test('10. Saving or running a workflow with no token is 401, not "the owner"', async () => {
  // A workflow step is a standing, unmetered call on the owner's own capability. The route that
  // creates and fires one must never treat an absent principal as the owner.
  const def = {
    title: { en_US: 'No token' }, description: { en_US: 'no token' },
    trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
    steps: [{ id: 'produce', description: { en_US: 'p' }, required_to_function: 'none', action: { kind: 'extension', extension: EXT, action: 'probe', result_to_key: 'x' } }],
  };
  const put = await json('/v1/workflows/noauth-wf', { method: 'PUT', body: JSON.stringify(def) });
  assert(put.status === 401, `save without a token: expected 401, got ${put.status}`);
  assert((await json('/v1/workflows/noauth-wf', { headers: auth(owner.token) })).status === 404, 'the save without a token stored a workflow');
  const run = await json('/v1/workflows/prod-wf/run', { method: 'POST', body: JSON.stringify({ mode: 'full' }) });
  assert(run.status === 401, `run without a token: expected 401, got ${run.status}`);
});

await test('11. A stranger cannot read the result key the engine wrote for the owner, nor a narrow agent run its workflow', async () => {
  // The owner's data: a second owner gets the 404 of a missing record (403 until 2026-12-11), an agent without the run word a 403.
  const denied = await json(`/v1/memory/${encodeURIComponent(owner.gaii)}/${encodeURIComponent(RESULT_KEY)}`, { headers: auth(stranger.token) });
  assert(denied.status === 404 && denied.body?.error?.code === 'NOT_FOUND', `a second owner must be refused as a missing record, got ${denied.status}`);
  const reader = await mintAgent(owner, `wfx-reader${Date.now()}`, ['memory:read']);
  const run = await json('/v1/workflows/prod-wf/run', { method: 'POST', headers: auth(reader.token), body: JSON.stringify({ mode: 'full' }) });
  assert(run.status === 403, `an agent without the run word must be refused, got ${run.status} ${JSON.stringify(run.body?.error)}`);
});

await test('12. THE BINDING: a producer step and a datapackage step make a repeating package', async () => {
  // The join no other component could make. An extension step lands its result in the OWNER'S
  // namespace as a PRIVATE record — which the sandbox cannot read back, by design — so "call the
  // producer, then publish what it returned" can only be composed here.
  const PKG = `wfpkg${Date.now()}`;
  const def = {
    title: { en_US: 'Producer to package' }, description: { en_US: 'the binding' },
    trigger: { kind: 'manual' }, vars: [{ name: 'day', type: 'string', description: { en_US: 'day' }, default: '2026-08-16' }],
    on_step_fail: 'inspect',
    steps: [
      {
        id: 'fetch', description: { en_US: 'Ask the producer' }, required_to_function: 'none',
        action: { kind: 'extension', extension: EXT, action: 'rows', input: { n: 4 }, result_to_key: 'bind.raw' },
      },
      {
        id: 'publish', description: { en_US: 'Publish what it returned' }, after: ['fetch'], required_to_function: 'none',
        action: {
          kind: 'datapackage', name: PKG, from_key: 'bind.raw', rows_at: 'results',
          changes: 'Refreshed on {day} from the producer.',
          title: 'Bound package',
          provenance: { license: 'CC-BY-4.0', legalBasis: 'test' },
        },
      },
    ],
  };
  const save = await json('/v1/workflows/bind-wf', { method: 'PUT', headers: auth(owner.token), body: JSON.stringify(def) });
  assert(save.status === 200, `save: expected 200, got ${save.status}: ${JSON.stringify(save.body?.data?.errors ?? save.body?.error)}`);

  const r = await json('/v1/workflows/bind-wf/run', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ mode: 'full' }) });
  const runId = r.body.data.run?.runId ?? r.body.data.runId;
  const run = await settle('bind-wf', runId, owner.token);
  assert(run.steps.publish.state === 'green', `publish step ${run.steps.publish.state}: ${JSON.stringify(run.steps.publish.outputObserved ?? {})}`);

  // The package exists, at a real address, with the rows the producer returned.
  const pkg = await json(`/v1/datapackages/${encodeURIComponent(owner.name)}/${PKG}`);
  assert(pkg.status === 200, `package ${pkg.status}: ${JSON.stringify(pkg.body?.error)}`);
  const d = pkg.body.data.descriptor;
  assert(d.resources[0].rowCount === 4, `4 rows from the producer, got ${d.resources[0].rowCount}`);
  // The producer block records WHICH road made it — a buyer choosing between packages sees that.
  assert(d.aimeat.producer.kind === 'workflow', `producer kind ${d.aimeat.producer.kind}`);
  assert(d.aimeat.producer.ref === `bind-wf/publish`, `producer ref ${d.aimeat.producer.ref}`);
  // {day} was templated into the mandatory explanation, so a repeating package explains each run.
  assert(d.aimeat.changes.includes('2026-08-16'), `changes not templated: ${d.aimeat.changes}`);
  // The types came from the rows, so a reader gets a schema rather than a wall of strings.
  const types = Object.fromEntries(d.resources[0].schema.fields.map((f: { name: string; type: string }) => [f.name, f.type]));
  assert(types.days === 'integer' && types.active === 'boolean' && types.vnr === 'string',
    `schema did not survive: ${JSON.stringify(types)}`);
});

await test('12b. A refused publish is RED, and the package stands on its previous version', async () => {
  // The whole design in one test: a producer whose data went bad must not produce a version, must
  // not go green, and must leave a consumer reading the last good bytes.
  const PKG = `wfbad${Date.now()}`;
  const good = {
    title: { en_US: 'Good then bad' }, description: { en_US: 'gate' }, trigger: { kind: 'manual' },
    vars: [], on_step_fail: 'inspect',
    steps: [
      { id: 'fetch', description: { en_US: 'ask' }, required_to_function: 'none',
        action: { kind: 'extension', extension: EXT, action: 'rows', input: { n: 3 }, result_to_key: 'bad.raw' } },
      { id: 'publish', description: { en_US: 'publish' }, after: ['fetch'], required_to_function: 'none',
        // DECLARED, not inferred. Inference would widen `days` to string the moment a word arrived
        // and the bad run would publish happily — the whole point of the gate is that it cannot.
        action: { kind: 'datapackage', name: PKG, from_key: 'bad.raw', rows_at: 'results', changes: 'First version.',
          schema: { fields: [{ name: 'vnr', type: 'string' }, { name: 'company', type: 'string' },
                             { name: 'days', type: 'integer' }, { name: 'active', type: 'boolean' }] } } },
    ],
  };
  const s1 = await json('/v1/workflows/bad-wf', { method: 'PUT', headers: auth(owner.token), body: JSON.stringify(good) });
  assert(s1.status === 200, `save: expected 200, got ${s1.status}: ${JSON.stringify(s1.body?.data?.errors ?? s1.body?.error)}`);
  const first = await json('/v1/workflows/bad-wf/run', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ mode: 'full' }) });
  assert(first.status === 200, `run ${first.status}: ${JSON.stringify(first.body?.error)}`);
  await settle('bad-wf', first.body.data.run?.runId ?? first.body.data.runId, owner.token);
  const before = await json(`/v1/datapackages/${encodeURIComponent(owner.name)}/${PKG}`);
  assert(before.status === 200, 'the first version published');
  const firstHash = before.body.data.descriptor.aimeat.contentHash;

  // Same package, same schema shape, one word where a number belongs.
  const bad = { ...good, steps: [
    { ...good.steps[0], action: { ...good.steps[0].action, action: 'badrows' } },
    { ...good.steps[1], action: { ...good.steps[1].action, changes: 'A run whose upstream sent a word.' } },
  ] };
  const s2 = await json('/v1/workflows/bad-wf', { method: 'PUT', headers: auth(owner.token), body: JSON.stringify(bad) });
  assert(s2.status === 200, `a re-save updates: expected 200, got ${s2.status}: ${JSON.stringify(s2.body?.data?.errors ?? s2.body?.error)}`);
  const second = await json('/v1/workflows/bad-wf/run', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ mode: 'full' }) });
  const run = await settle('bad-wf', second.body.data.run?.runId ?? second.body.data.runId, owner.token);

  assert(run.steps.publish.state !== 'green', `a refused publish went ${run.steps.publish.state}`);
  const after = await json(`/v1/datapackages/${encodeURIComponent(owner.name)}/${PKG}`);
  assert(after.body.data.descriptor.aimeat.contentHash === firstHash,
    'the package must still stand on its previous version');
  // …and the failure is on the PACKAGE's own pointer, not only in a run log: an owner looking at
  // the package learns the newest attempt broke and which version they are still reading.
  assert(after.body.data.latest?.lastError?.message, `no lastError on the pointer: ${JSON.stringify(after.body.data.latest)}`);
});

await test('12d. A nested producer is flattened by the step, or nothing could publish it', async () => {
  // The case the first production run of this binding hit: a real producer answers with objects and
  // arrays inside every row, a Table Schema describes scalars, and the quality gate refused 200 row
  // problems. `columns` is the transformation those bindings actually need.
  const PKG = `wfflat${Date.now()}`;
  const def = {
    title: { en_US: 'Nested' }, description: { en_US: 'flatten' }, trigger: { kind: 'manual' },
    vars: [], on_step_fail: 'inspect',
    steps: [
      { id: 'fetch', description: { en_US: 'ask' }, required_to_function: 'none',
        action: { kind: 'extension', extension: EXT, action: 'nested', result_to_key: 'flat.raw' } },
      { id: 'publish', description: { en_US: 'publish' }, after: ['fetch'], required_to_function: 'none',
        action: {
          kind: 'datapackage', name: PKG, from_key: 'flat.raw', rows_at: 'results',
          changes: 'Flattened from the nested answer the producer gave.',
          columns: {
            date: 'date',
            buyerName: 'buyer.name',
            buyerBusinessId: 'buyer.businessId',
            cpvLabel: 'detail.cpvLabel',
            lotCount: 'detail.lotCount',
            cpvCodes: 'cpvCodes',
            missing: 'detail.thereIsNoSuchField',
          },
          schema: { fields: [
            { name: 'date', type: 'date' }, { name: 'buyerName', type: 'string' },
            { name: 'buyerBusinessId', type: 'string' }, { name: 'cpvLabel', type: 'string' },
            { name: 'lotCount', type: 'integer' }, { name: 'cpvCodes', type: 'string' },
            { name: 'missing', type: 'string' },
          ] },
        } },
    ],
  };
  const save = await json('/v1/workflows/flat-wf', { method: 'PUT', headers: auth(owner.token), body: JSON.stringify(def) });
  assert(save.status === 200, `save ${save.status}: ${JSON.stringify(save.body?.data?.errors ?? save.body?.error)}`);
  const r = await json('/v1/workflows/flat-wf/run', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ mode: 'full' }) });
  const run = await settle('flat-wf', r.body.data.run?.runId ?? r.body.data.runId, owner.token);
  assert(run.steps.publish.state === 'green', `publish ${run.steps.publish.state}: ${JSON.stringify(run.steps.publish.outputObserved ?? {})}`);

  const pkg = await json(`/v1/datapackages/${encodeURIComponent(owner.name)}/${PKG}`);
  const rows = await json(`/v1/datapackages/${encodeURIComponent(owner.name)}/${PKG}/rows/rows`);
  const first = rows.body.data.rows[0];
  assert(first.buyerName === 'Tampereen kaupunki', `buyer.name did not flatten: ${JSON.stringify(first)}`);
  assert(first.buyerBusinessId === '0211675-2', 'buyer.businessId flattened');
  assert(first.lotCount === 12, `a number survived as a number: ${JSON.stringify(first.lotCount)}`);
  // An array becomes ONE delimited cell rather than its first element: a notice can carry several
  // codes, and a column that says so beats a column that hides the rest.
  assert(first.cpvCodes === '72000000;72200000', `array not joined: ${JSON.stringify(first.cpvCodes)}`);
  // A path that is not there is a GAP, not a dropped column — the table's shape must not depend on
  // whether one row happened to carry a field.
  assert('missing' in first && (first.missing === null || first.missing === ''), `absent path should be a gap: ${JSON.stringify(first.missing)}`);
  const fields = pkg.body.data.descriptor.resources[0].schema.fields.map((f: { name: string }) => f.name);
  assert(fields.includes('buyerName') && !fields.includes('buyer'), `the published schema is the flat one: ${fields.join(',')}`);
});

await test('12f. A paging producer is followed to the end, and the package holds all of it', async () => {
  // The shape every real registry has, and the reason a fraction of a dataset is the worst outcome
  // of the three: a producer caps at 5, the set is 12, and one call answers `truncated: true`.
  const PKG = `wfpage${Date.now()}`;
  const def = {
    title: { en_US: 'Paged' }, description: { en_US: 'follow the pages' }, trigger: { kind: 'manual' },
    vars: [], on_step_fail: 'inspect',
    steps: [
      { id: 'fetch', description: { en_US: 'ask, page by page' }, required_to_function: 'none',
        // `complete` is what the loop adds and what makes "did we get all of it" assertable. Without
        // it the only honest check would be counting rows against a total nobody wrote down.
        success_signal: { kind: 'deterministic', key: 'page.raw', op: 'json_field', path: 'complete', equals: true },
        action: { kind: 'extension', extension: EXT, action: 'paged', input: { limit: 5 },
                  paging: { offset_param: 'offset', page_size: 5, items_at: 'results', total_at: 'total', max_pages: 10 },
                  result_to_key: 'page.raw' } },
      { id: 'publish', description: { en_US: 'publish' }, after: ['fetch'], required_to_function: 'none',
        action: { kind: 'datapackage', name: PKG, from_key: 'page.raw', rows_at: 'results',
                  changes: 'Every page, not the first one.',
                  schema: { fields: [{ name: 'n', type: 'integer' }, { name: 'label', type: 'string' }] } } },
    ],
  };
  const save = await json('/v1/workflows/page-wf', { method: 'PUT', headers: auth(owner.token), body: JSON.stringify(def) });
  assert(save.status === 200, `save ${save.status}: ${JSON.stringify(save.body?.data?.errors ?? save.body?.error)}`);
  const r = await json('/v1/workflows/page-wf/run', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ mode: 'full' }) });
  const run = await settle('page-wf', r.body.data.run?.runId ?? r.body.data.runId, owner.token);
  assert(run.steps.publish.state === 'green', `publish ${run.steps.publish.state}: ${JSON.stringify(run.steps.publish.outputObserved ?? {})}`);

  // ALL TWELVE, not the five a single call would have given.
  const pkg = await json(`/v1/datapackages/${encodeURIComponent(owner.name)}/${PKG}`);
  assert(pkg.body.data.descriptor.resources[0].rowCount === 12,
    `expected all 12 rows, got ${pkg.body.data.descriptor.resources[0].rowCount}`);
  const rows = await json(`/v1/datapackages/${encodeURIComponent(owner.name)}/${PKG}/rows/rows?limit=20`);
  const ns = rows.body.data.rows.map((x: { n: number }) => Number(x.n));
  assert(sameJson(ns, [...Array(12).keys()]), `pages merged in order: ${ns.join(',')}`);

  const raw = await json('/v1/memory/page.raw', { headers: auth(owner.token) });
  assert(raw.body.data.value.pagesFetched === 3, `12 rows at 5 a page is 3 calls, got ${raw.body.data.value.pagesFetched}`);
  assert(raw.body.data.value.complete === true, 'and the loop reached the end of the data');
});

await test('12g. A page limit that cannot hold the data says so instead of publishing a fraction', async () => {
  // The case that matters more than the happy path. Stopping at max_pages must not look like
  // finishing: `complete` is false, the signal fails, and NO version is published. A package quietly
  // holding two-thirds of its rows is the exact failure this whole target exists to remove.
  const PKG = `wfshort${Date.now()}`;
  const def = {
    title: { en_US: 'Too few pages' }, description: { en_US: 'short' }, trigger: { kind: 'manual' },
    vars: [], on_step_fail: 'inspect',
    steps: [
      { id: 'fetch', description: { en_US: 'ask, but not enough' }, required_to_function: 'none',
        success_signal: { kind: 'deterministic', key: 'short.raw', op: 'json_field', path: 'complete', equals: true },
        action: { kind: 'extension', extension: EXT, action: 'paged', input: { limit: 5 },
                  paging: { offset_param: 'offset', page_size: 5, items_at: 'results', total_at: 'total', max_pages: 2 },
                  result_to_key: 'short.raw' } },
      { id: 'publish', description: { en_US: 'publish' }, after: ['fetch'], required_to_function: 'none',
        action: { kind: 'datapackage', name: PKG, from_key: 'short.raw', rows_at: 'results', changes: 'Should never exist.' } },
    ],
  };
  await json('/v1/workflows/short-wf', { method: 'PUT', headers: auth(owner.token), body: JSON.stringify(def) });
  const r = await json('/v1/workflows/short-wf/run', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ mode: 'full' }) });
  const run = await settle('short-wf', r.body.data.run?.runId ?? r.body.data.runId, owner.token);

  assert(run.steps.fetch.state !== 'green', `an incomplete fetch went ${run.steps.fetch.state}`);
  assert(run.steps.publish.state === 'skipped', `publish should never run, it was ${run.steps.publish.state}`);
  const pkg = await json(`/v1/datapackages/${encodeURIComponent(owner.name)}/${PKG}`);
  assert(pkg.status === 404, `no package may exist, got ${pkg.status}`);
  // It DID collect what it could, and says exactly how much and that it is not everything.
  const raw = await json('/v1/memory/short.raw', { headers: auth(owner.token) });
  assert(raw.body.data.value.complete === false, 'complete must be false');
  assert(raw.body.data.value.results.length === 10, `10 of 12 collected, got ${raw.body.data.value.results.length}`);
});

await test('12h. A producer that answers about ONE subject per call still makes one package', async () => {
  // kumppani's shape: ask about a company, get that company. Ten companies is ten calls, and a
  // package about ten companies must contain ten or fail — nine published quietly is the loss.
  const PKG = `wffan${Date.now()}`;
  const def = {
    title: { en_US: 'Fan in' }, description: { en_US: 'one call per subject' }, trigger: { kind: 'manual' },
    vars: [], on_step_fail: 'inspect',
    steps: [
      { id: 'fetch', description: { en_US: 'ask about each' }, required_to_function: 'none',
        success_signal: { kind: 'deterministic', key: 'fan.raw', op: 'json_field', path: 'complete', equals: true },
        action: { kind: 'extension', extension: EXT, action: 'one',
                  for_each: { values: ['a1', 'b2', 'c3'], param: 'id', items_at: 'companies' },
                  result_to_key: 'fan.raw' } },
      { id: 'publish', description: { en_US: 'publish' }, after: ['fetch'], required_to_function: 'none',
        action: { kind: 'datapackage', name: PKG, from_key: 'fan.raw', rows_at: 'companies',
                  changes: 'One row per subject, from three calls.',
                  schema: { fields: [{ name: 'id', type: 'string' }, { name: 'name', type: 'string' }, { name: 'ok', type: 'boolean' }] } } },
    ],
  };
  const save = await json('/v1/workflows/fan-wf', { method: 'PUT', headers: auth(owner.token), body: JSON.stringify(def) });
  assert(save.status === 200, `save ${save.status}: ${JSON.stringify(save.body?.data?.errors ?? save.body?.error)}`);
  const r = await json('/v1/workflows/fan-wf/run', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ mode: 'full' }) });
  const run = await settle('fan-wf', r.body.data.run?.runId ?? r.body.data.runId, owner.token);
  assert(run.steps.publish.state === 'green', `publish ${run.steps.publish.state}: ${JSON.stringify(run.steps.publish.outputObserved ?? {})}`);

  const rows = await json(`/v1/datapackages/${encodeURIComponent(owner.name)}/${PKG}/rows/rows`);
  const ids = rows.body.data.rows.map((x: { id: string }) => x.id);
  assert(JSON.stringify(ids) === JSON.stringify(['a1', 'b2', 'c3']), `three subjects, in order: ${ids.join(',')}`);
  const raw = await json('/v1/memory/fan.raw', { headers: auth(owner.token) });
  assert(raw.body.data.value.callsMade === 3, `three calls, got ${raw.body.data.value.callsMade}`);
});

await test('12i. One subject that cannot be read fails the STEP, it does not publish the rest', async () => {
  // The producer throws on a missing id. A package about three subjects of which one could not be
  // read is not a package about three subjects.
  const PKG = `wffanbad${Date.now()}`;
  const def = {
    title: { en_US: 'Fan in, one broken' }, description: { en_US: 'x' }, trigger: { kind: 'manual' },
    vars: [], on_step_fail: 'inspect',
    steps: [
      { id: 'fetch', description: { en_US: 'ask' }, required_to_function: 'none',
        success_signal: { kind: 'deterministic', key: 'fanbad.raw', op: 'json_field', path: 'complete', equals: true },
        // 'gone' is the one the producer refuses.
        action: { kind: 'extension', extension: EXT, action: 'one',
                  for_each: { values: ['a1', 'gone', 'c3'], param: 'id', items_at: 'companies' },
                  result_to_key: 'fanbad.raw' } },
      { id: 'publish', description: { en_US: 'publish' }, after: ['fetch'], required_to_function: 'none',
        action: { kind: 'datapackage', name: PKG, from_key: 'fanbad.raw', rows_at: 'companies', changes: 'Should never exist.' } },
    ],
  };
  await json('/v1/workflows/fanbad-wf', { method: 'PUT', headers: auth(owner.token), body: JSON.stringify(def) });
  const r = await json('/v1/workflows/fanbad-wf/run', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ mode: 'full' }) });
  const run = await settle('fanbad-wf', r.body.data.run?.runId ?? r.body.data.runId, owner.token);
  assert(run.steps.fetch.state !== 'green', `a failed subject went ${run.steps.fetch.state}`);
  assert(run.steps.publish.state === 'skipped', `publish should never run, it was ${run.steps.publish.state}`);
  const pkg = await json(`/v1/datapackages/${encodeURIComponent(owner.name)}/${PKG}`);
  assert(pkg.status === 404, `no package may exist, got ${pkg.status}`);
});

await test('12j. Three lists in one answer become ONE table with a discriminator', async () => {
  // aiuutiset's shape: topics, actors and sources carry the same numbers under a differently-named
  // label. Three near-identical packages would be worse than one table with a `kind` column, and
  // `rows_at` names exactly one path — so without a union a producer like this publishes a third.
  const PKG = `wfunion${Date.now()}`;
  const def = {
    title: { en_US: 'Union' }, description: { en_US: 'three lists, one table' }, trigger: { kind: 'manual' },
    vars: [], on_step_fail: 'inspect',
    steps: [
      { id: 'fetch', description: { en_US: 'ask' }, required_to_function: 'none',
        action: { kind: 'extension', extension: EXT, action: 'three', result_to_key: 'union.raw' } },
      { id: 'publish', description: { en_US: 'publish' }, after: ['fetch'], required_to_function: 'none',
        action: {
          kind: 'datapackage', name: PKG, from_key: 'union.raw',
          changes: 'Topics, actors and sources as one table.',
          union: [
            { rows_at: 'topics', set: { kind: 'topic' }, columns: { name: 'topic', total: 'total' } },
            { rows_at: 'actors', set: { kind: 'actor' }, columns: { name: 'actor', total: 'total' } },
            { rows_at: 'sources', set: { kind: 'source' }, columns: { name: 'source', total: 'total' } },
          ],
          schema: { fields: [{ name: 'kind', type: 'string' }, { name: 'name', type: 'string' }, { name: 'total', type: 'integer' }] },
        } },
    ],
  };
  const save = await json('/v1/workflows/union-wf', { method: 'PUT', headers: auth(owner.token), body: JSON.stringify(def) });
  assert(save.status === 200, `save ${save.status}: ${JSON.stringify(save.body?.data?.errors ?? save.body?.error)}`);
  const r = await json('/v1/workflows/union-wf/run', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ mode: 'full' }) });
  const run = await settle('union-wf', r.body.data.run?.runId ?? r.body.data.runId, owner.token);
  assert(run.steps.publish.state === 'green', `publish ${run.steps.publish.state}: ${JSON.stringify(run.steps.publish.outputObserved ?? {})}`);

  const rows = await json(`/v1/datapackages/${encodeURIComponent(owner.name)}/${PKG}/rows/rows`);
  const all = rows.body.data.rows;
  assert(all.length === 4, `2 topics + 1 actor + 1 source = 4, got ${all.length}`);
  // The discriminator is what makes one table readable, and each list's own label reconciled to one
  // column is what makes it possible at all.
  assert(all.filter((x: { kind: string }) => x.kind === 'topic').length === 2, 'topics carry their kind');
  assert(all.find((x: { kind: string }) => x.kind === 'actor').name === 'OpenAI', 'actor.actor became name');
  assert(all.find((x: { kind: string }) => x.kind === 'source').name === 'arXiv', 'source.source became name');
});

await test('12e. An unknown field on a datapackage step is REFUSED, not stripped in silence', async () => {
  // Measured on a real apply: a node one deploy behind stripped `columns` and answered 200. The
  // workflow was then saved, scheduled, and would have refused every row at 06:00 for a week while
  // its save had reported success. A save that keeps less than it was sent has to say so.
  const def = {
    title: { en_US: 'Unknown field' }, description: { en_US: 'x' }, trigger: { kind: 'manual' },
    vars: [], on_step_fail: 'inspect',
    steps: [{ id: 'p', description: { en_US: 'p' }, required_to_function: 'none',
      action: { kind: 'datapackage', name: 'somepkg', from_key: 'x.y', changes: 'c',
                thisFieldDoesNotExist: 'and must not be swallowed' } }],
  };
  const r = await json('/v1/workflows/unknown-field-wf', { method: 'PUT', headers: auth(owner.token), body: JSON.stringify(def) });
  assert(r.status === 400, `expected 400, got ${r.status} — the field was accepted or stripped`);
  const said = JSON.stringify(r.body?.error?.details?.errors ?? r.body?.error ?? {});
  assert(said.includes('thisFieldDoesNotExist'), `the refusal must NAME the field, got ${said.slice(0, 200)}`);
  assert((await json('/v1/workflows/unknown-field-wf', { headers: auth(owner.token) })).status === 404, 'the refused workflow was saved');
});

await test('12c. A datapackage step with no changes is refused at SAVE', async () => {
  const def = {
    title: { en_US: 'No explanation' }, description: { en_US: 'x' }, trigger: { kind: 'manual' }, vars: [],
    steps: [{ id: 'p', description: { en_US: 'p' }, required_to_function: 'none',
      action: { kind: 'datapackage', name: 'somepkg', from_key: 'x.y', changes: '' } }],
  };
  const r = await json('/v1/workflows/nochanges-wf', { method: 'PUT', headers: auth(owner.token), body: JSON.stringify(def) });
  assert(r.status === 400, `expected 400, got ${r.status}`);
});

// ── v64: a run in flight is asked again before every dispatch ─────────────────────────────────────
// An agent saves and starts a run whose extension step waits behind a human-input step. Before the
// owner answers, the owner deletes the agent or takes a permission away. The answer advances the run,
// and the extension step must not be dispatched on the owner's authority: the run ends refused, the
// step's result record is never written, and the owner is told once. Before the fix the step ran as
// the owner with the operator role after its agent was gone (secaudit 2026-10, v64).
const HELD_WORDS = ['workflow:read', 'workflow:write', 'ext:invoke', 'memory:read', 'memory:read-as-owner'];
const heldDef = (resultKey: string) => ({
  title: { en_US: 'Held extension step' }, description: { en_US: 'v64' }, trigger: { kind: 'manual' }, vars: [],
  on_step_fail: 'inspect',
  steps: [
    { id: 'gate', description: { en_US: 'Ask the owner' }, required_to_function: 'none',
      action: { kind: 'human-input', question: { prompt: 'Go?', options: [{ id: 'go', label: 'Go' }] } } },
    { id: 'act', after: ['gate'], description: { en_US: 'Run the probe' }, required_to_function: 'none',
      success_signal: { kind: 'deterministic', key: resultKey, op: 'json_field', path: 'gaii', nonempty: true },
      action: { kind: 'extension', extension: EXT, action: 'probe', input: {}, result_to_key: resultKey } },
  ],
});
/** The agent saves the held workflow and starts it; the run parks at the owner's question. */
async function agentStartsHeld(agent: { token: string }, wfId: string, resultKey: string): Promise<string> {
  const save = await json(`/v1/workflows/${wfId}`, { method: 'PUT', headers: auth(agent.token), body: JSON.stringify(heldDef(resultKey)) });
  assert(save.status === 200, `agent save ${save.status}: ${JSON.stringify(save.body?.data?.errors ?? save.body?.error)}`);
  const r = await json(`/v1/workflows/${wfId}/run`, { method: 'POST', headers: auth(agent.token), body: JSON.stringify({ mode: 'full' }) });
  assert(r.status === 200, `agent run ${r.status}: ${JSON.stringify(r.body?.error)}`);
  const runId = r.body.data.run?.runId ?? r.body.data.runId;
  const run = (await json(`/v1/workflows/${wfId}/runs/${runId}`, { headers: auth(owner.token) })).body.data;
  assert(run.status === 'waiting-step' && run.steps.gate.state === 'waiting-human' && run.steps.act.state === 'pending',
    `the run waits at the question: ${run.status} gate=${run.steps?.gate?.state} act=${run.steps?.act?.state}`);
  return runId;
}
const answerGate = (wfId: string, runId: string) =>
  json(`/v1/workflows/${wfId}/runs/${runId}/steps/gate/answer`, { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ picks: ['go'] }) });
const stoppedNotifs = async (runId: string): Promise<any[]> => {
  const { body } = await json('/v1/notifications', { headers: auth(owner.token) });
  return ((body.data?.notifications ?? []) as any[]).filter(n => n.type === 'workflow_run_refused'
    && (n.actions ?? []).some((a: any) => String(a.endpoint ?? '').includes(runId)));
};
let deletedRun = '';

await test('13a. v64: the agent that started a run is deleted while a step waits: the step is NOT dispatched, the run ends refused, the owner is told once', async () => {
  const agent = await mintAgent(owner, `wfx-held-del${Date.now()}`, HELD_WORDS);
  deletedRun = await agentStartsHeld(agent, 'held-del-wf', 'held.del.result');
  const del = await json(`/v1/agents/${agent.name}`, { method: 'DELETE', headers: auth(owner.token) });
  assert(del.status === 200, `owner deletes the agent: ${del.status} ${JSON.stringify(del.body?.error)}`);

  const ans = await answerGate('held-del-wf', deletedRun);
  assert(ans.status === 200, `the owner's answer is taken: ${ans.status} ${JSON.stringify(ans.body?.error)}`);
  await sleep(600); // an extension dispatch would have answered by now
  const run = (await json(`/v1/workflows/held-del-wf/runs/${deletedRun}`, { headers: auth(owner.token) })).body.data;
  assert(run.status === 'refused', `the run ends refused, got ${run.status} (act ${run.steps?.act?.state})`);
  assert(run.steps.act.state === 'skipped' && !run.steps.act.startedAt, `the extension step never started: ${JSON.stringify(run.steps.act)}`);
  assert(run.steps.gate.state === 'green', `the owner's answer still counts: ${run.steps.gate.state}`);
  assert(run.refusal?.gone === true && run.refusal?.stoppedBefore === 'act', `the refusal names the gone agent and the step: ${JSON.stringify(run.refusal)}`);
  assert(/Stopped before step "act"/.test(run.reason ?? '') && /no longer connected/.test(run.reason ?? ''), `the reason says it in words: ${run.reason}`);
  assert(run.principal?.kind === 'agent', `the run records the principal it answers to: ${JSON.stringify(run.principal)}`);
  const rec = await json('/v1/memory/held.del.result', { headers: auth(owner.token) });
  assert(rec.status === 404, `the extension's result was never written as the owner: ${rec.status} ${JSON.stringify(rec.body?.data?.value ?? '')}`);
  const told = await stoppedNotifs(deletedRun);
  assert(told.length === 1, `one notification for the stopped run, got ${told.length}`);
  assert(/stopped before step act/.test(told[0].title) && told[0].i18n?.key === 'workflow_run_stopped_gone',
    `the notification says which step stopped: ${told[0].title} ${JSON.stringify(told[0].i18n)}`);
  assert(told[0].actions.some((a: any) => a.id === 'run-as-me') && told[0].actions.some((a: any) => a.id === 'approve-again'), 'with the two ways on');
});

await test('13b. v64: the agent loses ext:invoke while a step waits: the step is NOT dispatched and the run ends refused naming the word', async () => {
  const agent = await mintAgent(owner, `wfx-held-nar${Date.now()}`, HELD_WORDS);
  const runId = await agentStartsHeld(agent, 'held-narrow-wf', 'held.narrow.result');
  const narrow = await json(`/v1/agents/${agent.name}/scopes`, { method: 'PATCH', headers: auth(owner.token), body: JSON.stringify({ scopes: HELD_WORDS.filter(w => w !== 'ext:invoke') }) });
  assert(narrow.status === 200, `owner narrows the agent: ${narrow.status} ${JSON.stringify(narrow.body?.error)}`);

  const ans = await answerGate('held-narrow-wf', runId);
  assert(ans.status === 200, `the owner's answer is taken: ${ans.status}`);
  await sleep(600);
  const run = (await json(`/v1/workflows/held-narrow-wf/runs/${runId}`, { headers: auth(owner.token) })).body.data;
  assert(run.status === 'refused' && run.steps.act.state === 'skipped' && !run.steps.act.startedAt,
    `refused before the extension step: ${run.status} ${JSON.stringify(run.steps?.act)}`);
  assert(run.refusal?.gone === false && (run.refusal?.missing ?? []).includes('ext:invoke') && run.refusal?.stoppedBefore === 'act',
    `the refusal names the missing word: ${JSON.stringify(run.refusal)}`);
  assert((await json('/v1/memory/held.narrow.result', { headers: auth(owner.token) })).status === 404, 'the extension never ran');
  assert((await stoppedNotifs(runId)).length === 1, 'the owner is told once');
});

await test('13c. v64 control: an agent that keeps its permissions gets its held step dispatched as before', async () => {
  const agent = await mintAgent(owner, `wfx-held-ok${Date.now()}`, HELD_WORDS);
  const runId = await agentStartsHeld(agent, 'held-ok-wf', 'held.ok.result');
  assert((await answerGate('held-ok-wf', runId)).status === 200, 'answered');
  const run = await settle('held-ok-wf', runId, owner.token);
  assert(run.status === 'done' && run.steps.act.state === 'green', `the agent's run finishes: ${run.status} act=${run.steps?.act?.state}`);
  assert(!run.refusal, 'no refusal on it');
  assert((await json('/v1/memory/held.ok.result', { headers: auth(owner.token) })).status === 200, 'the extension wrote its result');
});

await test('13d. v64 control: "Run as me" on the refused run starts it as the owner in person, and its held step is dispatched', async () => {
  assert(deletedRun !== '', 'needs 13a');
  const press = await json(`/v1/workflows/held-del-wf/runs/${deletedRun}/run-as-owner`, { method: 'POST', headers: auth(owner.token), body: '{}' });
  assert(press.status === 200, `run as me: ${press.status} ${JSON.stringify(press.body?.error)}`);
  const runId = press.body.data.runId as string;
  const parked = (await json(`/v1/workflows/held-del-wf/runs/${runId}`, { headers: auth(owner.token) })).body.data;
  assert(parked.principal?.kind === 'owner', `the owner's run answers to the owner: ${JSON.stringify(parked.principal)}`);
  assert((await answerGate('held-del-wf', runId)).status === 200, 'answered');
  const run = await settle('held-del-wf', runId, owner.token);
  assert(run.status === 'done' && run.steps.act.state === 'green', `the owner's run of the deleted agent's workflow finishes: ${run.status} act=${run.steps?.act?.state}`);
  assert((await json('/v1/memory/held.del.result', { headers: auth(owner.token) })).status === 200, 'the extension ran for the owner');
});

await test('13e. A run started before runs recorded their principal is not asked again: the owner\'s run of a deleted agent\'s workflow dispatches as before', async () => {
  // A run in flight at the upgrade carries no `principal`. The saver used to stand in for it, so a run
  // the OWNER started in person was refused at its next step once the agent that saved the workflow
  // was gone. Nothing over HTTP writes the old shape: the field is taken off the stored run here.
  const agent = await mintAgent(owner, `wfx-held-old${Date.now()}`, HELD_WORDS);
  const save = await json('/v1/workflows/held-old-wf', { method: 'PUT', headers: auth(agent.token), body: JSON.stringify(heldDef('held.old.result')) });
  assert(save.status === 200, `agent save ${save.status}: ${JSON.stringify(save.body?.data?.errors ?? save.body?.error)}`);
  const started = await json('/v1/workflows/held-old-wf/run', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ mode: 'full' }) });
  assert(started.status === 200, `owner run ${started.status}: ${JSON.stringify(started.body?.error)}`);
  const runId = (started.body.data.run?.runId ?? started.body.data.runId) as string;

  const provider = (process.env.AIMEAT_DB ?? '') as StorageProvider;
  const dbUrl = serverDbUrl();
  const sqlitePath = pinnedSqlitePath();
  assert((provider === 'sqlite' && !!sqlitePath) || (provider === 'postgres-kysely' && !!dbUrl), `backend "${provider}" is not reachable from this process`);
  const storage = await createStorage({ provider, sqlitePath, dbUrl });
  const rec = await dropRunFields(storage, owner.gaii, 'held-old-wf', runId, ['principal']);
  assert(!!rec, 'the stored run record');

  const del = await json(`/v1/agents/${agent.name}`, { method: 'DELETE', headers: auth(owner.token) });
  assert(del.status === 200, `owner deletes the agent: ${del.status}`);
  assert((await answerGate('held-old-wf', runId)).status === 200, 'answered');
  const run = await settle('held-old-wf', runId, owner.token);
  assert(run.status === 'done' && run.steps.act.state === 'green', `the older run dispatches as before: ${run.status} act=${run.steps?.act?.state} ${run.reason ?? ''}`);
  assert(!run.refusal, `no refusal on it: ${JSON.stringify(run.refusal)}`);
  assert((await json('/v1/memory/held.old.result', { headers: auth(owner.token) })).status === 200, 'the extension wrote its result');
});

await test('Cleanup', async () => {
  for (const id of ['prod-wf', 'empty-wf', 'throw-wf', 'probe-wf', 'gone-wf', 'held-del-wf', 'held-narrow-wf', 'held-ok-wf', 'held-old-wf']) {
    await json(`/v1/workflows/${id}`, { method: 'DELETE', headers: auth(owner.token) });
  }
  await json(`/v1/extensions/${EXT}`, { method: 'DELETE', headers: auth(owner.token) });
  await json(`/v1/extensions/${EXT}s`, { method: 'DELETE', headers: auth(stranger.token) });
});

console.log(`\n  Results: ${passed} passed, ${failed} failed out of ${passed + failed}`);
if (failed > 0) process.exit(1);
