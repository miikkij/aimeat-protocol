/**
 * @file test/unit/ai-functions/prover-phase4.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description change-prover run on AI functions phase 4, on real storage: runs of one function that
 *   finish at the same moment each leave their entry in the function's trace (trace.ts recordRun).
 *   A plain local run without DATABASE_URL checks SQLite only.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-functions/prover-phase4.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (change-prover run on AI functions phase 4).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from '../postgres-arm.js';
import { createStorage } from '../../../src/storage/storage-factory.js';
import type { Storage } from '../../../src/storage/interface.js';
import { recordRun, readRuns } from '../../../src/services/ai-functions/internal/trace.js';

requirePostgresWhenAsked('ai-functions-prover-phase4');

const SQLITE_PATH = `./test/.aifn-prover4-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'aimeat-unit-aifnprover4-001';
const provs: Array<{ name: string; storage: Storage }> = [];

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) { const p = SQLITE_PATH + suffix; if (existsSync(p)) { try { rmSync(p); } catch { /* scratch */ } } }
});

const run = (caller: string, i: number) => ({
  at: new Date().toISOString(), caller, payer: 'owner' as const, version: '1.0.0', body: 'prompt', place: i % 2 ? 'US' : 'EU', fields: ['text'], costUsd: 0.001,
});

describe.each([['sqlite'], ['postgres-kysely']])('%s', (backend) => {
  const prov = () => provs.find(x => x.name === backend);

  it('twelve runs that finish at the same moment leave twelve entries in the trace', async () => {
    const p = prov(); if (!p) return;
    const owner = `alice${randomUUID().slice(0, 8)}@${NODE}`;
    const N = 12;
    await Promise.all(Array.from({ length: N }, (_, i) => recordRun(p.storage, owner, 'busy', run(`caller${i}@${NODE}`, i))));
    const runs = await readRuns(p.storage, owner, 'busy');
    expect(runs.length).toBe(N);
  });
});
