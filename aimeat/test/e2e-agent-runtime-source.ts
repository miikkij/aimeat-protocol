// E2E: a code-backed agent can carry a run mode, and can say what code runs it.
//
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=agent-runtime-source
//
// WHY BOTH ARE HERE. crewaimeat measured, on a real 68-agent fleet, that `run_mode` was null on
// every one and that a Python crew could never carry it. Half of that turned out to be true in a
// way nobody had named: the ROUTE never needed a definition, but there was no door an AGENT could
// reach — `mode` had a tool on all three surfaces and `run_mode` had none, so an owner in a browser
// was the only party who could set it. The other half is that a code-backed run could not say what
// it was: a JSON crew's definition is versioned on this node, and a Python crew's is not here at
// all, so "what was running when this ran" had no answer.
//
// The refusals matter as much as the writes. Both fields are same-owner gated, and both are
// DECLARED rather than enforced — so what must be proven is that the node records them, serves them
// back, and refuses another owner.
//
// @version-history
//   2026-12-23 — 8b: every field the agent page shows is read on the owner's row, and none of it on
//     the public profile.
//   2026-12-15 — Rule 2b: the agent's self-set run mode, the reported and cleared runtime source,
//     and each refusal are read on the owner's GET /v1/agents row.

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { registerOwner } from './helpers/owner-login.js';

ed.hashes.sha512 = (m: Uint8Array) =>
  new Uint8Array(createHash('sha512').update(m).digest());

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

let passed = 0;
let failed = 0;

/** Rule 2b: the code-backed agent's row on the owner's GET /v1/agents. */
async function storedRow(): Promise<any> {
  const { body } = await json('/v1/agents', { headers: { Authorization: `Bearer ${tokA}` } });
  return body.data.agents.find((a: any) => a.gaii === codeBacked);
}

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
async function signMsg(privB64: string, message: string): Promise<string> {
  const sig = await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privB64, 'base64'));
  return Buffer.from(sig).toString('base64');
}
async function getToken(gaii: string, priv: string): Promise<string> {
  const ts = new Date().toISOString();
  const message = gaii + ts;
  const signature = await signMsg(priv, message);
  const payload = { gaii, timestamp: ts, signature };
  const { body } = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify(payload) });
  assert(body.ok === true, `token: ${JSON.stringify(body.error)}`);
  return body.data.token;
}

const stamp = Date.now();
const ownerA = `rsa${stamp}`;
const ownerB = `rsb${stamp}`;
let tokA = '';
let tokB = '';
let codeBacked = '';       // an agent with no crew definition — the case that was said to be locked out
let codeBackedTok = '';
let othersAgent = '';

console.log('\n=== AIMEAT: run mode and runtime source on a code-backed agent ===\n');

console.log('Setup');
await test('Two owners and their agents', async () => {
  tokA = (await registerOwner(BASE, ownerA)).token;
  tokB = (await registerOwner(BASE, ownerB)).token;

  // Deliberately NO crew definition and no run_mode: this is `web-researcher` and its 57 siblings.
  const mk = await json('/v1/agents', {
    method: 'POST', headers: { Authorization: `Bearer ${tokA}` },
    body: JSON.stringify({ name: 'webresearcher', owner: ownerA, capabilities: ['memory'], scopes: ['*'] }),
  });
  assert(mk.status === 201, `agent: ${JSON.stringify(mk.body)}`);
  codeBacked = mk.body.data.agent.gaii;
  codeBackedTok = await getToken(codeBacked, mk.body.data.private_key);

  const other = await json('/v1/agents', {
    method: 'POST', headers: { Authorization: `Bearer ${tokB}` },
    body: JSON.stringify({ name: 'stranger', owner: ownerB, capabilities: ['memory'], scopes: ['*'] }),
  });
  othersAgent = other.body.data.agent.gaii;
});

console.log('\nRun mode on an agent with no definition');

await test('1. It starts null — which is not the same as spawn', async () => {
  const { body } = await json('/v1/agents', { headers: { Authorization: `Bearer ${tokA}` } });
  const row = body.data.agents.find((a: any) => a.gaii === codeBacked);
  assert(!!row, 'the agent is listed');
  assert(row.run_mode === null, `run_mode starts null, got ${JSON.stringify(row.run_mode)}`);
});

await test('2. The owner can set it, and the agent then appears on the spawner roster', async () => {
  const set = await json(`/v1/agents/webresearcher/run-mode`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${tokA}` }, body: JSON.stringify({ run_mode: 'spawn' }),
  });
  assert(set.status === 200, `set: ${set.status} ${JSON.stringify(set.body)}`);
  assert(set.body.data.run_mode === 'spawn', `echoed: ${set.body.data.run_mode}`);
  // The roster is the whole point: without this the fleet is outside the spawn path however it is written.
  const roster = await json('/v1/agents?run_mode=spawn', { headers: { Authorization: `Bearer ${tokA}` } });
  assert(roster.body.data.agents.some((a: any) => a.gaii === codeBacked),
    'the agent is on the ?run_mode=spawn roster');
});

await test('3. The AGENT can set its own — the door that did not exist', async () => {
  // This is the half that was actually missing. `mode` had a tool on all three surfaces and this
  // had none, so a fleet runtime could not put its own agents on the roster.
  const set = await json(`/v1/agents/webresearcher/run-mode`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${codeBackedTok}` }, body: JSON.stringify({ run_mode: 'resident' }),
  });
  assert(set.status === 200, `agent self-set: ${set.status} ${JSON.stringify(set.body)}`);
  assert(set.body.data.run_mode === 'resident', `echoed: ${set.body.data.run_mode}`);
  assert((await storedRow())?.run_mode === 'resident', 'the self-set run mode does not read back');
});

await test('4. Another owner is refused', async () => {
  const denied = await json(`/v1/agents/${encodeURIComponent(codeBacked)}/run-mode`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${tokB}` }, body: JSON.stringify({ run_mode: 'spawn' }),
  });
  assert(denied.status === 403 || denied.status === 404, `cross-owner set must be refused, got ${denied.status}`);
  assert((await storedRow())?.run_mode === 'resident', 'a refused cross-owner set changed the run mode');
});

await test('5. A value that is neither is refused', async () => {
  const bad = await json(`/v1/agents/webresearcher/run-mode`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${tokA}` }, body: JSON.stringify({ run_mode: 'sometimes' }),
  });
  assert(bad.status === 400, `expected 400, got ${bad.status}`);
});

// A DOOR YOU CAN ENTER AND NOT LEAVE. crewaimeat-dev set `spawn` on a test agent on 2026-09-03 and
// could not undo it: the enum was the two values, so "nobody has said" was reachable only by never
// having said anything. That makes a mistaken `spawn` permanent, and the spawner's roster then
// carries an agent nobody meant to put there — on an account where 302 of 312 were deliberately
// left null precisely so a spawner would leave them alone.
await test('5b. null takes it back to nobody-has-said, and off the roster', async () => {
  const cleared = await json(`/v1/agents/webresearcher/run-mode`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${tokA}` }, body: JSON.stringify({ run_mode: null }),
  });
  assert(cleared.status === 200, `clearing: ${cleared.status} ${JSON.stringify(cleared.body)}`);
  assert(cleared.body.data.run_mode === null, `echoed: ${JSON.stringify(cleared.body.data.run_mode)}`);

  // The roster is the thing that matters: cleared means a spawner stops seeing it.
  const roster = await json('/v1/agents?run_mode=spawn', { headers: { Authorization: `Bearer ${tokA}` } });
  const names = (roster.body.data.agents ?? []).map((x: { name: string }) => x.name);
  assert(!names.includes('webresearcher'), `a cleared agent is off the roster, got ${JSON.stringify(names)}`);

  // ...and it is reachable again, so all three states connect to all three.
  const back = await json(`/v1/agents/webresearcher/run-mode`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${tokA}` }, body: JSON.stringify({ run_mode: 'spawn' }),
  });
  assert(back.body.data.run_mode === 'spawn', `back to spawn: ${JSON.stringify(back.body.data.run_mode)}`);
});

// AN ABSENT FIELD IS NOT A CLEAR. `{}` is a caller that forgot the key, and wiping a setting for
// that reason is a write nobody can see coming — the distinction the service makes between `null`
// and `undefined`, asserted rather than assumed.
await test('5c. An empty body changes nothing', async () => {
  const empty = await json(`/v1/agents/webresearcher/run-mode`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${tokA}` }, body: JSON.stringify({}),
  });
  assert(empty.status === 400, `an absent run_mode is refused, not treated as a clear; got ${empty.status}`);

  const still = await json('/v1/agents?include=stats', { headers: { Authorization: `Bearer ${tokA}` } });
  const row = (still.body.data.agents ?? []).find((x: { name: string }) => x.name === 'webresearcher');
  assert(row.run_mode === 'spawn', `the value stands after an empty body, got ${JSON.stringify(row.run_mode)}`);
});

console.log('\nWhat was running when this ran');

await test('6. A Python crew can say what backs it, in the shape crewaimeat proposed', async () => {
  const src = {
    kind: 'python',
    file: 'crews/web_researcher_crew.py',
    sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    commit: '9f2c1ab',
    runtime: 'crewaimeat 0.7.0',
  };
  const set = await json(`/v1/agents/webresearcher/runtime-source`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${codeBackedTok}` }, body: JSON.stringify({ runtime_source: src }),
  });
  assert(set.status === 200, `report: ${set.status} ${JSON.stringify(set.body)}`);
  const got = set.body.data.runtime_source;
  for (const [k, v] of Object.entries(src)) assert(got[k] === v, `${k}: ${got[k]}`);
  // The one field that is the NODE's, and the reason the record is worth anything.
  assert(typeof got.reportedAt === 'string' && got.reportedAt.length > 0, `reportedAt stamped: ${got.reportedAt}`);
});

await test('7. It is served back on the agent listing', async () => {
  const { body } = await json('/v1/agents', { headers: { Authorization: `Bearer ${tokA}` } });
  const row = body.data.agents.find((a: any) => a.gaii === codeBacked);
  assert(row.runtime_source?.kind === 'python', `kind: ${JSON.stringify(row.runtime_source)}`);
  assert(row.runtime_source?.file === 'crews/web_researcher_crew.py', `file: ${row.runtime_source?.file}`);
});

await test('8. A JSON crew answers the same question with a revision', async () => {
  const set = await json(`/v1/agents/webresearcher/runtime-source`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${tokA}` },
    body: JSON.stringify({ runtime_source: { kind: 'crew-def', definition_revision: 7 } }),
  });
  assert(set.status === 200, `report: ${set.status}`);
  assert(set.body.data.runtime_source.definitionRevision === 7, `revision: ${JSON.stringify(set.body.data.runtime_source)}`);
  // Replacing it drops the previous claim rather than merging — a half-old report is worse than none.
  assert(set.body.data.runtime_source.file === undefined, 'the previous file is gone, not merged');
  const stored = (await storedRow())?.runtime_source;
  assert(stored?.definitionRevision === 7 && stored?.file === undefined, `stored: ${JSON.stringify(stored)}`);
});

// The agent page draws its Code version line from the owner's row, so every field it shows is read
// there; and a visitor's page must have nothing to draw it from.
await test('8b. A full crew-def report reads back on the owner\'s row, and a visitor gets none of it', async () => {
  const src = {
    kind: 'crew-def', commit: '071c558cff41da5af5d462f064613a9114b61004',
    runtime: 'crewaimeat 0.10.1', definition_revision: 1, llm: 'node',
  };
  const set = await json(`/v1/agents/webresearcher/runtime-source`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${codeBackedTok}` }, body: JSON.stringify({ runtime_source: src }),
  });
  assert(set.status === 200, `report: ${set.status} ${JSON.stringify(set.body)}`);
  const stored = (await storedRow())?.runtime_source;
  assert(stored?.commit === src.commit && stored?.runtime === src.runtime && stored?.llm === 'node'
    && stored?.definitionRevision === 1 && !Number.isNaN(Date.parse(stored?.reportedAt)), `stored: ${JSON.stringify(stored)}`);
  assert(stored.file === undefined && stored.sha256 === undefined, `a crew-def has no file: ${JSON.stringify(stored)}`);

  const visitor = await json(`/v1/agents/${encodeURIComponent(codeBacked)}`);
  assert(visitor.status === 200, `the public profile answers: ${visitor.status}`);
  assert(!JSON.stringify(visitor.body).includes(src.commit) && !JSON.stringify(visitor.body).includes('runtime_source'),
    'the public profile carries what code the agent runs');
});

await test('9. null clears it', async () => {
  const cleared = await json(`/v1/agents/webresearcher/runtime-source`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${tokA}` }, body: JSON.stringify({ runtime_source: null }),
  });
  assert(cleared.status === 200, `clear: ${cleared.status}`);
  assert(cleared.body.data.runtime_source === null, `cleared: ${JSON.stringify(cleared.body.data.runtime_source)}`);
  assert((await storedRow())?.runtime_source == null, 'the cleared source still reads');
});

await test('10. Something with no kind is refused', async () => {
  const bad = await json(`/v1/agents/webresearcher/runtime-source`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${tokA}` }, body: JSON.stringify({ runtime_source: { file: 'x.py' } }),
  });
  assert(bad.status === 400, `expected 400, got ${bad.status}`);
  assert((await storedRow())?.runtime_source == null, 'a refused source was stored');
});

await test('11. Another owner cannot report on your agent', async () => {
  const denied = await json(`/v1/agents/${encodeURIComponent(codeBacked)}/runtime-source`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${tokB}` },
    body: JSON.stringify({ runtime_source: { kind: 'python', file: 'evil.py' } }),
  });
  assert(denied.status === 403 || denied.status === 404, `cross-owner report must be refused, got ${denied.status}`);
  assert(othersAgent !== codeBacked, 'the two owners really do have different agents');
  assert((await storedRow())?.runtime_source == null, 'a refused cross-owner report was stored');
});

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total\n`);
process.exit(failed > 0 ? 1 : 0);
