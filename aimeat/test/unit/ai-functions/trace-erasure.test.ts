/**
 * @file test/unit/ai-functions/trace-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AI functions phase 4, on real storage: the erasure of an account takes who called off
 *   other owners' run traces and keeps the counts, and a deleted function's trace goes with it.
 *   A plain local run without DATABASE_URL checks SQLite only.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-functions/trace-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 4).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from '../postgres-arm.js';
import { createStorage } from '../../../src/storage/storage-factory.js';
import type { Storage } from '../../../src/storage/interface.js';
import { functionRecords, rowFor, upsertRow } from '../../../src/services/ai-functions-record/store.js';
import { checkDefinition, type AiFunctionRecord } from '../../../src/services/ai-functions-record/definition.js';
import { recordRun, readRuns, removeRunsOf } from '../../../src/services/ai-functions/internal/trace.js';
import { eraseFromFunctions } from '../../../src/services/ai-functions/erasure.js';

requirePostgresWhenAsked('ai-functions-trace-erasure');

const SQLITE_PATH = `./test/.aifn-trace-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'aimeat-unit-aifntrace-001';
const provs: Array<{ name: string; storage: Storage }> = [];

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) { const p = SQLITE_PATH + suffix; if (existsSync(p)) { try { rmSync(p); } catch { /* scratch */ } } }
});

async function plant(storage: Storage, owner: string, name: string): Promise<void> {
  const r = checkDefinition({ name, version: '1.0.0', title: 'T', summary: 'S', prompt: 'x', input: { type: 'object' }, output: { type: 'object' } });
  if (!r.ok) throw new Error(r.message);
  const ghii = `${owner}@${NODE}`;
  const now = new Date().toISOString();
  const rec: AiFunctionRecord = { spec: 'aimeat.ai-function/v1', name, ownerGhii: ghii, current: '1.0.0', versions: [{ version: '1.0.0', def: r.value, publishedAt: now, publishedBy: ghii }], createdAt: now, updatedAt: now };
  await functionRecords(storage).put(ghii, name, rec);
  await upsertRow(storage, rowFor(owner, ghii, r.value, { visibility: 'private', status: 'active', now }));
}

const run = (caller: string) => ({ at: new Date().toISOString(), caller, payer: 'owner' as const, version: '1.0.0', body: 'prompt', place: 'US', fields: ['text'], costUsd: 0.001 });

describe.each([['sqlite'], ['postgres-kysely']])('%s', (backend) => {
  const prov = () => provs.find(x => x.name === backend);

  it('an erased caller leaves the counts in another owner\'s trace and not their name', async () => {
    const p = prov(); if (!p) return;
    const alice = `alice${randomUUID().slice(0, 8)}`; const bob = `bob${randomUUID().slice(0, 8)}`;
    const owner = `${alice}@${NODE}`;
    await plant(p.storage, alice, 'traced');
    await recordRun(p.storage, owner, 'traced', run(`${bob}@${NODE}`));
    await recordRun(p.storage, owner, 'traced', run(`claude#${bob}@${NODE}`));
    await recordRun(p.storage, owner, 'traced', run(`carol@${NODE}`));
    await eraseFromFunctions(p.storage, NODE, bob);
    const runs = await readRuns(p.storage, owner, 'traced');
    expect(runs).toHaveLength(3);
    expect(runs.map(r => r.caller).sort()).toEqual(['carol@' + NODE, 'erased', 'erased'].sort());
    expect(JSON.stringify(runs)).not.toContain(bob);
  });

  it('a removed trace is gone', async () => {
    const p = prov(); if (!p) return;
    const owner = `dave${randomUUID().slice(0, 8)}@${NODE}`;
    await recordRun(p.storage, owner, 'gone', run(`erin@${NODE}`));
    await removeRunsOf(p.storage, owner, 'gone');
    expect(await readRuns(p.storage, owner, 'gone')).toEqual([]);
  });
});
