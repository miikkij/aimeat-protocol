/**
 * @file test/unit/workflow-subflow.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Sub-workflow steps (workflow pipelines plan 5.4, landing L5), below the routes: the save binds a step
 *   to the version published then and keeps that binding, a move to another version answers the contract diff and
 *   is refused CONTRACT_BROKEN unless accepted, a cycle and a sixth level are refused, the child's variables are
 *   held to what it declares; the contract is derived from the definition and diffed; a run in a tree counts the
 *   rest of the tree's spend against the root's cap, so a child's call that does not fit does not start.
 * @version-history
 *   v1.0.0 -- 2026-12-09 -- Initial (workflow pipelines plan, landing L5).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { WorkflowDef, WorkflowRun, WorkflowStep } from '../../src/models/workflow-schemas.js';
import { saveWorkflow } from '../../src/services/workflow/store.js';
import { deriveContract, diffContracts, contractBreaks, toParentSpace } from '../../src/services/workflow/internal/contract.js';
import { admitAiStep, runCapUsd } from '../../src/services/workflow/run-cost.js';
import { spentUsd, ownSpentUsd } from '../../src/services/workflow-record/spent.js';
import { updateLedger, treeAdmit, treeAnswered, treeCostOf, treeJudgeAnswered } from '../../src/services/workflow/internal/tree-ledger.js';
import { admitJudgeCall } from '../../src/services/workflow/internal/cost-guards.js';
import { admitPaid } from '../../src/services/workflow/internal/call-bound.js';
import { writeCatalog } from '../../src/services/ai-catalog/store.js';
import { costViewOf, priceOfCall, NO_PRICE_NOTE } from '../../src/services/workflow/internal/cost-estimate.js';
import { startChild, settleChildren, orphanChildren, openChildren } from '../../src/services/workflow/internal/engine-child.js';
import { dispatchBranches } from '../../src/services/workflow/internal/engine-fanout.js';
import { saveRun } from '../../src/services/workflow-authority/run-store.js';
import { childEvents, childMark } from '../../src/services/workflow/internal/run-log-children.js';

const OWNER = 'alice@n1';
const config = { nodeId: 'n1' } as AimeatConfig;
let storage: Storage;
beforeEach(() => { storage = new SqliteStorage(':memory:'); });

const aiStep = (id: string, key: string, extra: Partial<WorkflowStep> = {}): WorkflowStep => ({
  id, description: id, required_to_function: 'none', action: { kind: 'ai', prompt: `Write ${id}.`, result_to_key: key }, ...extra,
} as WorkflowStep);
const sub = (id: string, workflow: string, extra: Record<string, unknown> = {}, step: Partial<WorkflowStep> = {}): WorkflowStep => ({
  id, description: id, required_to_function: 'none', action: { kind: 'workflow', workflow, ...extra }, ...step,
} as WorkflowStep);
const body = (steps: WorkflowStep[], extra: Record<string, unknown> = {}) => ({
  title: 't', description: 'd', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', steps, ...extra,
});
const save = (id: string, b: unknown) => saveWorkflow(storage, config, OWNER, 'alice', id, b, OWNER, { roles: ['owner'], scopes: [] });

describe('binding a sub-workflow step to a version', () => {
  it('binds an unnamed version to the one published now, keeps it after the child changes, and moves only when named', async () => {
    expect((await save('child', body([aiStep('w', 'out.a')]))).ok).toBe(true);
    const first = await save('parent', body([sub('run', 'child')]));
    expect(first.ok).toBe(true);
    expect((first.def!.steps[0]!.action as { version?: number }).version).toBe(1);
    expect(first.subflows?.[0]).toMatchObject({ step: 'run', workflow: 'child', version: 1, bound_now: true, latest_version: 1 });
    expect(first.subflows?.[0]?.contract.writes).toEqual(['out.a']);
    // A new version of the child: the parent saved again with no version keeps version 1.
    expect((await save('child', body([aiStep('w', 'out.a'), aiStep('x', 'out.x')]))).version).toBe(2);
    const again = await save('parent', body([sub('run', 'child')]));
    expect((again.def!.steps[0]!.action as { version?: number }).version).toBe(1);
    expect(again.subflows?.[0]).toMatchObject({ version: 1, latest_version: 2 });
    // Named: the move answers what changed.
    const moved = await save('parent', body([sub('run', 'child', { version: 2 })]));
    expect(moved.ok).toBe(true);
    expect(moved.subflows?.[0]?.contract_diff).toMatchObject({ from_version: 1, to_version: 2, writes_added: ['out.x'], writes_removed: [], breaks: [] });
  });

  it('refuses CONTRACT_BROKEN when a parent step reads a record the new version no longer writes, and saves with accept_contract_change', async () => {
    await save('child', body([aiStep('w', 'out.a')]));
    const reader = aiStep('use', 'out.used', { after: ['run'], required_to_function: { kind: 'deterministic', key: 'out.a', op: 'nonempty' } });
    expect((await save('parent', body([sub('run', 'child'), reader]))).ok).toBe(true);
    await save('child', body([aiStep('w', 'out.b')]));
    const refused = await save('parent', body([sub('run', 'child', { version: 2 }), reader]));
    expect(refused.ok).toBe(false);
    expect(refused.refusal).toMatchObject({ status: 409, code: 'CONTRACT_BROKEN' });
    expect(JSON.stringify(refused.refusal?.details)).toContain('reads-key-no-longer-written');
    expect(refused.refusal?.message).toContain('"use"');
    const accepted = await save('parent', body([sub('run', 'child', { version: 2 }), reader], { accept_contract_change: true }));
    expect(accepted.ok).toBe(true);
    expect((accepted.def as unknown as Record<string, unknown>).accept_contract_change).toBeUndefined();
  });

  it('refuses a version that does not exist, a personal step that names a workspace, and a workflow that is not there', async () => {
    await save('child', body([aiStep('w', 'out.a')]));
    expect((await save('p1', body([sub('run', 'child', { version: 9 })]))).refusal?.code).toBe('SUBFLOW_VERSION_NOT_FOUND');
    expect((await save('p2', body([sub('run', 'child', { ws: 'ws-x' })]))).refusal?.code).toBe('SUBFLOW_INVALID');
    expect((await save('p3', body([sub('run', 'nobody')]))).refusal?.code).toBe('SUBFLOW_NOT_FOUND');
  });

  it('holds the vars to what the child declares and requires the ones with no default', async () => {
    await save('child', body([aiStep('w', 'out.{topic}')], { vars: [{ name: 'topic', type: 'string', description: 't' }] }));
    expect((await save('p1', body([sub('run', 'child')]))).refusal).toMatchObject({ code: 'SUBFLOW_VARS' });
    expect((await save('p2', body([sub('run', 'child', { vars: { topic: 'x', other: 'y' } })]))).refusal?.message).toContain('"other"');
    const p3 = await save('p3', body([sub('run', 'child', { vars: { topic: '{subject}' } })], { vars: [{ name: 'subject', type: 'string', description: 's' }] }));
    expect(p3.ok).toBe(true);
    // A parent variable that is not declared is the definition's own error.
    expect((await save('p4', body([sub('run', 'child', { vars: { topic: '{nope}' } })]))).errors?.join(' ')).toContain('undeclared var "{nope}"');
  });

  it('a sub-workflow step costs workflow:write, and the child\'s steps cost their own words', async () => {
    await save('child', body([aiStep('w', 'out.a')]));
    const agent = { roles: ['agent'], scopes: ['workflow:write'], principal: 'bot#alice@n1' };
    const r = await saveWorkflow(storage, config, OWNER, 'alice', 'parent', body([sub('run', 'child')]), 'bot#alice@n1', agent);
    expect(r.ok).toBe(false);
    expect(r.refusal?.code).toBe('SCOPE_DENIED');
    expect(r.refusal?.status).toBe(403);
    expect(JSON.stringify(r.refusal)).toContain('ai:use');
    // Without workflow:write the step itself is refused, before the child is read.
    const none = await saveWorkflow(storage, config, OWNER, 'alice', 'parent', body([sub('run', 'child')]), 'bot#alice@n1', { ...agent, scopes: ['ai:use'] });
    expect(none.denied?.needed).toContain('workflow:write');
  });
});

describe('the tree of sub-workflows', () => {
  it('refuses a cycle A → B → A', async () => {
    await save('wa', body([aiStep('w', 'out.a')]));
    expect((await save('wb', body([sub('run', 'wa')]))).ok).toBe(true);
    const cycle = await save('wa', body([aiStep('w', 'out.a'), sub('run', 'wb', {}, { after: ['w'] })]));
    expect(cycle.refusal?.code).toBe('SUBFLOW_TREE');
    expect(cycle.refusal?.message).toMatch(/cycle: wa → wb → wa/);
  });

  it('refuses a workflow that runs itself', async () => {
    await save('self', body([aiStep('w', 'out.a')]));
    expect((await save('self', body([sub('run', 'self')]))).refusal?.code).toBe('SUBFLOW_TREE');
  });

  it('allows five levels below the top and refuses a sixth', async () => {
    await save('w0', body([aiStep('w', 'out.0')]));
    for (let i = 1; i <= 5; i++) expect((await save(`w${i}`, body([sub('run', `w${i - 1}`)]))).ok, `w${i}`).toBe(true);
    const sixth = await save('w6', body([sub('run', 'w5')]));
    expect(sixth.refusal?.code).toBe('SUBFLOW_TREE');
    expect(sixth.refusal?.message).toContain('more than 5 levels');
  });

  it('a child that spends AI and is run more than once needs maxCostUsd on the parent, and the tree is counted', async () => {
    await save('paid', body([aiStep('w', 'out.{item}')], { vars: [{ name: 'item', type: 'string', description: 'i' }] }));
    const fan = sub('each', 'paid', { vars: { item: '{x}' } }, { for_each: { from_var: 'list', as: 'x', max: 4 } });
    const vars = [{ name: 'list', type: 'string', description: 'l' }];
    expect((await save('fanout', body([fan], { vars }))).refusal?.code).toBe('COST_CAP_REQUIRED');
    const ok = await save('fanout', body([fan], { vars, maxCostUsd: 1 }));
    expect(ok.ok).toBe(true);
    expect(ok.tree).toMatchObject({ paid: true, max_paid_calls: 4 });
    expect(ok.subflows?.[0]?.cost).toMatchObject({ paid: true, runs_per_run: 4, max_paid_calls: 1 });
  });
});

describe('the contract', () => {
  const def = (steps: WorkflowStep[], vars: WorkflowDef['vars'] = []): WorkflowDef => ({ id: 'c', title: 't', description: 'd', trigger: { kind: 'manual' }, vars, steps, on_step_fail: 'inspect', createdBy: '', createdAt: '', updatedAt: '' });
  const resolvedOf = (d: WorkflowDef) => d.steps.map(s => ({ stepId: s.id, agents: [], offerId: '', required_to_function: s.required_to_function, success_signal: s.success_signal ?? (s.action?.kind === 'ai' && s.action.result_to_key ? { kind: 'deterministic' as const, key: s.action.result_to_key, op: 'nonempty' as const } : undefined) }));

  it('needs the records its steps read that none of them writes, and writes what its steps write', () => {
    const d = def([
      aiStep('a', 'mid.{topic}', { action: { kind: 'ai', prompt: 'p', result_to_key: 'mid.{topic}', input_keys: ['in.brief'] } as never }),
      aiStep('b', 'out.{topic}', { after: ['a'], required_to_function: { kind: 'deterministic', key: 'mid.{topic}', op: 'nonempty' } }),
    ], [{ name: 'topic', type: 'string', description: 't' }, { name: 'tone', type: 'string', description: 't', default: 'calm' }]);
    const c = deriveContract(d, resolvedOf(d));
    expect(c.writes).toEqual(['mid.{topic}', 'out.{topic}']);
    expect(c.reads).toEqual(['in.brief']);
    expect(c.vars).toEqual([{ name: 'topic', required: true }, { name: 'tone', required: false }]);
  });

  it('diffs two versions and names what breaks in the parent, in the parent\'s terms', () => {
    const from = { vars: [{ name: 'topic', required: true }], reads: [], writes: ['out.{topic}', 'log.{topic}'] };
    const to = { vars: [{ name: 'topic', required: true }, { name: 'lang', required: true }], reads: ['in.x'], writes: ['log.{topic}'] };
    expect(diffContracts(from, to)).toEqual({ vars_added: ['lang'], vars_removed: [], vars_now_required: ['lang'], reads_added: ['in.x'], reads_removed: [], writes_added: [], writes_removed: ['out.{topic}'] });
    expect(toParentSpace('out.{topic}', { topic: '{subject}' })).toBe('out.{subject}');
    const parent = def([sub('run', 'c', { vars: { topic: '{subject}' } }), aiStep('use', 'done', { after: ['run'], required_to_function: { kind: 'deterministic', key: 'out.{subject}', op: 'nonempty' } })]);
    const breaks = contractBreaks(parent, resolvedOf(parent), 'run', { vars: { topic: '{subject}' } }, from, to);
    expect(breaks).toEqual([
      { step: 'use', reason: 'reads-key-no-longer-written', key: 'out.{subject}' },
      { step: 'run', reason: 'var-now-required', var: 'lang' },
    ]);
  });
});

describe('the tree\'s cost', () => {
  const run = (id: string, steps: Record<string, number>, extra: Partial<WorkflowRun> = {}): WorkflowRun => ({
    runId: id, workflowId: `wf-${id}`, defSnapshot: { id: `wf-${id}`, steps: [], vars: [], maxCostUsd: null } as unknown as WorkflowDef,
    resolved: [], vars: {}, mode: 'full-live', status: 'running', startedAt: '2026-12-09T10:00:00.000Z',
    steps: Object.fromEntries(Object.entries(steps).map(([s, c]) => [s, { state: 'green', attempt: 0, reads: [], writes: [], costUsd: c }])), ...extra,
  } as WorkflowRun);

  it('a child counts the rest of the tree and is bounded by the root\'s cap; its own cap moves up by the tree\'s spend', () => {
    const child = run('c', { a: 0.002 }, { treeCost: { extraUsd: 0.01, capUsd: 0.01, at: '' } });
    expect(spentUsd(child)).toBeCloseTo(0.012);
    expect(ownSpentUsd(child)).toBeCloseTo(0.002);
    expect(runCapUsd(child)).toBe(0.01);
    const capped = run('d', {}, { defSnapshot: { id: 'd', steps: [], vars: [], maxCostUsd: 0.005 } as unknown as WorkflowDef, treeCost: { extraUsd: 0.003, capUsd: 0.05, at: '' } });
    expect(runCapUsd(capped)).toBeCloseTo(0.008);
  });

  it('a child\'s paid call that does not fit the root\'s remaining cap does not start', () => {
    const step = aiStep('draft', 'out.d');
    const child = {
      ...run('c', {}), defSnapshot: { id: 'c', steps: [step], vars: [], maxCostUsd: null } as unknown as WorkflowDef,
      steps: { draft: { state: 'pending', attempt: 0, reads: [], writes: [] } },
      treeCost: { extraUsd: 0.01, capUsd: 0.01, at: '' },
    } as WorkflowRun;
    expect(admitAiStep(child, 'draft')).toBe('wait');
    child.treeCost = { extraUsd: 0.002, capUsd: 0.01, at: '' };
    expect(admitAiStep(child, 'draft')).toBe('start');
  });

  // The tree's spend is one record on the root's row, written with compare-and-set (security review of L5, finding 2).
  const ROOT = { runId: 'root', workflowId: 'wf-root', holderGhii: OWNER };
  const parent = { runId: 'root', workflowId: 'wf-root', holderGhii: OWNER, stepId: 'run', call: 0, depth: 1, root: ROOT };
  const paidChild = (id: string): WorkflowRun => ({
    ...run(id, {}, { parent }), defSnapshot: { id: `wf-${id}`, steps: [aiStep('draft', `out.${id}`)], vars: [], maxCostUsd: null } as unknown as WorkflowDef,
    steps: { draft: { state: 'pending', attempt: 0, reads: [], writes: [], openCalls: [{ attempt: 0, reservedUsd: 0.005 }] } },
  } as WorkflowRun);
  const plantRoot = async (cap: number) => saveRun(storage, OWNER, run('root', {}, { defSnapshot: { id: 'wf-root', steps: [sub('run', 'x')], vars: [], maxCostUsd: cap } as unknown as WorkflowDef }));

  it('two passes at the same moment cannot spend past the root\'s cap together', async () => {
    await plantRoot(0.015);
    await updateLedger(storage, ROOT, l => ({ ...l, maxCallUsd: 0.01 }));
    const [c1, c2] = [paidChild('c1'), paidChild('c2')];
    const [r1, r2] = await Promise.all([treeAdmit(storage, OWNER, c1), treeAdmit(storage, OWNER, c2)]);
    expect([r1.has('draft'), r2.has('draft')].sort()).toEqual([false, true]);
    const l = await updateLedger(storage, ROOT, () => null);
    expect(l?.heldUsd).toBeCloseTo(0.01);
    expect(Object.keys(l!.holds)).toHaveLength(1);
    // The refused run lost its mark, and waits for room.
    expect([c1, c2].filter(c => (c.steps.draft!.openCalls ?? []).length === 0)).toHaveLength(1);
    expect(l!.waiters).toHaveLength(1);
  });

  it('a tree of many runs never spends past the root\'s cap: the first call goes alone, each later one holds the dearest', async () => {
    await plantRoot(0.05);
    let admitted = 0;
    for (let i = 0; i < 20; i++) {
      const c = paidChild(`k${i}`);
      if ((await treeAdmit(storage, OWNER, c)).has('draft')) continue;
      admitted++;
      await treeAnswered(storage, OWNER, c, 'draft', 0, undefined, 0.01);
    }
    const l = await updateLedger(storage, ROOT, () => null);
    expect(admitted).toBe(5);
    expect(l!.spentUsd).toBeLessThanOrEqual(0.05 + 1e-9);
    expect(l!.heldUsd).toBeCloseTo(0);
    // While the probe is open, nothing else starts.
    const probe = paidChild('p'); const other = paidChild('q');
    await plantRoot(1);
    await updateLedger(storage, ROOT, l2 => ({ ...l2, spentUsd: 0, heldUsd: 0, holds: {}, maxCallUsd: undefined }));
    expect((await treeAdmit(storage, OWNER, probe)).has('draft')).toBe(false);
    expect((await treeAdmit(storage, OWNER, other)).has('draft')).toBe(true);
  });

  it('a child\'s judge call that would pass the root\'s cap does not go, and the child stops at it', async () => {
    await plantRoot(0.02);
    await updateLedger(storage, ROOT, l => ({ ...l, spentUsd: 0.015, maxJudgeUsd: 0.01 }));
    const judged = { ...aiStep('draft', 'out.j'), success_signal: { kind: 'llm', key: 'out.j', ask: 'good?' } } as WorkflowStep;
    const child = { ...paidChild('j'), defSnapshot: { id: 'wf-j', steps: [judged], vars: [], maxCostUsd: null, llm: { approved: true } } as unknown as WorkflowDef,
      steps: { draft: { state: 'dispatched', attempt: 0, reads: [], writes: [] } } } as WorkflowRun;
    const out = await admitJudgeCall({ storage, config }, OWNER, child, 'good?', 'text');
    expect(out.go).toBe(false);
    expect(child.status).toBe('stopped');
    expect((await updateLedger(storage, ROOT, () => null))?.heldUsd).toBe(0);
    // With room, it is held, and its answer settles the real cost into the tree's record.
    await updateLedger(storage, ROOT, l => ({ ...l, spentUsd: 0 }));
    const other = { ...child, status: 'running', steps: { draft: { state: 'dispatched', attempt: 0, reads: [], writes: [] } } } as WorkflowRun;
    const ok = await admitJudgeCall({ storage, config }, OWNER, other, 'good?', 'text');
    expect(ok.go && ok.treeKey).toBeTruthy();
    expect((await updateLedger(storage, ROOT, () => null))?.heldUsd).toBeCloseTo(0.01);
    await treeJudgeAnswered(storage, OWNER, other, (ok as { treeKey: string }).treeKey, 0.004);
    const after = await updateLedger(storage, ROOT, () => null);
    expect(after?.heldUsd).toBeCloseTo(0);
    expect(after?.spentUsd).toBeCloseTo(0.004);
  });

  it('a run\'s own save keeps the record the root\'s row holds, and a run in no capped tree keeps none', async () => {
    await plantRoot(0.05);
    const root = run('root', {}, { defSnapshot: { id: 'wf-root', steps: [sub('run', 'x')], vars: [], maxCostUsd: 0.05 } as unknown as WorkflowDef });
    await updateLedger(storage, ROOT, l => ({ ...l, spentUsd: 0.02 }));
    await saveRun(storage, OWNER, root);   // a stale copy of the root, with no record
    expect((await updateLedger(storage, ROOT, () => null))?.spentUsd).toBe(0.02);
    expect(await treeCostOf(storage, OWNER, run('alone', { a: 1 }))).toBeUndefined();
    const c = paidChild('c');
    expect(await treeCostOf(storage, OWNER, c)).toMatchObject({ extraUsd: 0.02, capUsd: 0.05 });
  });
});

describe('the tree\'s size and its passes (security review of L5, finding 1)', () => {
  const run = (id: string, _steps: Record<string, number>, extra: Partial<WorkflowRun> = {}): WorkflowRun => ({
    runId: id, workflowId: `wf-${id}`, defSnapshot: { id: `wf-${id}`, steps: [], vars: [], maxCostUsd: null } as unknown as WorkflowDef,
    resolved: [], vars: {}, mode: 'full-live', status: 'running', startedAt: '2026-12-09T10:00:00.000Z', steps: {}, ...extra,
  } as WorkflowRun);
  const parent = { runId: 'root', workflowId: 'wf-root', holderGhii: OWNER, stepId: 'run', call: 0, depth: 1, root: { runId: 'root', workflowId: 'wf-root', holderGhii: OWNER } };

  it('refuses a tree whose one run may make more than 10 000 child runs and dispatches, and names the numbers', async () => {
    await save('leaf', body([aiStep('w', 'out.{item}')], { vars: [{ name: 'item', type: 'string', description: 'i' }] }));
    const fan = (child: string) => sub('each', child, { vars: { item: '{x}' } }, { for_each: { from_var: 'list', as: 'x', max: 100 } });
    const vars = [{ name: 'list', type: 'string', description: 'l', default: '[]' }, { name: 'item', type: 'string', description: 'i', default: 'a' }];
    expect((await save('middle', body([fan('leaf')], { vars, maxCostUsd: 5 }))).ok).toBe(true);
    const top = await save('top', body([fan('middle')], { vars, maxCostUsd: 5 }));
    expect(top.refusal?.code).toBe('SUBFLOW_TREE');
    expect(top.refusal?.message).toContain('20100');
    expect(top.refusal?.message).toContain('10000');
  });

  it('a fan-out sub-workflow step starts at most 10 child runs in one pass and asks for another pass', async () => {
    const step = sub('each', 'kid', { vars: { item: '{x}' } }, { for_each: { from_var: 'list', as: 'x', max: 20 } });
    const r = run('fan', {}, { defSnapshot: { id: 'fan', steps: [step], vars: [], maxCostUsd: null } as unknown as WorkflowDef });
    r.steps = { each: { state: 'pending', attempt: 0, reads: [], writes: [], branches: Array.from({ length: 12 }, (_, index) => ({ index, value: String(index), state: 'pending' as const })) } };
    let started = 0; let again = 0;
    const deps = { storage, config, startChild: async () => { started++; }, again: () => { again++; } };
    await dispatchBranches(deps, OWNER, r, step, undefined, () => undefined);
    expect(started).toBe(10);
    expect(again).toBe(1);
    expect(r.steps.each!.branches!.filter(b => b.state === 'pending')).toHaveLength(2);
  });

  it('no child starts below five levels, whatever the save checked', async () => {
    let ended = 0;
    const deep = run('deep', {}, { parent: { ...parent, depth: 5 }, defSnapshot: { id: 'deep', steps: [sub('run', 'kid')], vars: [], maxCostUsd: null } as unknown as WorkflowDef });
    deep.steps = { run: { state: 'pending', attempt: 0, reads: [], writes: [] } };
    await startChild({ storage, config, startRun: async () => { throw new Error('no start'); }, childEnded: () => { ended++; } }, OWNER, deep, deep.defSnapshot.steps[0]!);
    expect(deep.steps.run!.child?.failure?.code).toBe('CHILD_NOT_STARTED');
    expect(deep.steps.run!.child?.failure?.message).toContain('at most 5 levels');
    expect(ended).toBe(1);
  });
});

describe('what a parent keeps of a child in another workspace (security review of L5, finding 5)', () => {
  const scopeOf = (ws: string) => ({ organism: 'org1', ws, id: 'emo', version: 1, publishedBy: OWNER });
  async function settleWith(child: Partial<WorkflowRun>, retry = false) {
    const step = sub('run', 'kid', { ws: 'ws2' }, retry ? { retry: { max: 1, backoff_min: 0 } } : {});
    const parentRun = { runId: 'p1', workflowId: 'emo', defSnapshot: { id: 'emo', steps: [step], vars: [], scope: scopeOf('ws1') }, resolved: [], vars: {}, mode: 'full-live', status: 'waiting-step', startedAt: 't',
      steps: { run: { state: 'dispatched', attempt: 0, reads: [], writes: [], child: { runId: 'k1', holderGhii: OWNER, workflowId: 'kid-installed', workflow: 'kid', version: 1, ws: 'ws2', organism: 'org1', call: 0, startedAt: 't' } } } } as unknown as WorkflowRun;
    await saveRun(storage, OWNER, { runId: 'k1', workflowId: 'kid-installed', defSnapshot: { id: 'kid-installed', steps: [], vars: [], scope: scopeOf('ws2') }, resolved: [], vars: {}, mode: 'full-live', startedAt: 't', steps: {}, ...child } as unknown as WorkflowRun);
    await settleChildren({ storage, config, ownerGhii: OWNER, run: parentRun, resolved: new Map(), ctx: {} as never });
    return parentRun.steps.run!;
  }

  it('keeps only the writes under its own workspace root', async () => {
    const rs = await settleWith({ status: 'done', steps: { a: { state: 'green', attempt: 0, reads: [], writes: ['organism.org1.w.ws2.secret.x', 'organism.org1.w.ws1.shared.y'] } } } as Partial<WorkflowRun>);
    expect(rs.state).toBe('green');
    expect(rs.writes).toEqual(['organism.org1.w.ws1.shared.y']);
  });

  it('says the child\'s status without its reason', async () => {
    const rs = await settleWith({ status: 'partial', reason: 'step "salainen" of the payroll run failed' }, true);
    expect(rs.failure?.code).toBe('CHILD_PARTIAL');
    expect(rs.failure?.message).not.toContain('salainen');
    expect(rs.failure?.childRun).toBe('k1');
  });
});

describe('a child nothing waits for any more is cancelled at once (open point of L5)', () => {
  it('marks the child of a step a join cancelled, and leaves the child of a step still waiting', () => {
    const ref = (id: string) => ({ runId: id, holderGhii: OWNER, workflowId: 'kid', workflow: 'kid', version: 1, call: 0, startedAt: 't' });
    const r = { runId: 'p', status: 'waiting-step', mode: 'full-live', steps: {
      cut: { state: 'skipped', skipReason: 'join-cancelled', attempt: 0, reads: [], writes: [], child: ref('k-cut') },
      live: { state: 'dispatched', attempt: 0, reads: [], writes: [], child: ref('k-live') },
    } } as unknown as WorkflowRun;
    expect(orphanChildren(r).map(c => c.runId)).toEqual(['k-cut']);
    expect(r.steps.cut!.child!.status).toBe('cancelled');
    expect(r.steps.live!.child!.status).toBeUndefined();
    expect(orphanChildren(r)).toEqual([]);
  });
});

describe('the parent\'s record of its children', () => {
  it('lists the children it has not seen end, and logs each start and end once', () => {
    const ref = { runId: 'r1', holderGhii: OWNER, workflowId: 'child', workflow: 'child', version: 2, call: 0, startedAt: 't1' };
    const rs = { state: 'dispatched', attempt: 0, reads: [], writes: [], child: { ...ref } } as WorkflowRun['steps'][string];
    expect(openChildren({ steps: { s: rs } } as unknown as WorkflowRun).map(c => c.runId)).toEqual(['r1']);
    const started = childEvents(undefined, rs, 'now');
    expect(started).toEqual([{ kind: 'child-started', at: 't1', detail: { child_run: 'r1', workflow: 'child', version: 2 } }]);
    expect(childEvents(childMark(rs), rs, 'now')).toEqual([]);
    rs.child!.status = 'red'; rs.child!.endedAt = 't2';
    expect(childEvents('r1:', rs, 'now')).toEqual([{ kind: 'child-ended', at: 't2', detail: { child_run: 'r1', workflow: 'child', status: 'red' } }]);
    expect(openChildren({ steps: { s: rs } } as unknown as WorkflowRun)).toEqual([]);
  });
});

describe('a call with no known price holds its upper bound (security review of L5, the last limit)', () => {
  // Two models with a catalogue price: one with an output limit (so its call has an upper bound), one without.
  const PRICED = 'bound/limited';
  const NO_LIMIT = 'bound/unlimited';
  beforeEach(async () => {
    const model = (id: string, limits: Record<string, number>) => ({
      type: 'openrouter', id, name: id, limits, price: { inPerMtok: 0.15, outPerMtok: 0.6 }, status: 'active', sources: ['models.dev'], seenAt: '2026-12-09T00:00:00.000Z',
      caps: { textIn: true, imageIn: false, fileIn: false, audioIn: false, videoIn: false, textOut: true, imageOut: false, audioOut: false, tools: false, reasoning: false, structuredOutput: false, embeddings: false, speech: false, transcription: false },
    });
    await writeCatalog(storage, config, [model(PRICED, { output: 16000 }), model(NO_LIMIT, {})] as never,
      { snapshot: 'catalog@2026-12-09', refreshedAt: '2026-12-09T00:00:00.000Z', origin: 'refresh', sources: {}, sizes: {} } as never);
  });
  const loopRun = (cap: number, model: string, extra: Partial<WorkflowStep> = {}): WorkflowRun => {
    const step = { ...aiStep('draft', 'out.{round_l}', extra), action: { kind: 'ai', prompt: 'Write it.', result_to_key: 'out.{round_l}', model } } as WorkflowStep;
    return {
      runId: 'b1', workflowId: 'wf-b', resolved: [], vars: { round_l: '1' }, mode: 'full-live', status: 'running', startedAt: 't',
      defSnapshot: { id: 'wf-b', steps: [step], vars: [], maxCostUsd: cap, loops: [{ id: 'l', kind: 'while', first: 'draft', last: 'draft', max: 5, while: { kind: 'deterministic', key: 'go', op: 'exists' } }] } as unknown as WorkflowDef,
      steps: { draft: { state: 'pending', attempt: 0, reads: [], writes: [] } },
    } as WorkflowRun;
  };

  it('a first call whose upper bound does not fit the room does not start, one that fits starts held at its bound', async () => {
    const tight = loopRun(0.005, PRICED);
    expect(await admitPaid({ storage, config }, OWNER, tight, tight.defSnapshot.steps[0]!)).toBe(true);
    expect(tight.steps.draft!.upperBoundUsd).toBeGreaterThan(0.005);
    expect(tight.steps.draft!.openCalls ?? []).toHaveLength(0);
    const room = loopRun(0.05, PRICED);
    expect(await admitPaid({ storage, config }, OWNER, room, room.defSnapshot.steps[0]!)).toBe(false);
    const bound = room.steps.draft!.upperBoundUsd!;
    expect(room.steps.draft!.openCalls).toEqual([{ attempt: 0, reservedUsd: bound }]);
    // The call is sent with the output tokens the bound counted.
    expect(room.steps.draft!.boundTokens).toBeGreaterThan(0);
    expect(bound).toBeCloseTo(priceOfCall(PRICED, undefined, 'Write it.'.length + 600, room.steps.draft!.boundTokens!)!, 9);
  });

  it('a fan-out\'s first branches hold the bound each, with no probe going alone', async () => {
    const step = { ...aiStep('each', 'out.{x_index}'), action: { kind: 'ai', prompt: 'Write {x}.', result_to_key: 'out.{x_index}', model: PRICED }, for_each: { from_var: 'list', as: 'x', max: 3 } } as WorkflowStep;
    const fan = {
      runId: 'f1', workflowId: 'wf-f', resolved: [], vars: {}, mode: 'full-live', status: 'running', startedAt: 't',
      defSnapshot: { id: 'wf-f', steps: [step], vars: [], maxCostUsd: 0.025 } as unknown as WorkflowDef,
      steps: { each: { state: 'pending', attempt: 0, reads: [], writes: [], branches: [0, 1, 2].map(index => ({ index, value: String(index), state: 'pending' as const })) } },
    } as WorkflowRun;
    expect(await admitPaid({ storage, config }, OWNER, fan, step)).toBe(false);
    const holds = fan.steps.each!.openCalls ?? [];
    expect(holds.length).toBe(Math.floor(0.025 / fan.steps.each!.upperBoundUsd!));
    expect(holds.length).toBeGreaterThan(1);
  });

  it('a model with a price and no output limit in the catalogue gets no bound and no output cap, and the price says so', async () => {
    const open = loopRun(0.005, NO_LIMIT);
    // No bound: the call is not held at an upper bound, so it is admitted on its share of the room as before.
    expect(await admitPaid({ storage, config }, OWNER, open, open.defSnapshot.steps[0]!)).toBe(false);
    expect(open.steps.draft!.upperBoundUsd).toBeUndefined();
    expect(open.steps.draft!.boundTokens).toBeUndefined();
    const cv = await costViewOf({ storage, config }, OWNER, open.defSnapshot, [], []);
    expect(cv?.note).toContain(NO_PRICE_NOTE);
    // The model with a limit is sent that limit, no more.
    const limited = loopRun(0.05, PRICED);
    await admitPaid({ storage, config }, OWNER, limited, limited.defSnapshot.steps[0]!);
    expect(limited.steps.draft!.boundTokens).toBe(16000);
  });

  it('a model with no price on this node has no bound, and the price says its first call may pass the cap', async () => {
    const free = loopRun(0.05, 'stub/no-such-model');
    expect(await admitPaid({ storage, config }, OWNER, free, free.defSnapshot.steps[0]!)).toBe(false);
    expect(free.steps.draft!.upperBoundUsd).toBeUndefined();
    const cv = await costViewOf({ storage, config }, OWNER, free.defSnapshot, [], []);
    expect(cv?.note).toContain(NO_PRICE_NOTE);
  });
});
