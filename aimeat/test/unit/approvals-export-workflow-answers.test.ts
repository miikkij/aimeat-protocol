/**
 * @file test/unit/approvals-export-workflow-answers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The workflow answers of the approvals export, on runs the engine itself made and stored:
 *   - a loop's question answered in every round is one row per answer, with the words of the last one;
 *   - who asked is the principal the run acts for;
 *   - the account's own reach holds what the account answered, wherever the run is held, and not what other
 *     members answered in its runs;
 *   - a run kept for its log alone still gives its answers, and a run that is gone gives the time from
 *     which the answers are complete.
 * @usage cd aimeat && pnpm exec vitest run test/unit/approvals-export-workflow-answers.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (coherence review of portion 39, C6).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrganismRecord, OrganismMembershipRecord } from '../../src/storage/interface.js';
import type { WorkflowRun, WorkflowStep } from '../../src/models/workflow-schemas.js';
import { collectApprovalRows } from '../../src/services/approvals-export/internal/sources.js';
import type { ApprovalRow } from '../../src/services/approvals-export/internal/rows.js';
import { setTeamEntry } from '../../src/services/workflow/team-registry.js';
import { appendRunLog } from '../../src/services/workflow/internal/run-log.js';
import { keepLogOnly, deleteRun, saveRun } from '../../src/services/workflow-authority/run-store.js';
import { runSummaryKey, summariseRun } from '../../src/services/workflow/run-retention.js';
import { workflowUnit, until } from '../helpers/workflow-engine-unit.js';

vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));

const NODE = 'unit-node';
const BOB = `bob@${NODE}`;
const CAROL = `carol@${NODE}`;
const ORG = 'org-1';
const T = (h: number): string => new Date(Date.UTC(2026, 10, 1, h)).toISOString();

const question = (id: string): WorkflowStep => ({
  id, description: id, required_to_function: 'none',
  action: { kind: 'human-input', question: { prompt: 'Is it ready?', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] }, answer_to_key: `a.${id}` },
} as WorkflowStep);

describe('the workflow answers of the approvals export', () => {
  let w: ReturnType<typeof workflowUnit>;
  let alice: string;
  beforeEach(() => { w = workflowUnit({ config: { nodeId: NODE } }); alice = w.owner; });

  const collect = async (ask: { reach: 'own' | 'node'; ownerGhii?: string; from?: string; to?: string }) => {
    const { from, to, ...rest } = ask;
    const out = await collectApprovalRows({ storage: w.storage, config: w.config }, { ...rest, span: { ...(from ? { from } : {}), ...(to ? { to } : {}) }, maxRows: 100 });
    return { ...out, answers: out.rows.filter(r => r.source === 'workflow-answers').sort((a, b) => a.at.localeCompare(b.at)) };
  };
  const brief = (rows: ApprovalRow[]) => rows.map(r => `${r.decided_by}:${r.verdict}`);

  /** A stored run with its log, as the engine writes both: asked first, then answered by `by`. */
  async function answered(over: { holder?: string; workflowId?: string; runId: string; by: string; pick?: string; hour: number; def?: Record<string, unknown>; run?: Partial<WorkflowRun> }): Promise<WorkflowRun> {
    const holder = over.holder ?? alice;
    const run = await w.seed({
      owner: holder, workflowId: over.workflowId ?? 'wf', runId: over.runId, steps: [question('ask')], def: over.def as never,
      states: { ask: { state: 'waiting-human', human: { question: { prompt: 'Is it ready?', options: [] }, askedAt: T(over.hour) } as never } },
      run: { startedAt: T(over.hour), principal: { kind: 'agent', id: `runner#${holder}` }, ...over.run },
    });
    await w.put(`workflows.def.${run.workflowId}`, run.defSnapshot, holder);
    await appendRunLog(w, holder, run);
    const ask = run.steps.ask!;
    ask.state = 'green';
    ask.human = { ...ask.human!, answeredAt: T(over.hour + 1), answer: { picks: [over.pick ?? 'yes'], pick: over.pick ?? 'yes', other: `words of ${over.runId}`, by: over.by } } as never;
    run.status = 'done';
    run.endedAt = T(over.hour + 2);
    await appendRunLog(w, holder, run);
    await saveRun(w.storage, holder, run);
    return run;
  }

  it('a loop\'s question answered in three rounds is three rows, each with its round, and who asked is named', async () => {
    const saved = await w.save('loop', [question('review')], { loops: [{ id: 'l', kind: 'for', first: 'review', last: 'review', count: 3, max: 3 }] });
    expect(saved.errors ?? []).toEqual([]);
    const started = await w.engine.startRun(alice, 'alice', 'loop', { mode: 'full-live' });
    const runId = (started as { runId: string }).runId;
    const picks = ['no', 'no', 'yes'];
    for (const [i, pick] of picks.entries()) {
      expect(await until(async () => (await w.read(runId, 'loop')).steps.review?.state === 'waiting-human')).toBe(true);
      expect(await w.engine.onHumanAnswer(alice, 'loop', runId, 'review', { picks: [pick], other: `round ${i + 1}`, by: alice, byIsHuman: true })).toEqual({ ok: true });
    }
    expect((await w.read(runId, 'loop')).status).toBe('done');

    const { answers, answersFrom } = await collect({ reach: 'own', ownerGhii: alice });
    expect(answers.map(r => r.verdict)).toEqual(['answered:no', 'answered:no', 'answered:yes']);
    expect(answers.map(r => r.ground)).toEqual([1, 2, 3].map(n => `workflow loop, step review, round ${n}`));
    expect(answers.every(r => r.decided_by === alice && r.asked_by === alice && r.asked_at !== '' && r.ref === `loop/${runId}/review`)).toBe(true);
    // The run keeps the words of the last answer only; the log never holds any.
    expect(answers[2]!.reason).toBe('round 3');
    expect(answersFrom).toBeUndefined();
  });

  it('USE KEPT: a question answered once is one row, with the answerer\'s words', async () => {
    await answered({ runId: 'r1', by: alice, hour: 1 });
    const { answers } = await collect({ reach: 'own', ownerGhii: alice });
    expect(answers).toEqual([expect.objectContaining({
      at: T(2), verdict: 'answered:yes', decided_by: alice, decided_by_kind: 'person', asked_at: T(1),
      place: alice, ref: 'wf/r1/ask', ground: 'workflow wf, step ask', reason: 'words of r1',
    })]);
  });

  it('names the agent that started the run as the one who asked', async () => {
    await answered({ runId: 'r1', by: alice, hour: 1 });
    expect((await collect({ reach: 'own', ownerGhii: alice })).answers.map(r => r.asked_by)).toEqual([`runner#${alice}`]);
  });

  it('USE KEPT: the default the node gave when nobody answered in time is in the holder\'s export', async () => {
    await answered({ runId: 'r1', by: 'timeout-default', pick: 'no', hour: 1 });
    const { answers } = await collect({ reach: 'own', ownerGhii: alice });
    expect(answers.map(r => `${r.decided_by_kind}:${r.verdict}`)).toEqual(['node:default-after-timeout:no']);
  });

  describe('a workspace workflow alice holds', () => {
    const installed = 'ws-1-digest';
    beforeEach(async () => {
      const at = T(0);
      await w.storage.createOrganism({
        id: ORG, name: 'Team', description: 'x', type: 'project', interests: [], creatorGhii: alice, createdBy: alice, owners: [alice],
        admins: [alice], members: [alice], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
        moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
        memoryNamespace: `organism.${ORG}`, createdAt: at, updatedAt: at,
      } as unknown as OrganismRecord);
      await w.put(`organism.${ORG}.meta.workspaces`, { workspaces: [{ id: 'ws1', name: 'Board', createdAt: at, createdBy: 'alice' }] });
      for (const [name, role] of [['alice', 'creator'], ['bob', 'member'], ['carol', 'member']] as const) {
        await w.storage.createMembership({ id: `m-${name}`, organismId: ORG, ghii: name, role, status: 'active', joinedAt: at } as OrganismMembershipRecord);
      }
      await setTeamEntry(w.storage, NODE, ORG, 'ws1', 'digest', { holderGhii: alice, installedId: installed, version: 1, at });
      await answered({ workflowId: installed, runId: 't1', by: BOB, hour: 3, def: { scope: { organism: ORG, ws: 'ws1', id: 'digest', version: 1 } } });
      await answered({ workflowId: installed, runId: 't2', by: `helper#${alice}`, pick: 'no', hour: 6, def: { scope: { organism: ORG, ws: 'ws1', id: 'digest', version: 1 } } });
    });
    const manifest = async (visibility: 'members' | 'private') => {
      const at = T(0);
      await w.storage.setMemory({
        key: `organism.${ORG}.w.ws1.meta.manifest`, ownerGaii: alice, value: { manifestVersion: '1', name: 'Board', kind: 'project', objectTypes: [] },
        visibility, tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
      } as never);
    };

    it('DENIAL: alice\'s own export holds her agent\'s answer and not bob\'s, with his words', async () => {
      await manifest('members');
      const { answers } = await collect({ reach: 'own', ownerGhii: alice });
      expect(brief(answers)).toEqual([`helper#${alice}:answered:no`]);
      expect(JSON.stringify(answers)).not.toContain('words of t1');
    });

    it('bob\'s own export holds the answer he gave in alice\'s run, and carol\'s holds none', async () => {
      await manifest('members');
      const bob = await collect({ reach: 'own', ownerGhii: BOB });
      expect(brief(bob.answers)).toEqual([`${BOB}:answered:yes`]);
      expect(bob.answers[0]!.reason).toBe('words of t1');
      expect((await collect({ reach: 'own', ownerGhii: CAROL })).answers).toEqual([]);
    });

    it('DENIAL: a workspace bob does not read any more gives him no row', async () => {
      await manifest('private');
      expect((await collect({ reach: 'own', ownerGhii: BOB })).answers).toEqual([]);
    });

    it('USE KEPT: the whole node\'s export has every answer once, with no words', async () => {
      const { answers } = await collect({ reach: 'node' });
      expect(brief(answers)).toEqual([`${BOB}:answered:yes`, `helper#${alice}:answered:no`]);
      expect(answers.every(r => r.reason === '')).toBe(true);
    });
  });

  describe('a run that is gone', () => {
    const fold = async (run: WorkflowRun) => {
      const rec = await w.storage.getMemory(alice, runSummaryKey(run.workflowId));
      const runs = (rec?.value as { runs?: unknown[] } | undefined)?.runs ?? [];
      await w.put(runSummaryKey(run.workflowId), { v: 1, workflowId: run.workflowId, runs: [...runs, summariseRun(run)], folded: runs.length + 1, updatedAt: T(20) });
    };

    it('whose log is kept still gives its answer, without the words', async () => {
      const run = await answered({ runId: 'r1', by: alice, hour: 1 });
      await fold(run);
      expect(await keepLogOnly(w.storage, alice, run, new Date(Date.now() + 86_400_000).toISOString())).toBe(true);
      const { answers, answersFrom } = await collect({ reach: 'own', ownerGhii: alice });
      expect(answers).toEqual([expect.objectContaining({ at: T(2), verdict: 'answered:yes', decided_by: alice, asked_by: `runner#${alice}`, asked_at: T(1), reason: '' })]);
      expect(answersFrom).toBeUndefined();
    });

    it('with its log gives the time from which the answers are complete, and only when it touches the span', async () => {
      const old = await answered({ runId: 'r1', by: alice, hour: 1 });
      await answered({ runId: 'r2', by: alice, hour: 5 });
      await fold(old);
      await deleteRun(w.storage, alice, 'wf', 'r1');
      const all = await collect({ reach: 'own', ownerGhii: alice });
      expect(all.answers.map(r => r.ref)).toEqual(['wf/r2/ask']);
      expect(all.answersFrom).toBe(T(3));
      expect((await collect({ reach: 'own', ownerGhii: alice, from: T(4) })).answersFrom).toBeUndefined();
    });

    it('USE KEPT: says nothing when the workflow asks nobody', async () => {
      const saved = await w.save('quiet', [{ id: 'one', agent: 'bot', offer: 'o', description: 'one', required_to_function: 'none' } as WorkflowStep]);
      const version = saved.version ?? (await w.storage.getMemory(alice, 'workflows.def.quiet'))?.version;
      if (!saved.ok) await w.put('workflows.def.quiet', { id: 'quiet', title: 'quiet', steps: [{ id: 'one', agent: 'bot' }] });
      await w.put(runSummaryKey('quiet'), {
        v: 1, workflowId: 'quiet', folded: 1, updatedAt: T(20),
        runs: [{ runId: 'q1', startedAt: T(1), endedAt: T(2), status: 'done', mode: 'full-live', steps: 1, green: 1, defVersion: version ?? 1 }],
      });
      expect((await collect({ reach: 'own', ownerGhii: alice })).answersFrom).toBeUndefined();
    });
  });
});
