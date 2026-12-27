/**
 * @file test/unit/workflow-run-log-review.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The four findings of the security review of landing L2 (workflow pipelines plan), each
 *   held where it was found:
 *     F1 a memory record written under another holder's run id reads none of that holder's log, adds
 *        nothing to it, and is no run to the engine (readRun), while the holder's chain stays whole;
 *        a record whose value names another run id than its key is no run either;
 *     F2 the output fingerprint is withheld from a caller that does not read as the owner;
 *     F3 the workspace's agent model rule asks of a task that ended failed too, and a rule that cannot
 *        be read fails the step closed;
 *     F4 a log kept past its run goes when its time is up, by the node's own sweep, with no run of its
 *        workflow.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-run-log-review.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (security review of L2).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { rmSync } from 'node:fs';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { AgentTaskRecord } from '../../src/storage/interface.js';
import type { WorkflowDef, WorkflowRun } from '../../src/models/workflow-schemas.js';
import { appendRunLog } from '../../src/services/workflow/internal/run-log.js';
import { verifyChain } from '../../src/services/workflow/internal/run-log-chain.js';
import { readRunLog } from '../../src/services/workflow/run-log-export.js';
import { saveRun, readRun, runKey, keepLogOnly } from '../../src/services/workflow-authority/run-store.js';
import { sweepExpiredLogs } from '../../src/services/workflow/run-retention.js';
import { agentStepReport } from '../../src/services/workflow/internal/agent-step-report.js';
import * as meta from '../../src/services/workspace/meta.js';

vi.mock('../../src/services/workspace/meta.js', async (orig) => ({ ...(await orig<typeof import('../../src/services/workspace/meta.js')>()), readWorkflowAgentModelRule: vi.fn() }));

const NODE = 'review-node';
const ALICE = `alice@${NODE}`;
const MALLORY = `mallory@${NODE}`;

let storage: SqliteStorage;
let config: AimeatConfig;
beforeEach(() => { storage = new SqliteStorage(':memory:'); config = { ...loadConfig().config, nodeId: NODE }; });
afterEach(() => { storage.close(); vi.mocked(meta.readWorkflowAgentModelRule).mockReset(); });

function def(id: string, over: Partial<WorkflowDef> = {}): WorkflowDef {
  return { id, title: id, description: 'd', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', createdBy: ALICE, createdAt: 't', updatedAt: 't',
    steps: [{ id: 's', agent: 'bot', offer: 'o', description: 's' }], ...over };
}
function run(runId: string, workflowId: string, over: Partial<WorkflowRun> = {}): WorkflowRun {
  return { runId, workflowId, defSnapshot: def(workflowId), resolved: [], vars: {}, mode: 'full-live', status: 'running',
    startedAt: '2026-12-08T10:00:00.000Z', steps: { s: { state: 'pending', attempt: 0, reads: [], writes: [] } }, ...over } as WorkflowRun;
}
const plant = (owner: string, key: string, value: unknown) => storage.setMemory({
  key, ownerGaii: owner, value, visibility: 'private', tags: ['workflow-run'], ttlHours: null, version: 1, createdAt: 't', updatedAt: 't',
} as never);

/** Alice's run with its log: started, its step produced (with a fingerprint of `out.<run>`), ended. */
async function aliceRun(runId: string): Promise<WorkflowRun> {
  const r = run(runId, 'flow');
  r.resolved = [{ stepId: 's', agents: ['bot'], offerId: 'o', deliverableKey: `out.${runId}` }];
  await plant(ALICE, `out.${runId}`, { secret: 'low-entropy' });
  await appendRunLog({ storage, config }, ALICE, r);
  await saveRun(storage, ALICE, r);
  r.steps.s = { ...r.steps.s, state: 'green', endedAt: 't' }; r.status = 'done'; r.endedAt = 't';
  await appendRunLog({ storage, config }, ALICE, r);
  await saveRun(storage, ALICE, r);
  return r;
}

describe('F1: a record under another holder\'s run id', () => {
  it('reads none of that holder\'s log, adds nothing to it, and is no run to the engine', async () => {
    const alice = await aliceRun('shared-id');
    const before = await storage.listWorkflowRunEvents(ALICE, 'shared-id');
    expect(before.map(e => e.kind)).toEqual(['run-started', 'step-produced', 'run-ended']);
    // Mallory writes a run record of her own under Alice's run id.
    const forged = run('shared-id', 'mine', { status: 'running' });
    await plant(MALLORY, runKey('mine', 'shared-id'), forged);
    expect(await readRunLog(storage, MALLORY, 'mine', 'shared-id', { asOwner: true })).toBeNull();
    expect(await readRun(storage, MALLORY, 'mine', 'shared-id')).toBeUndefined();
    // The engine's save path of the same record logs nothing, under either holder.
    forged.status = 'cancelled'; forged.endedAt = 't';
    await appendRunLog({ storage, config }, MALLORY, forged);
    expect(await storage.listWorkflowRunEvents(MALLORY, 'shared-id')).toEqual([]);
    const after = await storage.listWorkflowRunEvents(ALICE, 'shared-id');
    expect(after).toEqual(before);
    expect(verifyChain(after)).toEqual({ ok: true, broken_at: null });
    expect((await readRunLog(storage, ALICE, 'flow', 'shared-id', { asOwner: true }))?.events.length).toBe(alice.logged!.seq);
  });

  it('a record whose value names another run or workflow than its key is no run', async () => {
    await plant(MALLORY, runKey('mine', 'k-1'), run('other-id', 'mine'));
    await plant(MALLORY, runKey('mine', 'k-2'), run('k-2', 'not-mine'));
    expect(await readRun(storage, MALLORY, 'mine', 'k-1')).toBeUndefined();
    expect(await readRun(storage, MALLORY, 'mine', 'k-2')).toBeUndefined();
    expect(await readRunLog(storage, MALLORY, 'mine', 'k-1', { asOwner: true })).toBeNull();
    // The holder's own memory record of a run the table does not have is still a run, as before.
    await plant(MALLORY, runKey('mine', 'k-3'), run('k-3', 'mine'));
    expect((await readRun(storage, MALLORY, 'mine', 'k-3'))?.runId).toBe('k-3');
  });
});

describe('F1: a database made before the log was bound to its holder', () => {
  it('is rebuilt once at start: each line takes the holder of its run, and nothing is lost', async () => {
    const path = `./test/.run-log-rebuild-${process.pid}.db`;
    const old = new Database(path);
    old.exec(`CREATE TABLE workflow_runs (runId TEXT PRIMARY KEY, ownerGhii TEXT NOT NULL, workflowId TEXT NOT NULL, defVersion INTEGER,
        organismId TEXT, ws TEXT, parentRunId TEXT, parentStep TEXT, mode TEXT NOT NULL, status TEXT NOT NULL, startedAt TEXT NOT NULL,
        endedAt TEXT, version INTEGER NOT NULL DEFAULT 1, value TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL);
      CREATE TABLE workflow_run_events (runId TEXT NOT NULL, seq INTEGER NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL, stepId TEXT,
        round INTEGER, actor TEXT, onBehalfOf TEXT, model TEXT, provider TEXT, provenanceId TEXT, outputHash TEXT, prevHash TEXT,
        hash TEXT, detail TEXT, PRIMARY KEY (runId, seq));
      INSERT INTO workflow_runs VALUES ('r-old', '${ALICE}', 'flow', NULL, NULL, NULL, NULL, NULL, 'full-live', 'done', 't', 't', 1, '{}', 't', 't');
      INSERT INTO workflow_run_events (runId, seq, at, kind) VALUES ('r-old', 1, 't', 'run-started'), ('r-gone', 1, 't', 'run-started');`);
    old.close();
    const s = new SqliteStorage(path);
    try {
      const rows = (s as unknown as { db: { prepare(q: string): { all(): Array<{ ownerGhii: string; runId: string }> } } }).db
        .prepare('SELECT ownerGhii, runId FROM workflow_run_events ORDER BY runId').all();
      expect(rows).toEqual([{ ownerGhii: '', runId: 'r-gone' }, { ownerGhii: ALICE, runId: 'r-old' }]);
      expect((await s.listWorkflowRunEvents(ALICE, 'r-old')).map(e => e.kind)).toEqual(['run-started']);
    } finally {
      s.close();
      for (const suffix of ['', '-wal', '-shm']) { try { rmSync(path + suffix); } catch { /* the test's own scratch file */ } }
    }
  });
});

describe('F2: the output fingerprint', () => {
  it('is withheld from a caller that does not read as the owner; the chain is still checked', async () => {
    await aliceRun('fp-2');
    const owner = (await readRunLog(storage, ALICE, 'flow', 'fp-2', { asOwner: true }))!;
    const other = (await readRunLog(storage, ALICE, 'flow', 'fp-2', { asOwner: false }))!;
    const produced = (l: typeof owner) => l.events.find(e => e.kind === 'step-produced')!;
    expect(produced(owner).output_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(produced(other).output_hash).toBe('withheld');
    expect(other.chain).toEqual({ ok: true, broken_at: null });
  });
});

describe('F3: the workspace\'s agent model rule', () => {
  const teamRun = (): WorkflowRun => run('t-1', 'team', { defSnapshot: def('team', { scope: { organism: 'org', ws: 'ws', id: 'team', version: 1, publishedBy: 'alice' } }) });
  const task = (status: AgentTaskRecord['status'], model?: string) => ({ id: 'task', status, telemetry: model ? { model } : undefined }) as AgentTaskRecord;

  it('asks of a task that ended failed as well as of a completed one', async () => {
    vi.mocked(meta.readWorkflowAgentModelRule).mockResolvedValue('required');
    const rs = { state: 'dispatched' as const, attempt: 0, reads: [], writes: [] };
    expect((await agentStepReport({ storage, config }, teamRun(), rs, [task('failed')]))?.code).toBe('AGENT_MODEL_REQUIRED');
    expect((await agentStepReport({ storage, config }, teamRun(), rs, [task('done')]))?.code).toBe('AGENT_MODEL_REQUIRED');
    expect(await agentStepReport({ storage, config }, teamRun(), rs, [task('failed', 'm/x')])).toBeNull();
  });

  it('fails closed when the rule cannot be read', async () => {
    vi.mocked(meta.readWorkflowAgentModelRule).mockRejectedValue(new Error('db down'));
    const rs = { state: 'dispatched' as const, attempt: 0, reads: [], writes: [] };
    expect((await agentStepReport({ storage, config }, teamRun(), rs, [task('done')]))?.code).toBe('AGENT_MODEL_RULE_UNREADABLE');
  });
});

describe('F4: a log kept past its run', () => {
  it('goes when its time is up, by the node\'s own sweep, with no run of its workflow', async () => {
    const r = await aliceRun('kept-1');
    expect(await keepLogOnly(storage, ALICE, r, '2026-12-20T00:00:00.000Z')).toBe(true);
    // Before its time the sweep leaves it; the log stays readable by run id.
    expect(await sweepExpiredLogs(storage, { now: '2026-12-10T00:00:00.000Z', force: true })).toBe(0);
    expect((await readRunLog(storage, ALICE, 'flow', 'kept-1', { asOwner: true, now: '2026-12-10T00:00:00.000Z' }))?.run.log_kept_until).toBe('2026-12-20T00:00:00.000Z');
    // After it, the sweep removes the row and the log; the watchdog's own call waits an hour between passes.
    expect(await sweepExpiredLogs(storage, { now: '2026-12-21T00:00:00.000Z', force: true })).toBe(1);
    expect(await storage.getWorkflowRun(ALICE, 'kept-1')).toBeNull();
    expect(await storage.listWorkflowRunEvents(ALICE, 'kept-1')).toEqual([]);
    expect(await sweepExpiredLogs(storage, { now: '2026-12-21T00:10:00.000Z' })).toBe(0);
  });
});
