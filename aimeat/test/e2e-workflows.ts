/**
 * @file e2e-workflows.ts
 * @description E2E for Agent Workflows (Phase 4). Covers: save-time validation (offer-without-
 *   signals rejected, cyclic graph rejected), the derived blueprint, a signals-only run against
 *   existing memory (all-RED → partial, all-GREEN → done), and a full-live run advancing across two
 *   steps via simulated task completion (the onTaskTerminal hook). Run:
 *   cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=workflows
 * @version-history
 *   2026-11-15 — Audit M189: the memory.write trigger test asserts a fetch task was dispatched, with
 *     no status fallback. Audit L126: the inline signals-only verdicts are exact and match the run record.
 *   2026-11-14 — The finish notifications are read in the recipient's own words (notiftext), which
 *     notify() now stores: the setup no longer matched production, where the bell showed those words.
 *   2026-10-20 — Three cases from the October security audit. "Run as me" on a refusal whose
 *     definition was saved again by another principal answers 409 DEFINITION_CHANGED and starts
 *     nothing, while an untouched refused run still runs as the owner. GET /:id/preflight by
 *     workflow:read alone is refused 403 SCOPE_DENIED naming memory:read, memory:read-as-owner and
 *     ai:use, and the stub provider counts no call, while a caller holding the words gets the
 *     answer. A run's observed values are served only to a caller that reads the owner's records as
 *     the owner; everyone else keeps the step states and gets the values withheld
 *     (wf-run-as-owner-not-bound-to-refused-snapshot, wf-preflight-skips-step-authority).
 *   2026-10-20 — A step that reads the owner's records costs memory:read-as-owner as well: an agent
 *     with workflow:read, workflow:write and memory:read is refused the save and the signals-only
 *     check with 403 SCOPE_DENIED naming that word, and the same agent holding it passes. Every
 *     agent in this suite that saves or starts a reading workflow was given the word, which is the
 *     setup moving with the rule (secaudit 2026-10, wf-step-read-skips-read-as-owner).
 *   2026-10-18 — An agent holding every word the steps cost but not workflow:write is refused POST
 *     /v1/workflows/:id/run with 403 SCOPE_DENIED and no run starts; red with requireScope('workflow:write')
 *     removed from the route (wish-kolme-puuttuvaa-kieltotesti-maksuosoite-ty-nkulun-ajo-ja-kyv).
 *   2026-10-16 — The improve prompt refuses a principal without workflow:read and the chat prompt one without agent:read and memory:read; another owner reaches neither this owner's workflow nor offers (QA audit P3-03).
 *   v1.0.0 — 2026-06-13 — Initial Phase 4 coverage.
 *   v1.1.0 — 2026-06-15 — notify_on_finish: opt-in gate + success/failure finish-notification coverage.
 *   v1.2.0 — 2026-07-05 — resume: downstream re-gates on its own required_to_function (input present →
 *     runs; input absent → input-red) instead of blanket-skip on a failed parent. (The watchdog's
 *     re-check + sliding no-progress timeout are unit-covered — not black-box-able under the 60s sweep.)
 *   v1.3.0 — 2026-07-05 — Re-run freshness: built-in {run}/{date} vars (save undeclared + resolve at
 *     run) and the fresh flag (a prior run's output keys are deleted once at run start), incl. the
 *     no-clobber guard: an earlier step's output survives a later step that shares its output glob.
 *   v1.4.0 — 2026-07-06 — skip_done: a fully-done re-run greens every step with no crew dispatch; with
 *     one output cleared, only that step re-runs (continue-from / re-run-one-step).
 *   v1.5.0 — 2026-08-30 — A check is not a run: the run list and the health leave signals-only out
 *     unless asked; GET /:id/preflight; the three workflow prompts for a person's own AI.
 *   v1.6.0 — 2026-08-30 — An ai step's input_keys is held to the same undeclared-var check as its
 *     three siblings, with the declared-var save as the positive control.
 *   v1.7.0 — 2026-09-24 — A step does not write, or send out, a key the node reads and trusts:
 *     refused at save for a key written out, and at start for a key a variable builds.
 *   v1.8.0 — 2026-09-24 — A step costs the word its own door costs, at save and at start, for the
 *     principal that saves or starts it; the owner in person passes. An ecosystem step reaches only
 *     the owner's own connected app.
 *   v1.9.0 — 2026-09-25 — The per-run cost cap is maxCostUsd: a run stops before its next ai step once
 *     its own ai steps have spent the cap, and says so (the cost comes from a stub provider on a free
 *     port). costCapMorsels still saves and the answer says it did nothing, on REST and MCP.
 *   v1.10.0 — 2026-09-25 — A run the trigger starts answers to whoever saved the workflow: an agent
 *     that lost a word is refused, one record and one notification with "Run as me" and "Approve
 *     again"; the owner's own save is unaffected.
 *   v1.11.0 — 2026-09-25 — An agent step costs work:request for a workflow saved from 2026-09-25 on,
 *     at save, at a run and at the trigger; one saved before keeps running without it.
 *   v1.12.0 — 2026-09-26 — The refusal's two buttons carry their own locale keys, so the bell and the
 *     Notifications page say them in the reader's language.
 *   v1.13.0 — 2026-09-26 — A6-11: what the node's model spends judging an llm signal counts toward
 *     maxCostUsd, and past the cap the judge is not asked. Failed on the code before the fix: the
 *     judged run ended `done` with both ai steps run.
 *   v1.14.0 — 2026-09-26 — Two ai steps in one pass under maxCostUsd: each holds what it is expected
 *     to cost before it starts, so a pair that would pass the cap does not both start, a pair that
 *     fits still starts together, and a step that does not fit beside a running one waits for it.
 *   v1.15.0 — 2026-09-26 — A model call keeps its hold until it answers, also after the watchdog has
 *     moved its step on, and a step waiting for room starts only after that answer. A call's hold is
 *     read from the step's openCalls. This case waits for the watchdog's pass, up to a minute.
 *   v1.16.0 — 2026-09-26 — While an ai step's call is open, the watchdog's pass leaves the step to the
 *     answer although its result key already holds the run before's value, and the step takes its
 *     own call's answer (secaudit 2026-09, R4).
 *   v1.17.0 -- 2026-10-12 -- The 4.0.0 sweep. The credential test plants the owner's AI key through
 *     PUT /v1/ai/providers/:id/key and probes the record it lands in; on 3.x the legacy record
 *     openrouter.apikey is probed as well. The cost tests forget the stub through
 *     DELETE /v1/ai/providers/custom instead of DELETE /v1/openrouter/settings (410 on 4.0.0).
 *     "costCapMorsels still saves" asks the node its release: on 3.x the warning as before, on 4.0.0
 *     400 WORKFLOW_INVALID naming maxCostUsd on REST and an error over MCP, with nothing written.
 *   2026-10-15 — GET /:id/preflight of a missing workflow is 404 NOT_FOUND, and aimeat_workflow_run in
 *     signals-only mode answers the status and each step's verdict (feature-list audit #87).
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
function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

async function json(path: string, opts: RequestInit = {}, retries = 5): Promise<{ status: number; body: any }> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    if (res.status === 429 && attempt < retries) { await sleep(2000); continue; }
    return { status: res.status, body };
  }
  throw new Error('unreachable');
}

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { registerOwner } from './helpers/owner-login.js';
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

async function getToken(ownerOrGaii: string, privKey: string, isAgent: boolean): Promise<string> {
  const timestamp = new Date().toISOString();
  assert(isAgent, 'getToken signs in agents only; an owner signs in with ownerSignIn/registerOwner (helpers/owner-login.ts)');
  const message = ownerOrGaii + timestamp;
  const sig = Buffer.from(await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privKey, 'base64'))).toString('base64');
  const payload = { gaii: ownerOrGaii, timestamp, signature: sig };
  const { body } = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify(payload) });
  assert(body.ok === true, `token: ${JSON.stringify(body.error)}`);
  return body.data.token;
}

import { startFakeAiProvider, chatJson } from './helpers/fake-ai-provider.js';
import { removedOn } from './helpers/node-release.js';
import { AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN } from '../src/config-ai-models.js';
import { COST_CAP_MORSELS_REMOVED_IN } from '../src/services/workflow/store.js';

function parseSSE(text: string): any[] {
  const out: any[] = [];
  const NL = String.fromCharCode(10);
  for (const evt of text.split(NL + NL)) {
    let data = '';
    for (const line of evt.trim().split(NL)) if (line.startsWith('data: ')) data += line.slice(6);
    if (data) { try { out.push(JSON.parse(data)); } catch { /* not a JSON frame */ } }
  }
  return out;
}

/** One MCP tool call on a fresh session: what an owner's own AI sees when it calls the tool. */
async function mcpCall(token: string, name: string, args: Record<string, unknown>): Promise<{ raw: string; isError: boolean }> {
  let sessionId = '';
  let id = 1;
  const rpc = async (method: string, params: Record<string, unknown>) => {
    const res = await fetch(`${BASE}/v1/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${token}`,
        ...(sessionId ? { 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-03-26' } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: id++, method, params }),
    });
    const sid = res.headers.get('mcp-session-id');
    if (sid) sessionId = sid;
    const ct = res.headers.get('content-type') ?? '';
    if (ct.includes('text/event-stream')) return parseSSE(await res.text())[0] ?? {};
    return await res.json() as any;
  };
  await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'Workflows E2E', version: '1.0.0' } });
  const out = await rpc('tools/call', { name, arguments: args });
  return { raw: out?.result?.content?.[0]?.text ?? JSON.stringify(out?.error ?? out), isError: !!out?.result?.isError };
}

const ownerName = `wfowner${Date.now()}`;
const agentName = 'wf-bot';
let ownerToken = '';
let auth = {};

/**
 * Forget the provider the cost tests aim at the stub: the owner's settings record becomes their
 * provider `custom` on the first read, and removing that provider resets the record's address
 * (DELETE /v1/ai/providers/:id, services/ai/provider-store.ts). It replaces DELETE
 * /v1/openrouter/settings, which node 4.0.0 answers 410.
 */
async function forgetStubProvider(): Promise<void> {
  await json('/v1/ai/providers/custom', { method: 'DELETE', headers: auth });
}

/** A fresh agent of this owner holding exactly `scopes`: a token's words are fixed when it is minted. */
async function mintAgent(name: string, scopes: string[]): Promise<{ token: string; gaii: string; headers: Record<string, string> }> {
  const reg = await json('/v1/agents', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ name, owner: ownerName, capabilities: ['memory'], scopes }),
  });
  assert(reg.status === 201, `create ${name}: ${reg.status} ${JSON.stringify(reg.body)}`);
  const token = await getToken(reg.body.data.agent.gaii, reg.body.data.private_key, true);
  return { token, gaii: reg.body.data.agent.gaii as string, headers: { Authorization: `Bearer ${token}` } };
}

/** Poll a run until it is no longer running or waiting on a step, and return it as the door serves it. */
async function waitForRunEnd(id: string, runId: string, ms = 10_000): Promise<any> {
  const until = Date.now() + ms;
  for (;;) {
    const r = await json(`/v1/workflows/${id}/runs/${runId}`, { headers: auth });
    const status = r.body.data?.status;
    if ((status && status !== 'running' && status !== 'waiting-step') || Date.now() > until) return r.body.data;
    await sleep(250);
  }
}

async function writeMem(key: string, value: string) {
  const { status, body } = await json('/v1/memory', { method: 'POST', headers: auth, body: JSON.stringify({ key, value, visibility: 'private' }) });
  assert(status === 200 || status === 201, `writeMem ${key}: ${status} ${JSON.stringify(body)}`);
}

// A 2-step workflow: fetch → write. fetch produces news.raw; write consumes it, produces news.article.
const FETCH_OFFER = {
  id: 'fetch', title: 'Fetch', ask: 'fetch the raw news',
  deliverable: { format: 'document', location: { key: 'news.raw' } },
  required_to_function: { kind: 'deterministic', key: 'config.enabled', op: 'exists' },
  success_signal: { kind: 'deterministic', key: 'news.raw', op: 'nonempty' },
};
const WRITE_OFFER = {
  id: 'write', title: 'Write', ask: 'write the article from the raw news',
  deliverable: { format: 'document', location: { key: 'news.article' } },
  required_to_function: { kind: 'deterministic', key: 'news.raw', op: 'nonempty' },
  success_signal: { kind: 'deterministic', key: 'news.article', op: 'nonempty' },
};
// An offer whose success_signal checks a key that is never produced → reliably output-RED.
const SRCFAIL_OFFER = {
  id: 'srcfail', title: 'Srcfail', ask: 'produce the impossible key',
  deliverable: { format: 'document', location: { key: 'absent.out' } },
  required_to_function: { kind: 'deterministic', key: 'config.enabled', op: 'exists' },
  success_signal: { kind: 'deterministic', key: 'absent.out', op: 'nonempty' },
};
const FAILWF = {
  title: { en_US: 'Fail pipeline' }, description: { en_US: 'gen (always RED) → use (skipped)' },
  trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
  steps: [
    { id: 'gen', agent: agentName, offer: 'srcfail', description: { en_US: 'Gen' }, required_to_function: 'none', timeout_min: 10 },
    { id: 'use', agent: agentName, offer: 'write', after: ['gen'], description: { en_US: 'Use' }, timeout_min: 10 },
  ],
};
// An offer whose success_signal is a json_schema requiring a `title` field — to prove ajv actually
// validates (a structurally-valid JSON missing `title` must FAIL, not silently pass).
const SCHEMA_OFFER = {
  id: 'schematic', title: 'Schematic', ask: 'produce a schema-valid doc',
  deliverable: { format: 'document', location: { key: 'demo.doc' } },
  required_to_function: { kind: 'deterministic', key: 'config.enabled', op: 'exists' },
  success_signal: { kind: 'deterministic', key: 'demo.doc', op: 'json_schema', schema: { type: 'object', required: ['title'], properties: { title: { type: 'string' } } } },
};
// Stable-key offer for the `fresh` test: its success + deliverable is a fixed key (fresh.out) that a
// prior run leaves behind, so `fresh` must delete it before the step re-runs.
const FRESH_OFFER = {
  id: 'freshgen', title: 'Freshgen', ask: 'produce fresh.out (same key every run)',
  deliverable: { format: 'document', location: { key: 'fresh.out' } },
  required_to_function: { kind: 'deterministic', key: 'config.enabled', op: 'exists' },
  success_signal: { kind: 'deterministic', key: 'fresh.out', op: 'nonempty' },
};
// Two offers whose success shares the SAME glob (g.out.*) but write disjoint keys — the sanomat shape
// (write-a/write-b/space-weather all under article.*). Under fresh, an EARLIER step's output must
// survive a LATER step running (clear happens once at run start, not per-step).
const EARLY_SHARED_OFFER = {
  id: 'early-shared', title: 'Early', ask: 'produce g.out.early',
  deliverable: { format: 'document', location: { key: 'g.out.early' } },
  required_to_function: { kind: 'deterministic', key: 'config.enabled', op: 'exists' },
  success_signal: { kind: 'deterministic', key: 'g.out.early', op: 'nonempty' },
};
const LATE_SHARED_OFFER = {
  id: 'late-shared', title: 'Late', ask: 'produce g.out.late (success spans the shared glob)',
  deliverable: { format: 'document', location: { key: 'g.out.late' } },
  required_to_function: { kind: 'deterministic', key: 'config.enabled', op: 'exists' },
  success_signal: { kind: 'deterministic', key_glob: 'g.out.*', op: 'count_nonempty', min: 2 },
};
// Two chained offers for the skip_done test (dedicated sd.* keys so other tests don't perturb them).
const SD_FETCH_OFFER = {
  id: 'sd-fetch', title: 'SD fetch', ask: 'produce sd.raw',
  deliverable: { format: 'document', location: { key: 'sd.raw' } },
  required_to_function: { kind: 'deterministic', key: 'config.enabled', op: 'exists' },
  success_signal: { kind: 'deterministic', key: 'sd.raw', op: 'nonempty' },
};
const SD_WRITE_OFFER = {
  id: 'sd-write', title: 'SD write', ask: 'produce sd.article from sd.raw',
  deliverable: { format: 'document', location: { key: 'sd.article' } },
  required_to_function: { kind: 'deterministic', key: 'sd.raw', op: 'nonempty' },
  success_signal: { kind: 'deterministic', key: 'sd.article', op: 'nonempty' },
};
// Unique key never written in the real namespace — to prove full-sandbox reads the prefixed copy.
const SBX_OFFER = {
  id: 'sbx', title: 'Sandbox', ask: 'produce sbx.out',
  deliverable: { format: 'document', location: { key: 'sbx.out' } },
  required_to_function: { kind: 'deterministic', key: 'config.enabled', op: 'exists' },
  success_signal: { kind: 'deterministic', key: 'sbx.out', op: 'nonempty' },
};
// Offer whose success_signal spans keys produced by ANOTHER agent (owner + public visibility) —
// to prove the evaluator reads OWNER-SCOPE (owner GHII + all agents), not the owner keyspace alone.
const CROSSREAD_OFFER = {
  id: 'crossread', title: 'Crossread', ask: 'check another agent\'s output',
  deliverable: { format: 'document', location: { key: 't.crossread.done' } },
  required_to_function: { kind: 'deterministic', key: 'config.enabled', op: 'exists' },
  success_signal: { all: [
    { kind: 'deterministic', key_glob: 't.crossread.out.*', op: 'count_nonempty', min: 12 },
    { kind: 'deterministic', key: 't.crossread.pub', op: 'nonempty' },
  ] },
};
const WORKFLOW = {
  title: { en_US: 'News pipeline' }, description: { en_US: 'fetch → write' },
  trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
  steps: [
    { id: 'fetch', agent: agentName, offer: 'fetch', description: { en_US: 'Fetch' }, required_to_function: 'none', timeout_min: 10 },
    { id: 'write', agent: agentName, offer: 'write', after: ['fetch'], description: { en_US: 'Write' }, timeout_min: 10 },
  ],
};

async function run() {
  console.log('\n=== AIMEAT Agent Workflows E2E ===\n');

  await test('Register owner', async () => {
    ownerToken = (await registerOwner(BASE, ownerName)).token;
    auth = { Authorization: `Bearer ${ownerToken}` };
  });

  await test('Register agent', async () => {
    const { status, body } = await json('/v1/agents', { method: 'POST', headers: auth, body: JSON.stringify({ name: agentName, owner: ownerName, capabilities: ['memory'] }) });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
  });

  await test('Publish offers with workflow signals', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/offers`, { method: 'PUT', headers: auth, body: JSON.stringify({ offers: [FETCH_OFFER, WRITE_OFFER, SRCFAIL_OFFER, SCHEMA_OFFER, FRESH_OFFER, EARLY_SHARED_OFFER, LATE_SHARED_OFFER, SD_FETCH_OFFER, SD_WRITE_OFFER, SBX_OFFER, CROSSREAD_OFFER] }) });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  });

  await test('Register the workflow-inspector agent', async () => {
    const { status, body } = await json('/v1/agents', { method: 'POST', headers: auth, body: JSON.stringify({ name: 'workflow-inspector', owner: ownerName, capabilities: ['memory'] }) });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
  });

  // ── save-time validation ──
  await test('PUT rejects a step whose offer is not published', async () => {
    const bad = { ...WORKFLOW, steps: [{ id: 's', agent: agentName, offer: 'ghost', description: { en_US: 'x' }, required_to_function: 'none', timeout_min: 5 }] };
    const { status, body } = await json('/v1/workflows/bad-offer', { method: 'PUT', headers: auth, body: JSON.stringify(bad) });
    assert(status === 400, `expected 400, got ${status}`);
    assert(body.error?.code === 'WORKFLOW_INVALID', `expected WORKFLOW_INVALID, got ${body.error?.code}`);
  });

  await test('PUT rejects a dependency cycle', async () => {
    const cyclic = { ...WORKFLOW, steps: [
      { id: 'a', agent: agentName, offer: 'fetch', after: ['b'], description: { en_US: 'a' }, required_to_function: 'none', timeout_min: 5 },
      { id: 'b', agent: agentName, offer: 'write', after: ['a'], description: { en_US: 'b' }, timeout_min: 5 },
    ] };
    const { status, body } = await json('/v1/workflows/cyclic', { method: 'PUT', headers: auth, body: JSON.stringify(cyclic) });
    assert(status === 400, `expected 400, got ${status}`);
    assert(JSON.stringify(body.error?.details?.errors ?? []).includes('cycle'), `expected a cycle error, got ${JSON.stringify(body.error?.details)}`);
  });

  await test('PUT a valid workflow succeeds', async () => {
    const { status, body } = await json('/v1/workflows/news', { method: 'PUT', headers: auth, body: JSON.stringify(WORKFLOW) });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.id === 'news', 'id is news');
  });

  await test('GET blueprint derives nodes + edges from offers', async () => {
    const { status, body } = await json('/v1/workflows/news/blueprint', { headers: auth });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.nodes.length === 2, `expected 2 nodes, got ${body.data.nodes.length}`);
    assert(body.data.edges.some((e: any) => e.from === 'fetch' && e.to === 'write'), 'edge fetch→write present');
    const write = body.data.nodes.find((n: any) => n.stepId === 'write');
    assert(write.reads.includes('news.raw'), 'write reads news.raw');
    assert(write.writes.includes('news.article'), 'write writes news.article');
  });

  // ── signals-only ──
  await test('signals-only with empty memory → partial (output-red + input-red)', async () => {
    const { status, body } = await json('/v1/workflows/news/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'signals-only' }) });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const runId = body.data.runId;
    const { body: r } = await json(`/v1/workflows/news/runs/${runId}`, { headers: auth });
    assert(r.data.status === 'partial', `expected partial, got ${r.data.status}`);
    assert(r.data.steps.fetch.state === 'output-red', `fetch should be output-red, got ${r.data.steps.fetch.state}`);
    assert(r.data.steps.write.state === 'input-red', `write should be input-red, got ${r.data.steps.write.state}`);
  });

  await test('signals-only returns the verdicts INLINE, which is what it is advertised as', async () => {
    // The tool catalog calls this mode "an instant health check — returns each step's verdict
    // inline", and the node's MCP surface did. This route returned `{ runId, mode }`, so a caller
    // got a receipt and had to fetch the run separately to learn anything — which is precisely what
    // every other test in this file has to do above and below. The connector is a thin proxy over
    // this route, so a crew pre-flighting a pipeline saw the empty version and had to invent a
    // two-call workaround (reported 2026-08-01).
    const { status, body } = await json('/v1/workflows/news/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'signals-only' }) });
    assert(status === 200, `status ${status}`);
    const d = body.data;
    assert(!!d.steps, `no step verdicts in the run response: ${JSON.stringify(d)}`);
    assert(typeof d.status === 'string', 'the run status belongs in the same answer');
    // Memory is still empty (the next test writes it): one verdict per step is right, and it matches GET /runs/:runId.
    assert(d.steps.fetch?.state === 'output-red' && d.steps.write?.state === 'input-red', `inline verdicts: ${JSON.stringify(d.steps)}`);
    const { body: rec } = await json(`/v1/workflows/news/runs/${d.runId}`, { headers: auth });
    const recStates = Object.fromEntries(Object.entries(rec.data.steps).map(([k, s]: [string, any]) => [k, s.state]));
    assert(JSON.stringify(Object.fromEntries(Object.entries(d.steps).map(([k, s]: [string, any]) => [k, s.state]))) === JSON.stringify(recStates) && d.status === rec.data.status, `inline ${d.status} ${JSON.stringify(d.steps)} vs run record ${rec.data.status} ${JSON.stringify(recStates)}`);
    // The resolved vars: where <run-date> became a concrete date. A pre-flight check cannot see
    // this any other way, and a wrong date here is the difference between a run that publishes and
    // one that greens every step against yesterday's output.
    assert(!!d.vars && typeof d.vars.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.vars.date),
      `the resolved vars must come back so a caller can see the run date: ${JSON.stringify(d.vars)}`);
    assert(d.vars.run === d.runId, 'vars.run identifies the run the verdicts belong to');
  });

  await test('signals-only after writing both keys → done (all green)', async () => {
    await writeMem('news.raw', 'raw headlines here');
    await writeMem('news.article', 'the finished article');
    const { body } = await json('/v1/workflows/news/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'signals-only' }) });
    const runId = body.data.runId;
    const { body: r } = await json(`/v1/workflows/news/runs/${runId}`, { headers: auth });
    assert(r.data.status === 'done', `expected done, got ${r.data.status}`);
    assert(r.data.steps.fetch.state === 'green' && r.data.steps.write.state === 'green', 'both green');
  });

  // ── full-live: dispatch + advance via simulated task completion ──
  await test('full-live happy path advances fetch→write to done', async () => {
    // Reset the produced keys so the run starts from a clean state.
    await json('/v1/memory/news.raw', { method: 'DELETE', headers: auth });
    await json('/v1/memory/news.article', { method: 'DELETE', headers: auth });

    const { status, body } = await json('/v1/workflows/news/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'full' }) });
    assert(status === 200, `run start ${status}: ${JSON.stringify(body)}`);
    const runId = body.data.runId;

    // fetch was dispatched → grab its task id from the run record.
    let { body: r } = await json(`/v1/workflows/news/runs/${runId}`, { headers: auth });
    assert(r.data.status === 'waiting-step', `expected waiting-step, got ${r.data.status}`);
    const fetchTaskId = r.data.steps.fetch.taskIds?.[0];
    assert(typeof fetchTaskId === 'string', 'fetch dispatched a task');

    // The "agent" produces news.raw, then we complete its task → engine advances.
    await writeMem('news.raw', 'fresh raw news');
    const c1 = await json(`/v1/agents/${agentName}/tasks/${fetchTaskId}/complete`, { method: 'POST', headers: auth, body: JSON.stringify({ message: 'done' }) });
    assert(c1.status === 200, `complete fetch ${c1.status}: ${JSON.stringify(c1.body)}`);
    await sleep(700); // onTaskTerminal is fire-and-forget after the response

    ({ body: r } = await json(`/v1/workflows/news/runs/${runId}`, { headers: auth }));
    assert(r.data.steps.fetch.state === 'green', `fetch should be green, got ${r.data.steps.fetch.state}`);
    const writeTaskId = r.data.steps.write.taskIds?.[0];
    assert(typeof writeTaskId === 'string', `write should be dispatched after fetch green (state: ${r.data.steps.write.state})`);

    await writeMem('news.article', 'the generated article');
    const c2 = await json(`/v1/agents/${agentName}/tasks/${writeTaskId}/complete`, { method: 'POST', headers: auth, body: JSON.stringify({ message: 'done' }) });
    assert(c2.status === 200, `complete write ${c2.status}: ${JSON.stringify(c2.body)}`);
    await sleep(700);

    ({ body: r } = await json(`/v1/workflows/news/runs/${runId}`, { headers: auth }));
    assert(r.data.status === 'done', `expected done, got ${r.data.status}`);
    assert(r.data.steps.write.state === 'green', `write should be green, got ${r.data.steps.write.state}`);
  });

  // ── failure mode: output-RED dispatches the inspector + skips the dependent subtree ──
  await test('output-RED → partial, dependent step skipped, inspector dispatched', async () => {
    const put = await json('/v1/workflows/failwf', { method: 'PUT', headers: auth, body: JSON.stringify(FAILWF) });
    assert(put.status === 200, `put failwf ${put.status}: ${JSON.stringify(put.body)}`);

    const { body } = await json('/v1/workflows/failwf/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'full' }) });
    const runId = body.data.runId;
    let { body: r } = await json(`/v1/workflows/failwf/runs/${runId}`, { headers: auth });
    const genTaskId = r.data.steps.gen.taskIds?.[0];
    assert(typeof genTaskId === 'string', 'gen dispatched a task');

    // Complete gen WITHOUT producing absent.out → its success_signal is RED.
    const c = await json(`/v1/agents/${agentName}/tasks/${genTaskId}/complete`, { method: 'POST', headers: auth, body: JSON.stringify({ message: 'done but produced nothing' }) });
    assert(c.status === 200, `complete gen ${c.status}: ${JSON.stringify(c.body)}`);
    await sleep(700);

    ({ body: r } = await json(`/v1/workflows/failwf/runs/${runId}`, { headers: auth }));
    assert(r.data.status === 'partial', `expected partial, got ${r.data.status}`);
    assert(r.data.steps.gen.state === 'output-red', `gen should be output-red, got ${r.data.steps.gen.state}`);
    assert(r.data.steps.use.state === 'skipped', `use should be skipped, got ${r.data.steps.use.state}`);
    assert(Array.isArray(r.data.inspections) && r.data.inspections.some((i: any) => i.stepId === 'gen'), `expected an inspection for gen, got ${JSON.stringify(r.data.inspections)}`);

    // The inspector agent received a task tagged workflow-inspect (NOT advancing the run).
    const { body: tasks } = await json('/v1/agents/workflow-inspector/tasks', { headers: auth });
    const list = tasks.data.tasks ?? tasks.data ?? [];
    assert(Array.isArray(list) && list.some((t: any) => (t.scope ?? []).some((s: any) => s.name === 'workflow-inspect')), 'inspector has a workflow-inspect task');
  });

  // ── event trigger: a matching owner-memory write starts a run ──
  await test('event trigger (memory.write) starts a run', async () => {
    const evtWf = {
      title: { en_US: 'Evt pipeline' }, description: { en_US: 'starts on a memory write' },
      trigger: { kind: 'event', on: 'memory.write', match: { key: 'evt.trigger' } }, vars: [], on_step_fail: 'inspect',
      steps: [{ id: 'fetch', agent: agentName, offer: 'fetch', description: { en_US: 'Fetch' }, required_to_function: 'none', timeout_min: 10 }],
    };
    const put = await json('/v1/workflows/evt-wf', { method: 'PUT', headers: auth, body: JSON.stringify(evtWf) });
    assert(put.status === 200, `put evt-wf ${put.status}: ${JSON.stringify(put.body)}`);

    const before = await json('/v1/workflows/evt-wf/runs', { headers: auth });
    assert((before.body.data.count ?? 0) === 0, 'no runs before the trigger');

    // Writing the matching owner-memory key should fire the event trigger → start a run.
    await writeMem('evt.trigger', 'go');

    // Poll (5 s) until the run dispatched fetch to a task: a run with no task started no work.
    let after = await json('/v1/workflows/evt-wf/runs', { headers: auth });
    for (const until = Date.now() + 5000; !(after.body.data.runs?.[0]?.steps?.fetch?.taskIds?.length >= 1) && Date.now() < until;) {
      await sleep(200); after = await json('/v1/workflows/evt-wf/runs', { headers: auth });
    }
    assert((after.body.data.count ?? 0) >= 1, `expected a run after the trigger, got ${after.body.data.count}`);
    assert(after.body.data.runs[0].steps.fetch.taskIds?.length >= 1, `the triggered run dispatched no task for fetch: ${JSON.stringify(after.body.data.runs[0].steps.fetch)} (run status ${after.body.data.runs[0].status})`);
  });

  // ── event trigger: ordering an offer starts a matching workflow ──
  await test('event trigger (offer.ordered) starts a run; engine dispatch does NOT re-trigger', async () => {
    const evtWf = {
      title: { en_US: 'Offer-evt' }, description: { en_US: 'starts when offer "fetch" is ordered' },
      trigger: { kind: 'event', on: 'offer.ordered', match: { offer: 'fetch' } }, vars: [], on_step_fail: 'inspect',
      steps: [{ id: 'fetch', agent: agentName, offer: 'fetch', description: { en_US: 'Fetch' }, required_to_function: 'none', timeout_min: 10 }],
    };
    const put = await json('/v1/workflows/offer-evt-wf', { method: 'PUT', headers: auth, body: JSON.stringify(evtWf) });
    assert(put.status === 200, `put offer-evt-wf ${put.status}: ${JSON.stringify(put.body)}`);

    const before = await json('/v1/workflows/offer-evt-wf/runs', { headers: auth });
    assert((before.body.data.count ?? 0) === 0, 'no runs before the order');

    // Order the "fetch" offer the way the Tarjoama Ask flow does: a task tagged with an offer_id scope.
    const order = await json(`/v1/agents/${agentName}/tasks`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({
        title: 'fetch the news', description: 'please fetch', status: 'queued',
        scope: [{ name: 'kind', value: 'offer', type: 'text' }, { name: 'offer_id', value: 'fetch', type: 'text' }],
        rules: [], verification: { user_expects: '', technical_checks: [] },
      }),
    });
    assert(order.status === 201, `order task ${order.status}: ${JSON.stringify(order.body)}`);
    await sleep(800);

    const after = await json('/v1/workflows/offer-evt-wf/runs', { headers: auth });
    assert((after.body.data.count ?? 0) === 1, `expected exactly 1 run after the order, got ${after.body.data.count}`);
    // The run dispatched its own fetch step (a task with an `offer` scope, NOT `offer_id`) — which must
    // NOT have re-triggered a second run. count === 1 proves engine dispatch doesn't loop.
  });

  // ── json_schema leaf actually validates (no false GREEN) ──
  await test('json_schema fails schema-invalid output, passes schema-valid', async () => {
    const wf = {
      title: { en_US: 'Schema wf' }, description: { en_US: 'json_schema check' },
      trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
      steps: [{ id: 'gen', agent: agentName, offer: 'schematic', description: { en_US: 'Gen' }, required_to_function: 'none', timeout_min: 10 }],
    };
    const put = await json('/v1/workflows/schema-wf', { method: 'PUT', headers: auth, body: JSON.stringify(wf) });
    assert(put.status === 200, `put schema-wf ${put.status}: ${JSON.stringify(put.body)}`);

    // structurally-valid JSON but missing the required `title` → must be output-red
    await writeMem('demo.doc', JSON.stringify({ foo: 'bar' }));
    let run = await json('/v1/workflows/schema-wf/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'signals-only' }) });
    let r = await json(`/v1/workflows/schema-wf/runs/${run.body.data.runId}`, { headers: auth });
    assert(r.body.data.steps.gen.state === 'output-red', `schema-invalid should be output-red, got ${r.body.data.steps.gen.state}`);

    // now schema-valid → green
    await writeMem('demo.doc', JSON.stringify({ title: 'hello' }));
    run = await json('/v1/workflows/schema-wf/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'signals-only' }) });
    r = await json(`/v1/workflows/schema-wf/runs/${run.body.data.runId}`, { headers: auth });
    assert(r.body.data.steps.gen.state === 'green', `schema-valid should be green, got ${r.body.data.steps.gen.state}`);
  });

  // ── retry path: a RED output with retries left goes pending (attempt++), not straight to output-red ──
  await test('output-RED with retry left → step pending + attempt incremented (not output-red)', async () => {
    const wf = {
      title: { en_US: 'Retry wf' }, description: { en_US: 'retry before escalation' },
      trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
      steps: [{ id: 'gen', agent: agentName, offer: 'srcfail', description: { en_US: 'Gen' }, required_to_function: 'none', retry: { max: 1, backoff_min: 5 }, timeout_min: 10 }],
    };
    const put = await json('/v1/workflows/retry-wf', { method: 'PUT', headers: auth, body: JSON.stringify(wf) });
    assert(put.status === 200, `put retry-wf ${put.status}: ${JSON.stringify(put.body)}`);

    const run = await json('/v1/workflows/retry-wf/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'full' }) });
    const runId = run.body.data.runId;
    let r = await json(`/v1/workflows/retry-wf/runs/${runId}`, { headers: auth });
    const taskId = r.body.data.steps.gen.taskIds?.[0];
    assert(typeof taskId === 'string', 'gen dispatched');

    // Complete the task with no output (absent.out never written) → success_signal RED, but retry is left.
    const c = await json(`/v1/agents/${agentName}/tasks/${taskId}/complete`, { method: 'POST', headers: auth, body: JSON.stringify({ message: 'nothing' }) });
    assert(c.status === 200, `complete ${c.status}`);
    await sleep(700);

    r = await json(`/v1/workflows/retry-wf/runs/${runId}`, { headers: auth });
    assert(r.body.data.steps.gen.state === 'pending', `retry should put step back to pending, got ${r.body.data.steps.gen.state}`);
    assert(r.body.data.steps.gen.attempt === 1, `attempt should be 1, got ${r.body.data.steps.gen.attempt}`);
    assert(typeof r.body.data.steps.gen.notBefore === 'string', 'a backoff notBefore is set');
    // NOTE: the timeout→timed-out transition is driven by the 60s watchdog sweep and is not
    // black-box e2e-able in <1min; it is covered by the engine's sweep logic (unit-level).
  });

  // ── resume: downstream gates on its OWN required_to_function, not parent success ──
  await test('resume: a failed parent does NOT blanket-skip — a dependent whose input is present RUNS, one whose input is absent goes input-red', async () => {
    // gen (srcfail) always goes output-red. Under resume, its dependents re-gate on their OWN input:
    //   use  — input `news.raw nonempty` is MET (we write it) → must RUN (dispatched), not skipped.
    //   use2 — input `absent.forsure exists` is UNMET → must go input-red (not run, not blanket-skipped).
    const resumeWf = {
      title: { en_US: 'Resume pipeline' }, description: { en_US: 'downstream re-gates on reality' },
      trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', resume: true,
      steps: [
        { id: 'gen', agent: agentName, offer: 'srcfail', description: { en_US: 'Gen' }, required_to_function: 'none', timeout_min: 10 },
        { id: 'use', agent: agentName, offer: 'write', after: ['gen'], description: { en_US: 'Use' }, required_to_function: { kind: 'deterministic', key: 'news.raw', op: 'nonempty' }, timeout_min: 10 },
        { id: 'use2', agent: agentName, offer: 'write', after: ['gen'], description: { en_US: 'Use2' }, required_to_function: { kind: 'deterministic', key: 'absent.forsure', op: 'exists' }, timeout_min: 10 },
      ],
    };
    const put = await json('/v1/workflows/resume-wf', { method: 'PUT', headers: auth, body: JSON.stringify(resumeWf) });
    assert(put.status === 200, `put resume-wf ${put.status}: ${JSON.stringify(put.body)}`);
    // resume flag round-trips through save.
    const def = await json('/v1/workflows/resume-wf', { headers: auth });
    assert(def.body.data.resume === true, `resume should persist as true, got ${def.body.data.resume}`);

    // use's input gate must be satisfiable when gen fails.
    await writeMem('news.raw', 'present so use can run');

    const run = await json('/v1/workflows/resume-wf/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'full' }) });
    const runId = run.body.data.runId;
    let r = await json(`/v1/workflows/resume-wf/runs/${runId}`, { headers: auth });
    const genTaskId = r.body.data.steps.gen.taskIds?.[0];
    assert(typeof genTaskId === 'string', 'gen dispatched');

    // Complete gen with no output → gen output-red. Under resume the dependents then re-gate.
    const c = await json(`/v1/agents/${agentName}/tasks/${genTaskId}/complete`, { method: 'POST', headers: auth, body: JSON.stringify({ message: 'produced nothing' }) });
    assert(c.status === 200, `complete gen ${c.status}: ${JSON.stringify(c.body)}`);
    await sleep(800);

    r = await json(`/v1/workflows/resume-wf/runs/${runId}`, { headers: auth });
    assert(r.body.data.steps.gen.state === 'output-red', `gen should be output-red, got ${r.body.data.steps.gen.state}`);
    assert(typeof r.body.data.steps.use.taskIds?.[0] === 'string' && r.body.data.steps.use.state === 'dispatched',
      `use (input present) should RUN despite gen failing, got ${r.body.data.steps.use.state}`);
    assert(r.body.data.steps.use2.state === 'input-red',
      `use2 (input absent) should be input-red, not skipped/run, got ${r.body.data.steps.use2.state}`);
  });

  // ── run-scoped keys: built-in {run}/{date} vars need no declaration + resolve at run time ──
  await test('built-in {run}/{date} template vars: save without declaring them, engine resolves them', async () => {
    const scopedWf = {
      title: { en_US: 'Run-scoped' }, description: { en_US: 'keys scoped by {date}/{run}' },
      trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
      steps: [{
        id: 'scoped', agent: agentName, offer: 'fetch', required_to_function: 'none', timeout_min: 10,
        // step-level success over a run-scoped key referencing ONLY built-in vars (no declared vars).
        success_signal: { kind: 'deterministic', key: 'scoped.{date}.{run}.done', op: 'exists' },
        description: { en_US: 'Scoped' },
      }],
    };
    const put = await json('/v1/workflows/scoped-wf', { method: 'PUT', headers: auth, body: JSON.stringify(scopedWf) });
    assert(put.status === 200, `built-in vars should save undeclared, got ${put.status}: ${JSON.stringify(put.body)}`);

    // A NON-built-in undeclared var must still be rejected.
    const bogus = { ...scopedWf, steps: [{ ...scopedWf.steps[0], success_signal: { kind: 'deterministic', key: 'x.{bogus}.y', op: 'exists' } }] };
    const bad = await json('/v1/workflows/scoped-bad', { method: 'PUT', headers: auth, body: JSON.stringify(bogus) });
    assert(bad.status === 400, `an undeclared non-built-in var should be rejected, got ${bad.status}`);

    // Run it: the engine fills {run} = runId and {date} = today into run.vars.
    const run = await json('/v1/workflows/scoped-wf/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'signals-only' }) });
    const runId = run.body.data.runId;
    const r = await json(`/v1/workflows/scoped-wf/runs/${runId}`, { headers: auth });
    assert(r.body.data.vars.run === runId, `run.vars.run should equal the runId, got ${r.body.data.vars.run}`);
    assert(/^\d{4}-\d{2}-\d{2}$/.test(r.body.data.vars.date || ''), `run.vars.date should be YYYY-MM-DD, got ${r.body.data.vars.date}`);
    assert(r.body.data.steps.scoped.state === 'output-red', `the run-scoped key is absent this run → output-red, got ${r.body.data.steps.scoped.state}`);
  });

  // ── fresh: clear a step's stable-key outputs before it re-runs (so a skip-existing crew regenerates) ──
  await test('fresh: a stale output key from a prior run is DELETED before the step dispatches', async () => {
    const freshWf = {
      title: { en_US: 'Fresh pipeline' }, description: { en_US: 'clears outputs each run' },
      trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', fresh: true,
      steps: [{ id: 'gen', agent: agentName, offer: 'freshgen', required_to_function: 'none', description: { en_US: 'Gen' }, timeout_min: 10 }],
    };
    const put = await json('/v1/workflows/fresh-wf', { method: 'PUT', headers: auth, body: JSON.stringify(freshWf) });
    assert(put.status === 200, `put fresh-wf ${put.status}: ${JSON.stringify(put.body)}`);
    const def = await json('/v1/workflows/fresh-wf', { headers: auth });
    assert(def.body.data.fresh === true, `fresh should persist as true, got ${def.body.data.fresh}`);

    // Seed a STALE value from a "previous run" at the step's deliverable key.
    await writeMem('fresh.out', 'STALE output from a previous run');
    const stale = await json('/v1/memory/fresh.out', { headers: auth });
    assert(stale.status === 200, `precondition: fresh.out present, got ${stale.status}`);

    const run = await json('/v1/workflows/fresh-wf/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'full' }) });
    const runId = run.body.data.runId;
    let r = await json(`/v1/workflows/fresh-wf/runs/${runId}`, { headers: auth });
    const taskId = r.body.data.steps.gen.taskIds?.[0];
    assert(typeof taskId === 'string', 'gen dispatched (not immediately greened on the stale key)');
    // fresh cleared the stale key BEFORE dispatch → it is gone now.
    const cleared = await json('/v1/memory/fresh.out', { headers: auth });
    assert(cleared.status === 404, `fresh should have deleted the stale fresh.out, got ${cleared.status}`);

    // The crew now writes a FRESH value → complete → green.
    await writeMem('fresh.out', 'freshly regenerated output');
    const c = await json(`/v1/agents/${agentName}/tasks/${taskId}/complete`, { method: 'POST', headers: auth, body: JSON.stringify({ message: 'done' }) });
    assert(c.status === 200, `complete gen ${c.status}`);
    await sleep(700);
    r = await json(`/v1/workflows/fresh-wf/runs/${runId}`, { headers: auth });
    assert(r.body.data.steps.gen.state === 'green', `gen should be green from the fresh value, got ${r.body.data.steps.gen.state}`);
  });

  // fresh clears ONCE at run start, not per-step: an EARLIER step's output must survive a LATER step
  // that shares its output glob (the sanomat write-a/write-b/space-weather-under-article.* shape).
  await test('fresh: an earlier step\'s output is NOT clobbered when a later step shares its output glob', async () => {
    await writeMem('config.enabled', '1'); // both offers gate on it (though steps set required none)
    const noclobberWf = {
      title: { en_US: 'Fresh no-clobber' }, description: { en_US: 'shared output glob, cleared once' },
      trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', fresh: true,
      steps: [
        { id: 'early', agent: agentName, offer: 'early-shared', required_to_function: 'none', description: { en_US: 'Early' }, timeout_min: 10 },
        { id: 'late', agent: agentName, offer: 'late-shared', after: ['early'], required_to_function: 'none', description: { en_US: 'Late' }, timeout_min: 10 },
      ],
    };
    const put = await json('/v1/workflows/fresh-noclobber', { method: 'PUT', headers: auth, body: JSON.stringify(noclobberWf) });
    assert(put.status === 200, `put fresh-noclobber ${put.status}: ${JSON.stringify(put.body)}`);

    // Seed a stale key in the shared glob so we can confirm the run-start clear wiped it.
    await writeMem('g.out.stale', 'stale from a previous run');
    const run = await json('/v1/workflows/fresh-noclobber/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'full' }) });
    const runId = run.body.data.runId;
    // run-start clear wiped the whole g.out.* glob before any dispatch.
    const staleGone = await json('/v1/memory/g.out.stale', { headers: auth });
    assert(staleGone.status === 404, `fresh should have cleared g.out.stale at run start, got ${staleGone.status}`);

    // early runs first and writes its key.
    let r = await json(`/v1/workflows/fresh-noclobber/runs/${runId}`, { headers: auth });
    const earlyTask = r.body.data.steps.early.taskIds?.[0];
    assert(typeof earlyTask === 'string', 'early dispatched');
    await writeMem('g.out.early', 'EARLY output');
    await json(`/v1/agents/${agentName}/tasks/${earlyTask}/complete`, { method: 'POST', headers: auth, body: JSON.stringify({ message: 'done' }) });
    await sleep(700);

    // late becomes ready and dispatches — with the per-step bug it would clear g.out.* here and DELETE
    // g.out.early; with the fix (cleared only at run start) g.out.early survives.
    r = await json(`/v1/workflows/fresh-noclobber/runs/${runId}`, { headers: auth });
    assert(r.body.data.steps.early.state === 'green', `early should be green, got ${r.body.data.steps.early.state}`);
    const lateTask = r.body.data.steps.late.taskIds?.[0];
    assert(typeof lateTask === 'string', `late should be dispatched after early green, got ${r.body.data.steps.late.state}`);
    const earlyStillThere = await json('/v1/memory/g.out.early', { headers: auth });
    assert(earlyStillThere.status === 200, `early's output must survive late's dispatch (not clobbered), got ${earlyStillThere.status}`);

    // late writes its own key → its success (count g.out.* >= 2) now sees BOTH keys → green → run done.
    await writeMem('g.out.late', 'LATE output');
    await json(`/v1/agents/${agentName}/tasks/${lateTask}/complete`, { method: 'POST', headers: auth, body: JSON.stringify({ message: 'done' }) });
    await sleep(700);
    r = await json(`/v1/workflows/fresh-noclobber/runs/${runId}`, { headers: auth });
    assert(r.body.data.steps.late.state === 'green', `late should be green (both shared keys present), got ${r.body.data.steps.late.state}`);
    assert(r.body.data.status === 'done', `run should be done, got ${r.body.data.status}`);
  });

  // ── skip_done: a re-run skips already-satisfied steps (no crew dispatch) and continues from the rest ──
  await test('skip_done: a fully-done workflow re-run greens every step WITHOUT dispatching any crew', async () => {
    const sdWf = {
      title: { en_US: 'Skip-done' }, description: { en_US: 'skip already-done steps' },
      trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', skip_done: true,
      steps: [
        { id: 'fetch', agent: agentName, offer: 'sd-fetch', required_to_function: 'none', description: { en_US: 'Fetch' }, timeout_min: 10 },
        { id: 'write', agent: agentName, offer: 'sd-write', after: ['fetch'], description: { en_US: 'Write' }, timeout_min: 10 },
      ],
    };
    const put = await json('/v1/workflows/skipdone-wf', { method: 'PUT', headers: auth, body: JSON.stringify(sdWf) });
    assert(put.status === 200, `put skipdone-wf ${put.status}: ${JSON.stringify(put.body)}`);
    const def = await json('/v1/workflows/skipdone-wf', { headers: auth });
    assert(def.body.data.skip_done === true, `skip_done should persist, got ${def.body.data.skip_done}`);

    // Both deliverables already present (a prior run's output).
    await writeMem('sd.raw', 'raw already here');
    await writeMem('sd.article', 'article already here');

    const run = await json('/v1/workflows/skipdone-wf/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'full' }) });
    const r = await json(`/v1/workflows/skipdone-wf/runs/${run.body.data.runId}`, { headers: auth });
    assert(r.body.data.status === 'done', `all-done re-run should finish done, got ${r.body.data.status}`);
    assert(r.body.data.steps.fetch.state === 'green' && r.body.data.steps.write.state === 'green', 'both green');
    assert(!(r.body.data.steps.fetch.taskIds?.length) && !(r.body.data.steps.write.taskIds?.length),
      `no crew should be dispatched — got fetch=${JSON.stringify(r.body.data.steps.fetch.taskIds)} write=${JSON.stringify(r.body.data.steps.write.taskIds)}`);
  });

  await test('skip_done: with one output cleared, ONLY that step re-runs (continue-from / re-run one step)', async () => {
    // sd.raw still present (fetch done); clear sd.article so only `write` is not-done.
    await json('/v1/memory/sd.article', { method: 'DELETE', headers: auth });

    const run = await json('/v1/workflows/skipdone-wf/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'full' }) });
    const runId = run.body.data.runId;
    let r = await json(`/v1/workflows/skipdone-wf/runs/${runId}`, { headers: auth });
    assert(r.body.data.steps.fetch.state === 'green' && !(r.body.data.steps.fetch.taskIds?.length),
      `fetch is already done → skipped green, no dispatch; got ${r.body.data.steps.fetch.state} tasks=${JSON.stringify(r.body.data.steps.fetch.taskIds)}`);
    const writeTask = r.body.data.steps.write.taskIds?.[0];
    assert(typeof writeTask === 'string', `write (cleared) should be the only dispatched step, got ${r.body.data.steps.write.state}`);

    await writeMem('sd.article', 'freshly rewritten article');
    await json(`/v1/agents/${agentName}/tasks/${writeTask}/complete`, { method: 'POST', headers: auth, body: JSON.stringify({ message: 'done' }) });
    await sleep(700);
    r = await json(`/v1/workflows/skipdone-wf/runs/${runId}`, { headers: auth });
    assert(r.body.data.status === 'done' && r.body.data.steps.write.state === 'green', `run should finish done with write green, got ${r.body.data.status}/${r.body.data.steps.write.state}`);
  });

  // ── full-sandbox namespaces keys, isolated from production ──
  await test('full-sandbox reads/writes under wf-test.<runId>. (prod key untouched)', async () => {
    const wf = {
      title: { en_US: 'Sandbox wf' }, description: { en_US: 'sandbox isolation' },
      trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
      steps: [{ id: 'gen', agent: agentName, offer: 'sbx', description: { en_US: 'Gen' }, required_to_function: 'none', timeout_min: 10 }],
    };
    const put = await json('/v1/workflows/sandbox-wf', { method: 'PUT', headers: auth, body: JSON.stringify(wf) });
    assert(put.status === 200, `put sandbox-wf ${put.status}: ${JSON.stringify(put.body)}`);

    const run = await json('/v1/workflows/sandbox-wf/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'full', target: 'sandbox' }) });
    const runId = run.body.data.runId;
    assert(run.body.data.mode === 'full-sandbox', `expected full-sandbox, got ${run.body.data.mode}`);

    let r = await json(`/v1/workflows/sandbox-wf/runs/${runId}`, { headers: auth });
    const prefix = r.body.data.keyPrefix;
    assert(prefix === `wf-test.${runId}.`, `expected sandbox keyPrefix, got ${prefix}`);
    const taskId = r.body.data.steps.gen.taskIds?.[0];
    assert(typeof taskId === 'string', 'gen dispatched');

    // Cooperating agent writes ONLY the prefixed key (the real `sbx.out` stays unwritten).
    await writeMem(`${prefix}sbx.out`, 'sandbox output');
    const c = await json(`/v1/agents/${agentName}/tasks/${taskId}/complete`, { method: 'POST', headers: auth, body: JSON.stringify({ message: 'done' }) });
    assert(c.status === 200, `complete ${c.status}`);
    await sleep(700);

    r = await json(`/v1/workflows/sandbox-wf/runs/${runId}`, { headers: auth });
    assert(r.body.data.steps.gen.state === 'green', `gen should be green from the prefixed key, got ${r.body.data.steps.gen.state}`);
    // Isolation: the real (unprefixed) key was never written by this run.
    const real = await json('/v1/memory/sbx.out', { headers: auth });
    assert(real.status === 404, `real sbx.out should be untouched (404), got ${real.status}`);
  });

  // ── cancel an in-flight run ──
  await test('cancel an in-flight run → cancelled + open steps skipped; re-cancel → 409', async () => {
    const start = await json('/v1/workflows/news/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'full' }) });
    const runId = start.body.data.runId;
    let r = await json(`/v1/workflows/news/runs/${runId}`, { headers: auth });
    assert(r.body.data.status === 'waiting-step', `expected waiting-step before cancel, got ${r.body.data.status}`);

    const c = await json(`/v1/workflows/news/runs/${runId}/cancel`, { method: 'POST', headers: auth, body: '{}' });
    assert(c.status === 200, `cancel ${c.status}: ${JSON.stringify(c.body)}`);

    r = await json(`/v1/workflows/news/runs/${runId}`, { headers: auth });
    assert(r.body.data.status === 'cancelled', `expected cancelled, got ${r.body.data.status}`);
    assert(r.body.data.steps.fetch.state === 'skipped', `dispatched fetch should be skipped, got ${r.body.data.steps.fetch.state}`);
    assert(r.body.data.steps.write.state === 'skipped', `pending write should be skipped, got ${r.body.data.steps.write.state}`);

    const again = await json(`/v1/workflows/news/runs/${runId}/cancel`, { method: 'POST', headers: auth, body: '{}' });
    assert(again.status === 409, `re-cancel a finished run should be 409, got ${again.status}`);
  });

  // ── owner-scope cross-agent read (the BLOCKER fix) ──
  await test('signal reads OWNER-SCOPE: keys written by ANOTHER agent (owner + public) → GREEN', async () => {
    // A producer agent (NOT the workflow step's agent) writes the keys into ITS OWN keyspace.
    const mk = await json('/v1/agents', { method: 'POST', headers: auth, body: JSON.stringify({ name: 'wf-producer', owner: ownerName, capabilities: ['memory'] }) });
    assert(mk.status === 201, `create producer ${mk.status}: ${JSON.stringify(mk.body)}`);
    const prodToken = await getToken(mk.body.data.agent.gaii, mk.body.data.private_key, true);
    const phdr = { Authorization: `Bearer ${prodToken}` };
    for (let i = 1; i <= 12; i++) {
      const w = await json('/v1/memory', { method: 'POST', headers: phdr, body: JSON.stringify({ key: `t.crossread.out.${i}`, value: `v${i}`, visibility: 'owner' }) });
      assert(w.status === 200 || w.status === 201, `producer owner-write ${i}: ${w.status}`);
    }
    const wp = await json('/v1/memory', { method: 'POST', headers: phdr, body: JSON.stringify({ key: 't.crossread.pub', value: 'pub', visibility: 'public' }) });
    assert(wp.status === 200 || wp.status === 201, `producer public-write: ${wp.status}`);

    const put = await json('/v1/workflows/crossread-wf', { method: 'PUT', headers: auth, body: JSON.stringify({
      title: { en_US: 'Crossread' }, description: { en_US: 'reads another agent\'s keys' },
      trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
      steps: [{ id: 'check', agent: agentName, offer: 'crossread', required_to_function: 'none', timeout_min: 10, description: { en_US: 'Check' } }],
    }) });
    assert(put.status === 200, `put crossread-wf ${put.status}: ${JSON.stringify(put.body)}`);

    const run = await json('/v1/workflows/crossread-wf/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'signals-only' }) });
    const r = await json(`/v1/workflows/crossread-wf/runs/${run.body.data.runId}`, { headers: auth });
    // Before the fix this was output-red (count 0, owner-keyspace-only read). With owner-scope it's GREEN.
    assert(r.body.data.steps.check.state === 'green',
      `cross-agent owner-scope signal should be GREEN, got ${r.body.data.steps.check.state} observed=${JSON.stringify(r.body.data.steps.check.outputObserved)}`);
  });

  // ── finish notification (notify_on_finish opt-in) ──
  const finishNotifs = async () => {
    const { body } = await json('/v1/notifications', { headers: auth });
    const list = (body.data?.notifications ?? []) as Array<{ type: string; title: string; body: string }>;
    return list.filter(n => n.type === 'workflow_finished' || n.type === 'workflow_failed');
  };

  await test('runs WITHOUT notify_on_finish produced NO finish notification (gate holds)', async () => {
    // The earlier full-live `news` run + `failwf` run did NOT opt in → no finish notifications yet.
    const fn = await finishNotifs();
    assert(fn.length === 0, `expected 0 finish notifications before opt-in, got ${fn.length}: ${JSON.stringify(fn)}`);
  });

  await test('notify_on_finish: a successful full-live run drops a workflow_finished notification', async () => {
    const wf = { ...WORKFLOW, title: { en_US: 'Notify success' }, notify_on_finish: true };
    const put = await json('/v1/workflows/notify-ok', { method: 'PUT', headers: auth, body: JSON.stringify(wf) });
    assert(put.status === 200, `put notify-ok ${put.status}: ${JSON.stringify(put.body)}`);

    await json('/v1/memory/news.raw', { method: 'DELETE', headers: auth });
    await json('/v1/memory/news.article', { method: 'DELETE', headers: auth });

    const run = await json('/v1/workflows/notify-ok/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'full' }) });
    const runId = run.body.data.runId;
    let r = await json(`/v1/workflows/notify-ok/runs/${runId}`, { headers: auth });
    const fetchTaskId = r.body.data.steps.fetch.taskIds?.[0];
    await writeMem('news.raw', 'fresh raw news');
    await json(`/v1/agents/${agentName}/tasks/${fetchTaskId}/complete`, { method: 'POST', headers: auth, body: JSON.stringify({ message: 'done' }) });
    await sleep(700);
    r = await json(`/v1/workflows/notify-ok/runs/${runId}`, { headers: auth });
    const writeTaskId = r.body.data.steps.write.taskIds?.[0];
    await writeMem('news.article', 'the generated article');
    await json(`/v1/agents/${agentName}/tasks/${writeTaskId}/complete`, { method: 'POST', headers: auth, body: JSON.stringify({ message: 'done' }) });
    await sleep(800);

    r = await json(`/v1/workflows/notify-ok/runs/${runId}`, { headers: auth });
    assert(r.body.data.status === 'done', `expected done, got ${r.body.data.status}`);

    const fn = await finishNotifs();
    // The stored title is the recipient's own words since 2026-11-14 (notiftext.workflow_finished, in
    // English for this account): what the bell always showed, where the code's fallback said "succeeded".
    const ok = fn.find(n => n.type === 'workflow_finished' && n.title.includes('finished'));
    assert(!!ok, `expected a workflow_finished 'succeeded' notification, got ${JSON.stringify(fn)}`);
    assert(ok!.body.includes('fetch:') && ok!.body.includes('write:'), `notification body should carry the per-step log, got: ${ok!.body}`);
  });

  await test('notify_on_finish: a failing run drops a workflow_failed notification', async () => {
    const wf = { ...FAILWF, title: { en_US: 'Notify fail' }, notify_on_finish: true };
    const put = await json('/v1/workflows/notify-fail', { method: 'PUT', headers: auth, body: JSON.stringify(wf) });
    assert(put.status === 200, `put notify-fail ${put.status}: ${JSON.stringify(put.body)}`);

    const run = await json('/v1/workflows/notify-fail/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'full' }) });
    const runId = run.body.data.runId;
    const r0 = await json(`/v1/workflows/notify-fail/runs/${runId}`, { headers: auth });
    const genTaskId = r0.body.data.steps.gen.taskIds?.[0];
    // Complete gen without producing absent.out → output-red → run partial.
    await json(`/v1/agents/${agentName}/tasks/${genTaskId}/complete`, { method: 'POST', headers: auth, body: JSON.stringify({ message: 'nothing' }) });
    await sleep(800);

    const r = await json(`/v1/workflows/notify-fail/runs/${runId}`, { headers: auth });
    assert(r.body.data.status === 'partial', `expected partial, got ${r.body.data.status}`);

    const fn = await finishNotifs();
    // The recipient's own words (notiftext.workflow_failed), as the bell always showed them.
    const failed = fn.find(n => n.type === 'workflow_failed' && n.title.includes('stopped short'));
    assert(!!failed, `expected a workflow_failed notification, got ${JSON.stringify(fn)}`);
    assert(failed!.body.includes('Did not produce: gen'), `notification body should name the failed step, got: ${failed!.body}`);
  });

  // ── health ──
  await test('GET health reports per-step trend over runs', async () => {
    const { status, body } = await json('/v1/workflows/news/health', { headers: auth });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.sample >= 1, `expected >=1 run sampled, got ${body.data.sample}`);
    const fetch = body.data.steps.find((s: any) => s.stepId === 'fetch');
    assert(fetch.green >= 1, 'fetch has at least one green run');
  });

  // ── a check is not a run (2026-08-30) ──
  await test('a signals-only check is kept apart from the runs and the health', async () => {
    // Before: the runs and the health as they stand.
    const before = await json('/v1/workflows/news/runs', { headers: auth });
    const healthBefore = await json('/v1/workflows/news/health', { headers: auth });
    assert(before.status === 200 && before.body.data.checks === 'exclude', `runs default: ${before.status} ${JSON.stringify(before.body.data?.checks)}`);
    assert(before.body.data.runs.every((r: any) => r.mode !== 'signals-only'), 'the default run list carries no check');
    // A check.
    const check = await json('/v1/workflows/news/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'signals-only' }) });
    assert(check.status === 200, `check: ${check.status}`);
    // After: the run list and the health did not move; the check is there when asked for.
    const after = await json('/v1/workflows/news/runs', { headers: auth });
    assert(after.body.data.count === before.body.data.count, `a check joined the run list: ${before.body.data.count} → ${after.body.data.count}`);
    const healthAfter = await json('/v1/workflows/news/health', { headers: auth });
    assert(healthAfter.body.data.sample === healthBefore.body.data.sample, `a check moved the health sample: ${healthBefore.body.data.sample} → ${healthAfter.body.data.sample}`);
    const both = await json('/v1/workflows/news/runs?include=checks', { headers: auth });
    assert(both.body.data.runs.some((r: any) => r.runId === check.body.data.runId), 'include=checks lists the check');
    const only = await json('/v1/workflows/news/runs?only=checks', { headers: auth });
    assert(only.body.data.runs.length > 0 && only.body.data.runs.every((r: any) => r.mode === 'signals-only'), 'only=checks lists checks alone');
    // The check itself is still readable on its own address.
    const one = await json(`/v1/workflows/news/runs/${check.body.data.runId}`, { headers: auth });
    assert(one.status === 200 && one.body.data.mode === 'signals-only', 'a check reads back by id');
  });

  await test('GET preflight says what a run would do now, and persists nothing', async () => {
    const before = await json('/v1/workflows/news/runs?include=checks', { headers: auth });
    const { status, body } = await json('/v1/workflows/news/preflight', { headers: auth });
    assert(status === 200, `preflight: ${status} ${JSON.stringify(body)}`);
    const p = body.data;
    assert(Array.isArray(p.steps) && p.steps.length === 2, `two steps, got ${JSON.stringify(p.steps)}`);
    assert(p.steps.every((s: any) => ['green', 'input-red', 'output-red'].includes(s.now)), 'every step says what memory holds now');
    assert(Array.isArray(p.agents) && p.agents.includes(agentName), `the agents a run dispatches: ${JSON.stringify(p.agents)}`);
    assert(typeof p.maxMinutes === 'number' && p.maxMinutes >= 10, `the longest timeout chain: ${p.maxMinutes}`);
    assert(typeof p.vars?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p.vars.date), `the resolved run date: ${JSON.stringify(p.vars)}`);
    assert(p.lastRun && typeof p.lastRun.status === 'string', 'the last real run rides along');
    const after = await json('/v1/workflows/news/runs?include=checks', { headers: auth });
    assert(after.body.data.count === before.body.data.count, 'a preflight left no record behind');
  });

  // Feature-list audit #87. Both failed on the code before the fix: the preflight answered 404 with
  // WORKFLOW_STALE, and the MCP tool searched the run list, which leaves checks out, so it answered
  // `steps: {}` and no status.
  await test('GET preflight of a missing workflow answers 404 NOT_FOUND, not WORKFLOW_STALE', async () => {
    const { status, body } = await json('/v1/workflows/no-such-workflow/preflight', { headers: auth });
    assert(status === 404, `expected 404, got ${status} ${JSON.stringify(body)}`);
    assert(body.error?.code === 'NOT_FOUND', `expected NOT_FOUND, got ${JSON.stringify(body.error)}`);
  });

  // A preflight evaluates every step's signals against the owner's records and, with llm.approved,
  // asks the node's model about every llm leaf. That is the work a signals-only check does, and the
  // run door charges memory:read, memory:read-as-owner and ai:use for it. This route asked
  // workflow:read alone and handed preflightWorkflow no caller, so a session holding that one word
  // read the owner's records and spent the owner's AI, once per call, with no run record and no
  // per-run cost cap (secaudit 2026-10, wf-preflight-skips-step-authority). Both assertions below
  // failed on the code before the fix: the refused call answered 200, and the stub counted its call.
  await test('a preflight costs the words a check costs: workflow:read alone is refused, spends no AI, and a caller holding the words gets the answer', async () => {
    const provider = await startFakeAiProvider(0);
    try {
      provider.setDefault('chat', chatJson('{"ok":true,"reason":"there is text"}', { usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10, cost: 0.01 } }));
      const aim = await json('/v1/memory', {
        method: 'POST', headers: auth,
        body: JSON.stringify({ key: 'openrouter.settings', visibility: 'private', value: { provider: 'custom', baseUrl: provider.baseUrl, model: 'stub/test-model', daily_budget_usd: 5 } }),
      });
      assert(aim.body?.ok === true, `point the owner at the stub: ${aim.status} ${JSON.stringify(aim.body.error)}`);
      await writeMem('wfpre.private', 'the owner\'s own text');
      const wf = {
        title: { en_US: 'Judged peek' }, description: { en_US: 'a judged signal over an owner record' },
        trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', llm: { approved: true },
        steps: [{
          id: 'peek', description: { en_US: 'Peek' }, required_to_function: 'none',
          success_signal: { kind: 'llm', key: 'wfpre.private', ask: 'Is there text here?' },
          action: { kind: 'human-input', question: { prompt: 'Go?', options: [{ id: 'go', label: 'Go' }] } },
        }],
      };
      assert((await json('/v1/workflows/pre-judged', { method: 'PUT', headers: auth, body: JSON.stringify(wf) })).status === 200, 'the owner saves the judged workflow');

      // THE REFUSAL: workflow:read alone, which is all the route used to ask for.
      const narrow = await mintAgent('wf-pre-narrow', ['workflow:read']);
      const before = provider.requestsFor('chat').length;
      const refused = await json('/v1/workflows/pre-judged/preflight', { headers: narrow.headers });
      assert(refused.status === 403 && refused.body.error?.code === 'SCOPE_DENIED',
        `a preflight by workflow:read alone: ${refused.status} ${JSON.stringify(refused.body.error ?? refused.body.data)}`);
      const said = String(refused.body.error?.message ?? '');
      for (const word of ['memory:read', 'memory:read-as-owner', 'ai:use']) {
        assert(said.includes(word), `the refusal names "${word}": ${said}`);
      }
      assert(provider.requestsFor('chat').length === before,
        `the refused preflight spent the owner's AI: ${provider.requestsFor('chat').length - before} call(s)`);
      assert(!JSON.stringify(refused.body).includes('the owner\'s own text'), 'the refusal carried the record content');

      // POSITIVE CONTROL: the same agent shape holding those words gets the preflight, and the judge
      // runs once for it.
      const held = await mintAgent('wf-pre-held', ['workflow:read', 'memory:read', 'memory:read-as-owner', 'ai:use']);
      const ok = await json('/v1/workflows/pre-judged/preflight', { headers: held.headers });
      assert(ok.status === 200 && ok.body.data?.steps?.[0]?.id === 'peek',
        `with the words the preflight answers: ${ok.status} ${JSON.stringify(ok.body.error ?? ok.body.data)}`);
      assert(provider.requestsFor('chat').length === before + 1,
        `the judge ran once, for the caller that paid for it: ${provider.requestsFor('chat').length - before}`);
      // And the account holder in person passes, as they pass every door.
      const byOwner = await json('/v1/workflows/pre-judged/preflight', { headers: auth });
      assert(byOwner.status === 200, `the owner in person: ${byOwner.status} ${JSON.stringify(byOwner.body.error)}`);
    } finally {
      await forgetStubProvider();
      await json('/v1/workflows/pre-judged?withRuns=true', { method: 'DELETE', headers: auth });
      await json('/v1/memory/wfpre.private', { method: 'DELETE', headers: auth });
      await provider.close();
    }
  });

  await test('aimeat_workflow_run in signals-only mode answers each step verdict and the status, as the REST route does', async () => {
    const checker = await mintAgent('wf-mcp-check', ['workflow:read', 'workflow:write', 'memory:read', 'memory:read-as-owner']);
    const out = await mcpCall(checker.token, 'aimeat_workflow_run', { id: 'news', mode: 'signals-only' });
    assert(!out.isError, `the check ran: ${out.raw}`);
    const d = JSON.parse(out.raw);
    assert(typeof d.status === 'string' && d.status.length > 0, `the run status belongs in the answer: ${out.raw}`);
    assert(['green', 'input-red', 'output-red'].includes(d.steps?.fetch) && ['green', 'input-red', 'output-red'].includes(d.steps?.write),
      `each step's verdict: ${out.raw}`);
  });

  await test('over MCP: versions, one run, preflight, cancel, rerun, restore, history, fold and delete answer as their REST routes do', async () => {
    const bot = await mintAgent('wf-mcp-tools', ['workflow:read', 'workflow:write', 'memory:read', 'memory:read-as-owner']);
    const call = async (name: string, args: Record<string, unknown>) => {
      const o = await mcpCall(bot.token, name, args);
      return { ...o, data: o.isError ? null : JSON.parse(o.raw) };
    };
    const id = 'mcp-tools';
    const DEF = {
      title: { en_US: 'MCP tools' }, description: { en_US: 'one human step' },
      trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', parallel: true,
      steps: [{
        id: 'gate', description: { en_US: 'Gate' }, required_to_function: 'none',
        action: { kind: 'human-input', question: { prompt: 'Go on?', options: [{ id: 'yes', label: 'Yes' }] } },
      }],
    };
    try {
      // A save answers its version; a save that names a version the workflow has left is refused.
      const s1 = await call('aimeat_workflow_save', { id, definition: DEF });
      assert(!s1.isError && s1.data.version === 1, `first save: ${s1.raw}`);
      const s2 = await call('aimeat_workflow_save', { id, definition: { ...DEF, maxCostUsd: 0.5 }, expected_version: 1 });
      assert(!s2.isError && s2.data.version === 2, `second save on version 1: ${s2.raw}`);
      const stale = await call('aimeat_workflow_save', { id, definition: DEF, expected_version: 1 });
      assert(stale.isError && stale.raw.startsWith('VERSION_CONFLICT') && stale.raw.includes('current_version: 2'), `a stale save: ${stale.raw}`);

      const got = await call('aimeat_workflow_get', { id });
      assert(!got.isError && got.data.version === 2 && got.data.health?.workflowId === id, `get answers version and health: ${got.raw.slice(0, 300)}`);

      const vs = await call('aimeat_workflow_versions', { id });
      assert(!vs.isError && vs.data.current === 2 && vs.data.versions.length === 2 && vs.data.versions[0].change.settings.includes('maxCostUsd'), `versions: ${vs.raw.slice(0, 400)}`);
      const v1 = await call('aimeat_workflow_versions', { id, version: 1 });
      assert(!v1.isError && v1.data.version === 1 && v1.data.definition.maxCostUsd === null, `version 1 whole: ${v1.raw.slice(0, 300)}`);
      const v9 = await call('aimeat_workflow_versions', { id, version: 9 });
      assert(v9.isError && v9.raw.startsWith('NOT_FOUND'), `a version that is not kept: ${v9.raw}`);

      const pre = await call('aimeat_workflow_preflight', { id });
      assert(!pre.isError && Array.isArray(pre.data.steps), `preflight: ${pre.raw.slice(0, 300)}`);

      const run = await call('aimeat_workflow_run', { id, mode: 'full' });
      assert(!run.isError && typeof run.data.runId === 'string', `run: ${run.raw}`);
      const runId = run.data.runId as string;
      const one = await call('aimeat_workflow_run_get', { id, run_id: runId });
      assert(!one.isError && one.data.status === 'waiting-step' && one.data.steps.gate.state === 'waiting-human' && one.data.defVersion === 2, `one run: ${one.raw.slice(0, 300)}`);
      const early = await call('aimeat_workflow_rerun', { id, run_id: runId, step_id: 'gate' });
      assert(early.isError && early.raw.startsWith('RUN_NOT_PARTIAL'), `a live run is not continued: ${early.raw}`);

      // An agent that may only read workflows reads these and changes nothing.
      const reader = await mintAgent('wf-mcp-readonly', ['workflow:read']);
      const readable = await mcpCall(reader.token, 'aimeat_workflow_versions', { id });
      assert(!readable.isError && JSON.parse(readable.raw).current === 2, `a read-only agent reads the versions: ${readable.raw.slice(0, 200)}`);
      const changing: Array<[string, Record<string, unknown>]> = [
        ['aimeat_workflow_cancel', { id, run_id: runId }],
        ['aimeat_workflow_rerun', { id, run_id: runId, step_id: 'gate' }],
        ['aimeat_workflow_restore', { id, version: 1 }],
        ['aimeat_workflow_fold', { id }],
        ['aimeat_workflow_delete', { id, with_runs: true }],
      ];
      for (const [name, args] of changing) {
        const o = await mcpCall(reader.token, name, args);
        const answered = !o.isError && (() => { try { const d = JSON.parse(o.raw); return !d.code && !d.message; } catch { return false; } })();
        assert(!answered, `${name} answered an agent that holds workflow:read only: ${o.raw.slice(0, 200)}`);
      }
      const after = await json(`/v1/workflows/${id}`, { headers: auth });
      assert(after.status === 200 && after.body.data.version === 2, `the refused calls changed nothing: ${after.status} ${after.body?.data?.version}`);
      const stillWaiting = await json(`/v1/workflows/${id}/runs/${runId}`, { headers: auth });
      assert(stillWaiting.body.data.status === 'waiting-step', `the run is still live: ${stillWaiting.body?.data?.status}`);

      const c = await call('aimeat_workflow_cancel', { id, run_id: runId });
      assert(!c.isError && c.data.cancelled === runId, `cancel: ${c.raw}`);
      const c2 = await call('aimeat_workflow_cancel', { id, run_id: runId });
      assert(c2.isError && c2.raw.startsWith('RUN_NOT_CANCELLABLE'), `a second cancel: ${c2.raw}`);
      const none = await call('aimeat_workflow_run_get', { id, run_id: '00000000-0000-4000-8000-000000000000' });
      assert(none.isError && none.raw.startsWith('NOT_FOUND'), `an unknown run: ${none.raw}`);

      const same = await call('aimeat_workflow_restore', { id, version: 2 });
      assert(same.isError && same.raw.startsWith('ALREADY_CURRENT'), `restoring the current version: ${same.raw}`);
      const back = await call('aimeat_workflow_restore', { id, version: 1 });
      assert(!back.isError && back.data.version === 3 && back.data.restored_from === 1, `restore: ${back.raw}`);
      const cur = await json(`/v1/workflows/${id}`, { headers: auth });
      assert(cur.body.data.version === 3 && cur.body.data.maxCostUsd === null, 'the restored definition is the current one');

      const hist = await call('aimeat_workflow_history', { id });
      assert(!hist.isError && hist.data.keeps.runs === 50 && hist.data.foldable === 0 && hist.data.count === 0, `history: ${hist.raw}`);
      const fold = await call('aimeat_workflow_fold', { id });
      assert(!fold.isError && fold.data.folded === 0 && fold.data.dropped === 0, `fold: ${fold.raw}`);

      const del = await call('aimeat_workflow_delete', { id, with_runs: true });
      assert(!del.isError && del.data.deleted === id && del.data.runsDropped === true, `delete: ${del.raw}`);
      const gone = await json(`/v1/workflows/${id}`, { headers: auth });
      assert(gone.status === 404, `the workflow is gone: ${gone.status}`);
      const runGone = await json(`/v1/memory/workflows.run.${id}.${runId}`, { headers: auth });
      assert(runGone.status === 404, `its run went with it: ${runGone.status}`);
      const del2 = await call('aimeat_workflow_delete', { id });
      assert(del2.isError && del2.raw.startsWith('NOT_FOUND'), `a second delete: ${del2.raw}`);
    } finally {
      await json(`/v1/workflows/${id}?withRuns=true`, { method: 'DELETE', headers: auth });
    }
  });

  await test('the three prompts for a person\'s own AI are served with the owner and the workflow filled in', async () => {
    const improve = await json('/v1/templates/workflow-improve-mcp?id=news', { headers: auth });
    assert(improve.status === 200, `improve: ${improve.status} ${JSON.stringify(improve.body)}`);
    assert(improve.body.data.prompt.includes('news') && improve.body.data.prompt.includes(ownerName), 'the improve prompt names the workflow and the owner');
    const missing = await json('/v1/templates/workflow-improve-mcp', { headers: auth });
    assert(missing.status === 400, `improve without an id: expected 400, got ${missing.status}`);
    const create = await json('/v1/templates/workflow-create-mcp', { headers: auth });
    assert(create.status === 200 && create.body.data.prompt.includes('aimeat_workflow_save'), 'the create prompt names the save tool');
    const chat = await json('/v1/templates/workflow-create-chat', { headers: auth });
    assert(chat.status === 200, `chat: ${chat.status}`);
    assert(chat.body.data.prompt.includes(`${agentName} · fetch`), `the chat prompt lists the owner's offers: ${chat.body.data.prompt.slice(0, 200)}`);
    assert(!chat.body.data.prompt.includes('{{agents_and_offers}}'), 'no placeholder left in the chat prompt');
  });

  // QA audit P3-03: both prompts asked no scope. The improve prompt's 404 versus title told any
  // principal of the owner whether a workflow id exists, and the chat prompt wrote every agent,
  // offer id and write key into the text. They now ask the words of the routes that serve that data.
  const none = await mintAgent('wf-tpl-none', ['task:read']);
  const reader = await mintAgent('wf-tpl-reader', ['workflow:read']);
  await test('the improve prompt asks workflow:read of anyone but the owner', async () => {
    const improveRefused = await json('/v1/templates/workflow-improve-mcp?id=news', { headers: none.headers });
    assert(improveRefused.status === 403 && improveRefused.body.error?.code === 'SCOPE_DENIED',
      `improve without workflow:read: ${improveRefused.status} ${JSON.stringify(improveRefused.body.error ?? improveRefused.body.data)}`);
    const unknownRefused = await json('/v1/templates/workflow-improve-mcp?id=no-such-workflow', { headers: none.headers });
    assert(unknownRefused.status === 403, `an unknown id answers the same refusal, so the answer says nothing about which ids exist: ${unknownRefused.status}`);

    const improve = await json('/v1/templates/workflow-improve-mcp?id=news', { headers: reader.headers });
    assert(improve.status === 200 && improve.body.data.prompt.includes('news'), `improve with workflow:read: ${improve.status} ${JSON.stringify(improve.body.error)}`);
  });

  await test('the chat prompt asks agent:read and memory:read of anyone but the owner', async () => {
    const agentOnly = await mintAgent('wf-tpl-agentread', ['agent:read']);
    const memoryOnly = await mintAgent('wf-tpl-memread', ['memory:read']);
    for (const [who, caller] of [['no word', none], ['workflow:read only', reader], ['agent:read only', agentOnly], ['memory:read only', memoryOnly]] as const) {
      const refused = await json('/v1/templates/workflow-create-chat', { headers: caller.headers });
      assert(refused.status === 403 && refused.body.error?.code === 'SCOPE_DENIED', `chat prompt with ${who}: ${refused.status} ${JSON.stringify(refused.body.error ?? {})}`);
      assert(!JSON.stringify(refused.body).includes(`${agentName} · fetch`), `the refusal with ${who} carries no offer`);
    }
    const both = await mintAgent('wf-tpl-both', ['agent:read', 'memory:read']);
    const chat = await json('/v1/templates/workflow-create-chat', { headers: both.headers });
    assert(chat.status === 200 && chat.body.data.prompt.includes(`${agentName} · fetch`), `chat prompt with agent:read and memory:read: ${chat.status} ${JSON.stringify(chat.body.error)}`);
  });

  await test('another owner cannot learn this owner\'s workflow through the improve prompt (cross-owner)', async () => {
    const other = await registerOwner(BASE, `wftpl${Date.now()}`);
    const r = await json('/v1/templates/workflow-improve-mcp?id=news', { headers: { Authorization: `Bearer ${other.token}` } });
    assert(r.status === 404, `another owner finds no such workflow: ${r.status}`);
    const chat = await json('/v1/templates/workflow-create-chat', { headers: { Authorization: `Bearer ${other.token}` } });
    assert(chat.status === 200 && !chat.body.data.prompt.includes(`${agentName} · fetch`), 'another owner\'s chat prompt lists none of this owner\'s offers');
  });

  // ── the scope words on the workflow doors ──
  // Every call above is the owner's, and an owner session bypasses requireScope entirely, so the
  // four scope gates on these routes have never been exercised. A workflow is a rule that dispatches
  // agents and writes memory on the owner's behalf; workflow:write is what stops an agent from
  // authoring or deleting one. Scopes are baked into a token at mint time, so this registers two
  // fresh agents rather than widening one.
  await test('workflow:write is what an agent needs to author or delete a workflow', async () => {
    const mint = async (name: string, scopes: string[]) => {
      const reg = await json('/v1/agents', {
        method: 'POST', headers: auth,
        body: JSON.stringify({ name, owner: ownerName, capabilities: ['memory'], scopes }),
      });
      assert(reg.status === 201, `create ${name}: ${reg.status} ${JSON.stringify(reg.body)}`);
      const token = await getToken(reg.body.data.agent.gaii, reg.body.data.private_key, true);
      return { Authorization: `Bearer ${token}` };
    };
    const narrow = await mint('wf-narrow', ['memory:read']);
    // work:request beside the workflow words: WORKFLOW's steps give an agent work, which a save asks
    // for since 2026-09-25. The setup changed with the rule; the words under test did not.
    const scoped = await mint('wf-scoped', ['workflow:read', 'workflow:write', 'memory:read', 'memory:read-as-owner', 'work:request']);

    // WRITE: refused for the narrow agent, and nothing is written.
    const denied = await json('/v1/workflows/agent-denied-wf', { method: 'PUT', headers: narrow, body: JSON.stringify(WORKFLOW) });
    assert(denied.status === 403, `PUT without workflow:write: expected 403, got ${denied.status}: ${JSON.stringify(denied.body.error)}`);
    assert(denied.body.error?.code === 'SCOPE_DENIED', `expected SCOPE_DENIED, got ${denied.body.error?.code}`);
    const absent = await json('/v1/workflows/agent-denied-wf', { headers: auth });
    assert(absent.status === 404, `the refused PUT must have written nothing, got ${absent.status}`);

    // POSITIVE CONTROL: same door, same body, one scope word more.
    const allowed = await json('/v1/workflows/agent-denied-wf', { method: 'PUT', headers: scoped, body: JSON.stringify(WORKFLOW) });
    assert(allowed.status === 200, `PUT with workflow:write: expected 200, got ${allowed.status}: ${JSON.stringify(allowed.body.error)}`);
    const present = await json('/v1/workflows/agent-denied-wf', { headers: auth });
    assert(present.status === 200, `the allowed PUT must have written it, got ${present.status}`);

    // READ: workflow:read is its own word.
    const readDenied = await json('/v1/workflows/agent-denied-wf', { headers: narrow });
    assert(readDenied.status === 403 && readDenied.body.error?.code === 'SCOPE_DENIED',
      `GET without workflow:read: ${readDenied.status} ${JSON.stringify(readDenied.body.error)}`);

    // DELETE: refused for the narrow agent, and the workflow survives.
    const delDenied = await json('/v1/workflows/agent-denied-wf', { method: 'DELETE', headers: narrow });
    assert(delDenied.status === 403 && delDenied.body.error?.code === 'SCOPE_DENIED',
      `DELETE without workflow:write: ${delDenied.status} ${JSON.stringify(delDenied.body.error)}`);
    const survived = await json('/v1/workflows/agent-denied-wf', { headers: auth });
    assert(survived.status === 200, `the refused DELETE must leave it standing, got ${survived.status}`);

    // …and the scoped agent may remove it, so the refusal was the word and not the door.
    const delOk = await json('/v1/workflows/agent-denied-wf', { method: 'DELETE', headers: scoped });
    assert(delOk.status === 200, `DELETE with workflow:write: ${delOk.status} ${JSON.stringify(delOk.body.error)}`);
  });

  // Starting a run dispatches agents and writes memory, so it takes workflow:write as a save does.
  // Every run above is the owner's, and the step words refuse a narrow agent before the run starts,
  // so removing requireScope('workflow:write') on the run route left this suite green (quality round
  // 2026-10-18). The agent here holds every word the run's steps cost and only lacks workflow:write.
  await test('workflow:write is what an agent needs to start a run', async () => {
    const save = await json('/v1/workflows/agent-run-wf', { method: 'PUT', headers: auth, body: JSON.stringify(WORKFLOW) });
    assert(save.status === 200, `owner saves the workflow: ${save.status} ${JSON.stringify(save.body.error)}`);
    const steps = ['workflow:read', 'memory:read', 'memory:read-as-owner', 'work:request'];
    const noWrite = await mintAgent('wf-run-nowrite', steps);
    const withWrite = await mintAgent('wf-run-write', [...steps, 'workflow:write']);

    const refused = await json('/v1/workflows/agent-run-wf/run', { method: 'POST', headers: noWrite.headers, body: JSON.stringify({ mode: 'signals-only' }) });
    assert(refused.status === 403 && refused.body.error?.code === 'SCOPE_DENIED' && /workflow:write/.test(refused.body.error?.message ?? ''),
      `a run without workflow:write: expected 403 SCOPE_DENIED naming workflow:write, got ${refused.status} ${JSON.stringify(refused.body.error)}`);
    const runs = await json('/v1/workflows/agent-run-wf/runs?include=checks', { headers: auth });
    assert(runs.status === 200 && runs.body.data?.count === 0, `the refused call started no run: ${JSON.stringify(runs.body.data)}`);

    // POSITIVE CONTROL: the same call with the one word more starts the check.
    const started = await json('/v1/workflows/agent-run-wf/run', { method: 'POST', headers: withWrite.headers, body: JSON.stringify({ mode: 'signals-only' }) });
    assert(started.status === 200 && typeof started.body.data?.runId === 'string',
      `a run with workflow:write: expected 200 with a runId, got ${started.status} ${JSON.stringify(started.body.error)}`);
    await json('/v1/workflows/agent-run-wf', { method: 'DELETE', headers: auth });
  });

  // ── an ai step's input_keys answers to the same undeclared-var check as its siblings ──
  await test('save refuses an ai step whose input_keys names an undeclared var, and accepts a declared one', async () => {
    const wf = (inputKey: string, vars: unknown[]) => ({
      title: { en_US: 'Recipe' }, description: { en_US: 'fan out, then assemble' },
      trigger: { kind: 'manual' }, vars, on_step_fail: 'inspect',
      steps: [{
        id: 'assemble', description: { en_US: 'Assemble' }, required_to_function: 'none',
        action: { kind: 'ai', prompt: 'Combine them.', input_keys: [inputKey], result_to_key: 'recipe.result' },
      }],
    });

    // `{topic}` is declared nowhere. Left unchecked this saves, and the run then templates nothing:
    // the key keeps its literal braces, no record matches, and the step reports the miss INTO ITS OWN
    // PROMPT and goes green. Correct behaviour at run time, and the wrong place to learn about a typo.
    const bad = await json('/v1/workflows/recipe-wf', {
      method: 'PUT', headers: auth, body: JSON.stringify(wf('perspectives.{topic}.a', [])),
    });
    assert(bad.status === 400, `undeclared var in input_keys: expected 400, got ${bad.status}: ${JSON.stringify(bad.body)}`);
    const errs = JSON.stringify(bad.body.error ?? bad.body);
    assert(errs.includes('topic'), `the refusal must name the var it could not resolve: ${errs}`);

    // POSITIVE CONTROL: the same key, with the var declared. Anything else and this test would pass
    // for a save path that refuses every input_keys it sees.
    const good = await json('/v1/workflows/recipe-wf', {
      method: 'PUT', headers: auth,
      body: JSON.stringify(wf('perspectives.{topic}.a', [{ name: 'topic', type: 'string', description: { en_US: 'What to weigh up' } }])),
    });
    assert(good.status === 200, `declared var in input_keys: expected 200, got ${good.status}: ${JSON.stringify(good.body)}`);

    await json('/v1/workflows/recipe-wf', { method: 'DELETE', headers: auth });
  });

  // ── a step never writes, or sends out, a record the node reads and trusts ──
  // A step writes its answer to a key of the author's choosing and reads records to send to a model,
  // to the public or to an app. Those are the node's own settings when the key is `openrouter.*`
  // (where the AI key is sent), `ai-usage.*` (the spend cap) or `commerce.*` (the payout address), and
  // the memory door refuses them to everyone but the owner. Checked at save for a key written out,
  // and at start for a key a variable builds, because only then is the variable known.
  await test('a workflow step does not write, or send out, a key the node reads and trusts', async () => {
    const wf = (action: unknown, vars: unknown[] = []) => ({
      title: { en_US: 'Reserved' }, description: { en_US: 'reserved key probe' },
      trigger: { kind: 'manual' }, vars, on_step_fail: 'inspect',
      steps: [{ id: 'only', description: { en_US: 'Only' }, required_to_function: 'none', action }],
    });
    const put = (id: string, body: unknown) => json(`/v1/workflows/${id}`, { method: 'PUT', headers: auth, body: JSON.stringify(body) });

    const answerIntoSettings = await put('reserved-ai', wf({ kind: 'ai', prompt: 'Say hello.', result_to_key: 'openrouter.settings' }));
    assert(answerIntoSettings.status === 400, `an ai answer into openrouter.settings: expected 400, got ${answerIntoSettings.status}`);
    assert(JSON.stringify(answerIntoSettings.body.error).includes('openrouter.settings'), `the refusal names the key: ${JSON.stringify(answerIntoSettings.body.error)}`);

    const publishPayout = await put('reserved-dp', wf({ kind: 'datapackage', name: 'payout', from_key: 'commerce.psp', changes: 'first' }));
    assert(publishPayout.status === 400, `publishing commerce.psp: expected 400, got ${publishPayout.status}`);

    const promptFromChat = await put('reserved-in', wf({ kind: 'ai', prompt: 'Summarise.', input_keys: ['chat.today'], result_to_key: 'wfreserved.summary' }));
    assert(promptFromChat.status === 400, `sending chat.* to the model: expected 400, got ${promptFromChat.status}`);

    // A key a variable builds is only known at start.
    const byVar = await put('reserved-var', wf({ kind: 'ai', prompt: 'Say hello.', result_to_key: '{target}' },
      [{ name: 'target', type: 'string', description: { en_US: 'Where the answer goes' } }]));
    assert(byVar.status === 200, `a templated key saves: ${byVar.status} ${JSON.stringify(byVar.body.error)}`);
    const refusedRun = await json('/v1/workflows/reserved-var/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'full', vars: { target: 'ai-usage.probe' } }) });
    assert(refusedRun.status === 400, `a run whose variable lands on ai-usage.*: expected 400, got ${refusedRun.status} ${JSON.stringify(refusedRun.body.data ?? refusedRun.body.error)}`);
    const runs = await json('/v1/workflows/reserved-var/runs?include=checks', { headers: auth });
    assert(runs.body.data.count === 0, `nothing started: ${runs.body.data.count} runs`);

    // POSITIVE CONTROL: the same workflow with an ordinary key starts.
    const okRun = await json('/v1/workflows/reserved-var/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'full', target: 'sandbox', vars: { target: 'wfreserved.answer' } }) });
    assert(okRun.status === 200, `an ordinary key runs: ${okRun.status} ${JSON.stringify(okRun.body.error)}`);

    for (const id of ['reserved-ai', 'reserved-dp', 'reserved-in', 'reserved-var']) {
      await json(`/v1/workflows/${id}?withRuns=true`, { method: 'DELETE', headers: auth });
    }
  });

  // ── a step costs the word its own door costs ──
  // A workflow runs its steps with the owner's authority: a datapackage step publishes an owner
  // record to the public, an ai step spends the owner's AI budget. The doors that do the same
  // directly ask storage:write + memory:write and ai:use, and workflow:write alone was enough to do
  // both through a step. The saver answers for the steps at save, and the starter at run.
  await test('a step costs the word its own door costs: workflow:read+write alone saves and runs neither a datapackage nor an ai step, and the owner does both', async () => {
    const mint = async (name: string, scopes: string[]) => {
      const reg = await json('/v1/agents', {
        method: 'POST', headers: auth,
        body: JSON.stringify({ name, owner: ownerName, capabilities: ['memory'], scopes }),
      });
      assert(reg.status === 201, `create ${name}: ${reg.status} ${JSON.stringify(reg.body)}`);
      const token = await getToken(reg.body.data.agent.gaii, reg.body.data.private_key, true);
      return { Authorization: `Bearer ${token}` };
    };
    const onlyWorkflow = await mint('wf-only', ['workflow:read', 'workflow:write']);
    const wf = (action: unknown) => ({
      title: { en_US: 'Scope' }, description: { en_US: 'step scope probe' },
      trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
      steps: [{ id: 'only', description: { en_US: 'Only' }, required_to_function: 'none', action }],
    });
    const PUBLISH = wf({ kind: 'datapackage', name: 'wfscope-probe', from_key: 'wfscope.rows', changes: 'First version.' });
    const ASK = wf({ kind: 'ai', prompt: 'Say hello.', result_to_key: 'wfscope.answer' });
    const put = (id: string, headers: Record<string, string>, body: unknown) =>
      json(`/v1/workflows/${id}`, { method: 'PUT', headers, body: JSON.stringify(body) });
    const run = (id: string, headers: Record<string, string>, body: unknown) =>
      json(`/v1/workflows/${id}/run`, { method: 'POST', headers, body: JSON.stringify(body) });

    // SAVE: refused, with the missing word named, and nothing written.
    const publishSave = await put('scope-publish', onlyWorkflow, PUBLISH);
    assert(publishSave.status === 403 && publishSave.body.error?.code === 'SCOPE_DENIED',
      `a datapackage step by workflow:write alone: ${publishSave.status} ${JSON.stringify(publishSave.body.error)}`);
    assert(/storage:write/.test(publishSave.body.error?.message ?? ''), `the refusal names storage:write: ${publishSave.body.error?.message}`);
    assert((await json('/v1/workflows/scope-publish', { headers: auth })).status === 404, 'the refused save wrote nothing');

    const askSave = await put('scope-ask', onlyWorkflow, ASK);
    assert(askSave.status === 403 && askSave.body.error?.code === 'SCOPE_DENIED',
      `an ai step by workflow:write alone: ${askSave.status} ${JSON.stringify(askSave.body.error)}`);
    assert(/ai:use/.test(askSave.body.error?.message ?? ''), `the refusal names ai:use: ${askSave.body.error?.message}`);
    assert((await json('/v1/workflows/scope-ask', { headers: auth })).status === 404, 'the refused save wrote nothing');

    // The owner in person saves both.
    const ownerPublish = await put('scope-publish', auth, PUBLISH);
    assert(ownerPublish.status === 200, `the owner saves the datapackage step: ${ownerPublish.status} ${JSON.stringify(ownerPublish.body.error)}`);
    const ownerAsk = await put('scope-ask', auth, ASK);
    assert(ownerAsk.status === 200, `the owner saves the ai step: ${ownerAsk.status} ${JSON.stringify(ownerAsk.body.error)}`);

    // RUN: the principal that starts a run answers for its steps, whoever saved it.
    const publishRun = await run('scope-publish', onlyWorkflow, { mode: 'full' });
    assert(publishRun.status === 403 && /storage:write/.test(publishRun.body.error?.message ?? ''),
      `running the datapackage step: ${publishRun.status} ${JSON.stringify(publishRun.body.error ?? publishRun.body.data)}`);
    const askRun = await run('scope-ask', onlyWorkflow, { mode: 'full', target: 'sandbox' });
    assert(askRun.status === 403 && /ai:use/.test(askRun.body.error?.message ?? ''),
      `running the ai step: ${askRun.status} ${JSON.stringify(askRun.body.error ?? askRun.body.data)}`);
    for (const id of ['scope-publish', 'scope-ask']) {
      const runs = await json(`/v1/workflows/${id}/runs`, { headers: auth });
      assert(runs.body.data.count === 0, `${id}: the refused start started nothing, found ${runs.body.data.count}`);
    }
    // A signals-only check dispatches no step, so it is not the step's door. It does read the owner's
    // records (the ai step's answer key is its signal), which is memory:read, and nothing more.
    const readerOnly = await mint('wf-check', ['workflow:read', 'workflow:write', 'memory:read', 'memory:read-as-owner']);
    const check = await run('scope-ask', readerOnly, { mode: 'signals-only' });
    assert(check.status === 200, `a check without ai:use: ${check.status} ${JSON.stringify(check.body.error)}`);

    // The owner starts the run.
    const ownerRun = await run('scope-ask', auth, { mode: 'full', target: 'sandbox' });
    assert(ownerRun.status === 200, `the owner runs the ai step: ${ownerRun.status} ${JSON.stringify(ownerRun.body.error)}`);

    // POSITIVE CONTROL: the same agent shape with the step's word, saves and runs the same ai step.
    // memory:read beside it, because the step's answer key is read back by its signal.
    const granted = await mint('wf-ai', ['workflow:read', 'workflow:write', 'ai:use', 'memory:read', 'memory:read-as-owner']);
    const grantedSave = await put('scope-ask-granted', granted, ASK);
    assert(grantedSave.status === 200, `with ai:use the save passes: ${grantedSave.status} ${JSON.stringify(grantedSave.body.error)}`);
    const grantedRun = await run('scope-ask-granted', granted, { mode: 'full', target: 'sandbox' });
    assert(grantedRun.status === 200, `with ai:use the run starts: ${grantedRun.status} ${JSON.stringify(grantedRun.body.error)}`);

    for (const id of ['scope-publish', 'scope-ask', 'scope-ask-granted']) {
      await json(`/v1/workflows/${id}?withRuns=true`, { method: 'DELETE', headers: auth });
    }
  });

  // ── an ecosystem step reaches only the owner's own connected app ──
  // The capability door and a scheduled eco-capability job build the app's address from the
  // caller's own name. A workflow step named the address in full, so it could push the owner's data
  // to, or invoke a capability of, an app another account had connected. Refused at save, and at
  // start through the same validation.
  await test('an ecosystem step reaches only the owner\'s own connected app', async () => {
    const wf = (action: unknown) => ({
      title: { en_US: 'Eco' }, description: { en_US: 'ecosystem target probe' },
      trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
      steps: [{ id: 'push', description: { en_US: 'Push' }, required_to_function: 'none',
        success_signal: { kind: 'deterministic', key: 'eco.probe', op: 'exists' }, action }],
    });
    const someoneElses = `eco:probe-app#someone-else@${NODE_ID}`;
    const own = `eco:probe-app#${ownerName}@${NODE_ID}`;
    for (const action of [
      { kind: 'trigger-geai', geai: someoneElses, capability: 'ping' },
      { kind: 'export-out', geai: someoneElses, from: 'eco.src' },
    ]) {
      const r = await json('/v1/workflows/eco-foreign', { method: 'PUT', headers: auth, body: JSON.stringify(wf(action)) });
      assert(r.status === 400, `${action.kind} to another account's app: expected 400, got ${r.status}`);
      assert(JSON.stringify(r.body.error).includes('probe-app'), `the refusal names the app: ${JSON.stringify(r.body.error)}`);
    }
    // POSITIVE CONTROL: the owner's own app, the same step.
    const ok = await json('/v1/workflows/eco-own', { method: 'PUT', headers: auth, body: JSON.stringify(wf({ kind: 'trigger-geai', geai: own, capability: 'ping' })) });
    assert(ok.status === 200, `the owner's own app: ${ok.status} ${JSON.stringify(ok.body.error)}`);
    for (const id of ['eco-foreign', 'eco-own']) await json(`/v1/workflows/${id}?withRuns=true`, { method: 'DELETE', headers: auth });
  });

  // ── a signal reads the owner's records, and that read is the memory door's read ──
  // Every signal leaf reads an owner record, and a run records what it saw: a json_field leaf keeps
  // the field's value in the run, and workflow:read serves the run. So workflow:read+write alone read
  // any field of any owner record the memory door refused them, and a credential record's fields came
  // back whole where every memory door shows it redacted.
  // The owner-scope read is the whole owner scope, so since 2026-10-15 the memory route asks
  // memory:read-as-owner of anyone who is neither the owner in person nor an app grant. The workflow
  // check asked memory:read alone, so an agent with workflow:read, workflow:write and memory:read
  // read the private field value out of the run (secaudit 2026-10, wf-step-read-skips-read-as-owner).
  await test('a signal that reads an owner record costs memory:read and memory:read-as-owner, at save and at run', async () => {
    const mint = async (name: string, scopes: string[]) => {
      const reg = await json('/v1/agents', {
        method: 'POST', headers: auth,
        body: JSON.stringify({ name, owner: ownerName, capabilities: ['memory'], scopes }),
      });
      assert(reg.status === 201, `create ${name}: ${reg.status} ${JSON.stringify(reg.body)}`);
      const token = await getToken(reg.body.data.agent.gaii, reg.body.data.private_key, true);
      return { Authorization: `Bearer ${token}` };
    };
    const noRead = await mint('wf-noread', ['workflow:read', 'workflow:write']);
    // memory:read and nothing more: what the agent in the finding held. "*" would not help either,
    // because memory:read-as-owner sits outside every wildcard.
    const readOnly = await mint('wf-readonly', ['workflow:read', 'workflow:write', 'memory:read']);
    const reader = await mint('wf-reader', ['workflow:read', 'workflow:write', 'memory:read', 'memory:read-as-owner']);
    const peek = (key: string, path: string) => ({
      title: { en_US: 'Peek' }, description: { en_US: 'a signal that reads a record' },
      trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
      steps: [{
        id: 'peek', description: { en_US: 'Peek' }, required_to_function: 'none',
        success_signal: { kind: 'deterministic', key, op: 'json_field', path, nonempty: true },
        action: { kind: 'human-input', question: { prompt: 'Go?', options: [{ id: 'go', label: 'Go' }] } },
      }],
    });
    const put = (id: string, headers: Record<string, string>, body: unknown) =>
      json(`/v1/workflows/${id}`, { method: 'PUT', headers, body: JSON.stringify(body) });
    const check = (id: string, headers: Record<string, string>) =>
      json(`/v1/workflows/${id}/run`, { method: 'POST', headers, body: JSON.stringify({ mode: 'signals-only' }) });

    // An owner record the agent cannot read through the memory door.
    const w = await json('/v1/memory', { method: 'POST', headers: auth, body: JSON.stringify({ key: 'wfsig.private', value: { secret: 'owner-only-value' }, visibility: 'private' }) });
    assert(w.status === 200 || w.status === 201, `write the owner record: ${w.status}`);
    const direct = await json('/v1/memory/wfsig.private?owner_scope=true', { headers: noRead });
    assert(direct.status === 403, `the memory door refuses the agent: ${direct.status}`);
    // The same door refuses the agent that HAS memory:read, because reading the owner's private
    // record as the owner costs memory:read-as-owner (services/owner/scope-read.ts).
    const directRead = await json('/v1/memory/wfsig.private?owner_scope=true', { headers: readOnly });
    assert(directRead.status === 404, `the memory door hides the owner's private record from memory:read alone: ${directRead.status}`);

    // SAVE: the signal is the read, so it costs the read's word.
    const saved = await put('sig-peek', noRead, peek('wfsig.private', 'secret'));
    assert(saved.status === 403 && saved.body.error?.code === 'SCOPE_DENIED' && /memory:read/.test(saved.body.error?.message ?? ''),
      `a json_field signal by workflow:write alone: ${saved.status} ${JSON.stringify(saved.body.error)}`);
    assert((await json('/v1/workflows/sig-peek', { headers: auth })).status === 404, 'the refused save wrote nothing');
    // An agent step inherits its offer's signals, so it reads too.
    const agentStep = await put('sig-agent', noRead, WORKFLOW);
    assert(agentStep.status === 403 && /memory:read/.test(agentStep.body.error?.message ?? ''),
      `an agent step by workflow:write alone: ${agentStep.status} ${JSON.stringify(agentStep.body.error)}`);

    // RUN: the owner saves it, and a check started by the agent is the same read.
    assert((await put('sig-peek', auth, peek('wfsig.private', 'secret'))).status === 200, 'the owner saves it');
    const refused = await check('sig-peek', noRead);
    assert(refused.status === 403 && /memory:read/.test(refused.body.error?.message ?? ''),
      `a check by workflow:write alone: ${refused.status} ${JSON.stringify(refused.body.error ?? refused.body.data)}`);
    const none = await json('/v1/workflows/sig-peek/runs?include=checks', { headers: auth });
    assert(none.body.data.count === 0, `the refused check recorded nothing, found ${none.body.data.count}`);

    // memory:read alone is refused on both doors, naming the word the memory route asks for. This is
    // the hole the finding recorded: the save passed and the check served the private field value.
    const readOnlySave = await put('sig-peek-ro', readOnly, peek('wfsig.private', 'secret'));
    assert(readOnlySave.status === 403 && readOnlySave.body.error?.code === 'SCOPE_DENIED'
      && /memory:read-as-owner/.test(readOnlySave.body.error?.message ?? ''),
      `a save by memory:read alone: ${readOnlySave.status} ${JSON.stringify(readOnlySave.body.error)}`);
    assert((await json('/v1/workflows/sig-peek-ro', { headers: auth })).status === 404, 'the refused save wrote nothing');
    const readOnlyCheck = await check('sig-peek', readOnly);
    assert(readOnlyCheck.status === 403 && readOnlyCheck.body.error?.code === 'SCOPE_DENIED'
      && /memory:read-as-owner/.test(readOnlyCheck.body.error?.message ?? ''),
      `a check by memory:read alone: ${readOnlyCheck.status} ${JSON.stringify(readOnlyCheck.body.error ?? readOnlyCheck.body.data)}`);
    assert(!JSON.stringify(readOnlyCheck.body).includes('owner-only-value'),
      `the refusal carried the private value: ${JSON.stringify(readOnlyCheck.body).slice(0, 200)}`);
    const stillNone = await json('/v1/workflows/sig-peek/runs?include=checks', { headers: auth });
    assert(stillNone.body.data.count === 0, `the refused check recorded nothing, found ${stillNone.body.data.count}`);

    // POSITIVE CONTROL: the same agent shape holding memory:read-as-owner saves it and checks it.
    const allowedSave = await put('sig-peek-ro', reader, peek('wfsig.private', 'secret'));
    assert(allowedSave.status === 200, `with memory:read-as-owner the save passes: ${allowedSave.status} ${JSON.stringify(allowedSave.body.error)}`);
    const allowed = await check('sig-peek', reader);
    assert(allowed.status === 200, `with memory:read-as-owner the check runs: ${allowed.status} ${JSON.stringify(allowed.body.error)}`);

    await json('/v1/memory/wfsig.private', { method: 'DELETE', headers: auth });
    for (const id of ['sig-peek', 'sig-peek-ro', 'sig-agent']) await json(`/v1/workflows/${id}?withRuns=true`, { method: 'DELETE', headers: auth });
  });

  // The scope check above stops an agent from CREATING such a run. It does not stop one from READING
  // a run the owner started in person: a json_field leaf keeps the field value of an owner record on
  // the run, and GET /v1/workflows/:id/runs/:runId served it to any caller holding workflow:read,
  // withholding only classified values. A caller that does not read the owner's records as the owner
  // (services/owner/scope-read.ts) now gets the states without the values (secaudit 2026-10, the
  // run-read gap beside wf-preflight-skips-step-authority).
  await test('a run\'s observed values are served only to a caller that reads the owner\'s records as the owner', async () => {
    const w = await json('/v1/memory', {
      method: 'POST', headers: auth,
      body: JSON.stringify({ key: 'wfobs.private', value: { pin: 'OWNER-ONLY-4711' }, visibility: 'private' }),
    });
    assert(w.body?.ok === true, `write the owner record: ${w.status} ${JSON.stringify(w.body.error)}`);
    const wf = {
      title: { en_US: 'Peek' }, description: { en_US: 'a signal that reads a record' },
      trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
      steps: [{
        id: 'peek', description: { en_US: 'Peek' }, required_to_function: 'none',
        success_signal: { kind: 'deterministic', key: 'wfobs.private', op: 'json_field', path: 'pin', nonempty: true },
        action: { kind: 'human-input', question: { prompt: 'Go?', options: [{ id: 'go', label: 'Go' }] } },
      }],
    };
    assert((await json('/v1/workflows/obs-peek', { method: 'PUT', headers: auth, body: JSON.stringify(wf) })).status === 200, 'the owner saves it');
    const check = await json('/v1/workflows/obs-peek/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'signals-only' }) });
    assert(check.status === 200, `the owner runs the check: ${check.status} ${JSON.stringify(check.body.error)}`);
    const runId = check.body.data.runId as string;

    // THE OWNER reads what the signal saw, as before.
    const mine = await json(`/v1/workflows/obs-peek/runs/${runId}`, { headers: auth });
    const seenByOwner = mine.body.data?.steps?.peek;
    assert(seenByOwner?.outputObserved?.value === 'OWNER-ONLY-4711',
      `the owner reads the field value: ${JSON.stringify(seenByOwner?.outputObserved)}`);
    assert(seenByOwner?.state === 'green', `the step is green for the owner: ${JSON.stringify(seenByOwner?.state)}`);

    // THE REFUSAL: workflow:read alone reads the run, keeps the state, and gets no value.
    const narrow = await mintAgent('wf-obs-narrow', ['workflow:read']);
    const theirs = await json(`/v1/workflows/obs-peek/runs/${runId}`, { headers: narrow.headers });
    assert(theirs.status === 200, `the run is still readable: ${theirs.status} ${JSON.stringify(theirs.body.error)}`);
    const seen = theirs.body.data?.steps?.peek;
    assert(seen?.state === 'green', `the step's state is still shown: ${JSON.stringify(seen)}`);
    assert(seen?.outputObserved?.value === null && typeof seen?.outputObserved?.withheld === 'string',
      `the observed value is withheld: ${JSON.stringify(seen?.outputObserved)}`);
    assert(!JSON.stringify(theirs.body).includes('OWNER-ONLY-4711'), 'the run carried the owner\'s private value');
    // The run list is the same door, and serves the same observations.
    const list = await json('/v1/workflows/obs-peek/runs?include=checks', { headers: narrow.headers });
    assert(list.status === 200 && !JSON.stringify(list.body).includes('OWNER-ONLY-4711'),
      `the run list carried the owner's private value: ${list.status}`);

    // POSITIVE CONTROL: the same agent shape holding memory:read-as-owner reads the value.
    const asOwner = await mintAgent('wf-obs-asowner', ['workflow:read', 'memory:read', 'memory:read-as-owner']);
    const full = await json(`/v1/workflows/obs-peek/runs/${runId}`, { headers: asOwner.headers });
    assert(full.body.data?.steps?.peek?.outputObserved?.value === 'OWNER-ONLY-4711',
      `with memory:read-as-owner the value is served: ${JSON.stringify(full.body.data?.steps?.peek?.outputObserved)}`);

    await json('/v1/memory/wfobs.private', { method: 'DELETE', headers: auth });
    await json('/v1/workflows/obs-peek?withRuns=true', { method: 'DELETE', headers: auth });
  });

  await test('a run never serves a credential record\'s value, what a signal saw of it or what an older run recorded', async () => {
    const peek = (key: string, path: string) => ({
      title: { en_US: 'Peek' }, description: { en_US: 'a signal that reads a record' },
      trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
      steps: [{
        id: 'peek', description: { en_US: 'Peek' }, required_to_function: 'none',
        success_signal: { kind: 'deterministic', key, op: 'json_field', path, nonempty: true },
        action: { kind: 'human-input', question: { prompt: 'Go?', options: [{ id: 'go', label: 'Go' }] } },
      }],
    });
    const put = (id: string, headers: Record<string, string>, body: unknown) =>
      json(`/v1/workflows/${id}`, { method: 'PUT', headers, body: JSON.stringify(body) });
    const check = (id: string, headers: Record<string, string>) =>
      json(`/v1/workflows/${id}/run`, { method: 'POST', headers, body: JSON.stringify({ mode: 'signals-only' }) });

    // A CREDENTIAL: every memory door shows a key record as { configured: true }. A signal reading
    // it, and a run showing what the signal saw, must show no more than that. The owner's AI key is
    // set on a provider of their own (ai.apikey.provider.<id>); node 4.0.0 removes
    // PUT /v1/openrouter/settings, so the legacy record openrouter.apikey is probed on 3.x only.
    const prov = await json('/v1/ai/providers/wf-probe', {
      method: 'PUT', headers: auth,
      body: JSON.stringify({ title: 'Probe', type: 'openrouter', auth: { type: 'key' }, capabilities: { text: { enabled: true, model: 'openrouter/free' } } }),
    });
    assert(prov.status === 200, `add an AI provider: ${prov.status} ${JSON.stringify(prov.body.error)}`);
    const key = await json('/v1/ai/providers/wf-probe/key', { method: 'PUT', headers: auth, body: JSON.stringify({ api_key: 'sk-or-v1-wfsig-probe-0000000000000000' }) });
    assert(key.status === 200, `store an AI key: ${key.status} ${JSON.stringify(key.body.error)}`);
    const probes: Array<[string, string]> = [['sig-cred', 'ai.apikey.provider.wf-probe']];
    if (!(await removedOn(BASE, AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN))) {
      const legacy = await json('/v1/openrouter/settings', { method: 'PUT', headers: auth, body: JSON.stringify({ apiKey: 'sk-or-v1-wfsig-probe-1111111111111111' }) });
      assert(legacy.status === 200, `store a legacy AI key: ${legacy.status} ${JSON.stringify(legacy.body.error)}`);
      probes.push(['sig-cred-legacy', 'openrouter.apikey']);
    }
    for (const [probe, record] of probes) {
      assert((await put(probe, auth, peek(record, 'encrypted'))).status === 200, `the owner saves the credential probe on ${record}`);
      const credRun = await check(probe, auth);
      assert(credRun.status === 200, `the owner's check on ${record} runs: ${credRun.status}`);
      const served = await json(`/v1/workflows/${probe}/runs/${credRun.body.data.runId}`, { headers: auth });
      const seen = served.body.data?.steps?.peek?.outputObserved;
      assert(seen && typeof seen.value !== 'string',
        `the run must not carry the stored credential ${record}, got ${JSON.stringify(seen)}`);
    }

    // A run recorded before this change can still hold one: the run doors redact what they serve.
    const planted = {
      runId: 'recorded-before', workflowId: 'sig-cred', status: 'partial', mode: 'signals-only', startedAt: new Date().toISOString(),
      steps: { peek: { state: 'green', attempt: 0, reads: ['openrouter.apikey'], writes: [],
        outputObserved: { op: 'json_field', key: 'openrouter.apikey', path: 'encrypted', value: 'CIPHERTEXT-PROBE' } } },
    };
    const plant = await json('/v1/memory', { method: 'POST', headers: auth, body: JSON.stringify({ key: 'workflows.run.sig-cred.recorded-before', value: planted, visibility: 'private' }) });
    assert(plant.status === 200 || plant.status === 201, `record the old run: ${plant.status} ${JSON.stringify(plant.body.error)}`);
    const old = await json('/v1/workflows/sig-cred/runs/recorded-before', { headers: auth });
    assert(old.status === 200 && !JSON.stringify(old.body.data).includes('CIPHERTEXT-PROBE'),
      `GET one run must redact a credential it recorded: ${JSON.stringify(old.body.data?.steps)}`);
    const list = await json('/v1/workflows/sig-cred/runs?include=checks', { headers: auth });
    assert(list.status === 200 && !JSON.stringify(list.body.data).includes('CIPHERTEXT-PROBE'),
      `the run list must redact it too: ${JSON.stringify(list.body.data).slice(0, 300)}`);

    await json('/v1/ai/providers/wf-probe', { method: 'DELETE', headers: auth });
    if (probes.length > 1) await json('/v1/openrouter/settings', { method: 'DELETE', headers: auth });
    for (const [probe] of probes) await json(`/v1/workflows/${probe}?withRuns=true`, { method: 'DELETE', headers: auth });
  });

  // ── the per-run cost cap is in US dollars (2026-09-25) ──
  // A morsel paces what agents store; it is not money, so costCapMorsels could never cap a spend, and
  // nothing ever read it. The cap is maxCostUsd, per run: the engine adds up what the run's own ai
  // steps' model calls cost, and before the next ai step starts it stops the run once the sum has
  // reached the cap.
  await test('costCapMorsels still saves, and the answer says it did nothing and names maxCostUsd (REST and MCP); on 4.0.0 the save is refused, names maxCostUsd and writes nothing', async () => {
    const wf = {
      title: { en_US: 'Morsel cap' }, description: { en_US: 'the old field' },
      trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', costCapMorsels: 5,
      steps: [{ id: 'ask', description: { en_US: 'Ask' }, required_to_function: 'none',
        action: { kind: 'human-input', question: { prompt: 'Go?', options: [{ id: 'go', label: 'Go' }] } } }],
    };
    if (await removedOn(BASE, COST_CAP_MORSELS_REMOVED_IN)) {
      // Node 4.0.0 removes the field: the save is refused before anything is written, on both doors.
      const refused = await json('/v1/workflows/morsel-cap', { method: 'PUT', headers: auth, body: JSON.stringify(wf) });
      const said = JSON.stringify(refused.body.error ?? {});
      assert(refused.status === 400 && refused.body.error?.code === 'WORKFLOW_INVALID',
        `REST: expected 400 WORKFLOW_INVALID, got ${refused.status} ${said}`);
      assert(said.includes('costCapMorsels') && said.includes('maxCostUsd'), `REST: the refusal names the field and maxCostUsd: ${said}`);
      const none = await json('/v1/workflows/morsel-cap', { headers: auth });
      assert(none.status === 404, `REST: nothing was written, got ${none.status}`);
      const saver = await mintAgent('wf-mcp-saver', ['workflow:read', 'workflow:write']);
      const out = await mcpCall(saver.token, 'aimeat_workflow_save', { id: 'morsel-cap-mcp', definition: wf });
      assert(out.isError, `MCP: the save is refused: ${out.raw}`);
      assert(out.raw.includes('costCapMorsels') && out.raw.includes('maxCostUsd'), `MCP: the refusal names the field and maxCostUsd: ${out.raw}`);
      const noneMcp = await json('/v1/workflows/morsel-cap-mcp', { headers: auth });
      assert(noneMcp.status === 404, `MCP: nothing was written, got ${noneMcp.status}`);
      return;
    }
    const saved = await json('/v1/workflows/morsel-cap', { method: 'PUT', headers: auth, body: JSON.stringify(wf) });
    assert(saved.status === 200, `the old field still saves: ${saved.status} ${JSON.stringify(saved.body.error)}`);
    const warned = JSON.stringify(saved.body.data?.warnings ?? []);
    assert(warned.includes('costCapMorsels') && warned.includes('maxCostUsd'),
      `REST: the answer must say the field did nothing and name maxCostUsd: ${warned}`);
    // Without the field there is nothing to say.
    const { costCapMorsels: _dropped, ...plain } = wf;
    void _dropped;
    const quiet = await json('/v1/workflows/morsel-cap', { method: 'PUT', headers: auth, body: JSON.stringify(plain) });
    assert(quiet.status === 200 && quiet.body.data?.warnings === undefined, `no field, no warning: ${JSON.stringify(quiet.body.data?.warnings)}`);
    // The same over MCP, which is where an owner's own AI saves a workflow.
    const saver = await mintAgent('wf-mcp-saver', ['workflow:read', 'workflow:write']);
    const out = await mcpCall(saver.token, 'aimeat_workflow_save', { id: 'morsel-cap-mcp', definition: wf });
    assert(!out.isError, `MCP save: ${out.raw}`);
    assert(out.raw.includes('costCapMorsels') && out.raw.includes('maxCostUsd'), `MCP: the answer must say the same: ${out.raw}`);
    for (const id of ['morsel-cap', 'morsel-cap-mcp']) await json(`/v1/workflows/${id}?withRuns=true`, { method: 'DELETE', headers: auth });
  });

  await test('maxCostUsd stops a run once its ai steps have spent the cap, before the next ai step starts, and says why', async () => {
    // The node talks to a real provider on loopback: its own settings, its own socket, its own
    // accounting. Only the far side of the wire is the stub, and every answer costs two cents.
    const provider = await startFakeAiProvider(0);
    try {
      provider.setDefault('chat', chatJson('the answer', { usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10, cost: 0.02 } }));
      const aim = await json('/v1/memory', {
        method: 'POST', headers: auth,
        body: JSON.stringify({ key: 'openrouter.settings', visibility: 'private', value: { provider: 'custom', baseUrl: provider.baseUrl, model: 'stub/test-model', daily_budget_usd: 5 } }),
      });
      assert(aim.body?.ok === true, `point the owner at the stub: ${aim.status} ${JSON.stringify(aim.body.error)}`);
      const wf = (cap?: number) => ({
        title: { en_US: 'Two answers' }, description: { en_US: 'first, then second' },
        trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
        ...(cap !== undefined ? { maxCostUsd: cap } : {}),
        steps: [
          { id: 'first', description: { en_US: 'First' }, required_to_function: 'none', action: { kind: 'ai', prompt: 'Say one thing.', result_to_key: 'wfcost.first' } },
          { id: 'second', after: ['first'], description: { en_US: 'Second' }, required_to_function: 'none', action: { kind: 'ai', prompt: 'Say another thing.', result_to_key: 'wfcost.second' } },
        ],
      });

      const put = await json('/v1/workflows/cost-capped', { method: 'PUT', headers: auth, body: JSON.stringify(wf(0.01)) });
      assert(put.status === 200, `save with a cap: ${put.status} ${JSON.stringify(put.body.error)}`);
      assert(put.body.data.maxCostUsd === 0.01, `the cap is kept on the workflow: ${JSON.stringify(put.body.data.maxCostUsd)}`);
      const start = await json('/v1/workflows/cost-capped/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'full' }) });
      assert(start.status === 200, `run: ${start.status} ${JSON.stringify(start.body.error)}`);
      const run = await waitForRunEnd('cost-capped', start.body.data.runId);
      assert(run.status === 'stopped', `the run stops at its cap: ${run.status} ${JSON.stringify(run.steps)}`);
      assert(run.steps.first.state === 'green' && Math.abs((run.steps.first.costUsd ?? 0) - 0.02) < 1e-9,
        `the step that crossed the cap finished, and kept what it cost: ${JSON.stringify(run.steps.first)}`);
      assert(run.steps.second.state === 'skipped', `the next ai step did not start: ${run.steps.second.state}`);
      assert(/0\.01/.test(run.reason ?? '') && /0\.02/.test(run.reason ?? ''), `the reason names the cap and the spend: ${run.reason}`);
      assert(provider.requestsFor('chat').length === 1, `the model was asked once, not twice: ${provider.requestsFor('chat').length}`);

      // POSITIVE CONTROL: the same workflow with no cap runs both steps, as before.
      provider.reset();
      const open = await json('/v1/workflows/cost-open', { method: 'PUT', headers: auth, body: JSON.stringify(wf()) });
      assert(open.status === 200, `save without a cap: ${open.status} ${JSON.stringify(open.body.error)}`);
      const openStart = await json('/v1/workflows/cost-open/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'full' }) });
      const openRun = await waitForRunEnd('cost-open', openStart.body.data.runId);
      assert(openRun.status === 'done', `a run with no cap is unchanged: ${openRun.status} ${JSON.stringify(openRun.steps)}`);
      assert(provider.requestsFor('chat').length === 2, `both steps asked the model: ${provider.requestsFor('chat').length}`);
    } finally {
      await forgetStubProvider();
      for (const id of ['cost-capped', 'cost-open']) await json(`/v1/workflows/${id}?withRuns=true`, { method: 'DELETE', headers: auth });
      await provider.close();
    }
  });

  // A6-11. The node's model judging an `llm` signal spends the owner's AI as well. What it spends
  // counts toward the run's cap, and once the run has reached the cap the judge is not asked: the
  // leaf passes, the way it does when the judge is unavailable.
  await test('maxCostUsd counts what the node\'s model spends judging an llm signal, and asks it nothing once the cap is reached', async () => {
    const provider = await startFakeAiProvider(0);
    try {
      provider.setDefault('chat', chatJson('the answer', { usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10, cost: 0.02 } }));
      const aim = await json('/v1/memory', {
        method: 'POST', headers: auth,
        body: JSON.stringify({ key: 'openrouter.settings', visibility: 'private', value: { provider: 'custom', baseUrl: provider.baseUrl, model: 'stub/test-model', daily_budget_usd: 5 } }),
      });
      assert(aim.body?.ok === true, `point the owner at the stub: ${aim.status} ${JSON.stringify(aim.body.error)}`);
      const wf = (cap: number) => ({
        title: { en_US: 'Judged answer' }, description: { en_US: 'an answer the node judges, then another' },
        trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', llm: { approved: true }, maxCostUsd: cap,
        steps: [
          { id: 'first', description: { en_US: 'First' }, required_to_function: 'none',
            action: { kind: 'ai', prompt: 'Say one thing.', result_to_key: 'wfjudge.first' },
            success_signal: { kind: 'llm', key: 'wfjudge.first', ask: 'Is this an answer?' } },
          { id: 'second', after: ['first'], description: { en_US: 'Second' }, required_to_function: 'none', action: { kind: 'ai', prompt: 'Say another thing.', result_to_key: 'wfjudge.second' } },
        ],
      });
      const runOnce = async (id: string, cap: number) => {
        const put = await json(`/v1/workflows/${id}`, { method: 'PUT', headers: auth, body: JSON.stringify(wf(cap)) });
        assert(put.status === 200, `save ${id}: ${put.status} ${JSON.stringify(put.body.error)}`);
        const start = await json(`/v1/workflows/${id}/run`, { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'full' }) });
        assert(start.status === 200, `run ${id}: ${start.status} ${JSON.stringify(start.body.error)}`);
        return waitForRunEnd(id, start.body.data.runId);
      };

      // The first step's own call (two cents) is under a cap of three; the judge's call takes the run
      // past it, so the second step does not start.
      const judged = await runOnce('judge-counted', 0.03);
      assert(judged.status === 'stopped', `the judge's spend counts toward the cap: ${judged.status} ${JSON.stringify(judged.steps)}`);
      assert(Math.abs((judged.signalCostUsd ?? 0) - 0.02) < 1e-9, `the run keeps what the judge cost: ${JSON.stringify(judged.signalCostUsd)}`);
      assert(Math.abs((judged.costCap?.spentUsd ?? 0) - 0.04) < 1e-9, `the stop names both calls: ${JSON.stringify(judged.costCap)}`);
      assert(judged.steps.second.state === 'skipped', `the next ai step did not start: ${judged.steps.second.state}`);
      assert(provider.requestsFor('chat').length === 2, `the step and the judge asked the model, nothing more: ${provider.requestsFor('chat').length}`);

      // With a cap under one call, the first step's own call reaches it, and the judge is not asked.
      provider.reset();
      const pastCap = await runOnce('judge-past-cap', 0.01);
      assert(pastCap.status === 'stopped', `the run stops at its cap: ${pastCap.status}`);
      assert(pastCap.steps.first.state === 'green', `the leaf the judge was not asked about passes: ${JSON.stringify(pastCap.steps.first)}`);
      assert(provider.requestsFor('chat').length === 1, `past the cap the judge is not asked: ${provider.requestsFor('chat').length}`);
    } finally {
      await forgetStubProvider();
      for (const id of ['judge-counted', 'judge-past-cap']) await json(`/v1/workflows/${id}?withRuns=true`, { method: 'DELETE', headers: auth });
      await provider.close();
    }
  });

  // Two ai steps with no order between them start in the same pass, before either cost is known. So
  // the engine sets aside what each ai step is expected to cost before it starts: the most it cost in
  // the workflow's recent runs. A step whose estimate does not fit beside what the running steps hold
  // waits for them, and when none is running the run stops at its cap.
  await test('maxCostUsd holds when two ai steps start in the same pass: each step\'s expected cost is set aside before it starts', async () => {
    const provider = await startFakeAiProvider(0);
    const answer = (cost: number) => chatJson('the answer', { usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10, cost } });
    const spent = (run: any): number => Object.values(run.steps as Record<string, { costUsd?: number }>)
      .reduce((sum, s) => sum + (s.costUsd ?? 0), run.signalCostUsd ?? 0);
    const callsInFlight = async (n: number): Promise<number> => {
      const until = Date.now() + 5000;
      while (provider.requestsFor('chat').length < n && Date.now() < until) await sleep(50);
      return provider.requestsFor('chat').length;
    };
    try {
      provider.setDefault('chat', answer(0.02));
      const aim = await json('/v1/memory', {
        method: 'POST', headers: auth,
        body: JSON.stringify({ key: 'openrouter.settings', visibility: 'private', value: { provider: 'custom', baseUrl: provider.baseUrl, model: 'stub/test-model', daily_budget_usd: 5 } }),
      });
      assert(aim.body?.ok === true, `point the owner at the stub: ${aim.status} ${JSON.stringify(aim.body.error)}`);
      const wf = (cap?: number) => ({
        title: { en_US: 'Side by side' }, description: { en_US: 'two answers with no order between them' },
        trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
        ...(cap !== undefined ? { maxCostUsd: cap } : {}),
        steps: [
          { id: 'left', description: { en_US: 'Left' }, required_to_function: 'none', action: { kind: 'ai', prompt: 'Say one thing.', result_to_key: 'wfpar.left' } },
          { id: 'right', description: { en_US: 'Right' }, required_to_function: 'none', action: { kind: 'ai', prompt: 'Say another thing.', result_to_key: 'wfpar.right' } },
        ],
      });
      const startOnce = async (cap?: number): Promise<string> => {
        const put = await json('/v1/workflows/cost-parallel', { method: 'PUT', headers: auth, body: JSON.stringify(wf(cap)) });
        assert(put.status === 200, `save: ${put.status} ${JSON.stringify(put.body.error)}`);
        const start = await json('/v1/workflows/cost-parallel/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'full' }) });
        assert(start.status === 200, `run: ${start.status} ${JSON.stringify(start.body.error)}`);
        return start.body.data.runId as string;
      };

      // HISTORY: with no cap both steps run, and each costs two cents.
      const history = await waitForRunEnd('cost-parallel', await startOnce());
      assert(history.status === 'done' && Math.abs(spent(history) - 0.04) < 1e-9,
        `the uncapped run spends two cents a step: ${history.status} ${JSON.stringify(history.steps)}`);

      // THE CAP HOLDS. Three cents, and each step is expected to cost two: the second does not start
      // beside the first, and once the first has spent its two, the second's two do not fit.
      provider.reset();
      const capped = await waitForRunEnd('cost-parallel', await startOnce(0.03));
      assert(capped.status === 'stopped', `the run stops rather than start both steps: ${capped.status} ${JSON.stringify(capped.steps)}`);
      assert(spent(capped) <= 0.03 + 1e-9, `the run stays within its cap: it spent ${spent(capped)}`);
      assert(provider.requestsFor('chat').length === 1, `the model was asked once: ${provider.requestsFor('chat').length}`);
      assert(capped.costCap?.stoppedBefore === 'right' && Math.abs((capped.costCap?.neededUsd ?? 0) - 0.02) < 1e-9
        && Math.abs((capped.costCap?.spentUsd ?? 0) - 0.02) < 1e-9,
        `the stop names the step, what it was expected to cost and what was spent: ${JSON.stringify(capped.costCap)}`);
      assert(/0\.02/.test(capped.reason ?? '') && /0\.03/.test(capped.reason ?? ''), `the reason says it in words: ${capped.reason}`);
      assert(Object.values(capped.steps as Record<string, { openCalls?: unknown[] }>).every(s => s.openCalls === undefined),
        `a stopped run holds nothing back: ${JSON.stringify(capped.steps)}`);

      // BOTH FIT. Under five cents the two steps still start together: the provider holds each call
      // open, and both calls arrive before either is answered. Each running step holds its estimate.
      provider.reset();
      provider.setDefault('chat', { kind: 'hold' });
      const sideId = await startOnce(0.05);
      const together = await callsInFlight(2);
      const holding = (await json(`/v1/workflows/cost-parallel/runs/${sideId}`, { headers: auth })).body.data;
      provider.setDefault('chat', answer(0.02));
      provider.releaseHeld();
      assert(together === 2, `both steps asked the model before either answered: ${together}`);
      assert(['left', 'right'].every(id => Math.abs((holding?.steps?.[id]?.openCalls?.[0]?.reservedUsd ?? 0) - 0.02) < 1e-9),
        `each running step's call holds what it is expected to cost: ${JSON.stringify(holding?.steps)}`);
      const side = await waitForRunEnd('cost-parallel', sideId);
      assert(side.status === 'done' && Math.abs(spent(side) - 0.04) < 1e-9, `both steps ran: ${side.status} ${JSON.stringify(side.steps)}`);
      assert(['left', 'right'].every(id => side.steps[id].openCalls === undefined), `an answered call holds nothing back: ${JSON.stringify(side.steps)}`);

      // WAITS, THEN FITS. Under three and a half cents the second step waits while the first runs.
      // The first costs one cent this time, which leaves room for the second's estimate of two.
      provider.reset();
      provider.setDefault('chat', { kind: 'hold' });
      const waitId = await startOnce(0.035);
      await callsInFlight(1);
      await sleep(500);
      const alone = provider.requestsFor('chat').length;
      const waiting = (await json(`/v1/workflows/cost-parallel/runs/${waitId}`, { headers: auth })).body.data;
      provider.setDefault('chat', answer(0.01));
      provider.releaseHeld();
      assert(alone === 1, `the second step waits while the first runs: ${alone} calls in flight`);
      assert(waiting?.steps?.right?.state === 'pending' && waiting?.status === 'waiting-step', `it waits as a pending step: ${JSON.stringify(waiting?.steps)}`);
      const waited = await waitForRunEnd('cost-parallel', waitId);
      assert(waited.status === 'done' && Math.abs(spent(waited) - 0.02) < 1e-9,
        `the second step started once the first's real cost left room: ${waited.status} ${JSON.stringify(waited.steps)}`);
      assert(provider.requestsFor('chat').length === 2, `each step asked the model once: ${provider.requestsFor('chat').length}`);
    } finally {
      await forgetStubProvider();
      await json('/v1/workflows/cost-parallel?withRuns=true', { method: 'DELETE', headers: auth });
      await provider.close();
    }
  });

  // While an ai step's model call runs, the watchdog does not end the step by its output, also when
  // the step's result key is already filled, here by the run before: only the call's answer or the
  // step's timeout ends it. The call holds its share of maxCostUsd until it answers, and a step
  // waiting for room waits for that answer. The watchdog passes once a minute.
  await test('maxCostUsd: while a call is open the watchdog leaves its step to the answer, the call keeps its hold, and the waiting step starts after it answers', async () => {
    const provider = await startFakeAiProvider(0);
    const answer = (cost: number, text = 'the answer') => chatJson(text, { usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10, cost } });
    const spent = (run: any): number => Object.values(run.steps as Record<string, { costUsd?: number }>)
      .reduce((sum, s) => sum + (s.costUsd ?? 0), run.signalCostUsd ?? 0);
    const held = (run: any): number => Object.values(run.steps as Record<string, { openCalls?: Array<{ reservedUsd?: number }> }>)
      .reduce((sum, s) => sum + (s.openCalls ?? []).reduce((n, c) => n + (c.reservedUsd ?? 0), 0), 0);
    const readRun = async (runId: string) => (await json(`/v1/workflows/cost-held/runs/${runId}`, { headers: auth })).body.data;
    try {
      provider.setDefault('chat', answer(0.02));
      const aim = await json('/v1/memory', {
        method: 'POST', headers: auth,
        body: JSON.stringify({ key: 'openrouter.settings', visibility: 'private', value: { provider: 'custom', baseUrl: provider.baseUrl, model: 'stub/test-model', daily_budget_usd: 5 } }),
      });
      assert(aim.body?.ok === true, `point the owner at the stub: ${aim.status} ${JSON.stringify(aim.body.error)}`);
      const wf = (cap?: number) => ({
        title: { en_US: 'Held call' }, description: { en_US: 'two answers with no order between them' },
        trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
        ...(cap !== undefined ? { maxCostUsd: cap } : {}),
        steps: [
          { id: 'left', description: { en_US: 'Left' }, required_to_function: 'none', action: { kind: 'ai', prompt: 'Say one thing.', result_to_key: 'wfheld.left' } },
          { id: 'right', description: { en_US: 'Right' }, required_to_function: 'none', action: { kind: 'ai', prompt: 'Say another thing.', result_to_key: 'wfheld.right' } },
        ],
      });
      const startOnce = async (cap?: number): Promise<string> => {
        const put = await json('/v1/workflows/cost-held', { method: 'PUT', headers: auth, body: JSON.stringify(wf(cap)) });
        assert(put.status === 200, `save: ${put.status} ${JSON.stringify(put.body.error)}`);
        const start = await json('/v1/workflows/cost-held/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'full' }) });
        assert(start.status === 200, `run: ${start.status} ${JSON.stringify(start.body.error)}`);
        return start.body.data.runId as string;
      };

      // HISTORY: with no cap both steps run, each costs two cents and fills its result key.
      const history = await waitForRunEnd('cost-held', await startOnce());
      assert(history.status === 'done' && Math.abs(spent(history) - 0.04) < 1e-9,
        `the uncapped run spends two cents a step: ${history.status} ${JSON.stringify(history.steps)}`);

      // Three cents, each step expected to cost two: left starts, right waits, and the provider holds
      // left's call open.
      provider.reset();
      provider.setDefault('chat', { kind: 'hold' });
      const runId = await startOnce(0.03);
      const until = Date.now() + 5000;
      while (provider.requestsFor('chat').length < 1 && Date.now() < until) await sleep(50);

      // The watchdog's pass finds left's result key filled by the run before. It records what the
      // signal saw, and leaves left to its open call.
      let passed = await readRun(runId);
      const passBy = Date.now() + 75_000;
      while (!passed?.steps?.left?.outputObserved && Date.now() < passBy) { await sleep(500); passed = await readRun(runId); }
      await sleep(500);
      passed = await readRun(runId);
      const beside = provider.requestsFor('chat').length;
      provider.setDefault('chat', answer(0.01, 'the answer of this run'));
      assert(!!passed?.steps?.left?.outputObserved, `the watchdog passed within 75 s: ${JSON.stringify(passed?.steps?.left)}`);
      assert(passed.steps.left.state === 'dispatched', `the watchdog left the step to its open call: ${JSON.stringify(passed.steps.left)}`);
      assert(beside === 1, `the waiting step did not start beside the open call: ${beside} calls`);
      assert(passed.steps.right.state === 'pending' && passed.status === 'waiting-step', `right waits for the call to answer: ${passed.status} ${JSON.stringify(passed.steps.right)}`);
      assert(Math.abs(held(passed) - 0.02) < 1e-9 && spent(passed) === 0, `the open call still holds its share, and nothing is spent yet: ${JSON.stringify(passed.steps)}`);

      // The call answers, one cent: left takes its own answer, which leaves room for right's two, and right starts.
      provider.releaseHeld();
      const done = await waitForRunEnd('cost-held', runId);
      assert(done.status === 'done' && Math.abs(spent(done) - 0.02) < 1e-9 && held(done) === 0,
        `right started once the call answered, and the run holds nothing: ${done.status} ${JSON.stringify(done.steps)}`);
      assert(provider.requestsFor('chat').length === 2, `each step asked the model once: ${provider.requestsFor('chat').length}`);
      const left = (await json('/v1/memory/wfheld.left', { headers: auth })).body?.data?.value;
      assert(left === 'the answer of this run', `left holds its own call's answer, not the run before's: ${JSON.stringify(left)}`);
    } finally {
      await forgetStubProvider();
      await json('/v1/workflows/cost-held?withRuns=true', { method: 'DELETE', headers: auth });
      for (const key of ['wfheld.left', 'wfheld.right']) await json(`/v1/memory/${key}`, { method: 'DELETE', headers: auth });
      await provider.close();
    }
  });

  // ── a run the trigger starts answers to whoever saved the workflow (2026-09-25) ──
  // Nobody sits at the screen when a schedule or an event starts a run, so the run acts on the
  // authority of the principal that saved the workflow. If that principal is gone, or no longer holds
  // the words the steps need, the run does not start: the refusal is on the run list, and the owner
  // is told once, with a way to run it once as themselves and a way to approve the permissions again.
  const triggered = (key: string) => ({
    title: { en_US: 'On a write' }, description: { en_US: 'asks the owner when a key is written' },
    trigger: { kind: 'event', on: 'memory.write', match: { key } }, vars: [], on_step_fail: 'inspect',
    steps: [{
      id: 'ask', description: { en_US: 'Ask' }, required_to_function: 'none',
      action: { kind: 'human-input', question: { prompt: 'Go on?', options: [{ id: 'go', label: 'Go' }] }, answer_to_key: `${key.replace('.*', '')}.answer` },
    }],
  });
  const refusalNotifs = async (): Promise<any[]> => {
    const { body } = await json('/v1/notifications', { headers: auth });
    return ((body.data?.notifications ?? []) as any[]).filter(n => n.type === 'workflow_run_refused');
  };

  await test('a workflow the owner saves in person names the owner as its saver, and its trigger starts a run as before', async () => {
    const put = await json('/v1/workflows/owner-trig', { method: 'PUT', headers: auth, body: JSON.stringify(triggered('wfown.fire.*')) });
    assert(put.status === 200, `save: ${put.status} ${JSON.stringify(put.body.error)}`);
    assert(put.body.data.savedBy?.kind === 'owner', `the saved workflow says who saved it: ${JSON.stringify(put.body.data.savedBy)}`);
    await writeMem('wfown.fire.1', 'go');
    await sleep(800);
    const runs = await json('/v1/workflows/owner-trig/runs', { headers: auth });
    assert(runs.body.data.count === 1 && runs.body.data.runs[0].status === 'waiting-step',
      `the trigger's run started and asked the owner: ${JSON.stringify(runs.body.data.runs?.map((r: any) => r.status))}`);
    await json(`/v1/workflows/owner-trig/runs/${runs.body.data.runs[0].runId}/cancel`, { method: 'POST', headers: auth, body: '{}' });
    await json('/v1/workflows/owner-trig?withRuns=true', { method: 'DELETE', headers: auth });
  });

  await test('a trigger does not start a run of a workflow whose saving agent lost a word it needs: one refusal on the run list, one notification with two actions, and "Run as me" starts it once as the owner', async () => {
    const saver = await mintAgent('wf-trig-saver', ['workflow:read', 'workflow:write', 'memory:read', 'memory:read-as-owner']);
    const put = await json('/v1/workflows/agent-trig', { method: 'PUT', headers: saver.headers, body: JSON.stringify(triggered('wftrig.fire.*')) });
    assert(put.status === 200, `the agent saves it: ${put.status} ${JSON.stringify(put.body.error)}`);
    // The owner takes memory:read away from that agent. The step reads the answer back, so it needs it.
    const narrowed = await json('/v1/agents/wf-trig-saver/scopes', { method: 'PATCH', headers: auth, body: JSON.stringify({ scopes: ['workflow:read', 'workflow:write'] }) });
    assert(narrowed.status === 200, `narrow the agent: ${narrowed.status} ${JSON.stringify(narrowed.body.error)}`);

    const before = await refusalNotifs();
    await writeMem('wftrig.fire.1', 'go');
    await sleep(800);
    await writeMem('wftrig.fire.2', 'go again');
    await sleep(800);

    const runs = await json('/v1/workflows/agent-trig/runs', { headers: auth });
    assert(runs.body.data.count === 1, `two refused starts are one record: ${runs.body.data.count} ${JSON.stringify(runs.body.data.runs?.map((r: any) => r.status))}`);
    const refused = runs.body.data.runs[0];
    assert(refused.status === 'refused', `the run did not start: ${refused.status}`);
    assert(refused.refusal?.attempts === 2, `the record counts both starts: ${JSON.stringify(refused.refusal)}`);
    assert(/wf-trig-saver/.test(refused.reason ?? '') && /memory:read/.test(refused.reason ?? ''), `the reason names the agent and the word: ${refused.reason}`);
    assert(Object.values(refused.steps).every((s: any) => s.state === 'skipped'), `no step ran: ${JSON.stringify(refused.steps)}`);
    assert(put.body.data.savedBy?.kind === 'agent' && put.body.data.savedBy?.id === saver.gaii,
      `the saved workflow names the agent that saved it: ${JSON.stringify(put.body.data.savedBy)}`);

    const fresh = (await refusalNotifs()).filter(n => !before.some(b => b.id === n.id));
    assert(fresh.length === 1, `one notification for two refused starts: ${fresh.length}`);
    const note = fresh[0];
    assert(/wf-trig-saver/.test(note.body) && /memory:read/.test(note.body), `the notification names the agent and the word: ${note.body}`);
    const runAsMe = (note.actions ?? []).find((a: any) => a.id === 'run-as-me');
    const approve = (note.actions ?? []).find((a: any) => a.id === 'approve-again');
    assert((note.actions ?? []).length === 2, `two actions: ${JSON.stringify(note.actions)}`);
    assert(runAsMe?.kind === 'api' && runAsMe.method === 'POST' && runAsMe.endpoint === `/v1/workflows/agent-trig/runs/${refused.runId}/run-as-owner`,
      `"Run as me" calls the owner's door for this refusal: ${JSON.stringify(runAsMe)}`);
    assert(approve?.kind === 'navigate' && /tab=agents/.test(approve.link) && /agent=wf-trig-saver/.test(approve.link),
      `"Approve again" opens that agent's permissions: ${JSON.stringify(approve)}`);
    // Each button carries its own words, a key under `notiftext.`, so the bell and the Notifications
    // page say it in the reader's language; `label` stays the English fallback a push shows.
    assert(runAsMe?.i18n?.key === 'workflow_run_refused.run_as_me' && approve?.i18n?.key === 'workflow_run_refused.approve_again',
      `the buttons say their words in the reader's language: ${JSON.stringify(note.actions)}`);

    // In chat: the owner's AI reads the same refusal with aimeat_workflow_get.
    const reader = await mintAgent('wf-trig-reader', ['workflow:read']);
    const got = await mcpCall(reader.token, 'aimeat_workflow_get', { id: 'agent-trig' });
    assert(!got.isError && got.raw.includes('refused') && got.raw.includes('memory:read'), `MCP shows the refusal and why: ${got.raw.slice(0, 400)}`);

    // "Run as me" is the owner's own door: the agent that saved it is refused, and nothing starts.
    const byAgent = await json(runAsMe.endpoint, { method: 'POST', headers: saver.headers, body: '{}' });
    assert(byAgent.status === 403, `an agent cannot run it as the owner: ${byAgent.status}`);
    // Another account cannot reach it at all.
    const otherName = `wfother${Date.now()}`;
    const other = await registerOwner(BASE, otherName);
    const otherAuth = { Authorization: `Bearer ${other.token}` };
    const foreign = await json(runAsMe.endpoint, { method: 'POST', headers: otherAuth, body: '{}' });
    assert(foreign.status === 404, `another owner finds no such run: ${foreign.status}`);
    const still = await json('/v1/workflows/agent-trig/runs', { headers: auth });
    assert(still.body.data.count === 1, `the refused presses started nothing: ${still.body.data.count}`);

    // The owner presses it, and the run starts on the owner's own authority.
    const tap = await json(runAsMe.endpoint, { method: 'POST', headers: auth, body: '{}' });
    assert(tap.status === 200 && typeof tap.body.data?.runId === 'string' && tap.body.data.runId !== refused.runId,
      `"Run as me" starts a run: ${tap.status} ${JSON.stringify(tap.body.data ?? tap.body.error)}`);
    const started = await json(`/v1/workflows/agent-trig/runs/${tap.body.data.runId}`, { headers: auth });
    assert(started.body.data?.status === 'waiting-step', `the run is going and asks the owner: ${started.body.data?.status}`);
    const again = await json(runAsMe.endpoint, { method: 'POST', headers: auth, body: '{}' });
    assert(again.status === 409, `a second press starts nothing more: ${again.status}`);

    await json(`/v1/workflows/agent-trig/runs/${tap.body.data.runId}/cancel`, { method: 'POST', headers: auth, body: '{}' });
    await json('/v1/workflows/agent-trig?withRuns=true', { method: 'DELETE', headers: auth });
  });

  // "Run as me" is one press on ONE definition: the one the refusal pinned and the owner was shown.
  // It started the workflow BY ID, so the engine loaded the CURRENT definition and ran it as the
  // owner in person, with no step-permission check and with the run's AI calls going out as the
  // owner. A save by another principal between the refusal and the press therefore spent the
  // owner's approval on steps they had never read (secaudit 2026-10,
  // wf-run-as-owner-not-bound-to-refused-snapshot). Both assertions below failed on the code before
  // the fix: the press answered 200 and started a run of the second agent's definition.
  await test('"Run as me" starts nothing when the workflow was saved again after the refusal, and still starts a refused run nobody touched', async () => {
    const words = ['workflow:read', 'workflow:write', 'memory:read', 'memory:read-as-owner'];
    const first = await mintAgent('wf-snap-x', words);
    const second = await mintAgent('wf-snap-y', words);
    const cases = [['snap-changed', 'wfsnapa.fire.*'], ['snap-same', 'wfsnapb.fire.*']] as const;
    for (const [id, key] of cases) {
      const put = await json(`/v1/workflows/${id}`, { method: 'PUT', headers: first.headers, body: JSON.stringify(triggered(key)) });
      assert(put.status === 200, `${id}: the first agent saves it: ${put.status} ${JSON.stringify(put.body.error)}`);
    }
    // The owner takes the read word away, so both triggers refuse.
    const narrowed = await json('/v1/agents/wf-snap-x/scopes', { method: 'PATCH', headers: auth, body: JSON.stringify({ scopes: ['workflow:read', 'workflow:write'] }) });
    assert(narrowed.status === 200, `narrow the first agent: ${narrowed.status} ${JSON.stringify(narrowed.body.error)}`);
    await writeMem('wfsnapa.fire.1', 'go');
    await sleep(800);
    await writeMem('wfsnapb.fire.1', 'go');
    await sleep(800);

    const refusedOf = async (id: string) => {
      const runs = await json(`/v1/workflows/${id}/runs`, { headers: auth });
      const found = ((runs.body.data?.runs ?? []) as any[]).find(r => r.status === 'refused');
      assert(!!found, `${id}: the trigger's start was refused: ${JSON.stringify((runs.body.data?.runs ?? []).map((r: any) => r.status))}`);
      return found;
    };
    const changed = await refusedOf('snap-changed');
    const untouched = await refusedOf('snap-same');

    // The second agent saves a different definition under the same id.
    const other = JSON.parse(JSON.stringify(triggered('wfsnapa.fire.*')));
    other.description = { en_US: 'a different definition, saved after the refusal' };
    other.steps[0].action.question = { prompt: 'Send the money?', options: [{ id: 'go', label: 'Go' }] };
    const resave = await json('/v1/workflows/snap-changed', { method: 'PUT', headers: second.headers, body: JSON.stringify(other) });
    assert(resave.status === 200, `the second agent saves a different definition: ${resave.status} ${JSON.stringify(resave.body.error)}`);

    // THE REFUSAL: the press starts nothing and says the definition is not the one it shows.
    const press = await json(`/v1/workflows/snap-changed/runs/${changed.runId}/run-as-owner`, { method: 'POST', headers: auth, body: '{}' });
    assert(press.status === 409 && press.body.error?.code === 'DEFINITION_CHANGED',
      `"Run as me" after another principal's save: ${press.status} ${JSON.stringify(press.body.error ?? press.body.data)}`);
    const after = await json('/v1/workflows/snap-changed/runs?include=checks', { headers: auth });
    assert(((after.body.data?.runs ?? []) as any[]).every(r => r.status === 'refused'),
      `nothing was started: ${JSON.stringify((after.body.data?.runs ?? []).map((r: any) => r.status))}`);
    assert(!(await refusedOf('snap-changed')).refusal?.ranAsOwner,
      'the refusal records no run, because none was started');

    // POSITIVE CONTROL: the refused run whose definition nobody replaced still runs as the owner.
    const good = await json(`/v1/workflows/snap-same/runs/${untouched.runId}/run-as-owner`, { method: 'POST', headers: auth, body: '{}' });
    assert(good.status === 200 && typeof good.body.data?.runId === 'string',
      `an untouched refused run still starts: ${good.status} ${JSON.stringify(good.body.error ?? good.body.data)}`);
    const started = await json(`/v1/workflows/snap-same/runs/${good.body.data.runId}`, { headers: auth });
    assert(started.body.data?.status === 'waiting-step', `the started run is going: ${started.body.data?.status}`);

    await json(`/v1/workflows/snap-same/runs/${good.body.data.runId}/cancel`, { method: 'POST', headers: auth, body: '{}' });
    for (const [id] of cases) await json(`/v1/workflows/${id}?withRuns=true`, { method: 'DELETE', headers: auth });
    for (const key of ['wfsnapa.fire.1', 'wfsnapb.fire.1']) await json(`/v1/memory/${key}`, { method: 'DELETE', headers: auth });
  });

  // ── an agent step costs work:request, for a workflow saved from 2026-09-25 on (2026-09-25) ──
  // Giving one of the owner's agents work is what work:request names. A new save or update asks it
  // of the saver, and a run asks it of the starter; each workflow keeps the rules it was saved under
  // (`authority`), so one saved before keeps running without it, by hand and by its trigger.
  const cancelOpen = async (id: string) => {
    const runs = await json(`/v1/workflows/${id}/runs`, { headers: auth });
    for (const r of runs.body.data?.runs ?? []) {
      if (r.status === 'running' || r.status === 'waiting-step') await json(`/v1/workflows/${id}/runs/${r.runId}/cancel`, { method: 'POST', headers: auth, body: '{}' });
    }
  };

  await test('a new save with an agent step asks the saver for work:request, and a workflow saved before still runs without it', async () => {
    const noWord = await mintAgent('wf-giver-no', ['workflow:read', 'workflow:write', 'memory:read', 'memory:read-as-owner']);
    const refused = await json('/v1/workflows/give-new', { method: 'PUT', headers: noWord.headers, body: JSON.stringify(WORKFLOW) });
    assert(refused.status === 403 && refused.body.error?.code === 'SCOPE_DENIED' && /work:request/.test(refused.body.error?.message ?? ''),
      `an agent step saved without work:request: ${refused.status} ${JSON.stringify(refused.body.error)}`);
    assert((await json('/v1/workflows/give-new', { headers: auth })).status === 404, 'the refused save wrote nothing');

    const withWord = await mintAgent('wf-giver', ['workflow:read', 'workflow:write', 'memory:read', 'memory:read-as-owner', 'work:request']);
    const saved = await json('/v1/workflows/give-new', { method: 'PUT', headers: withWord.headers, body: JSON.stringify(WORKFLOW) });
    assert(saved.status === 200 && saved.body.data.authority === 2,
      `with work:request it saves, under the new rules: ${saved.status} ${JSON.stringify(saved.body.data?.authority ?? saved.body.error)}`);
    const newRun = await json('/v1/workflows/give-new/run', { method: 'POST', headers: noWord.headers, body: JSON.stringify({ mode: 'full', target: 'sandbox' }) });
    assert(newRun.status === 403 && /work:request/.test(newRun.body.error?.message ?? ''), `starting it without work:request: ${newRun.status}`);

    // The same steps as a workflow saved before this change records them: no authority, no savedBy.
    const old = { ...saved.body.data, id: 'give-old', createdBy: noWord.gaii };
    delete old.authority;
    delete old.savedBy;
    const plant = await json('/v1/memory', { method: 'POST', headers: auth, body: JSON.stringify({ key: 'workflows.def.give-old', value: old, visibility: 'private' }) });
    assert(plant.body?.ok === true, `record the older workflow: ${plant.status} ${JSON.stringify(plant.body.error)}`);
    const oldRun = await json('/v1/workflows/give-old/run', { method: 'POST', headers: noWord.headers, body: JSON.stringify({ mode: 'full', target: 'sandbox' }) });
    assert(oldRun.status === 200 && oldRun.body.data?.skipped !== true,
      `a workflow saved before keeps running without work:request: ${oldRun.status} ${JSON.stringify(oldRun.body.error ?? oldRun.body.data)}`);

    for (const id of ['give-new', 'give-old']) { await cancelOpen(id); await json(`/v1/workflows/${id}?withRuns=true`, { method: 'DELETE', headers: auth }); }
  });

  await test('a trigger asks the agent that saved a workflow for work:request only when it was saved under the new rules', async () => {
    const giver = await mintAgent('wf-trig-giver', ['workflow:read', 'workflow:write', 'memory:read', 'memory:read-as-owner', 'work:request']);
    const wf = { ...WORKFLOW, title: { en_US: 'Give on a write' }, trigger: { kind: 'event', on: 'memory.write', match: { key: 'wfgive.fire.*' } }, steps: [WORKFLOW.steps[0]] };
    const put = await json('/v1/workflows/give-trig', { method: 'PUT', headers: giver.headers, body: JSON.stringify(wf) });
    assert(put.status === 200, `the agent saves it: ${put.status} ${JSON.stringify(put.body.error)}`);
    const narrowed = await json('/v1/agents/wf-trig-giver/scopes', { method: 'PATCH', headers: auth, body: JSON.stringify({ scopes: ['workflow:read', 'workflow:write', 'memory:read', 'memory:read-as-owner'] }) });
    assert(narrowed.status === 200, `the owner takes work:request away: ${narrowed.status}`);

    await writeMem('wfgive.fire.1', 'go');
    await sleep(800);
    let runs = await json('/v1/workflows/give-trig/runs', { headers: auth });
    assert(runs.body.data.runs?.[0]?.status === 'refused' && /work:request/.test(runs.body.data.runs[0].reason ?? ''),
      `saved under the new rules, its trigger asks for work:request: ${JSON.stringify(runs.body.data.runs?.map((r: any) => [r.status, r.reason]))}`);

    // The same workflow as a save before this change recorded it: its first author, and no authority.
    const def = (await json('/v1/workflows/give-trig', { headers: auth })).body.data;
    delete def.authority;
    delete def.savedBy;
    const plant = await json('/v1/memory', { method: 'POST', headers: auth, body: JSON.stringify({ key: 'workflows.def.give-trig', value: def, visibility: 'private' }) });
    assert(plant.body?.ok === true, `record it as the older save: ${plant.status} ${JSON.stringify(plant.body.error)}`);
    await writeMem('wfgive.fire.2', 'go');
    await sleep(800);
    runs = await json('/v1/workflows/give-trig/runs', { headers: auth });
    const started = (runs.body.data.runs ?? []).find((r: any) => r.status !== 'refused');
    assert(started?.status === 'waiting-step', `saved before, its trigger's run starts: ${JSON.stringify(runs.body.data.runs?.map((r: any) => r.status))}`);

    await cancelOpen('give-trig');
    await json('/v1/workflows/give-trig?withRuns=true', { method: 'DELETE', headers: auth });
  });

  console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
  if (failed > 0) process.exit(1);
}

run().catch(err => { console.error(err); process.exit(1); });
