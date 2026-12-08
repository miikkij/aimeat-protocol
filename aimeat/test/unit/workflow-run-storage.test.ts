/**
 * @file test/unit/workflow-run-storage.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description WorkflowRunRepository behaves the same on both storage providers: the insert that must
 *   not exist yet, the version-conditional replace (the second writer loses), the read by holder and by
 *   workflow, the list newest first with the checks left out, in or alone and the page, the runs in
 *   flight of one holder and of the node, a parent's children, and the run log: appended in seq order,
 *   a taken seq refused with the first line kept, and the log removed with its run and with the
 *   holder's erasure.
 *
 *   Runs SQLite always and PostgreSQL when DATABASE_URL is set (AIMEAT_CONFORMANCE_REQUIRE_POSTGRES=true
 *   makes a missing DATABASE_URL a failure). Every id carries a run tag, and the holder delete at the
 *   end removes what the run wrote.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-run-storage.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-08 — A log line names its holder: the calls pass it (no assertion changed), and a new case
 *     keeps two holders' logs apart under one run id, names a run id's holder and lists by status (L2 review, F1/F4).
 *   v1.0.0 — 2026-12-08 — Initial (workflow pipelines plan, landing L1).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, WorkflowRunRow, WorkflowRunEventRow } from '../../src/storage/interface.js';

const SQLITE_PATH = `./test/.workflow-run-storage-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const REQUIRE_POSTGRES = process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true';
const RUN = randomUUID().slice(0, 8);
const NODE = 'wr-node';
const ALICE = `alice-${RUN}@${NODE}`;
const BOB = `bob-${RUN}@${NODE}`;

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];

beforeAll(async () => {
  if (REQUIRE_POSTGRES && !PG_URL) throw new Error('Postgres conformance requires DATABASE_URL.');
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  else console.warn('[workflow-run-storage] DATABASE_URL not set — the Postgres half is skipped, sqlite still runs');
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) {
    for (const who of [ALICE, BOB]) await storage.deleteWorkflowRunsByOwner(who).catch(() => 0);
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  }
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

let n = 0;
/** A run row of `owner`; the run record in `value` carries the same ids, as the engine writes it. */
function row(owner: string, workflowId: string, over: Partial<WorkflowRunRow> = {}): WorkflowRunRow {
  const runId = over.runId ?? `r-${RUN}-${++n}`;
  const startedAt = over.startedAt ?? `2026-12-0${(n % 7) + 1}T10:00:00.000Z`;
  return {
    runId, ownerGhii: owner, workflowId, defVersion: 3, organismId: null, ws: null, parentRunId: null, parentStep: null,
    mode: 'full-live', status: 'done', startedAt, endedAt: startedAt, version: 1,
    value: { runId, workflowId, status: over.status ?? 'done', mode: over.mode ?? 'full-live', startedAt, steps: { a: { state: 'green' } }, note: 'whole record' },
    createdAt: startedAt, updatedAt: startedAt, ...over,
  };
}

function event(runId: string, seq: number, over: Partial<WorkflowRunEventRow> = {}): WorkflowRunEventRow {
  return {
    ownerGhii: ALICE, runId, seq, at: `2026-12-08T10:00:0${seq}.000Z`, kind: 'step-state', stepId: 'a', round: 1, actor: ALICE, onBehalfOf: null,
    model: null, provider: null, provenanceId: null, outputHash: null, prevHash: seq > 1 ? `h${seq - 1}` : null, hash: `h${seq}`,
    detail: { state: 'green', seq }, ...over,
  };
}

describe.each([0, 1])('WorkflowRunRepository on provider #%s', (i) => {
  const p = () => provs[i];

  it('inserts a run once, reads it whole by holder and by workflow, and refuses a second insert of the id', async () => {
    if (!p()) return;
    const s = p().storage;
    const r = row(ALICE, `wf-${i}-get`, { organismId: 'org-1', ws: 'ws-1' });
    expect(await s.putWorkflowRun(r, 0)).toBe(true);
    expect(await s.putWorkflowRun({ ...r, status: 'red' }, 0)).toBe(false);
    const got = await s.getWorkflowRun(ALICE, r.runId);
    expect(got).toEqual(r);
    expect(await s.getWorkflowRun(ALICE, r.runId, `wf-${i}-get`)).toEqual(r);
    expect(await s.getWorkflowRun(ALICE, r.runId, 'another-workflow')).toBeNull();
    expect(await s.getWorkflowRun(BOB, r.runId)).toBeNull();
  });

  it('replaces a run only on the version read: the second writer loses and changes nothing', async () => {
    if (!p()) return;
    const s = p().storage;
    const r = row(ALICE, `wf-${i}-cas`, { status: 'running' });
    expect(await s.putWorkflowRun(r, 0)).toBe(true);
    const first = { ...r, status: 'waiting-step', version: 2, value: { ...r.value, status: 'waiting-step' } };
    const second = { ...r, status: 'cancelled', version: 2, value: { ...r.value, status: 'cancelled' } };
    expect(await s.putWorkflowRun(first, 1)).toBe(true);
    expect(await s.putWorkflowRun(second, 1)).toBe(false);
    const got = await s.getWorkflowRun(ALICE, r.runId);
    expect(got?.version).toBe(2);
    expect(got?.status).toBe('waiting-step');
    expect(got?.value.status).toBe('waiting-step');
    // Another holder cannot replace it, whatever version it names.
    expect(await s.putWorkflowRun({ ...first, ownerGhii: BOB, version: 3 }, 2)).toBe(false);
  });

  it('lists one workflow newest first, leaves the checks out by default, and pages', async () => {
    if (!p()) return;
    const s = p().storage;
    const wf = `wf-${i}-list`;
    const rows = [
      row(ALICE, wf, { runId: `l-${RUN}-${i}-a`, startedAt: '2026-12-01T00:00:00.000Z' }),
      row(ALICE, wf, { runId: `l-${RUN}-${i}-c`, startedAt: '2026-12-03T00:00:00.000Z' }),
      row(ALICE, wf, { runId: `l-${RUN}-${i}-b`, startedAt: '2026-12-02T00:00:00.000Z' }),
      // Same start as -c: the run id breaks the tie, in byte order, the same on both providers.
      row(ALICE, wf, { runId: `l-${RUN}-${i}-D`, startedAt: '2026-12-03T00:00:00.000Z' }),
      row(ALICE, wf, { runId: `l-${RUN}-${i}-check`, mode: 'signals-only', startedAt: '2026-12-04T00:00:00.000Z' }),
      row(BOB, wf, { runId: `l-${RUN}-${i}-bob`, startedAt: '2026-12-05T00:00:00.000Z' }),
      row(ALICE, `${wf}-other`, { runId: `l-${RUN}-${i}-other`, startedAt: '2026-12-06T00:00:00.000Z' }),
    ];
    for (const r of rows) expect(await s.putWorkflowRun(r, 0)).toBe(true);
    const ids = (list: WorkflowRunRow[]) => list.map(r => r.runId);
    expect(ids(await s.listWorkflowRuns({ ownerGhii: ALICE, workflowId: wf })))
      .toEqual([`l-${RUN}-${i}-c`, `l-${RUN}-${i}-D`, `l-${RUN}-${i}-b`, `l-${RUN}-${i}-a`]);
    expect(ids(await s.listWorkflowRuns({ ownerGhii: ALICE, workflowId: wf, checks: 'only' }))).toEqual([`l-${RUN}-${i}-check`]);
    expect(ids(await s.listWorkflowRuns({ ownerGhii: ALICE, workflowId: wf, checks: 'include' })))
      .toEqual([`l-${RUN}-${i}-check`, `l-${RUN}-${i}-c`, `l-${RUN}-${i}-D`, `l-${RUN}-${i}-b`, `l-${RUN}-${i}-a`]);
    expect(ids(await s.listWorkflowRuns({ ownerGhii: ALICE, workflowId: wf, limit: 2, offset: 1 }))).toEqual([`l-${RUN}-${i}-D`, `l-${RUN}-${i}-b`]);
    // Without a workflow: every workflow of the holder, and never another holder's.
    const all = ids(await s.listWorkflowRuns({ ownerGhii: ALICE, checks: 'include', limit: 5000 }));
    expect(all).toContain(`l-${RUN}-${i}-other`);
    expect(all).not.toContain(`l-${RUN}-${i}-bob`);
  });

  it('lists the runs in flight of one holder and of the whole node, and a parent run\'s children', async () => {
    if (!p()) return;
    const s = p().storage;
    const wf = `wf-${i}-active`;
    const a = row(ALICE, wf, { status: 'running' });
    const w = row(ALICE, wf, { status: 'waiting-step' });
    const d = row(ALICE, wf, { status: 'done' });
    const b = row(BOB, wf, { status: 'running' });
    const child = row(ALICE, `${wf}-child`, { parentRunId: a.runId, parentStep: 'sub', status: 'running', startedAt: '2026-12-01T00:00:00.000Z' });
    const child2 = row(ALICE, `${wf}-child`, { parentRunId: a.runId, parentStep: 'sub2', status: 'done', startedAt: '2026-12-02T00:00:00.000Z' });
    for (const r of [a, w, d, b, child, child2]) expect(await s.putWorkflowRun(r, 0)).toBe(true);
    const mine = (await s.listActiveWorkflowRuns({ ownerGhii: ALICE, limit: 5000 })).map(r => r.runId);
    expect(mine).toEqual(expect.arrayContaining([a.runId, w.runId, child.runId]));
    expect(mine).not.toContain(d.runId);
    expect(mine).not.toContain(b.runId);
    const node = (await s.listActiveWorkflowRuns({ limit: 5000 })).map(r => r.runId);
    expect(node).toEqual(expect.arrayContaining([a.runId, w.runId, b.runId]));
    expect(node).not.toContain(d.runId);
    expect((await s.listChildWorkflowRuns(a.runId)).map(r => [r.runId, r.parentStep])).toEqual([[child.runId, 'sub'], [child2.runId, 'sub2']]);
    // The page: oldest first, `limit` from `offset`.
    expect((await s.listChildWorkflowRuns(a.runId, { limit: 1, offset: 1 })).map(r => r.runId)).toEqual([child2.runId]);
    expect((await s.listChildWorkflowRuns(a.runId, { limit: 1 })).map(r => r.runId)).toEqual([child.runId]);
  });

  it('appends the run log in seq order, refuses a taken seq and keeps the first line', async () => {
    if (!p()) return;
    const s = p().storage;
    const r = row(ALICE, `wf-${i}-log`);
    expect(await s.putWorkflowRun(r, 0)).toBe(true);
    expect(await s.appendWorkflowRunEvent(event(r.runId, 2))).toBe(true);
    expect(await s.appendWorkflowRunEvent(event(r.runId, 1, { model: 'm', provider: 'p', provenanceId: 'prov', outputHash: 'o' }))).toBe(true);
    expect(await s.appendWorkflowRunEvent(event(r.runId, 3, { detail: null, stepId: null, round: null }))).toBe(true);
    // A second line with a taken seq is refused, and the stored line is unchanged.
    expect(await s.appendWorkflowRunEvent(event(r.runId, 2, { kind: 'rewritten', hash: 'forged' }))).toBe(false);
    const log = await s.listWorkflowRunEvents(ALICE, r.runId);
    expect(log.map(e => e.seq)).toEqual([1, 2, 3]);
    expect(log[0]).toEqual(event(r.runId, 1, { model: 'm', provider: 'p', provenanceId: 'prov', outputHash: 'o' }));
    expect(log[1]).toMatchObject({ kind: 'step-state', hash: 'h2' });
    expect(log[2]).toMatchObject({ detail: null, stepId: null, round: null });
    expect((await s.listWorkflowRunEvents(ALICE, r.runId, { limit: 1, offset: 1 })).map(e => e.seq)).toEqual([2]);
    // The repository has no update of a log line.
    expect((s as unknown as Record<string, unknown>).updateWorkflowRunEvent).toBeUndefined();
  });

  it('removes a run with its log, only for its holder, and every run of a holder at erasure', async () => {
    if (!p()) return;
    const s = p().storage;
    const r = row(ALICE, `wf-${i}-del`);
    expect(await s.putWorkflowRun(r, 0)).toBe(true);
    expect(await s.appendWorkflowRunEvent(event(r.runId, 1))).toBe(true);
    expect(await s.deleteWorkflowRun(BOB, r.runId)).toBe(false);
    expect(await s.getWorkflowRun(ALICE, r.runId)).not.toBeNull();
    expect(await s.deleteWorkflowRun(ALICE, r.runId)).toBe(true);
    expect(await s.getWorkflowRun(ALICE, r.runId)).toBeNull();
    expect(await s.listWorkflowRunEvents(ALICE, r.runId)).toEqual([]);

    const keep = row(ALICE, `wf-${i}-erase`);
    const gone = row(BOB, `wf-${i}-erase`);
    for (const x of [keep, gone]) expect(await s.putWorkflowRun(x, 0)).toBe(true);
    expect(await s.appendWorkflowRunEvent(event(gone.runId, 1, { ownerGhii: BOB }))).toBe(true);
    expect(await s.deleteWorkflowRunsByOwner(BOB)).toBeGreaterThanOrEqual(1);
    expect(await s.getWorkflowRun(BOB, gone.runId)).toBeNull();
    expect(await s.listWorkflowRunEvents(BOB, gone.runId)).toEqual([]);
    expect(await s.getWorkflowRun(ALICE, keep.runId)).not.toBeNull();
    // deleteWorkflowRunEvents takes one run's log alone (retention's call).
    expect(await s.appendWorkflowRunEvent(event(keep.runId, 1))).toBe(true);
    expect(await s.deleteWorkflowRunEvents(ALICE, keep.runId)).toBe(1);
    expect(await s.getWorkflowRun(ALICE, keep.runId)).not.toBeNull();
  });

  it('keeps each holder\'s log apart under one run id, names a run id\'s holder, and lists by status', async () => {
    if (!p()) return;
    const s = p().storage;
    const r = row(ALICE, `wf-${i}-two`);
    expect(await s.putWorkflowRun(r, 0)).toBe(true);
    // Another holder's lines under the same run id and the same seq are another log.
    expect(await s.appendWorkflowRunEvent(event(r.runId, 1))).toBe(true);
    expect(await s.appendWorkflowRunEvent(event(r.runId, 1, { ownerGhii: BOB, kind: 'forged' }))).toBe(true);
    expect((await s.listWorkflowRunEvents(ALICE, r.runId)).map(e => [e.ownerGhii, e.kind])).toEqual([[ALICE, 'step-state']]);
    expect((await s.listWorkflowRunEvents(BOB, r.runId)).map(e => e.kind)).toEqual(['forged']);
    expect(await s.deleteWorkflowRunEvents(BOB, r.runId)).toBe(1);
    expect(await s.listWorkflowRunEvents(ALICE, r.runId)).toHaveLength(1);
    expect(await s.getWorkflowRunHolder(r.runId)).toBe(ALICE);
    expect(await s.getWorkflowRunHolder(`none-${RUN}`)).toBeNull();
    // By status, oldest end first, and only those ended before a time when it is given.
    const a = row(ALICE, `wf-${i}-lo`, { status: 'log-only', endedAt: '2026-12-01T00:00:00.000Z' });
    const b = row(BOB, `wf-${i}-lo`, { status: 'log-only', endedAt: '2027-01-01T00:00:00.000Z' });
    for (const x of [b, a]) expect(await s.putWorkflowRun(x, 0)).toBe(true);
    const all = (await s.listWorkflowRunsByStatus('log-only')).filter(x => x.runId === a.runId || x.runId === b.runId);
    expect(all.map(x => x.runId)).toEqual([a.runId, b.runId]);
    const due = (await s.listWorkflowRunsByStatus('log-only', { endedBefore: '2026-12-08T00:00:00.000Z' })).filter(x => x.runId === a.runId || x.runId === b.runId);
    expect(due.map(x => x.runId)).toEqual([a.runId]);
  });
});
