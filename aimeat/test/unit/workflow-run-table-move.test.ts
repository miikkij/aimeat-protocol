/**
 * @file test/unit/workflow-run-table-move.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The start step that moves workflow runs from memory keys to the run table
 *   (services/workflow/run-table-move.ts), on both storage providers, at the size production has: one
 *   holder with 1100 run keys (more than the 1000-key ceiling) moves whole, each row keeps its key's
 *   version and the keys are gone from memory. A value that is no run, a run whose ids are not its key's,
 *   a key that names no run and a run id another account holds in the table stay exactly as they were,
 *   and become ONE incident on the Security page with one entry each; moving one holder leaves another
 *   holder's keys untouched; a second start moves nothing and names nothing; a move that stopped before
 *   its delete finishes; and the operator's "delete" puts a key in its holder's bin while "keep" leaves it.
 *
 *   Runs SQLite always and PostgreSQL when DATABASE_URL is set (AIMEAT_CONFORMANCE_REQUIRE_POSTGRES=true
 *   makes a missing DATABASE_URL a failure). Every holder and the node id carry a run tag, so the
 *   incidents and the step's record are this run's own.
 *
 *   The security review of L1, its four findings as the cases that were open: (1) a run-shaped key of an
 *   agent, an ecosystem app or an extension is neither moved nor named, and nothing of it is in the table
 *   after the person's erasure; (2) a save of a memory-held run that read the key before another
 *   process's move binned it lands on the row and does not revive the key; (3) a 200 kB run id makes a
 *   small incident, and a key counts as named only when its incident was recorded; (4) a person's erasure
 *   takes their identity out of the step's record and the incident and closes their open entry.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-run-table-move.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-08 — The security review's four findings; node ids carry a hyphen, as a GHII's node part does.
 *   v1.0.0 — 2026-12-08 — Initial (workflow pipelines plan, landing L1).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, MemoryRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { WorkflowRun } from '../../src/models/workflow-schemas.js';
import { runKey, RUN_KEY_PREFIX, saveRun } from '../../src/services/workflow-authority/run-store.js';
import { moveRunsOfOwner, moveRunsToTable, RUN_MOVE_INCIDENT_TYPE, RUN_MOVE_KEY } from '../../src/services/workflow/run-table-move.js';
import { listSecurityIncidents, type SecurityIncidentValue } from '../../src/services/security-incident.js';
import { decideIncidentCase } from '../../src/services/incident-acts/decisions.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';

const SQLITE_PATH = `./test/.workflow-run-move-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const REQUIRE_POSTGRES = process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true';
const RUN = randomUUID().slice(0, 8);
const MANY = 1100;

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];

beforeAll(async () => {
  if (REQUIRE_POSTGRES && !PG_URL) throw new Error('Postgres conformance requires DATABASE_URL.');
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  else console.warn('[workflow-run-table-move] DATABASE_URL not set — the Postgres half is skipped, sqlite still runs');
}, 60_000);

const owners: string[] = [];
afterAll(async () => {
  for (const { storage } of provs) {
    for (const o of owners) {
      await storage.deleteWorkflowRunsByOwner(o).catch(() => 0);
      for (const r of await storage.listMemory(o, { prefix: RUN_KEY_PREFIX, archived: 'include' }).catch(() => [] as MemoryRecord[])) {
        await storage.deleteMemory(o, r.key).catch(() => false);
      }
    }
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  }
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

function run(workflowId: string, runId: string, startedAt: string): WorkflowRun {
  return {
    runId, workflowId, resolved: [], vars: {}, mode: 'full-live', status: 'done', startedAt,
    steps: { a: { state: 'green', attempt: 0, reads: [], writes: [] } },
    defSnapshot: { id: workflowId, title: workflowId, description: 'd', trigger: { kind: 'schedule' }, vars: [], steps: [], on_step_fail: 'inspect', createdBy: 'x', createdAt: 't', updatedAt: 't' },
  } as unknown as WorkflowRun;
}

function rec(owner: string, key: string, value: unknown, version = 3): MemoryRecord {
  return {
    key, ownerGaii: owner, value, visibility: 'private', tags: ['workflow-run'], ttlHours: null, version,
    createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-02T00:00:00.000Z',
  } as MemoryRecord;
}

async function put(s: Storage, records: MemoryRecord[]): Promise<void> {
  for (let i = 0; i < records.length; i += 250) await s.bulkSetMemory(records.slice(i, i + 250));
}

const keysOf = async (s: Storage, owner: string) => (await s.listMemory(owner, { prefix: RUN_KEY_PREFIX, archived: 'include' })).map(r => r.key).sort();

describe.each([0, 1])('the move of workflow runs to the run table, on provider #%s', (i) => {
  const p = () => provs[i];
  // A node id has a hyphen (a GHII's node part); the step moves a person's keys only.
  const node = `wfmove-${RUN}-p${i}`;
  const config = { nodeId: node } as AimeatConfig;
  const A = `alice-${RUN}-${i}@${node}`;
  const B = `bob-${RUN}-${i}@${node}`;
  const C = `carol-${RUN}-${i}@${node}`;
  owners.push(A, B, C);
  const clashId = `clash-${RUN}-${i}`;
  const badKeys = {
    notRun: runKey('wf-a', `bad-${RUN}`),
    mismatch: runKey('wf-a', `mismatch-${RUN}`),
    noRun: `${RUN_KEY_PREFIX}nodot${RUN}`,
    clash: runKey('wf-c', clashId),
  };

  it('moves 1100 runs of one holder whole and leaves another holder\'s keys untouched', async () => {
    if (!p()) return;
    const s = p().storage;
    const many: MemoryRecord[] = [];
    for (let n = 0; n < MANY; n++) {
      const id = `r-${RUN}-${i}-${String(n).padStart(4, '0')}`;
      many.push(rec(A, runKey('wf-a', id), run('wf-a', id, new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString()), 3));
    }
    await put(s, [
      ...many,
      rec(A, badKeys.notRun, 'a plain string, not a run'),
      rec(A, badKeys.mismatch, run('wf-a', `someone-else-${RUN}`, '2026-10-01T00:00:00.000Z')),
      rec(B, runKey('wf-b', `b1-${RUN}-${i}`), run('wf-b', `b1-${RUN}-${i}`, '2026-10-01T00:00:00.000Z')),
      rec(B, badKeys.noRun, run('nodot', 'x', '2026-10-01T00:00:00.000Z')),
      rec(C, badKeys.clash, run('wf-c', clashId, '2026-10-01T00:00:00.000Z')),
    ]);
    // The run id carol's key names is already alice's row: a different account holds it.
    expect(await s.putWorkflowRun({
      runId: clashId, ownerGhii: A, workflowId: 'wf-c', defVersion: null, organismId: null, ws: null, parentRunId: null, parentStep: null,
      mode: 'full-live', status: 'done', startedAt: '2026-10-01T00:00:00.000Z', endedAt: null, version: 1,
      value: run('wf-c', clashId, '2026-10-01T00:00:00.000Z') as unknown as Record<string, unknown>, createdAt: 'c', updatedAt: 'u',
    }, 0)).toBe(true);

    const r = await moveRunsOfOwner(s, node, A);
    expect(r.moved).toBe(MANY);
    expect(r.left.map(c => c.key).sort()).toEqual([badKeys.mismatch, badKeys.notRun].sort());

    // Alice's runs are rows now, with their keys' versions and times, and her memory holds only what stayed.
    expect(await keysOf(s, A)).toEqual([badKeys.mismatch, badKeys.notRun].sort());
    const rows = await s.listWorkflowRuns({ ownerGhii: A, workflowId: 'wf-a', limit: 5000 });
    expect(rows.length).toBe(MANY);
    expect(rows[0]!.runId).toBe(`r-${RUN}-${i}-${String(MANY - 1).padStart(4, '0')}`);
    expect(rows.every(x => x.version === 3 && x.createdAt === '2026-10-01T00:00:00.000Z')).toBe(true);
    expect((rows[0]!.value as unknown as WorkflowRun).steps.a?.state).toBe('green');
    // The step for alice touched neither bob's nor carol's keys.
    expect(await keysOf(s, B)).toEqual([badKeys.noRun, runKey('wf-b', `b1-${RUN}-${i}`)].sort());
    expect(await keysOf(s, C)).toEqual([badKeys.clash]);
    expect(await s.getWorkflowRun(B, `b1-${RUN}-${i}`)).toBeNull();
  }, 180_000);

  it('at start moves every holder, and what stays becomes ONE incident with an entry per key', async () => {
    if (!p()) return;
    const s = p().storage;
    const r = await moveRunsToTable(s, config);
    expect(r.moved).toBeGreaterThanOrEqual(1);
    expect(await s.getWorkflowRun(B, `b1-${RUN}-${i}`)).not.toBeNull();
    expect(await keysOf(s, B)).toEqual([badKeys.noRun]);
    expect(await keysOf(s, C)).toEqual([badKeys.clash]);
    // The clash left alice's row as it was.
    expect((await s.getWorkflowRun(A, clashId))?.version).toBe(1);

    const incidents = (await listSecurityIncidents(s, config)).items.filter(x => x.type === RUN_MOVE_INCIDENT_TYPE);
    expect(incidents).toHaveLength(1);
    const mine = (incidents[0]!.entries ?? []).filter(e => [A, B, C].includes(String(e.params?.owner)));
    expect(mine.map(e => e.where).sort()).toEqual(Object.values(badKeys).sort());
    expect(mine.every(e => e.action === 'delete' && e.status === 'open')).toBe(true);
    const why = Object.fromEntries(mine.map(e => [e.where, String(e.params?.why)]));
    expect(why[badKeys.notRun]).toMatch(/not a workflow run/);
    expect(why[badKeys.mismatch]).toMatch(/not the run its key names/);
    expect(why[badKeys.noRun]).toMatch(/does not name a workflow and a run/);
    expect(why[badKeys.clash]).toMatch(/another account holds/);
    // Nothing about the keys that stayed changed.
    expect((await s.getMemory(A, badKeys.notRun))?.value).toBe('a plain string, not a run');
    expect((await s.getMemory(A, badKeys.notRun))?.version).toBe(3);
  }, 120_000);

  it('a second start moves nothing and names nothing again', async () => {
    if (!p()) return;
    const s = p().storage;
    const r = await moveRunsToTable(s, config);
    expect(r).toMatchObject({ moved: 0, named: 0 });
    expect((await listSecurityIncidents(s, config)).items.filter(x => x.type === RUN_MOVE_INCIDENT_TYPE)).toHaveLength(1);
    expect((await s.listWorkflowRuns({ ownerGhii: A, workflowId: 'wf-a', limit: 5000 })).length).toBe(MANY);
  }, 120_000);

  it('finishes a move that stopped between the row and the delete, and keeps a newer row', async () => {
    if (!p()) return;
    const s = p().storage;
    const id = `stopped-${RUN}-${i}`;
    const newer = `newer-${RUN}-${i}`;
    const value = run('wf-a', id, '2026-11-01T00:00:00.000Z');
    await put(s, [rec(A, runKey('wf-a', id), value, 5), rec(A, runKey('wf-a', newer), run('wf-a', newer, '2026-11-02T00:00:00.000Z'), 2)]);
    const row = (runId: string, version: number, status: string) => ({
      runId, ownerGhii: A, workflowId: 'wf-a', defVersion: null, organismId: null, ws: null, parentRunId: null, parentStep: null,
      mode: 'full-live', status, startedAt: '2026-11-01T00:00:00.000Z', endedAt: null, version,
      value: { ...run('wf-a', runId, '2026-11-01T00:00:00.000Z'), status } as unknown as Record<string, unknown>, createdAt: 'c', updatedAt: 'u',
    });
    expect(await s.putWorkflowRun({ ...row(id, 5, 'done'), value: value as unknown as Record<string, unknown> }, 0)).toBe(true);
    expect(await s.putWorkflowRun(row(newer, 9, 'cancelled'), 0)).toBe(true);
    const r = await moveRunsOfOwner(s, node, A);
    expect(r.moved).toBe(2);
    expect(await s.getMemory(A, runKey('wf-a', id))).toBeNull();
    expect(await s.getMemory(A, runKey('wf-a', newer))).toBeNull();
    // The row saved since the key was written is the run, and stays as it is.
    expect(await s.getWorkflowRun(A, newer)).toMatchObject({ version: 9, status: 'cancelled' });
  }, 120_000);

  it('the operator deletes a key to its holder\'s bin or keeps it, and the incident resolves with the last entry', async () => {
    if (!p()) return;
    const s = p().storage;
    const incident = (await listSecurityIncidents(s, config)).items.find(x => x.type === RUN_MOVE_INCIDENT_TYPE) as SecurityIncidentValue;
    const entries = incident.entries ?? [];
    const notRun = entries.find(e => e.where === badKeys.notRun)!;
    const by = { principal: `op@${node}`, kind: 'human' as const };
    const del = await decideIncidentCase(config, s, { incidentId: incident.id, name: notRun.id, resolution: 'delete', by });
    expect(del.ok).toBe(true);
    expect(await s.getMemory(A, badKeys.notRun)).toBeNull();
    expect((await s.listDeletedMemory(A)).some(r => r.key === badKeys.notRun)).toBe(true);
    for (const e of entries.filter(x => x.id !== notRun.id)) {
      const kept = await decideIncidentCase(config, s, { incidentId: incident.id, name: e.id, resolution: 'keep', by });
      expect(kept.ok).toBe(true);
    }
    expect(await s.getMemory(A, badKeys.mismatch)).not.toBeNull();
    const after = (await listSecurityIncidents(s, config)).items.find(x => x.id === incident.id)!;
    expect(after.status).toBe('resolved');
    // A start after the decisions names nothing again.
    expect((await moveRunsToTable(s, config)).named).toBe(0);
  }, 120_000);
});

// ── The four findings of the security review of L1 ─────────────────────────────────────────────────
// In this file rather than their own: the move lists the whole database, so two files running it side
// by side on one PostgreSQL database moved and named each other's keys. Here the cases run in order.

const now = new Date().toISOString();
const tag = () => randomUUID().slice(0, 8);

function runOf(workflowId: string, runId: string, status: WorkflowRun['status'] = 'done'): WorkflowRun {
  return { ...run(workflowId, runId, '2026-11-01T00:00:00.000Z'), status };
}

async function plant(s: Storage, owner: string, key: string, value: unknown, version = 4): Promise<void> {
  owners.push(owner);
  await s.setMemory({ key, ownerGaii: owner, value, visibility: 'private', tags: ['workflow-run'], ttlHours: null, version, createdAt: now, updatedAt: now } as MemoryRecord);
}

async function person(s: Storage, name: string, node: string): Promise<string> {
  await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
  await s.createGHII({ ghii: `${name}@${node}`, username: name, nodeId: node, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now });
  return `${name}@${node}`;
}

const moveIncidents = async (s: Storage, node: string) =>
  (await listSecurityIncidents(s, { nodeId: node } as AimeatConfig)).items.filter(i => i.type === RUN_MOVE_INCIDENT_TYPE);

describe.each([0, 1])('the security review of the move, on provider #%s', (i) => {
  const p = () => provs[i];

  it('finding 1: a run key of an agent, an ecosystem app or an extension is not moved and not named, and nothing of it outlives the erasure', async () => {
    if (!p()) return;
    const s = p().storage;
    const t = tag();
    const node = `wfrv-1-${t}`;
    const name = `wfra${t}`;
    const alice = await person(s, name, node);
    const agent = `claude#${name}@${node}`;
    const eco = `eco:drum#${name}@${node}`;
    const ext = `ext:wfrv${t}`;
    const ids = { mine: `p-${t}`, agent: `a-${t}`, eco: `e-${t}`, ext: `x-${t}` };
    await plant(s, alice, runKey('wf', ids.mine), runOf('wf', ids.mine));
    await plant(s, agent, runKey('wf', ids.agent), runOf('wf', ids.agent));
    await plant(s, eco, runKey('wf', ids.eco), runOf('wf', ids.eco));
    await plant(s, ext, runKey('wf', ids.ext), runOf('wf', ids.ext));

    await moveRunsToTable(s, { nodeId: node } as AimeatConfig);
    // The person's run moved; the others stayed exactly as they were and are in no row.
    expect(await s.getWorkflowRun(alice, ids.mine)).not.toBeNull();
    for (const [holder, id] of [[agent, ids.agent], [eco, ids.eco], [ext, ids.ext]] as const) {
      expect((await s.getMemory(holder, runKey('wf', id)))?.version).toBe(4);
      expect(await s.getWorkflowRun(holder, id)).toBeNull();
      expect(await s.listWorkflowRuns({ ownerGhii: holder, checks: 'include' })).toEqual([]);
    }
    // Not named either: they are no engine runs.
    const named = (await moveIncidents(s, node)).flatMap(x => x.entries ?? []);
    expect(named.filter(e => [agent, eco, ext].includes(String(e.params?.owner)))).toEqual([]);
    // Asked for one such holder directly, the step refuses too.
    expect(await moveRunsOfOwner(s, node, agent)).toEqual({ moved: 0, left: [] });
    expect(await s.getWorkflowRun(agent, ids.agent)).toBeNull();

    await eraseOwner(s, node, name, { nodeId: node } as AimeatConfig);
    for (const [holder, id] of [[alice, ids.mine], [agent, ids.agent]] as const) {
      expect(await s.getWorkflowRun(holder, id)).toBeNull();
      expect(await s.listWorkflowRuns({ ownerGhii: holder, checks: 'include' })).toEqual([]);
    }
  }, 60_000);

  it('finding 2: a save that read a memory key the other process then moved and binned lands on the row and does not bring the key back', async () => {
    if (!p()) return;
    const s = p().storage;
    const t = tag();
    const node = `wfrv-2-${t}`;
    const owner = `wfrb${t}@${node}`;
    const id = `race-${t}`;
    const key = runKey('wf', id);
    await plant(s, owner, key, runOf('wf', id, 'waiting-step'), 4);

    // Process A's save reads the memory key; before it writes, process B's start step moves the run.
    const real = s.getMemory.bind(s);
    let interleaved = false;
    let inMove = false;
    (s as unknown as { getMemory: Storage['getMemory'] }).getMemory = async (o: string, k: string) => {
      const got = await real(o, k);
      if (!interleaved && !inMove && o === owner && k === key) {
        interleaved = true;
        inMove = true;
        try { expect((await moveRunsOfOwner(s, node, owner)).moved).toBe(1); } finally { inMove = false; }
      }
      return got;
    };
    try {
      await saveRun(s, owner, runOf('wf', id, 'done'));
    } finally {
      delete (s as unknown as { getMemory?: unknown }).getMemory;
    }
    expect(interleaved).toBe(true);
    // The key stays in the bin, and the row carries A's save on the moved version.
    expect(await s.getMemory(owner, key)).toBeNull();
    expect(await s.getWorkflowRun(owner, id, 'wf')).toMatchObject({ status: 'done', version: 5 });
  }, 60_000);

  it('finding 3: a 200 kB run id makes a small incident, and a key is kept as named only when its incident was recorded', async () => {
    if (!p()) return;
    const s = p().storage;
    const t = tag();
    const node = `wfrv-3-${t}`;
    const owner = `wfrc${t}@${node}`;
    const key = runKey('wf', `huge-${t}`);
    await plant(s, owner, key, { ...runOf('wf', 'x'.repeat(200_000)), workflowId: 'y'.repeat(200_000) });

    // The incident write fails once: recordSecurityIncident swallows it, so nothing may count it as named.
    const realSet = s.setMemory.bind(s);
    (s as unknown as { setMemory: Storage['setMemory'] }).setMemory = async (r: MemoryRecord) => {
      if (r.key.startsWith('security.incident.')) throw new Error('the store did not answer');
      return realSet(r);
    };
    let first: Awaited<ReturnType<typeof moveRunsToTable>>;
    try {
      first = await moveRunsToTable(s, { nodeId: node } as AimeatConfig);
    } finally {
      delete (s as unknown as { setMemory?: unknown }).setMemory;
    }
    expect(first.named).toBe(0);
    expect(await moveIncidents(s, node)).toEqual([]);
    const reported = ((await s.getMemory(`system@${node}`, RUN_MOVE_KEY))?.value as { reported?: string[] } | undefined)?.reported ?? [];
    expect(reported.some(r => r.endsWith(key))).toBe(false);

    // The next start records it, small. (The listing is node-wide, so a key of a case above may be named beside it.)
    expect((await moveRunsToTable(s, { nodeId: node } as AimeatConfig)).named).toBeGreaterThanOrEqual(1);
    const [incident] = await moveIncidents(s, node);
    expect(incident).toBeDefined();
    expect(JSON.stringify(incident).length).toBeLessThan(20_000);
    const entry = incident!.entries!.find(e => e.where === key)!;
    expect(entry.what.length).toBeLessThan(600);
    expect(String(entry.params?.why).length).toBeLessThan(400);
    expect(String(entry.params?.why)).toMatch(/not the run its key names/);
    await s.deleteMemory(owner, key);
  }, 60_000);

  it('finding 4: erasing a person takes their identity out of the step\'s record and the incident, and closes their open entry', async () => {
    if (!p()) return;
    const s = p().storage;
    const t = tag();
    const node = `wfrv-4-${t}`;
    const aliceName = `wfrd${t}`;
    const alice = await person(s, aliceName, node);
    const bob = await person(s, `wfre${t}`, node);
    const aliceKey = runKey('wf', `bad-a-${t}`);
    await plant(s, alice, aliceKey, 'not a run');
    await plant(s, bob, runKey('wf', `bad-b-${t}`), 'not a run either');
    expect((await moveRunsToTable(s, { nodeId: node } as AimeatConfig)).named).toBeGreaterThanOrEqual(2);

    await eraseOwner(s, node, aliceName, { nodeId: node } as AimeatConfig);

    const reported = ((await s.getMemory(`system@${node}`, RUN_MOVE_KEY))?.value as { reported?: string[] }).reported ?? [];
    expect(reported.some(r => r.includes(alice))).toBe(false);
    expect(reported.some(r => r.includes(bob))).toBe(true);
    const [incident] = await moveIncidents(s, node);
    expect(JSON.stringify(incident)).not.toContain(alice);
    const entries = incident!.entries ?? [];
    expect(entries.find(e => e.params?.owner === bob)?.status).toBe('open');
    const alices = entries.find(e => e.where === aliceKey)!;
    expect(alices).toBeDefined();
    expect(alices.status).not.toBe('open');
    expect(String(alices.params?.owner)).not.toContain(aliceName);
  }, 60_000);
});
