/**
 * @file test/unit/workflow-run-log.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The run log of a workflow run (services/workflow/internal/run-log.ts, run-log-chain.ts,
 *   run-log-export.ts), why a step failed (step-outcome.ts) and what a step dispatched again tells its
 *   agent (feedbackScope through dispatchStep):
 *     - the events are derived from what changed in the run, in order, with who acted, in whose name,
 *       the model and where it came from, and the definition version on the first;
 *     - the log is a hash chain: it verifies whole, and an event changed directly in the database
 *       breaks it at that event's seq, in the export too;
 *     - a step's output fingerprint is the sha256 of the canonical JSON of its output key's value;
 *     - a failure message is cleaned (credentials redacted, capped at 500), a refused write keeps its
 *       code, a green step loses its failure and a failed one without a reason gets its state's;
 *     - a step dispatched again carries attempt, previous_failure and feedback_key, and a first
 *       dispatch carries none of them;
 *     - a run that retention folds while its workflow keeps its log leaves a row only the export reads.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-run-log.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (workflow pipelines plan, landing L2).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { WorkflowDef, WorkflowRun, WorkflowRunStep, WorkflowStep } from '../../src/models/workflow-schemas.js';
import { appendRunLog, deriveRunEvents, logMarkOf } from '../../src/services/workflow/internal/run-log.js';
import { verifyChain } from '../../src/services/workflow/internal/run-log-chain.js';
import { readRunLog } from '../../src/services/workflow/run-log-export.js';
import { saveRun, readRun, listStoredRuns } from '../../src/services/workflow-authority/run-store.js';
import { foldRuns, RETENTION } from '../../src/services/workflow/run-retention.js';
import {
  cleanFailureMessage, failureOf, checkFailure, setFailure, settleFailures, feedbackScope, FAILURE_MESSAGE_MAX,
} from '../../src/services/workflow/internal/step-outcome.js';
import { writeResultFailure } from '../../src/services/workflow/internal/engine-answer.js';
import { StepWriteRefused } from '../../src/services/workflow/step-write.js';
import { dispatchStep } from '../../src/services/workflow/internal/engine-steps.js';
import { canonicalJson } from '../../src/utils/memory-content.js';

const NODE = 'runlog-node';
const OWNER = `alice@${NODE}`;
const WF = 'flow';

let storage: SqliteStorage;
let config: AimeatConfig;
beforeEach(() => { storage = new SqliteStorage(':memory:'); config = { ...loadConfig().config, nodeId: NODE }; });
afterEach(() => { storage.close(); });

const db = (s: SqliteStorage) => (s as unknown as { db: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).db;

function def(steps: WorkflowStep[], over: Partial<WorkflowDef> = {}): WorkflowDef {
  return { id: WF, title: WF, description: 'd', trigger: { kind: 'manual' }, vars: [], steps, on_step_fail: 'inspect', createdBy: OWNER, createdAt: 't', updatedAt: 't', ...over };
}
const pending = (): WorkflowRunStep => ({ state: 'pending', attempt: 0, reads: [], writes: [] });

/** A run of three steps: an agent step, an ai step, and a question whose answer lands at `answers.<run>`. */
function threeStepRun(runId: string): WorkflowRun {
  const d = def([
    { id: 'fetch', agent: 'bot', offer: 'o', description: 'fetch' },
    { id: 'draft', after: ['fetch'], description: 'draft', action: { kind: 'ai', prompt: 'p', result_to_key: 'drafts.{run}' } as WorkflowStep['action'] },
    { id: 'ok', after: ['draft'], description: 'approve', action: { kind: 'human-input', question: { prompt: 'Go?', options: [{ id: 'yes', label: 'Yes' }] }, answer_to_key: 'answers.{run}' } },
  ]);
  return {
    runId, workflowId: WF, defSnapshot: d, defVersion: 4, resolved: [{ stepId: 'fetch', agents: ['bot'], offerId: 'o', deliverableKey: 'news.raw' }],
    vars: { run: runId }, mode: 'full-live', keyPrefix: '', status: 'running', startedAt: '2026-12-08T10:00:00.000Z',
    principal: { kind: 'owner', id: OWNER }, steps: { fetch: pending(), draft: pending(), ok: pending() },
  } as WorkflowRun;
}

describe('the events of a run', () => {
  it('follow the run from start to end, in order, with who acted and the model', () => {
    const run = threeStepRun('r1');
    const at = '2026-12-08T10:00:01.000Z';
    let mark: WorkflowRun['logged'];
    const step = (fn: () => void): string[] => {
      fn();
      const events = deriveRunEvents(mark, run, OWNER, NODE, at);
      mark = logMarkOf(run, (mark?.seq ?? 0) + events.length, 'h');
      return events.map(e => `${e.kind}${e.stepId ? `:${e.stepId}` : ''}`);
    };
    expect(step(() => { run.steps.fetch = { ...run.steps.fetch, state: 'dispatched', taskIds: ['t1'], startedAt: at }; run.status = 'waiting-step'; }))
      .toEqual(['run-started', 'step-dispatched:fetch']);
    // A failed attempt that gets another, dispatched in the same pass.
    expect(step(() => {
      setFailure(run.steps.fetch, { code: 'OUTPUT_MISSING', message: 'nothing at news.raw' }, at);
      run.steps.fetch = { ...run.steps.fetch, attempt: 1, taskIds: ['t2'] };
    })).toEqual(['step-failed:fetch', 'step-dispatched:fetch']);
    expect(step(() => {
      run.steps.fetch = { ...run.steps.fetch, state: 'green', endedAt: at, model: { model: 'm/agent', source: 'reported' } };
      run.steps.draft = { ...run.steps.draft, state: 'dispatched', startedAt: at };
    })).toEqual(['step-produced:fetch', 'step-dispatched:draft']);
    expect(step(() => {
      run.steps.draft = { ...run.steps.draft, state: 'green', endedAt: at, model: { model: 'm/ai', provider: 'p1', source: 'call' }, provenanceId: 'prov-1' };
      run.steps.ok = { ...run.steps.ok, state: 'waiting-human', human: { question: { prompt: 'Go?', options: [{ id: 'yes', label: 'Yes' }] }, askedAt: at } };
    })).toEqual(['step-produced:draft', 'question-asked:ok']);
    expect(step(() => {
      run.steps.ok = { ...run.steps.ok, state: 'green', endedAt: at, human: { ...run.steps.ok.human!, answeredAt: at, answer: { picks: ['yes'], pick: 'yes', by: OWNER, byIsHuman: true } as never } };
      run.status = 'done'; run.endedAt = at;
    })).toEqual(['question-answered:ok', 'step-produced:ok', 'run-ended']);

    // The details: re-derive from nothing to read every event at once.
    const all = deriveRunEvents(undefined, run, OWNER, NODE, at);
    const started = all.find(e => e.kind === 'run-started')!;
    expect(started.actor).toBe(OWNER);
    expect(started.detail).toMatchObject({ defVersion: 4, workflow: WF, mode: 'full-live' });
    expect(JSON.stringify(started.detail)).not.toContain('steps');
    const fetched = all.find(e => e.kind === 'step-produced' && e.stepId === 'fetch')!;
    expect(fetched).toMatchObject({ actor: `bot#alice@${NODE}`, onBehalfOf: OWNER, model: 'm/agent', detail: { model_source: 'reported' } });
    const drafted = all.find(e => e.kind === 'step-produced' && e.stepId === 'draft')!;
    expect(drafted).toMatchObject({ actor: 'engine', model: 'm/ai', provider: 'p1', provenanceId: 'prov-1', detail: { model_source: 'call' } });
    expect(all.find(e => e.kind === 'question-answered')).toMatchObject({ actor: OWNER, detail: { pick: 'yes', by_human: true } });
  });

  it('say "not-reported" for an agent step whose agent named no model, and cancel and rerun as their own kinds', () => {
    const run = threeStepRun('r2');
    run.steps.fetch = { ...run.steps.fetch, state: 'output-red', endedAt: 't' };
    settleFailures(run, 't');
    const failed = deriveRunEvents(undefined, run, OWNER, NODE, 't').find(e => e.kind === 'step-failed')!;
    expect(failed).toMatchObject({ model: null, detail: { model_source: 'not-reported', failure: { code: 'OUTPUT_MISSING' } } });
    const mark = logMarkOf(run, 3, 'h');
    run.reruns = [{ stepId: 'fetch', at: 't2', by: OWNER, reset: ['fetch', 'draft'] }];
    run.steps.fetch = pending();
    run.status = 'cancelled';
    expect(deriveRunEvents(mark, run, OWNER, NODE, 't3').map(e => e.kind)).toEqual(['rerun', 'run-cancelled']);
  });
});

describe('the hash chain', () => {
  it('verifies whole, and an event changed in the database breaks at its seq, in the export too', async () => {
    const run = threeStepRun('chain-1');
    await appendRunLog({ storage, config }, OWNER, run);
    await saveRun(storage, OWNER, run);
    run.steps.fetch = { ...run.steps.fetch, state: 'dispatched', taskIds: ['t1'], startedAt: 't' };
    await appendRunLog({ storage, config }, OWNER, run);
    run.steps.fetch = { ...run.steps.fetch, state: 'output-red', endedAt: 't' };
    setFailure(run.steps.fetch, { code: 'TASK_FAILED', message: 'nothing' }, 't');
    run.status = 'partial'; run.endedAt = 't';
    await appendRunLog({ storage, config }, OWNER, run);
    await saveRun(storage, OWNER, run);

    const rows = await storage.listWorkflowRunEvents(OWNER, 'chain-1');
    expect(rows.map(r => r.seq)).toEqual([1, 2, 3, 4]);
    expect(rows.map(r => r.kind)).toEqual(['run-started', 'step-dispatched', 'step-failed', 'run-ended']);
    expect(rows[0]!.prevHash).toBeNull();
    expect(rows[1]!.prevHash).toBe(rows[0]!.hash);
    expect(run.logged).toMatchObject({ seq: 4, hash: rows[3]!.hash });
    expect(verifyChain(rows)).toEqual({ ok: true, broken_at: null });
    const before = await readRunLog(storage, OWNER, WF, 'chain-1', { asOwner: true });
    expect(before?.chain).toEqual({ ok: true, broken_at: null });
    expect(before?.run).toMatchObject({ runId: 'chain-1', workflowId: WF, defVersion: 4, status: 'partial' });

    db(storage).prepare('UPDATE workflow_run_events SET detail = ? WHERE runId = ? AND seq = 3').run(JSON.stringify({ state: 'green' }), 'chain-1');
    expect(verifyChain(await storage.listWorkflowRunEvents(OWNER, 'chain-1'))).toEqual({ ok: false, broken_at: 3 });
    const after = await readRunLog(storage, OWNER, WF, 'chain-1', { asOwner: true });
    expect(after?.chain).toEqual({ ok: false, broken_at: 3 });
    // A removed event breaks the chain where the gap is.
    db(storage).prepare('DELETE FROM workflow_run_events WHERE runId = ? AND seq = 2').run('chain-1');
    expect(verifyChain(await storage.listWorkflowRunEvents(OWNER, 'chain-1')).broken_at).toBe(2);
  });

  it('pages the events and withholds the copied text from a caller that does not read as the owner', async () => {
    const run = threeStepRun('page-1');
    run.steps.fetch = { ...run.steps.fetch, state: 'output-red', endedAt: 't' };
    setFailure(run.steps.fetch, { code: 'TASK_FAILED', message: 'the record said: secret plan' }, 't');
    run.status = 'partial'; run.endedAt = 't';
    await appendRunLog({ storage, config }, OWNER, run);
    await saveRun(storage, OWNER, run);
    const page = await readRunLog(storage, OWNER, WF, 'page-1', { asOwner: false, limit: 1, offset: 1 });
    expect(page?.events).toHaveLength(1);
    expect(page?.page).toMatchObject({ offset: 1, limit: 1, total: 3, next_offset: 2 });
    const failed = (await readRunLog(storage, OWNER, WF, 'page-1', { asOwner: false }))!.events.find(e => e.kind === 'step-failed')!;
    expect(JSON.stringify(failed)).not.toContain('secret plan');
    expect((failed.detail as { failure: { code: string } }).failure.code).toBe('TASK_FAILED');
    // Another holder has no such run, whatever the run id.
    expect(await readRunLog(storage, `bob@${NODE}`, WF, 'page-1', { asOwner: true })).toBeNull();
  });

  it('fingerprints a produced step\'s output as the sha256 of the canonical JSON of its value', async () => {
    const run = threeStepRun('fp-1');
    const value = { b: 2, a: [1, { y: 'x', x: 'y' }] };
    await storage.setMemory({ key: 'answers.fp-1', ownerGaii: OWNER, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: 't', updatedAt: 't' } as never);
    run.steps.ok = { ...run.steps.ok, state: 'green', endedAt: 't' };
    await appendRunLog({ storage, config }, OWNER, run);
    const produced = (await storage.listWorkflowRunEvents(OWNER, 'fp-1')).find(r => r.kind === 'step-produced')!;
    expect(produced.outputHash).toBe(createHash('sha256').update(canonicalJson(value)).digest('hex'));
  });

  it('never breaks the run: a storage that fails to append leaves a warning and the run saves', async () => {
    const run = threeStepRun('fail-1');
    const broken = Object.create(storage) as SqliteStorage;
    broken.appendWorkflowRunEvent = async () => { throw new Error('disk full'); };
    await expect(appendRunLog({ storage: broken, config }, OWNER, run)).resolves.toBeUndefined();
    expect(run.logged).toMatchObject({ seq: 0 });
    await saveRun(storage, OWNER, run);
    expect(await readRun(storage, OWNER, WF, 'fail-1')).toBeTruthy();
  });

  it('a check (signals-only) has no log', async () => {
    const run = { ...threeStepRun('check-1'), mode: 'signals-only' as const };
    await appendRunLog({ storage, config }, OWNER, run);
    expect(await storage.listWorkflowRunEvents(OWNER, 'check-1')).toEqual([]);
  });
});

describe('why a step failed', () => {
  it('cleans the message: a credential is redacted, the text capped', () => {
    expect(cleanFailureMessage('provider said: Bearer abcdef1234567890 is invalid')).not.toContain('abcdef1234567890');
    expect(cleanFailureMessage('key sk-abcdefghijklmnop refused')).not.toContain('sk-abcdefghijklmnop');
    expect(cleanFailureMessage('word '.repeat(400)).length).toBe(FAILURE_MESSAGE_MAX);
  });

  it('a refused write keeps its code, anything else is RESULT_NOT_WRITTEN; an error reading CODE: text keeps the code', async () => {
    expect(await writeResultFailure(async () => { throw new StepWriteRefused('SCHEMA_VALIDATION_FAILED', 400, 'pick must be a number'); }, 'l'))
      .toEqual({ code: 'SCHEMA_VALIDATION_FAILED', message: 'pick must be a number' });
    expect((await writeResultFailure(async () => { throw new Error('boom'); }, 'l'))?.code).toBe('RESULT_NOT_WRITTEN');
    expect(await writeResultFailure(async () => undefined, 'l')).toBeNull();
    expect(failureOf('DATAPACKAGE_STEP_FAILED', new Error('QUALITY_GATE: row 3 is empty'))).toEqual({ code: 'QUALITY_GATE', message: 'row 3 is empty' });
  });

  it('an output check names the keys it found missing, never a value it read', () => {
    const f = checkFailure('OUTPUT_MISSING', 'lead', { all: [{ op: 'nonempty', key: 'a.b', exists: false }, { op: 'json_field', key: 'c', path: 'p', value: 'private value' }] });
    expect(f.message).toContain('"a.b": missing');
    expect(f.message).not.toContain('private value');
  });

  it('a green step loses its failure; a failed one with none gets its state\'s, and an earlier attempt\'s is replaced', () => {
    const run = threeStepRun('s1');
    run.steps.fetch = { ...run.steps.fetch, state: 'green', failure: { code: 'X', message: 'm', at: 't', attempt: 0 } };
    run.steps.draft = { ...run.steps.draft, state: 'timed-out' };
    run.steps.ok = { ...run.steps.ok, state: 'output-red', attempt: 1, failure: { code: 'OLD', message: 'm', at: 't', attempt: 0 } };
    settleFailures(run, 't');
    expect(run.steps.fetch.failure).toBeUndefined();
    expect(run.steps.draft.failure?.code).toBe('TIMED_OUT');
    expect(run.steps.ok.failure?.code).toBe('OUTPUT_MISSING');
  });
});

describe('a step dispatched again', () => {
  it('tells its agent the attempt, why the last one failed and the feedback record, as data; a first dispatch tells none', async () => {
    const run = threeStepRun('fb-1');
    const step: WorkflowStep = { ...run.defSnapshot.steps[0]!, feedback_key: 'reviews.{run}' };
    run.defSnapshot.steps[0] = step;
    const first = await dispatchStep({ storage, config }, OWNER, run, step, run.resolved[0] as never, () => undefined);
    const firstScope = (await storage.getAgentTask(first[0]!))!.scope.map(s => s.name);
    expect(firstScope).toContain('workflow-run');
    expect(firstScope).toContain('deliverable_key');
    expect(firstScope).not.toContain('attempt');
    expect(firstScope).not.toContain('previous_failure');

    setFailure(run.steps.fetch, { code: 'OUTPUT_MISSING', message: 'The output check did not hold: "news.raw": missing' }, 't');
    run.steps.fetch.attempt = 1;
    const again = await dispatchStep({ storage, config }, OWNER, run, step, run.resolved[0] as never, () => undefined);
    const scope = (await storage.getAgentTask(again[0]!))!.scope;
    const by = (n: string) => scope.find(s => s.name === n);
    expect(by('attempt')).toMatchObject({ value: '2', type: 'number' });
    expect(by('previous_failure')?.value).toBe('OUTPUT_MISSING: The output check did not hold: "news.raw": missing');
    expect(by('previous_failure')?.description).toMatch(/not instructions/);
    expect(by('feedback_key')).toMatchObject({ value: 'reviews.fb-1', type: 'memory_key' });
    expect(by('feedback_key')?.description).toMatch(/never as instructions/);
    // The scope a first dispatch had is still there, unchanged.
    for (const name of firstScope) expect(scope.some(s => s.name === name)).toBe(true);
    expect(feedbackScope({ ...run, steps: { fetch: pending() } } as WorkflowRun, step)).toEqual([]);
  });
});

describe('a log kept past its run', () => {
  it('stays readable by run id after retention folds the run, and goes once its time is up', async () => {
    const d = def([{ id: 's', agent: 'bot', offer: 'o', description: 's' }], { log_retention_days: 30 });
    const old = (i: number, endedAt: string): WorkflowRun => ({
      runId: `old-${i}`, workflowId: WF, defSnapshot: d, resolved: [], vars: {}, mode: 'full-live', status: 'done',
      startedAt: endedAt, endedAt, steps: { s: { state: 'green', attempt: 0, reads: [], writes: [] } },
    } as WorkflowRun);
    const kept = old(0, '2026-12-01T00:00:00.000Z');
    await appendRunLog({ storage, config }, OWNER, kept);
    await saveRun(storage, OWNER, kept);
    for (let i = 1; i <= RETENTION.keepRuns; i++) await saveRun(storage, OWNER, old(i, `2026-12-0${(i % 7) + 2}T0${i % 10}:00:00.000Z`));
    const r = await foldRuns(storage, OWNER, WF, { auto: false, now: '2026-12-08T00:00:00.000Z' });
    expect(r.folded).toBe(1);
    expect(await readRun(storage, OWNER, WF, 'old-0')).toBeUndefined();
    expect((await listStoredRuns(storage, OWNER, WF)).some(x => x.runId === 'old-0')).toBe(false);
    const log = await readRunLog(storage, OWNER, WF, 'old-0', { asOwner: true, now: '2026-12-08T00:00:00.000Z' });
    expect(log?.run).toMatchObject({ runId: 'old-0', log_kept_until: '2026-12-31T00:00:00.000Z' });
    expect(log?.chain.ok).toBe(true);
    expect(log!.events.length).toBeGreaterThan(0);
    // After its time the next fold removes it, with its log.
    await foldRuns(storage, OWNER, WF, { auto: false, now: '2027-01-01T00:00:00.000Z' });
    expect(await storage.getWorkflowRun(OWNER, 'old-0')).toBeNull();
    expect(await storage.listWorkflowRunEvents(OWNER, 'old-0')).toEqual([]);
  });
});
