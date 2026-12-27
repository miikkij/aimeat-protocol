/**
 * @file test/unit/erasure-workflow-node-records.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the node keeps about workflows outside the account that holds them, after that
 *   account is erased (eraseOwner). The records of system@<node> that list workflows by their holder:
 *   the events that wait for a run to end, the two event trigger indexes, the runs that are open, and
 *   the installed workspace workflows with their drafts. A deleted name is released for reuse, so an
 *   entry that stays belongs to whoever takes the name. And the run another member holds as a child of
 *   the erased person's run: the record of what the tree may spend was on the run that is gone.
 * @usage cd aimeat && pnpm exec vitest run test/unit/erasure-workflow-node-records.test.ts
 *   With PostgreSQL: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/erasure-workflow-node-records.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-23 — The questions other members' open runs put to the person (change prover, round 1).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 39, F-3af283db3b).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { readRun, saveRun } from '../../src/services/workflow-authority/run-store.js';
import { forgetAskedInOpenRuns } from '../../src/services/workflow/erased-holder.js';
import { pendingHumanInputs, readActiveRuns, reconcileActiveRun } from '../../src/services/workflow/lifecycle.js';
import { WorkflowEngine } from '../../src/services/workflow/engine.js';
import { nodeContext, provideNodeService } from '../../src/services/node/context.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { WorkflowRun } from '../../src/models/workflow-schemas.js';
import { NODE, now, people, twoProviders, type People } from './erasure-test-kit.js';

requirePostgresWhenAsked('erasure-workflow-node-records');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const CONFIG = { nodeId: NODE } as AimeatConfig;
const NODE_RECORDS = `system@${NODE}`;

function runOf(owner: string, workflowId: string, over: Record<string, unknown> = {}, def: Record<string, unknown> = {}): WorkflowRun {
  const at = now();
  return {
    runId: randomUUID(), workflowId, resolved: [], vars: {}, mode: 'full-live', status: 'waiting-step', startedAt: at,
    principal: { kind: 'owner', id: owner },
    steps: { s1: { state: 'dispatched', attempt: 0, reads: [], writes: [] } },
    defSnapshot: { id: workflowId, title: workflowId, description: 'test', trigger: { kind: 'manual' }, vars: [],
      steps: [{ id: 's1', agent: 'star', offer: 'test', description: 'one', timeout_min: 10 }],
      on_step_fail: 'inspect', createdBy: owner, createdAt: at, updatedAt: at, ...def },
    ...over,
  } as unknown as WorkflowRun;
}

describe.each(names)('%s: what the node keeps about an erased person\'s workflows', provider => {
  const st = () => storageOf(provider);
  const put = (key: string, value: unknown) => st().setMemory({
    key, ownerGaii: NODE_RECORDS, value, visibility: 'private', tags: ['workflow-index'], ttlHours: null, version: 1, createdAt: now(), updatedAt: now(),
  } as never);
  const read = async (key: string) => (await st().getMemory(NODE_RECORDS, key))?.value;
  const erase = (p: People) => eraseOwner(st(), NODE, p.alice, CONFIG);
  const engineBefore = nodeContext().workflow;
  afterEach(() => { provideNodeService('workflow', engineBefore as never); });

  it('the waiting events, with what they carried, and the trigger indexes keep bob\'s entries only', async () => {
    const p = await people(st());
    const event = (text: string) => ({ kind: 'workspace.rows', at: now(), count: 1, data: { text } });
    const bobWaits = { ownerGhii: p.bobGhii, workflowId: 'w1', event: event('bob') };
    await put('workflows.waitingevents', [{ ownerGhii: p.aliceGhii, workflowId: 'w1', event: event('private words of alice') }, bobWaits]);
    const bobOn = { ownerGhii: p.bobGhii, workflowId: 'w1', on: 'memory.write', match: { key: 'notes.*' } };
    await put('workflows.eventindex', [{ ...bobOn, ownerGhii: p.aliceGhii }, bobOn]);
    const bobEco = { ownerGhii: p.bobGhii, workflowId: 'w1', app: 'news', on: 'posted', version: 1 };
    await put('workflows.ecoeventindex', [{ ...bobEco, ownerGhii: p.aliceGhii }, bobEco]);
    await erase(p);
    expect(await read('workflows.waitingevents')).toEqual([bobWaits]);
    expect(await read('workflows.eventindex')).toEqual([bobOn]);
    expect(await read('workflows.ecoeventindex')).toEqual([bobEco]);
  });

  it('the open runs keep bob\'s entry only, and it no longer names the erased person as one who is asked', async () => {
    const p = await people(st());
    await put('workflows.active', [
      { ownerGhii: p.aliceGhii, workflowId: 'w1', runId: 'r1' },
      { ownerGhii: p.bobGhii, workflowId: 'w1', runId: 'r2', asks: [p.alice, p.bob] },
      { ownerGhii: p.bobGhii, workflowId: 'w3', runId: 'r3' },
    ]);
    await erase(p);
    expect(await read('workflows.active')).toEqual([
      { ownerGhii: p.bobGhii, workflowId: 'w1', runId: 'r2', asks: [p.bob] },
      { ownerGhii: p.bobGhii, workflowId: 'w3', runId: 'r3' },
    ]);
  });

  it('an installed workspace workflow the person held is no longer listed as installed, and a draft no longer names them', async () => {
    const p = await people(st());
    const held = (holderGhii: string) => ({ holderGhii, installedId: 'ws-1-digest', version: 1, at: now() });
    const bobHolds = held(p.bobGhii);
    await put('workflows.team', { 'org/ws/digest': held(p.aliceGhii), 'org/ws/plan': bobHolds });
    const at = now();
    await put('workflows.team.drafts', { 'org/ws/new': { by: p.alice, at }, 'org/ws/other': { by: p.bob, at } });
    await erase(p);
    expect(await read('workflows.team')).toEqual({ 'org/ws/plan': bobHolds });
    // The draft is the workspace's record and waits there still, so its place stays listed.
    expect(await read('workflows.team.drafts')).toEqual({ 'org/ws/new': { at }, 'org/ws/other': { by: p.bob, at } });
  });

  it('a run bob holds as a child of the erased person\'s run is cancelled, and a run of bob\'s own tree goes on', async () => {
    const p = await people(st());
    const engine = new WorkflowEngine({ ...loadConfig().config, nodeId: NODE, aiProvenance: false }, st());
    provideNodeService('workflow', engine);
    const root = runOf(p.aliceGhii, 'w-root', {}, { maxCostUsd: 1 });
    const parentOf = (r: WorkflowRun, holderGhii: string) => ({ runId: r.runId, workflowId: r.workflowId, holderGhii, stepId: 's1', call: 1, depth: 1, root: { runId: r.runId, workflowId: r.workflowId, holderGhii } });
    const child = runOf(p.bobGhii, 'w-child', { parent: parentOf(root, p.aliceGhii) });
    const bobRoot = runOf(p.bobGhii, 'w-root');
    const bobChild = runOf(p.bobGhii, 'w-child', { parent: parentOf(bobRoot, p.bobGhii) });
    for (const [holder, run] of [[p.aliceGhii, root], [p.bobGhii, child], [p.bobGhii, bobRoot], [p.bobGhii, bobChild]] as const) {
      await saveRun(st(), holder, run);
      await reconcileActiveRun(st(), NODE, holder, run);
    }
    await erase(p);
    const status = async (r: WorkflowRun) => ((await st().getWorkflowRun(p.bobGhii, r.runId))?.value as { status?: string } | undefined)?.status;
    expect(await status(child)).toBe('cancelled');
    expect(await status(bobRoot)).toBe('waiting-step');
    expect(await status(bobChild)).toBe('waiting-step');
    const open = (await readActiveRuns(st(), NODE)).filter(a => a.ownerGhii === p.bobGhii).map(a => a.runId);
    expect(open.sort()).toEqual([bobRoot.runId, bobChild.runId].sort());
  });

  /** An organism bob made, with these members. */
  const circleOf = async (p: People, members: string[]): Promise<string> => {
    const organism = randomUUID();
    await st().createOrganism({
      id: organism, name: 'Reading circle', description: 'x', type: 'project', interests: [], creatorGhii: p.bob, createdBy: p.bob, owners: [p.bob],
      admins: [], members, agentGaiis: [], boardId: `b-${organism}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${organism}`, createdAt: now(), updatedAt: now(),
    } as never);
    for (const name of members) {
      await st().createMembership({ id: randomUUID(), organismId: organism, ghii: name, role: 'member', status: 'active', joinedAt: now(), createdAt: now(), updatedAt: now() } as never);
    }
    return organism;
  };
  const question = { prompt: 'Is it right?', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] };
  /** Bob's open run of a workspace workflow with two waiting questions, put to these names. */
  const askingRun = async (p: People, organism: string, to: string[], human: Record<string, unknown> = {}, over: Record<string, unknown> = {}): Promise<WorkflowRun> => {
    const waiting = () => ({ state: 'waiting-human', attempt: 0, reads: [], writes: [], human: { question, askedAt: now(), to, ...human } });
    const step = (id: string) => ({ id, description: id, required_to_function: 'none', action: { kind: 'human-input', question } });
    const run = runOf(p.bobGhii, 'ws-1-ask', {
      resolved: ['s1', 's2'].map(stepId => ({ stepId, agents: [], offerId: '', required_to_function: 'none' })), keyPrefix: '', steps: { s1: waiting(), s2: waiting() }, ...over,
    }, { steps: [step('s1'), step('s2')], scope: { kind: 'workspace', organism, ws: 'ws', id: 'ask', publishedBy: p.bobGhii } });
    await saveRun(st(), p.bobGhii, run);
    await reconcileActiveRun(st(), NODE, p.bobGhii, run);
    return run;
  };
  const startEngine = () => {
    const config = { ...loadConfig().config, nodeId: NODE, aiProvenance: false };
    const engine = new WorkflowEngine(config, st());
    provideNodeService('workflow', engine);
    return { engine, config };
  };
  const asksOf = async (run: WorkflowRun) => (await readActiveRuns(st(), NODE)).find(a => a.runId === run.runId)?.asks;
  const bobSaysYes = (p: People) => ({ picks: ['yes'], by: p.bobGhii, byIsHuman: true, owner: p.bob, scopes: [] });

  it('the next save of an open run that asked the erased person does not bring the name back, and bob still answers', async () => {
    const p = await people(st());
    const { engine, config } = startEngine();
    const organism = await circleOf(p, [p.bob, p.alice]);
    const run = await askingRun(p, organism, [p.alice, p.bob]);
    const above = { runId: randomUUID(), workflowId: 'w-parent', holderGhii: p.bobGhii };
    const child = await askingRun(p, organism, [p.alice, p.bob], {}, { parent: { ...above, stepId: 's1', call: 1, depth: 1, root: above } });
    expect([...(await asksOf(run))!].sort()).toEqual([p.alice, p.bob].sort());
    await eraseOwner(st(), NODE, p.alice, config);
    for (const r of [run, child]) {
      expect(await asksOf(r)).toEqual([p.bob]);
      expect(await engine.onHumanAnswer(p.bobGhii, 'ws-1-ask', r.runId, 's1', bobSaysYes(p))).toEqual({ ok: true });
      const after = (await readRun(st(), p.bobGhii, 'ws-1-ask', r.runId))!;
      expect(after.steps.s2!.state).toBe('waiting-human');
      expect(after.steps.s2!.human?.to).toEqual([p.bob]);
      expect(await asksOf(r), 'the open-runs list after bob answered the first question').toEqual([p.bob]);
    }
    expect((await pendingHumanInputs(st(), NODE, p.bobGhii, 60)).map(q => q.stepId)).toEqual(['s2', 's2']);
  });

  it('a question that moved on from the erased person names nobody it came from, and one put to them alone waits for its timeout', async () => {
    const p = await people(st());
    const { engine, config } = startEngine();
    const organism = await circleOf(p, [p.bob, p.alice]);
    const at = now();
    const moved = await askingRun(p, organism, [p.alice, p.bob], { escalatedAt: at, escalatedFrom: [p.alice] });
    const alone = await askingRun(p, organism, [p.alice]);
    const others = await askingRun(p, organism, [p.bob], { escalatedAt: at, escalatedFrom: [p.bob] });
    await eraseOwner(st(), NODE, p.alice, config);
    const human = async (r: WorkflowRun) => (await readRun(st(), p.bobGhii, 'ws-1-ask', r.runId))!.steps.s1!.human!;
    expect(await human(moved)).toEqual({ question, askedAt: expect.any(String), escalatedAt: at, to: [p.bob] });
    expect((await human(others)).escalatedFrom).toEqual([p.bob]);
    // As when a member left the organism: nobody answers it, and it still waits.
    expect(await human(alone)).toMatchObject({ to: [] });
    expect((await readRun(st(), p.bobGhii, 'ws-1-ask', alone.runId))!.steps.s1!.state).toBe('waiting-human');
    expect(await engine.onHumanAnswer(p.bobGhii, 'ws-1-ask', alone.runId, 's1', bobSaysYes(p))).toMatchObject({ ok: false, code: 'NOT_ASKED' });
    expect(await asksOf(alone)).toEqual([]);
  });

  it('a question put to a later holder of the name keeps it', async () => {
    const p = await people(st());
    startEngine();
    const organism = await circleOf(p, [p.bob]);
    const run = await askingRun(p, organism, [p.alice, p.bob]);
    const askedAt = run.steps.s1!.human!.askedAt;
    const earlier = new Date(new Date(askedAt).getTime() - 1000).toISOString();
    expect(await forgetAskedInOpenRuns(st(), NODE, p.aliceGhii, earlier)).toBe(0);
    expect(await asksOf(run)).toEqual([p.alice, p.bob].sort());
    expect(await forgetAskedInOpenRuns(st(), NODE, p.aliceGhii, now())).toBe(1);
    expect(await asksOf(run)).toEqual([p.bob]);
  });

  it('a question of a workspace workflow is listed to a member who is asked, and not to an account that is no member', async () => {
    const p = await people(st());
    const organism = randomUUID();
    const join = (name: string) => st().createMembership({
      id: randomUUID(), organismId: organism, ghii: name, role: 'member', status: 'active', joinedAt: now(), createdAt: now(), updatedAt: now(),
    } as never);
    await st().createOrganism({
      id: organism, name: 'Reading circle', description: 'x', type: 'project', interests: [], creatorGhii: p.bob, createdBy: p.bob, owners: [p.bob],
      admins: [], members: [p.bob], agentGaiis: [], boardId: `b-${organism}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${organism}`, createdAt: now(), updatedAt: now(),
    } as never);
    await join(p.bob);
    const asked = runOf(p.bobGhii, 'ws-1-ask', {
      steps: { s1: { state: 'waiting-human', attempt: 0, reads: [], writes: [], human: { question: 'Is the salary list right?', askedAt: now(), to: [p.alice, p.bob] } } },
    }, { scope: { kind: 'workspace', organism, ws: 'ws', id: 'ask', publishedBy: p.bobGhii } });
    await saveRun(st(), p.bobGhii, asked);
    await reconcileActiveRun(st(), NODE, p.bobGhii, asked);
    const listed = async (ghii: string) => (await pendingHumanInputs(st(), NODE, ghii, 60)).map(q => q.runId);
    expect(await listed(p.bobGhii)).toEqual([asked.runId]);
    // The name in the question is all this account has in common with the member who left.
    expect(await listed(p.aliceGhii)).toEqual([]);
    await join(p.alice);
    expect(await listed(p.aliceGhii)).toEqual([asked.runId]);
  });
});
