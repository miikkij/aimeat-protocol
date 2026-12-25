/**
 * @file e2e-workflows-human.ts
 * @description E2E for human-in-the-loop workflow steps (the `human-input` step action). Covers:
 *   save-time validation (retry rejected, on_timeout=default needs a valid default_option), the
 *   blueprint rendering the human node (answer key in writes), a full-live run parking on
 *   waiting-human (pending-inputs roster + answer validation + 409 double-answer), the approve path
 *   (downstream dispatches), the decline path (downstream input-red via a json_field gate → run
 *   partial), and a sandbox run writing the answer under the wf-test prefix. Timeout policies are
 *   unit-covered (test/unit/workflow-human-input.test.ts — the 60s sweep isn't black-box-able). Run:
 *   cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=workflows-human
 * @version-history
 *   2026-12-25 — Rule 2b: the two refused workflows are not stored.
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   v1.3.0 — 2026-11-15 — Audit L125: every fixed sleep after a task end or an answer is a bounded poll
 *     of the run (waitRun) until the expected step state, so a slower dispatch no longer races them.
 *   v1.2.0 — 2026-10-08 — aiprov D16: a review keeps the reviewed content's level (an assisted draft
 *     stays assisted) and adds editorial control.
 *   v1.1.0 — 2026-08-01 — TARGET-058 Phase 4: the gate step declares `reviews_key`, and a new test
 *     proves that answering it stamps the REVIEWED content with humanInvolvement
 *     'editorial-control' naming the reviewer — the only upgrade path the engine has.
 *   v1.0.0 — 2026-07-16 — Initial human-input coverage (happy + decline + sandbox + validation).
 */
const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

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
import { sameJson } from './helpers/same-json.js';
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

const ownerName = `hwfowner${Date.now()}`;
const agentName = 'hwf-bot';
let auth: Record<string, string> = {};

async function writeMem(key: string, value: string) {
  const { status, body } = await json('/v1/memory', { method: 'POST', headers: auth, body: JSON.stringify({ key, value, visibility: 'private' }) });
  assert(status === 200 || status === 201, `writeMem ${key}: ${status} ${JSON.stringify(body)}`);
}

// draft (agent step): produces plan.draft. ship (agent step): gated on the human decision.
const DRAFT_OFFER = {
  id: 'draft', title: 'Draft', ask: 'produce the draft plan',
  deliverable: { format: 'document', location: { key: 'plan.draft' } },
  required_to_function: { kind: 'deterministic', key: 'config.enabled', op: 'exists' },
  success_signal: { kind: 'deterministic', key: 'plan.draft', op: 'nonempty' },
};
const SHIP_OFFER = {
  id: 'ship', title: 'Ship', ask: 'ship the approved plan',
  deliverable: { format: 'document', location: { key: 'plan.shipped' } },
  required_to_function: { kind: 'deterministic', key: 'plan.draft', op: 'nonempty' },
  success_signal: { kind: 'deterministic', key: 'plan.shipped', op: 'nonempty' },
};

const HUMAN_STEP = {
  id: 'gate', after: ['draft'], description: { en_US: 'Owner approval gate' },
  required_to_function: 'none',
  action: {
    kind: 'human-input',
    question: {
      header: 'Approval',
      prompt: 'Ship the plan for run {run}?',
      options: [{ id: 'approve', label: 'Approve' }, { id: 'reject', label: 'Reject' }],
    },
    answer_to_key: 'gate.decision',
    // TARGET-058: the question puts plan.draft in front of the person, so answering it IS a step
    // where the substance is read and can be rejected — the one thing that upgrades a provenance
    // record's humanInvolvement to 'editorial-control'.
    reviews_key: 'plan.draft',
  },
};

// draft → gate (human) → ship, where ship's input gate reads the human decision.
const WORKFLOW = {
  title: { en_US: 'Gated pipeline' }, description: { en_US: 'draft → human gate → ship' },
  trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
  steps: [
    { id: 'draft', agent: agentName, offer: 'draft', description: { en_US: 'Draft' }, required_to_function: 'none', timeout_min: 10 },
    HUMAN_STEP,
    {
      id: 'ship', agent: agentName, offer: 'ship', after: ['gate'], description: { en_US: 'Ship' }, timeout_min: 10,
      required_to_function: {
        all: [
          { kind: 'deterministic', key: 'plan.draft', op: 'nonempty' },
          { kind: 'deterministic', key: 'gate.decision', op: 'json_field', path: 'pick', equals: 'approve' },
        ],
      },
    },
  ],
};

/** Poll a run until `done(run)` holds: onTaskTerminal and the answer's dispatch run after the
 *  response, so a fixed sleep raced them. Fails after 15 s, naming what never arrived. */
async function waitRun(wf: string, runId: string, done: (run: any) => boolean, what: string): Promise<any> {
  const until = Date.now() + 15_000;
  for (;;) {
    const { body } = await json(`/v1/workflows/${wf}/runs/${runId}`, { headers: auth });
    if (body?.data && done(body.data)) return body.data;
    if (Date.now() > until) throw new Error(`run ${runId} never reached ${what}: ${JSON.stringify(body?.data?.steps ?? body).slice(0, 300)}`);
    await sleep(100);
  }
}

/** Start a full run and drive `draft` to green; returns the runId with `gate` waiting-human. */
async function startAndReachGate(mode: 'full', target?: 'sandbox', wf = 'gated'): Promise<string> {
  const { status, body } = await json(`/v1/workflows/${wf}/run`, { method: 'POST', headers: auth, body: JSON.stringify({ mode, target }) });
  assert(status === 200, `run start ${status}: ${JSON.stringify(body)}`);
  const runId = body.data.runId;

  const { body: r0 } = await json(`/v1/workflows/${wf}/runs/${runId}`, { headers: auth });
  const draftTask = r0.data.steps.draft.taskIds?.[0];
  assert(typeof draftTask === 'string', 'draft dispatched a task');
  const prefix = r0.data.keyPrefix ?? '';
  await writeMem(`${prefix}plan.draft`, 'the draft plan');
  const c = await json(`/v1/agents/${agentName}/tasks/${draftTask}/complete`, { method: 'POST', headers: auth, body: JSON.stringify({ message: 'done' }) });
  assert(c.status === 200, `complete draft ${c.status}: ${JSON.stringify(c.body)}`);
  await waitRun(wf, runId, r => r.steps.gate.state === 'waiting-human', 'gate waiting-human');
  return runId;
}

// The same pipeline with the decision read by `when`: a branch the person did not choose is no failure.
const WHEN_APPROVED = { kind: 'deterministic', key: 'gate.decision', op: 'json_field', path: 'pick', equals: 'approve' };
const WORKFLOW_WHEN = {
  ...WORKFLOW,
  title: { en_US: 'Gated pipeline, when' },
  steps: [
    WORKFLOW.steps[0],
    HUMAN_STEP,
    { id: 'ship', agent: agentName, offer: 'ship', after: ['gate'], description: { en_US: 'Ship' }, timeout_min: 10, when: WHEN_APPROVED },
    // The rest of the branch: it comes only after ship, so it goes with it.
    { id: 'announce', agent: agentName, offer: 'ship', after: ['ship'], description: { en_US: 'Announce' }, timeout_min: 10 },
  ],
};

async function run() {
  console.log('\n=== AIMEAT Workflows Human-Input E2E ===\n');

  await test('Register owner + agent + offers', async () => {
    const owner = await registerOwner(BASE, ownerName);
    auth = { Authorization: `Bearer ${owner.token}` };
    const a = await json('/v1/agents', { method: 'POST', headers: auth, body: JSON.stringify({ name: agentName, owner: ownerName, capabilities: ['memory'] }) });
    assert(a.status === 201, `agent ${a.status}: ${JSON.stringify(a.body)}`);
    const o = await json(`/v1/agents/${agentName}/offers`, { method: 'PUT', headers: auth, body: JSON.stringify({ offers: [DRAFT_OFFER, SHIP_OFFER] }) });
    assert(o.status === 200, `offers ${o.status}: ${JSON.stringify(o.body)}`);
    await writeMem('config.enabled', 'yes');
  });

  // ── save-time validation ──
  await test('PUT rejects retry on a human-input step', async () => {
    const bad = { ...WORKFLOW, steps: [{ ...HUMAN_STEP, after: undefined, retry: { max: 1, backoff_min: 1 } }] };
    const { status, body } = await json('/v1/workflows/bad-retry', { method: 'PUT', headers: auth, body: JSON.stringify(bad) });
    assert(status === 400, `expected 400, got ${status}`);
    assert(JSON.stringify(body.error?.details?.errors ?? []).includes('cannot declare retry'), `expected retry error, got ${JSON.stringify(body.error)}`);
    assert((await json('/v1/workflows/bad-retry', { headers: auth })).status === 404, 'the refused workflow is stored');
  });

  await test('PUT rejects on_timeout=default with an unknown default_option', async () => {
    const badStep = { ...HUMAN_STEP, after: undefined, action: { ...HUMAN_STEP.action, on_timeout: 'default', default_option: 'nope' } };
    const { status, body } = await json('/v1/workflows/bad-default', { method: 'PUT', headers: auth, body: JSON.stringify({ ...WORKFLOW, steps: [badStep] }) });
    assert(status === 400, `expected 400, got ${status}`);
    assert(JSON.stringify(body.error?.details?.errors ?? []).includes('not one of question.options'), `expected default_option error, got ${JSON.stringify(body.error)}`);
    assert((await json('/v1/workflows/bad-default', { headers: auth })).status === 404, 'the refused workflow is stored');
  });

  await test('PUT accepts the gated workflow; blueprint shows the human node writing the answer key', async () => {
    const put = await json('/v1/workflows/gated', { method: 'PUT', headers: auth, body: JSON.stringify(WORKFLOW) });
    assert(put.status === 200, `put ${put.status}: ${JSON.stringify(put.body)}`);
    const { status, body } = await json('/v1/workflows/gated/blueprint', { headers: auth });
    assert(status === 200, `blueprint ${status}: ${JSON.stringify(body)}`);
    const gate = body.data.nodes.find((n: any) => n.stepId === 'gate');
    assert(!!gate, 'blueprint has the gate node');
    assert(gate.offerId === 'human-input', `gate node labeled human-input, got "${gate.offerId}"`);
    assert(gate.writes.includes('gate.decision'), `gate writes the answer key, got ${JSON.stringify(gate.writes)}`);
  });

  // The run the rerun cases share, and the task of its first attempt.
  let rerunRunId = '';
  let rerunFirstTask = '';
  // This owner's agent that holds memory:read and nothing else (registered in the DENIED case).
  let muteAuth: Record<string, string> = {};

  // ── approve path ──
  let approveRunId = '';
  await test('full-live: run parks on waiting-human after draft greens', async () => {
    await json('/v1/memory/plan.draft', { method: 'DELETE', headers: auth });
    await json('/v1/memory/plan.shipped', { method: 'DELETE', headers: auth });
    await json('/v1/memory/gate.decision', { method: 'DELETE', headers: auth });
    approveRunId = await startAndReachGate('full');
    const { body: r } = await json(`/v1/workflows/gated/runs/${approveRunId}`, { headers: auth });
    assert(r.data.steps.draft.state === 'green', `draft green, got ${r.data.steps.draft.state}`);
    assert(r.data.steps.gate.state === 'waiting-human', `gate waiting-human, got ${r.data.steps.gate.state}`);
    assert(r.data.status === 'waiting-step', `run waiting-step, got ${r.data.status}`);
    assert(r.data.steps.gate.human?.question?.prompt?.includes(approveRunId), 'question prompt has {run} templated');
  });

  await test('GET pending-inputs lists the parked question', async () => {
    const { status, body } = await json('/v1/workflows/pending-inputs', { headers: auth });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const hit = body.data.inputs.find((i: any) => i.runId === approveRunId && i.stepId === 'gate');
    assert(!!hit, `pending-inputs has the gate, got ${JSON.stringify(body.data.inputs)}`);
    assert(Array.isArray(hit.question.options) && hit.question.options.length === 2, 'question options present');
    assert(typeof hit.deadline === 'string', 'deadline present');
  });

  await test('answer validation: unknown option 400, valid answer advances to ship', async () => {
    const bad = await json(`/v1/workflows/gated/runs/${approveRunId}/steps/gate/answer`, { method: 'POST', headers: auth, body: JSON.stringify({ picks: ['nope'] }) });
    assert(bad.status === 400, `expected 400 for unknown option, got ${bad.status}`);

    const ok = await json(`/v1/workflows/gated/runs/${approveRunId}/steps/gate/answer`, { method: 'POST', headers: auth, body: JSON.stringify({ picks: ['approve'] }) });
    assert(ok.status === 200, `answer ${ok.status}: ${JSON.stringify(ok.body)}`);
    await waitRun('gated', approveRunId, d => d.steps.gate.state === 'green' && !!d.steps.ship.taskIds?.length, 'gate green with ship dispatched');

    const { body: r } = await json(`/v1/workflows/gated/runs/${approveRunId}`, { headers: auth });
    assert(r.data.steps.gate.state === 'green', `gate green, got ${r.data.steps.gate.state}`);
    assert(r.data.steps.gate.human?.answer?.pick === 'approve', `answer pinned, got ${JSON.stringify(r.data.steps.gate.human?.answer)}`);
    const shipTask = r.data.steps.ship.taskIds?.[0];
    assert(typeof shipTask === 'string', `ship dispatched after approval (state: ${r.data.steps.ship.state})`);

    // The answer landed in owner memory (downstream-gate readable).
    const mem = await json('/v1/memory/gate.decision', { headers: auth });
    assert(mem.status === 200 && mem.body.data?.value?.pick === 'approve', `gate.decision written, got ${JSON.stringify(mem.body.data?.value)}`);

    // Finish the run.
    await writeMem('plan.shipped', 'shipped');
    await json(`/v1/agents/${agentName}/tasks/${shipTask}/complete`, { method: 'POST', headers: auth, body: JSON.stringify({ message: 'done' }) });
    const r2 = await waitRun('gated', approveRunId, d => d.status === 'done', 'status done');
    assert(r2.status === 'done', `run done, got ${r2.status}`);
  });

  // ── TARGET-058: the ONE step that may upgrade humanInvolvement, proven end to end ──
  await test('a human-input step naming reviews_key stamps the reviewed content editorial-control', async () => {
    const mem = await json('/v1/memory/plan.draft', { headers: auth });
    assert(mem.status === 200, `plan.draft read ${mem.status}`);
    const provId = mem.body.data?.ai_provenance_id;
    assert(!!provId, 'the reviewed content carries no provenance record after a substantive review');

    const rec = mem.body.meta?.provenance?.record;
    assert(!!rec, `no record served with the item: ${JSON.stringify(mem.body.meta)}`);
    assert(rec.humanInvolvement === 'editorial-control',
      `humanInvolvement ${rec.humanInvolvement} — a step that reviews substance must upgrade it`);
    // Who read it, and where. A claim of editorial control that cannot name the reviewer is worth
    // nothing, and that is what the notes carry.
    assert(String(rec.notes ?? '').includes(ownerName), `notes name no reviewer: ${rec.notes}`);
    assert(String(rec.notes ?? '').includes('gate'), `notes name no step: ${rec.notes}`);
    assert(String(rec.generator?.pipeline ?? '').includes('gated'), `pipeline ${rec.generator?.pipeline}`);
    // The node asserted this; it did not stand and watch a model produce the bytes.
    assert(rec.attestation?.stampedBy === 'node' && rec.attestation?.observed === false,
      'an inference must never be recorded as an observation');
    // And with a person in editorial control, no Article 50(4) label is owed.
    assert(rec.disclosure?.required === false,
      `a reviewed item owes no label, got required=${rec.disclosure?.required}`);
  });

  await test('answering an already-resolved step is a 409', async () => {
    const { status, body } = await json(`/v1/workflows/gated/runs/${approveRunId}/steps/gate/answer`, { method: 'POST', headers: auth, body: JSON.stringify({ picks: ['approve'] }) });
    assert(status === 409, `expected 409, got ${status}: ${JSON.stringify(body)}`);
    assert(body.error?.code === 'WORKFLOW_STEP_NOT_WAITING', `expected WORKFLOW_STEP_NOT_WAITING, got ${body.error?.code}`);
  });

  // aiprov D16: a review changes who looked, not how the bytes were made. The re-stamp forced
  // `ai-generated`, so a draft a person wrote with a model's help became a model's the moment it was
  // reviewed.
  await test('a review keeps the reviewed content\'s level: an assisted draft stays assisted', async () => {
    await json('/v1/memory/plan.draft', { method: 'DELETE', headers: auth });
    await json('/v1/memory/plan.shipped', { method: 'DELETE', headers: auth });
    await json('/v1/memory/gate.decision', { method: 'DELETE', headers: auth });
    const runId = await startAndReachGate('full');
    const declared = await json('/v1/provenance', {
      method: 'POST', headers: auth,
      body: JSON.stringify({ level: 'assisted', humanInvolvement: 'none', content: 'the draft plan', attachToMemoryKey: 'plan.draft' }),
    });
    assert(declared.status === 201 || declared.status === 200, `declare: ${declared.status} ${JSON.stringify(declared.body?.error)}`);
    const ok = await json(`/v1/workflows/gated/runs/${runId}/steps/gate/answer`, { method: 'POST', headers: auth, body: JSON.stringify({ picks: ['approve'] }) });
    assert(ok.status === 200, `answer ${ok.status}: ${JSON.stringify(ok.body)}`);
    await waitRun('gated', runId, d => d.steps.gate.state === 'green', 'gate green');
    try {
      const mem = await json('/v1/memory/plan.draft', { headers: auth });
      const rec = mem.body.meta?.provenance?.record;
      assert(rec?.humanInvolvement === 'editorial-control', `the review is recorded: ${rec?.humanInvolvement}`);
      assert(rec?.level === 'assisted', `the level is the prior record's, got ${rec?.level}`);
    } finally {
      // Finish the run whatever the assertions said, so the next test starts a fresh one.
      const { body: r } = await json(`/v1/workflows/gated/runs/${runId}`, { headers: auth });
      const shipTask = r.data.steps.ship.taskIds?.[0];
      await writeMem('plan.shipped', 'shipped');
      if (typeof shipTask === 'string') {
        await json(`/v1/agents/${agentName}/tasks/${shipTask}/complete`, { method: 'POST', headers: auth, body: JSON.stringify({ message: 'done' }) });
        await waitRun('gated', runId, d => d.status === 'done', 'status done');
      }
    }
  });

  // ── decline path ──
  await test('decline: reject answer greens the gate but ships goes input-red → run partial', async () => {
    await json('/v1/memory/plan.draft', { method: 'DELETE', headers: auth });
    await json('/v1/memory/plan.shipped', { method: 'DELETE', headers: auth });
    await json('/v1/memory/gate.decision', { method: 'DELETE', headers: auth });
    const runId = await startAndReachGate('full');

    const ok = await json(`/v1/workflows/gated/runs/${runId}/steps/gate/answer`, { method: 'POST', headers: auth, body: JSON.stringify({ picks: ['reject'] }) });
    assert(ok.status === 200, `answer ${ok.status}: ${JSON.stringify(ok.body)}`);
    await waitRun('gated', runId, d => d.steps.ship.state === 'input-red', 'ship input-red');

    const { body: r } = await json(`/v1/workflows/gated/runs/${runId}`, { headers: auth });
    assert(r.data.steps.gate.state === 'green', `gate green (any answer counts), got ${r.data.steps.gate.state}`);
    assert(r.data.steps.ship.state === 'input-red', `ship input-red on decline, got ${r.data.steps.ship.state}`);
    assert(r.data.status === 'partial', `run partial, got ${r.data.status}`);
  });

  // ── when: the branch the answer did not choose ──
  await test('when: a step may not name an undeclared variable in its condition', async () => {
    const bad = { ...WORKFLOW_WHEN, steps: WORKFLOW_WHEN.steps.map(s => (s.id === 'ship' ? { ...s, when: { ...WHEN_APPROVED, key: 'gate.{nope}.decision' } } : s)) };
    const put = await json('/v1/workflows/gated-when', { method: 'PUT', headers: auth, body: JSON.stringify(bad) });
    assert(put.status === 400, `expected 400, got ${put.status}: ${JSON.stringify(put.body)}`);
    assert(JSON.stringify(put.body).includes('undeclared var'), `the refusal names the variable: ${JSON.stringify(put.body)}`);
  });

  await test('when: a rejected answer leaves ship and the step after it not-taken, and the run is done', async () => {
    const put = await json('/v1/workflows/gated-when', { method: 'PUT', headers: auth, body: JSON.stringify(WORKFLOW_WHEN) });
    assert(put.status === 200, `put ${put.status}: ${JSON.stringify(put.body)}`);
    const bp = await json('/v1/workflows/gated-when/blueprint', { headers: auth });
    const shipNode = bp.body.data.nodes.find((n: any) => n.stepId === 'ship');
    assert(shipNode.reads.includes('gate.decision'), `the blueprint lists the condition's key as a read, got ${JSON.stringify(shipNode.reads)}`);

    await json('/v1/memory/plan.draft', { method: 'DELETE', headers: auth });
    await json('/v1/memory/plan.shipped', { method: 'DELETE', headers: auth });
    await json('/v1/memory/gate.decision', { method: 'DELETE', headers: auth });
    const runId = await startAndReachGate('full', undefined, 'gated-when');
    const ok = await json(`/v1/workflows/gated-when/runs/${runId}/steps/gate/answer`, { method: 'POST', headers: auth, body: JSON.stringify({ picks: ['reject'] }) });
    assert(ok.status === 200, `answer ${ok.status}: ${JSON.stringify(ok.body)}`);
    const r = await waitRun('gated-when', runId, d => d.status === 'done' || d.status === 'partial', 'an end');
    assert(r.steps.ship.state === 'not-taken', `ship not-taken, got ${r.steps.ship.state}`);
    assert(r.steps.announce.state === 'not-taken', `announce goes with its branch, got ${r.steps.announce.state}`);
    assert(!r.steps.ship.taskIds?.length, 'ship dispatched no task');
    assert(r.status === 'done', `run done, got ${r.status}`);
  });

  await test('when: an approved answer dispatches ship as before', async () => {
    await json('/v1/memory/plan.draft', { method: 'DELETE', headers: auth });
    await json('/v1/memory/plan.shipped', { method: 'DELETE', headers: auth });
    await json('/v1/memory/gate.decision', { method: 'DELETE', headers: auth });
    const runId = await startAndReachGate('full', undefined, 'gated-when');
    const ok = await json(`/v1/workflows/gated-when/runs/${runId}/steps/gate/answer`, { method: 'POST', headers: auth, body: JSON.stringify({ picks: ['approve'] }) });
    assert(ok.status === 200, `answer ${ok.status}: ${JSON.stringify(ok.body)}`);
    const r = await waitRun('gated-when', runId, d => d.steps.ship.state === 'dispatched', 'ship dispatched');
    assert(typeof r.steps.ship.taskIds?.[0] === 'string', 'ship has a task');
    assert(r.steps.announce.state === 'pending', `announce waits for ship, got ${r.steps.announce.state}`);
    const cancel = await json(`/v1/workflows/gated-when/runs/${runId}/cancel`, { method: 'POST', headers: auth });
    assert(cancel.status === 200, `cancel ${cancel.status}: ${JSON.stringify(cancel.body)}`);
  });

  // ── continue a run from the step that failed ──
  await test('rerun: a run in flight is not continued, and a failed draft leaves the run partial', async () => {
    await json('/v1/memory/plan.draft', { method: 'DELETE', headers: auth });
    await json('/v1/memory/plan.shipped', { method: 'DELETE', headers: auth });
    await json('/v1/memory/gate.decision', { method: 'DELETE', headers: auth });
    const st = await json('/v1/workflows/gated/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'full' }) });
    assert(st.status === 200 && !st.body.data.skipped, `run start ${st.status}: ${JSON.stringify(st.body)}`);
    rerunRunId = st.body.data.runId;
    const r0 = await waitRun('gated', rerunRunId, d => d.steps.draft.state === 'dispatched', 'draft dispatched');
    rerunFirstTask = r0.steps.draft.taskIds[0];

    const early = await json(`/v1/workflows/gated/runs/${rerunRunId}/steps/draft/rerun`, { method: 'POST', headers: auth });
    assert(early.status === 409 && early.body.error?.code === 'RUN_NOT_PARTIAL', `a live run was continued: ${early.status} ${JSON.stringify(early.body.error)}`);

    // The agent says done and wrote nothing: the output check turns the step red, whatever it reported.
    const c = await json(`/v1/agents/${agentName}/tasks/${rerunFirstTask}/complete`, { method: 'POST', headers: auth, body: JSON.stringify({ message: 'done' }) });
    assert(c.status === 200, `complete draft ${c.status}: ${JSON.stringify(c.body)}`);
    const r = await waitRun('gated', rerunRunId, d => d.status === 'partial', 'partial');
    assert(r.steps.draft.state === 'output-red', `draft output-red, got ${r.steps.draft.state}`);
    assert(r.steps.gate.state === 'skipped' && r.steps.ship.state === 'skipped', `the steps after it are skipped: ${r.steps.gate.state}, ${r.steps.ship.state}`);
  });

  await test('rerun: only the failed step is a place to continue from', async () => {
    const skipped = await json(`/v1/workflows/gated/runs/${rerunRunId}/steps/gate/rerun`, { method: 'POST', headers: auth });
    assert(skipped.status === 409 && skipped.body.error?.code === 'STEP_NOT_FAILED', `a skipped step: ${skipped.status} ${JSON.stringify(skipped.body.error)}`);
    const nope = await json(`/v1/workflows/gated/runs/${rerunRunId}/steps/nope/rerun`, { method: 'POST', headers: auth });
    assert(nope.status === 404 && nope.body.error?.code === 'STEP_NOT_FOUND', `an unknown step: ${nope.status} ${JSON.stringify(nope.body.error)}`);
    const noRun = await json('/v1/workflows/gated/runs/00000000-0000-4000-8000-000000000000/steps/draft/rerun', { method: 'POST', headers: auth });
    assert(noRun.status === 404, `an unknown run: ${noRun.status}`);
    const { body: still } = await json(`/v1/workflows/gated/runs/${rerunRunId}`, { headers: auth });
    assert(still.data.status === 'partial', `a refusal changes nothing, got ${still.data.status}`);
  });

  await test('rerun: the same run goes on from the failed step, with a new task, and reaches the question', async () => {
    const go = await json(`/v1/workflows/gated/runs/${rerunRunId}/steps/draft/rerun`, { method: 'POST', headers: auth });
    assert(go.status === 200, `rerun ${go.status}: ${JSON.stringify(go.body)}`);
    assert(JSON.stringify(go.body.data.reset) === JSON.stringify(['draft', 'gate', 'ship']), `reset, got ${JSON.stringify(go.body.data.reset)}`);
    assert(go.body.data.runId === rerunRunId, 'the same run');

    const r1 = await waitRun('gated', rerunRunId, d => d.steps.draft.state === 'dispatched', 'draft dispatched again');
    const task = r1.steps.draft.taskIds[0];
    assert(typeof task === 'string' && task !== rerunFirstTask, 'a new task for the new attempt');
    assert(r1.status === 'waiting-step' && !r1.endedAt, `the run is open again: ${r1.status}`);
    assert(r1.reruns?.length === 1 && r1.reruns[0].stepId === 'draft', `the rerun is on the run's log: ${JSON.stringify(r1.reruns)}`);
    assert(r1.steps.gate.state === 'pending' && r1.steps.ship.state === 'pending', 'the steps after it wait again');

    await writeMem('plan.draft', 'the draft plan, second attempt');
    const c = await json(`/v1/agents/${agentName}/tasks/${task}/complete`, { method: 'POST', headers: auth, body: JSON.stringify({ message: 'done' }) });
    assert(c.status === 200, `complete draft ${c.status}: ${JSON.stringify(c.body)}`);
    const r2 = await waitRun('gated', rerunRunId, d => d.steps.gate.state === 'waiting-human', 'gate waiting-human');
    assert(r2.steps.draft.state === 'green', `draft green, got ${r2.steps.draft.state}`);

    const list = await json('/v1/workflows/gated/runs', { headers: auth });
    assert(list.body.data.runs.filter((x: any) => x.runId === rerunRunId).length === 1, 'still one run, not a second one');
    const cancel = await json(`/v1/workflows/gated/runs/${rerunRunId}/cancel`, { method: 'POST', headers: auth });
    assert(cancel.status === 200, `cancel ${cancel.status}`);
  });

  // ── sandbox isolation ──
  await test('sandbox run writes the answer under the wf-test prefix (prod key untouched)', async () => {
    await json('/v1/memory/gate.decision', { method: 'DELETE', headers: auth });
    const runId = await startAndReachGate('full', 'sandbox');

    const { body: r0 } = await json(`/v1/workflows/gated/runs/${runId}`, { headers: auth });
    assert(r0.data.steps.gate.state === 'waiting-human', `gate waiting-human in sandbox, got ${r0.data.steps.gate.state}`);

    const ok = await json(`/v1/workflows/gated/runs/${runId}/steps/gate/answer`, { method: 'POST', headers: auth, body: JSON.stringify({ picks: ['approve'] }) });
    assert(ok.status === 200, `answer ${ok.status}: ${JSON.stringify(ok.body)}`);
    await waitRun('gated', runId, d => d.steps.gate.state === 'green', 'gate green');

    const prod =await json('/v1/memory/gate.decision', { headers: auth });
    assert(prod.status === 404, `prod gate.decision untouched (404), got ${prod.status}`);
    const sandboxed = await json(`/v1/memory/wf-test.${runId}.gate.decision`, { headers: auth });
    assert(sandboxed.status === 200 && sandboxed.body.data?.value?.pick === 'approve', `sandbox answer written, got ${sandboxed.status}`);

    // Clean up: cancel the parked sandbox run so it doesn't linger in the active index.
    await json(`/v1/workflows/gated/runs/${runId}/cancel`, { method: 'POST', headers: auth });
  });

  // A18 (E2E test-quality audit). The test above proves the upgrade HAPPENS. It answers as the
  // owner, so it never asks who is allowed to cause it — and the guard's own comment says "a person
  // reads the substance". Nothing enforced the person: the agent whose draft is parked can call
  // aimeat_workflow_answer on its own step, and the node stamped that content 'editorial-control'
  // with the note "reviewed by hwf-reviewer#…", flipping the public disclosure label from "no human
  // editorial review" to the reviewed wording with nobody having read the bytes. The agent must
  // still be able to ANSWER — that is the agent-first design — it just must not become editorial
  // control. Against the pre-fix source this fails: humanInvolvement comes back editorial-control.
  await test('an agent may answer a review step, but does not become editorial control', async () => {
    const reviewerName = 'hwf-reviewer';
    const reg = await json('/v1/agents', {
      method: 'POST', headers: auth,
      body: JSON.stringify({ name: reviewerName, owner: ownerName, capabilities: ['memory'], scopes: ['workflow:write', 'memory:read'] }),
    });
    assert(reg.status === 201, `reviewer agent ${reg.status}: ${JSON.stringify(reg.body).slice(0, 200)}`);
    const gaii = reg.body.data.agent.gaii as string;
    const ts = new Date().toISOString();
    const sig = Buffer.from(await ed.signAsync(new TextEncoder().encode(gaii + ts), Buffer.from(reg.body.data.private_key, 'base64'))).toString('base64');
    const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp: ts, signature: sig }) });
    assert(tok.body.ok === true, `reviewer token: ${JSON.stringify(tok.body.error)}`);
    const agentAuth = { Authorization: `Bearer ${tok.body.data.token}` };

    // A fresh run parked at the same gate. writeMem rewrites plan.draft, so its provenance starts
    // over — whatever this assertion sees was set by THIS run.
    const runId = await startAndReachGate('full');
    const ans = await json(`/v1/workflows/gated/runs/${runId}/steps/gate/answer`, {
      method: 'POST', headers: agentAuth, body: JSON.stringify({ picks: ['approve'] }),
    });
    assert(ans.status === 200, `an agent must still be able to answer, got ${ans.status}: ${JSON.stringify(ans.body).slice(0, 200)}`);
    await waitRun('gated', runId, d => d.steps.gate.state === 'green', 'gate green');

    const mem = await json('/v1/memory/plan.draft', { headers: auth });
    assert(mem.status === 200, `plan.draft read ${mem.status}`);
    const rec = mem.body.meta?.provenance?.record;
    assert(rec?.humanInvolvement !== 'editorial-control',
      `an agent's answer claimed human editorial control: ${JSON.stringify({ humanInvolvement: rec?.humanInvolvement, notes: rec?.notes })}`);
    assert(!String(rec?.notes ?? '').includes(reviewerName),
      `the agent was recorded as the reviewer: ${rec?.notes}`);
    // The label a reader sees must still say a person has not reviewed this.
    if (rec) {
      assert(rec.disclosure?.required !== false || rec.humanInvolvement !== 'editorial-control',
        'an unreviewed item must not be excused from its disclosure label');
    }

    // The step itself resolved and the run advanced — the gate costs the agent nothing.
    const { body: after } = await json(`/v1/workflows/gated/runs/${runId}`, { headers: auth });
    assert(after.data.steps.gate.state === 'green',
      `the agent's answer must green the step, got ${after.data.steps.gate.state}`);
  });

  // ── What a SECOND principal gets at the same gate ──
  //
  // Every test above answers as the run's own owner or as their own agent. A parked question is the
  // one place in a workflow where the run stops and waits for somebody to decide, so "who may
  // decide" is the whole security question of the feature, and it has two halves that fail
  // differently: a principal of this owner without the word (403 on the door) and a principal of
  // ANOTHER owner (404, because the run is addressed through ownerGhiiOf and a foreign run is not
  // a run this caller has). Both are asserted against a live parked step, and the step is proven
  // still answerable afterwards — otherwise a refusal that had eaten the question would pass too.

  await test('DENIED — a parked question is answered by neither a scope-less agent nor another owner', async () => {
    // The test above answers its gate, which dispatches `ship` through the same fire-and-forget
    // path startAndReachGate races with. Let that settle before starting one more run.
    // Its OWN workflow, with an answer key nothing has written yet. Every step in this suite's main
    // workflow reads and writes the owner's real memory, so by this point plan.draft and
    // gate.decision both hold values from earlier runs and a fresh run of it greens straight
    // through without ever parking — the run reaches `ship` in 46 ms and there is no question to
    // refuse. A parked step is the whole subject here, so this one is built to park.
    const answerKey = `gate.denial.${Date.now()}`;
    const put = await json('/v1/workflows/gatedx', {
      method: 'PUT', headers: auth,
      body: JSON.stringify({
        title: { en_US: 'Denial gate' }, description: { en_US: 'one human step, nothing else' },
        trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
        steps: [{
          id: 'gate', description: { en_US: 'Approval gate' }, required_to_function: 'none',
          action: {
            kind: 'human-input',
            question: {
              header: 'Approval', prompt: 'Approve run {run}?',
              options: [{ id: 'approve', label: 'Approve' }, { id: 'reject', label: 'Reject' }],
            },
            answer_to_key: answerKey,
          },
        }],
      }),
    });
    assert(put.status === 200, `put gatedx ${put.status}: ${JSON.stringify(put.body?.error ?? put.body)}`);

    const st = await json('/v1/workflows/gatedx/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'full' }) });
    assert(st.status === 200, `run gatedx ${st.status}: ${JSON.stringify(st.body?.error)}`);
    const runId = st.body.data.runId;
    // The run must be parked for any of this to mean anything.
    await waitRun('gatedx', runId, d => d.steps.gate.state === 'waiting-human', 'gate waiting-human');

    // 1. No credential at all.
    const anon = await json(`/v1/workflows/gatedx/runs/${runId}/steps/gate/answer`, {
      method: 'POST', body: JSON.stringify({ picks: ['approve'] }),
    });
    assert(anon.status === 401, `an unauthenticated caller answered the gate: ${anon.status}`);

    // 2. This owner's own agent, holding memory:read and nothing else. The negative control is the
    //    test above: the same door, the same agent shape, one word apart — hwf-reviewer holds
    //    workflow:write and gets 200, hwf-mute does not and gets 403. The pair is what makes either
    //    half mean anything, which is why they are asserted in the same suite rather than one of
    //    them alone.
    const mute = 'hwf-mute';
    const reg = await json('/v1/agents', {
      method: 'POST', headers: auth,
      body: JSON.stringify({ name: mute, owner: ownerName, capabilities: ['memory'], scopes: ['memory:read'] }),
    });
    assert(reg.status === 201, `mute agent ${reg.status}: ${JSON.stringify(reg.body).slice(0, 200)}`);
    const gaii = reg.body.data.agent.gaii as string;
    const ts = new Date().toISOString();
    const sig = Buffer.from(await ed.signAsync(new TextEncoder().encode(gaii + ts), Buffer.from(reg.body.data.private_key, 'base64'))).toString('base64');
    const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp: ts, signature: sig }) });
    assert(tok.body.ok === true, `mute token: ${JSON.stringify(tok.body.error)}`);
    muteAuth = { Authorization: `Bearer ${tok.body.data.token}` };

    // The same agent does not continue a run either: the route costs workflow:write before it reads the run.
    const noRerun = await json(`/v1/workflows/gated/runs/${rerunRunId}/steps/draft/rerun`, { method: 'POST', headers: muteAuth });
    assert(noRerun.status === 403, `an agent without workflow:write continued a run: ${noRerun.status}`);
    const anonRerun = await json(`/v1/workflows/gated/runs/${rerunRunId}/steps/draft/rerun`, { method: 'POST' });
    assert(anonRerun.status === 401, `an unauthenticated caller continued a run: ${anonRerun.status}`);

    const scoped = await json(`/v1/workflows/gatedx/runs/${runId}/steps/gate/answer`, {
      method: 'POST', headers: muteAuth, body: JSON.stringify({ picks: ['approve'] }),
    });
    assert(scoped.status === 403, `an agent without workflow:write answered the gate: ${scoped.status} ${JSON.stringify(scoped.body?.error)}`);
    assert(scoped.body.error.code === 'SCOPE_DENIED', `refused for the wrong reason: ${JSON.stringify(scoped.body.error)}`);

    // 3. Another OWNER entirely, holding every word their own account gives them.
    const strangerName = `hwfstranger${Date.now()}`;
    const s = await registerOwner(BASE, strangerName);
    const strangerAuth = { Authorization: `Bearer ${s.token}` };

    const foreign = await json(`/v1/workflows/gatedx/runs/${runId}/steps/gate/answer`, {
      method: 'POST', headers: strangerAuth, body: JSON.stringify({ picks: ['approve'] }),
    });
    assert(foreign.status === 404, `another owner answered this run's gate: ${foreign.status} ${JSON.stringify(foreign.body?.error)}`);

    // …and the question was never theirs to see in the first place.
    const roster = await json('/v1/workflows/pending-inputs', { headers: strangerAuth });
    assert(roster.status === 200, `stranger pending-inputs ${roster.status}`);
    const rows = roster.body.data.pending ?? roster.body.data.inputs ?? roster.body.data ?? [];
    assert(!JSON.stringify(rows).includes(runId),
      `another owner's roster names this run: ${JSON.stringify(rows).slice(0, 300)}`);

    // The three refusals refused, rather than consuming the question: its own owner still can.
    const mine = await json(`/v1/workflows/gatedx/runs/${runId}/steps/gate/answer`, {
      method: 'POST', headers: auth, body: JSON.stringify({ picks: ['approve'] }),
    });
    assert(mine.status === 200, `the owner can no longer answer their own parked step: ${mine.status} ${JSON.stringify(mine.body?.error)}`);
  });

  // ── the earlier versions of a definition ──
  const VERSIONED = {
    title: { en_US: 'Versioned' }, description: { en_US: 'one human step' },
    trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
    steps: [{
      id: 'gate', description: { en_US: 'Gate' }, required_to_function: 'none',
      action: { kind: 'human-input', question: { prompt: 'Go on?', options: [{ id: 'yes', label: 'Yes' }] } },
    }],
  };
  const SECOND_GATE = { ...VERSIONED.steps[0], id: 'gate2', after: ['gate'] };
  const putDef = (id: string, body: unknown, query = '') => json(`/v1/workflows/${id}${query}`, { method: 'PUT', headers: auth, body: JSON.stringify(body) });

  await test('versions: every save keeps the version it replaces and says what it changed', async () => {
    const v1 = await putDef('versioned', VERSIONED);
    assert(v1.status === 200 && v1.body.data.version === 1, `first save is version 1: ${v1.status} ${JSON.stringify(v1.body?.data?.version ?? v1.body?.error)}`);
    const v2 = await putDef('versioned', { ...VERSIONED, maxCostUsd: 0.5, steps: [VERSIONED.steps[0], SECOND_GATE] });
    assert(v2.status === 200 && v2.body.data.version === 2, `second save is version 2: ${v2.status} ${JSON.stringify(v2.body?.data?.version ?? v2.body?.error)}`);
    const v3 = await putDef('versioned', { ...VERSIONED, maxCostUsd: 0.5, steps: [{ ...VERSIONED.steps[0], timeout_min: 30 }] });
    assert(v3.status === 200 && v3.body.data.version === 3, `third save is version 3: ${v3.status}`);

    const cur = await json('/v1/workflows/versioned', { headers: auth });
    assert(cur.body.data.version === 3 && cur.body.data.steps.length === 1, `GET answers the version beside the definition: ${cur.body.data.version}`);

    const list = await json('/v1/workflows/versioned/versions', { headers: auth });
    assert(list.status === 200, `versions ${list.status}: ${JSON.stringify(list.body?.error)}`);
    const vs = list.body.data.versions;
    assert(list.body.data.current === 3 && vs.length === 3 && vs[0].version === 3 && vs[0].current === true, `three versions, newest first: ${JSON.stringify(vs.map((v: any) => v.version))}`);
    assert(JSON.stringify(vs[0].change.stepsRemoved) === '["gate2"]' && JSON.stringify(vs[0].change.stepsChanged) === '["gate"]', `version 3 removed gate2 and changed gate: ${JSON.stringify(vs[0].change)}`);
    assert(JSON.stringify(vs[1].change.stepsAdded) === '["gate2"]' && vs[1].change.settings.includes('maxCostUsd'), `version 2 added gate2 and set the spending limit: ${JSON.stringify(vs[1].change)}`);
    assert(vs[2].version === 1 && vs[2].change === null, 'the oldest kept version has nothing to compare with');

    const one = await json('/v1/workflows/versioned/versions?version=1', { headers: auth });
    assert(one.status === 200 && one.body.data.definition.steps.length === 1 && one.body.data.definition.maxCostUsd === null && one.body.data.version === 1, `version 1 reads back as it was saved: ${JSON.stringify(one.body?.data?.definition?.maxCostUsd)}`);
    assert(one.body.data.versions.length === 3, 'the list comes with it');
    const two = await json('/v1/workflows/versioned/versions?version=2', { headers: auth });
    assert(two.status === 200 && two.body.data.definition.steps.length === 2, 'version 2 reads back with both steps');
    const none = await json('/v1/workflows/versioned/versions?version=9', { headers: auth });
    assert(none.status === 404 && JSON.stringify(none.body.error?.details?.kept) === '[3,2,1]', `a version that is not kept names the kept ones: ${none.status} ${JSON.stringify(none.body.error?.details)}`);
    const junk = await json('/v1/workflows/versioned/versions?version=abc', { headers: auth });
    assert(junk.status === 404, `a version that is no number: ${junk.status}`);
  });

  await test('versions: a save that names the version it read is refused when the workflow moved on', async () => {
    const stale = await putDef('versioned', VERSIONED, '?expected_version=2');
    assert(stale.status === 409 && stale.body.error?.code === 'VERSION_CONFLICT', `a stale save: ${stale.status} ${JSON.stringify(stale.body?.error)}`);
    assert(stale.body.error?.details?.current_version === 3, `the refusal says where the workflow is: ${JSON.stringify(stale.body.error?.details)}`);
    const still = await json('/v1/workflows/versioned', { headers: auth });
    assert(still.body.data.version === 3 && still.body.data.maxCostUsd === 0.5, 'the refused save changed nothing');
    const bad = await putDef('versioned', VERSIONED, '?expected_version=abc');
    assert(bad.status === 400, `a version that is no number: ${bad.status}`);
    const ok = await putDef('versioned', { ...VERSIONED, maxCostUsd: 0.75 }, '?expected_version=3');
    assert(ok.status === 200 && ok.body.data.version === 4, `a save on the version it read: ${ok.status} ${JSON.stringify(ok.body?.error)}`);
    // 0 means "it must not exist yet": the first writer lands, the second is told.
    const first = await putDef('versioned-new', VERSIONED, '?expected_version=0');
    assert(first.status === 200 && first.body.data.version === 1, `create on 0: ${first.status} ${JSON.stringify(first.body?.error)}`);
    const second = await putDef('versioned-new', VERSIONED, '?expected_version=0');
    assert(second.status === 409 && second.body.error?.details?.current_version === 1, `a second create on 0: ${second.status}`);
  });

  await test('versions: restoring an earlier version saves it again as the newest one', async () => {
    const back = await json('/v1/workflows/versioned/versions/1/restore', { method: 'POST', headers: auth });
    assert(back.status === 200 && back.body.data.version === 5 && back.body.data.restored_from === 1, `restore: ${back.status} ${JSON.stringify(back.body?.error ?? { v: back.body?.data?.version })}`);
    const cur = await json('/v1/workflows/versioned', { headers: auth });
    assert(cur.body.data.version === 5 && cur.body.data.maxCostUsd === null && cur.body.data.steps[0].timeout_min === undefined, `the current definition is version 1's again: ${JSON.stringify({ v: cur.body.data.version, cap: cur.body.data.maxCostUsd })}`);
    const list = await json('/v1/workflows/versioned/versions', { headers: auth });
    assert(list.body.data.versions.length === 5 && list.body.data.versions[0].change.settings.includes('maxCostUsd'), 'nothing was rewound: the restore is a fifth version with its own change');
    const same = await json('/v1/workflows/versioned/versions/5/restore', { method: 'POST', headers: auth });
    assert(same.status === 409 && same.body.error?.code === 'ALREADY_CURRENT', `restoring the current version: ${same.status}`);
    const none = await json('/v1/workflows/versioned/versions/77/restore', { method: 'POST', headers: auth });
    assert(none.status === 404, `restoring a version that is not kept: ${none.status}`);
  });

  await test('versions: a run records the version of the definition it started with', async () => {
    const st = await json('/v1/workflows/versioned/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'full' }) });
    assert(st.status === 200, `start ${st.status}: ${JSON.stringify(st.body?.error)}`);
    const { body: r } = await json(`/v1/workflows/versioned/runs/${st.body.data.runId}`, { headers: auth });
    assert(r.data.defVersion === 5, `the run carries the version, got ${r.data.defVersion}`);
    const cancel = await json(`/v1/workflows/versioned/runs/${st.body.data.runId}/cancel`, { method: 'POST', headers: auth });
    assert(cancel.status === 200, `cancel ${cancel.status}`);
  });

  await test('versions: DENIED — the versions are read and restored only by a principal that may read or change workflows', async () => {
    const anonList = await json('/v1/workflows/versioned/versions');
    assert(anonList.status === 401, `an unauthenticated caller listed versions: ${anonList.status}`);
    const anonRestore = await json('/v1/workflows/versioned/versions/1/restore', { method: 'POST' });
    assert(anonRestore.status === 401, `an unauthenticated caller restored: ${anonRestore.status}`);
    const muteList = await json('/v1/workflows/versioned/versions', { headers: muteAuth });
    assert(muteList.status === 403, `an agent without workflow:read listed versions: ${muteList.status}`);
    const muteOne = await json('/v1/workflows/versioned/versions?version=1', { headers: muteAuth });
    assert(muteOne.status === 403, `an agent without workflow:read read a version: ${muteOne.status}`);
    const muteRestore = await json('/v1/workflows/versioned/versions/1/restore', { method: 'POST', headers: muteAuth });
    assert(muteRestore.status === 403, `an agent without workflow:write restored: ${muteRestore.status}`);
    const stranger = await registerOwner(BASE, `hwfver${Date.now()}`);
    const strangerAuth = { Authorization: `Bearer ${stranger.token}` };
    const foreignList = await json('/v1/workflows/versioned/versions', { headers: strangerAuth });
    assert(foreignList.status === 404, `another owner listed this workflow's versions: ${foreignList.status}`);
    const foreignOne = await json('/v1/workflows/versioned/versions?version=1', { headers: strangerAuth });
    assert(foreignOne.status === 404, `another owner read a version: ${foreignOne.status}`);
    const foreignRestore = await json('/v1/workflows/versioned/versions/1/restore', { method: 'POST', headers: strangerAuth });
    assert(foreignRestore.status === 404, `another owner restored: ${foreignRestore.status}`);
    const cur = await json('/v1/workflows/versioned', { headers: auth });
    assert(cur.body.data.version === 5, `the refusals changed nothing, got version ${cur.body.data.version}`);
  });

  // ── what a workflow keeps of its runs ──
  // One human step and runs that may overlap: a start parks at once and a cancel ends the run, so
  // fifty-four ended runs cost a hundred and eight requests.
  const keepIds: string[] = [];
  /** Poll GET <path> until `ok(data)` holds; the fold runs after the response that ended a run. */
  async function waitFor(path: string, ok: (data: any) => boolean, what: string): Promise<any> {
    const until = Date.now() + 15_000;
    for (;;) {
      const { body } = await json(path, { headers: auth });
      if (body?.data && ok(body.data)) return body.data;
      if (Date.now() > until) throw new Error(`${path} never reached ${what}: ${JSON.stringify(body?.data ?? body).slice(0, 300)}`);
      await sleep(100);
    }
  }

  await test('retention: the 50 newest runs stay whole and each older run leaves one summary line', async () => {
    const put = await json('/v1/workflows/keepers', {
      method: 'PUT', headers: auth,
      body: JSON.stringify({
        title: { en_US: 'Keepers' }, description: { en_US: 'one human step; runs may overlap' },
        trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', parallel: true,
        steps: [{
          id: 'gate', description: { en_US: 'Gate' }, required_to_function: 'none',
          action: { kind: 'human-input', question: { prompt: 'Go on with run {run}?', options: [{ id: 'yes', label: 'Yes' }] } },
        }],
      }),
    });
    assert(put.status === 200, `put keepers ${put.status}: ${JSON.stringify(put.body?.error ?? put.body)}`);

    for (let i = 0; i < 54; i++) {
      const st = await json('/v1/workflows/keepers/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'full' }) });
      assert(st.status === 200 && !st.body.data.skipped, `start ${i}: ${st.status} ${JSON.stringify(st.body?.error ?? st.body?.data)}`);
      keepIds.push(st.body.data.runId);
      const cancel = await json(`/v1/workflows/keepers/runs/${st.body.data.runId}/cancel`, { method: 'POST', headers: auth });
      assert(cancel.status === 200, `cancel ${i}: ${cancel.status}`);
    }

    const history = await waitFor('/v1/workflows/keepers/history', d => d.count === 4 && d.foldable === 0, 'four summary lines and nothing left to fold');
    assert(history.folded === 4, `folded counts every run that went, got ${history.folded}`);
    assert(history.keeps.runs === 50 && history.keeps.failed_days === 90, `the answer says what is kept: ${JSON.stringify(history.keeps)}`);
    const folded = history.runs.map((r: any) => r.runId).sort();
    assert(sameJson(folded, keepIds.slice(0, 4).sort()), 'the four oldest runs are the ones that went');
    const line = history.runs[0];
    assert(line.status === 'cancelled' && line.mode === 'full-live' && line.steps === 1 && line.green === 0, `a line has the result and the step counts: ${JSON.stringify(line)}`);
    assert(typeof line.ms === 'number' && typeof line.startedAt === 'string', `a line has the day and the duration: ${JSON.stringify(line)}`);
    assert(line.defSnapshot === undefined && line.vars === undefined, 'a line carries no definition and no variables');

    const runs = await json('/v1/workflows/keepers/runs', { headers: auth });
    assert(runs.body.data.count === 50, `50 runs are kept whole, got ${runs.body.data.count}`);
    const gone = await json(`/v1/workflows/keepers/runs/${keepIds[0]}`, { headers: auth });
    assert(gone.status === 404, `a folded run is no longer a run record: ${gone.status}`);
    const kept = await json(`/v1/workflows/keepers/runs/${keepIds[53]}`, { headers: auth });
    assert(kept.status === 200, `the newest run is still whole: ${kept.status}`);
  });

  await test('retention: a check is not a run: the ten newest checks stay and the rest go without a line', async () => {
    for (let i = 0; i < 12; i++) {
      const st = await json('/v1/workflows/keepers/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'signals-only' }) });
      assert(st.status === 200, `check ${i}: ${st.status} ${JSON.stringify(st.body?.error)}`);
    }
    await waitFor('/v1/workflows/keepers/runs?only=checks', d => d.count === 10, 'ten checks');
    const history = await json('/v1/workflows/keepers/history', { headers: auth });
    assert(history.body.data.count === 4, `a dropped check leaves no summary line, got ${history.body.data.count}`);
    const runs = await json('/v1/workflows/keepers/runs', { headers: auth });
    assert(runs.body.data.count === 50, `the runs are untouched by the checks, got ${runs.body.data.count}`);
  });

  await test('retention: DENIED — the history and the fold answer only a principal that may read or change workflows', async () => {
    const anonRead = await json('/v1/workflows/keepers/history');
    assert(anonRead.status === 401, `an unauthenticated caller read the history: ${anonRead.status}`);
    const anonFold = await json('/v1/workflows/keepers/history/fold', { method: 'POST' });
    assert(anonFold.status === 401, `an unauthenticated caller folded: ${anonFold.status}`);
    const muteRead = await json('/v1/workflows/keepers/history', { headers: muteAuth });
    assert(muteRead.status === 403, `an agent without workflow:read read the history: ${muteRead.status}`);
    const muteFold = await json('/v1/workflows/keepers/history/fold', { method: 'POST', headers: muteAuth });
    assert(muteFold.status === 403, `an agent without workflow:write folded: ${muteFold.status}`);
    const stranger = await registerOwner(BASE, `hwfkeep${Date.now()}`);
    const strangerAuth = { Authorization: `Bearer ${stranger.token}` };
    const foreignRead = await json('/v1/workflows/keepers/history', { headers: strangerAuth });
    assert(foreignRead.status === 404, `another owner read this workflow's history: ${foreignRead.status}`);
    const foreignFold = await json('/v1/workflows/keepers/history/fold', { method: 'POST', headers: strangerAuth });
    assert(foreignFold.status === 404, `another owner folded this workflow's runs: ${foreignFold.status}`);
    // The owner's own request still answers, and finds nothing left to fold.
    const mine = await json('/v1/workflows/keepers/history/fold', { method: 'POST', headers: auth });
    assert(mine.status === 200 && mine.body.data.folded === 0 && mine.body.data.dropped === 0, `the owner's fold: ${mine.status} ${JSON.stringify(mine.body?.data)}`);
    const runs = await json('/v1/workflows/keepers/runs', { headers: auth });
    assert(runs.body.data.count === 50, `the refusals changed nothing, got ${runs.body.data.count}`);
  });

  await test('retention: deleting the workflow with its runs takes the summary lines too', async () => {
    const del = await json('/v1/workflows/keepers?withRuns=true', { method: 'DELETE', headers: auth });
    assert(del.status === 200, `delete ${del.status}: ${JSON.stringify(del.body?.error)}`);
    const summary = await json('/v1/memory/workflows.runsummary.keepers', { headers: auth });
    assert(summary.status === 404, `the summary record outlived its workflow: ${summary.status}`);
    const anyRun = await json(`/v1/memory/workflows.run.keepers.${keepIds[53]}`, { headers: auth });
    assert(anyRun.status === 404, `a run record outlived its workflow: ${anyRun.status}`);
  });

  console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
  if (failed > 0) process.exit(1);
}

run().catch(err => { console.error(err); process.exit(1); });
