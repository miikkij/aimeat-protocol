/**
 * @file test/unit/workflow-run-log-end.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two rules of the run log's export (services/workflow/run-log-export.ts; security review portion 39).
 *   F-dc62a5f7e2: events taken from the end of a log show in its verdict, for a run and for a row kept for its
 *   log alone. F-e3c756d493: a caller that does not read as the owner is served no hash that confirms a pick or
 *   an output it is not told, neither the event's own nor one chained after it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-run-log-end.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-23 — The log of a trigger's refused start (coherence C8).
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect } from 'vitest';
import type { WorkflowRun, WorkflowStep } from '../../src/models/workflow-schemas.js';
import type { WorkflowRunEventRow } from '../../src/storage/interface.js';
import { appendRunLog } from '../../src/services/workflow/internal/run-log.js';
import { eventHash } from '../../src/services/workflow/internal/run-log-chain.js';
import { readRunLog } from '../../src/services/workflow/run-log-export.js';
import { keepLogOnly, saveRun } from '../../src/services/workflow-authority/run-store.js';
import { workflowUnit, aiStep } from '../helpers/workflow-engine-unit.js';

const ask: WorkflowStep = {
  id: 'ask', after: ['draft'], description: 'ask', required_to_function: 'none',
  action: { kind: 'human-input', question: { prompt: 'Who?', options: [{ id: 'bob', label: 'Bob' }, { id: 'carol', label: 'Carol' }] } },
} as WorkflowStep;
const at = '2026-12-20T10:00:00.000Z';

/** A run logged from start to end: an ai step that wrote `out.draft`, a question answered with `carol`, the end. */
async function endedRun(status: WorkflowRun['status'] = 'done') {
  const w = workflowUnit();
  await w.put('out.draft', 'yes');
  const run = await w.seed({ steps: [aiStep('draft'), ask], run: { status: 'running' } });
  const log = async (fn: () => void) => { fn(); await appendRunLog(w, w.owner, run); await saveRun(w.storage, w.owner, run); };
  await log(() => { run.steps.draft = { ...run.steps.draft!, state: 'green', endedAt: at }; });
  await log(() => { run.steps.ask = { ...run.steps.ask!, state: 'waiting-human', human: { question: (ask.action as unknown as { question: never }).question, askedAt: at } }; });
  await log(() => { run.steps.ask = { ...run.steps.ask!, state: 'green', endedAt: at, human: { ...run.steps.ask!.human!, answeredAt: at, answer: { picks: ['carol'], pick: 'carol', by: w.owner } } }; });
  await log(() => { run.status = status; run.endedAt = at; });
  const read = (asOwner = true, over: object = {}) => readRunLog(w.storage, w.owner, 'wf', 'r1', { asOwner, now: at, ...over });
  const db = (w.storage as unknown as { db: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).db;
  const cutFrom = (seq: number) => db.prepare('DELETE FROM workflow_run_events WHERE runId = ? AND seq >= ?').run('r1', seq);
  const rows = (): Promise<WorkflowRunEventRow[]> => w.storage.listWorkflowRunEvents(w.owner, 'r1');
  return { w, run, read, cutFrom, rows };
}

describe('F-dc62a5f7e2: a log that lost its end', () => {
  it('DENIAL: events removed from the end are named in the verdict, at the first one that is missing', async () => {
    const { read, cutFrom, rows } = await endedRun();
    const n = (await rows()).length;
    expect((await read())!.chain).toEqual({ ok: true, broken_at: null });
    cutFrom(n);
    expect((await read())!.chain).toEqual({ ok: false, broken_at: n, missing: 'end' });
    cutFrom(2);
    expect((await read())!.chain).toMatchObject({ ok: false, broken_at: 2, missing: 'end' });
    cutFrom(1);
    expect((await read())!.chain).toMatchObject({ ok: false, broken_at: 1, missing: 'end' });
  });

  it('DENIAL: a log written again as a whole, with other content, does not match the run', async () => {
    const { w, read, rows } = await endedRun();
    const db = (w.storage as unknown as { db: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).db;
    let prevHash: string | null = null;
    for (const row of await rows()) {
      const next: WorkflowRunEventRow = { ...row, prevHash, ...(row.kind === 'question-answered' ? { detail: { ...row.detail, pick: 'bob' } } : {}) };
      const hash = eventHash(next);
      db.prepare('UPDATE workflow_run_events SET detail = ?, prevHash = ?, hash = ? WHERE runId = ? AND seq = ?').run(JSON.stringify(next.detail), prevHash, hash, 'r1', row.seq);
      prevHash = hash;
    }
    expect((await read())!.chain.ok).toBe(false);
  });

  it('DENIAL: a row kept for its log alone knows where the log ended', async () => {
    const { w, run, read, cutFrom, rows } = await endedRun();
    expect(await keepLogOnly(w.storage, w.owner, run, '2027-01-20T10:00:00.000Z')).toBe(true);
    const n = (await rows()).length;
    expect((await read())!.chain).toEqual({ ok: true, broken_at: null });
    cutFrom(n);
    expect((await read())!.chain).toEqual({ ok: false, broken_at: n, missing: 'end' });
  });

  it('DENIAL: a trigger\'s start refused for a key that cannot be built keeps where its log ended, so a removed log shows (coherence C8)', async () => {
    const w = workflowUnit();
    await w.save('wf', [aiStep('a', { action: { kind: 'ai', prompt: 'Write.', result_to_key: 'out.{x}' } })], { vars: [{ name: 'x', type: 'string', description: 'x', default: 'a::b' }] });
    const id = (await w.engine.startRun(w.owner, 'alice', 'wf', { mode: 'full-live' }) as { runId: string }).runId;
    expect((await w.read(id)).status).toBe('refused');
    const n = (await w.storage.listWorkflowRunEvents(w.owner, id)).length;
    const read = async () => (await readRunLog(w.storage, w.owner, 'wf', id, { asOwner: true }))!;
    expect((await read()).chain).toEqual({ ok: true, broken_at: null });
    expect((await w.read(id)).logged?.seq).toBe(n);
    (w.storage as unknown as { db: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).db.prepare('DELETE FROM workflow_run_events WHERE runId = ?').run(id);
    expect((await read()).chain).toMatchObject({ ok: false, broken_at: 1, missing: 'end' });
    // The next trigger still finds the one refused run.
    expect(await w.engine.startRun(w.owner, 'alice', 'wf', { mode: 'full-live' })).toMatchObject({ skipped: true, runId: id });
  });

  it('usage: a run in flight, one whose events are ahead of its saved record, a cancelled one and one from before the log verify whole', async () => {
    const w = workflowUnit();
    const run = await w.seed({ steps: [aiStep('draft')], run: { status: 'running' } });
    const read = async () => (await readRunLog(w.storage, w.owner, 'wf', 'r1', { asOwner: true }))!;
    // No event was ever written: a run from before the log, or a check.
    expect((await read()).chain).toEqual({ ok: true, broken_at: null });
    await appendRunLog(w, w.owner, run);
    // Written before the run is saved, as the engine does it.
    expect((await read()).chain).toEqual({ ok: true, broken_at: null });
    await saveRun(w.storage, w.owner, run);
    expect((await read()).chain).toEqual({ ok: true, broken_at: null });
    const cancelled = await endedRun('cancelled');
    expect((await cancelled.read())!.chain).toEqual({ ok: true, broken_at: null });
  });
});

describe('F-e3c756d493: a hash that confirms what is withheld', () => {
  it('DENIAL: no served hash is one a guessed pick, output or failure gives', async () => {
    const { read, rows } = await endedRun();
    const served = (await read(false))!;
    const shown = new Set(served.events.flatMap(e => [e.hash, e.prev_hash]).filter(Boolean));
    const all = await rows();
    const first = all.findIndex(r => r.outputHash !== null);
    expect(first).toBeGreaterThan(-1);
    // Every hash from the first withheld field on is made of it: a guess could be checked against any of them.
    for (const r of all.slice(first)) expect(shown.has(r.hash), `${r.seq} ${r.kind}`).toBe(false);
    expect(served.events.find(e => e.kind === 'question-answered')).toMatchObject({ hash: 'withheld', prev_hash: 'withheld' });
    // A page that starts after the withheld event withholds them as well.
    const page = (await read(false, { offset: all.length - 1, limit: 1 }))!;
    expect(page.events[0]).toMatchObject({ kind: 'run-ended', hash: 'withheld', prev_hash: 'withheld' });
  });

  it('usage: the verdict stays, the hashes before the first withheld field stay, and the owner gets them all', async () => {
    const { read, rows } = await endedRun();
    const all = await rows();
    const other = (await read(false))!;
    expect(other.chain).toEqual({ ok: true, broken_at: null });
    expect(other.events[0]).toMatchObject({ kind: 'run-started', hash: all[0]!.hash, prev_hash: null });
    const owner = (await read(true))!;
    expect(owner.events.map(e => e.hash)).toEqual(all.map(r => r.hash));
    expect(owner.events.map(e => e.prev_hash)).toEqual(all.map(r => r.prevHash));
  });
});
