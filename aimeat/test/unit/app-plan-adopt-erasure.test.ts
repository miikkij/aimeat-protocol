/**
 * @file test/unit/app-plan-adopt-erasure.test.ts
 * @description A plan started under the bare name and adopted by the published app
 *   (services/app/plan.ts adoptBarePlan) leaves no copy in the bin for an account erasure
 *   (eraseAppPlansOf) or an app delete (delete-sweep.ts step 'plan') to miss. Both erase plans
 *   for good, not to the bin (services/owner/erasure.ts history 2026-11-19; record-keys.ts
 *   eraseAppRecordsOfAuthor).
 *
 *   A plain local run without DATABASE_URL checks SQLite only, as storage-conformance.test.ts does.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-plan-adopt-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (change-prover run on wish-sovelluskatalogin-aloitettujen-lista-ei-n-yt-julkaistuja-sov).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { rmSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { writeAppPlan, adoptBarePlan, eraseAppPlansOf, readAppPlan } from '../../src/services/app/plan.js';
import { APP_SWEEP_STEPS } from '../../src/services/app/delete-sweep.js';

requirePostgresWhenAsked('app-plan-adopt-erasure');

const SQLITE_PATH = `./test/.app-plan-adopt-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

const SECRET = 'Tracks the clinic visits of my children.';

async function startAndAdopt(s: Storage, who: string): Promise<void> {
  const out = await writeAppPlan(s, { appId: `${who}/shop`, patch: { name: 'Shop', purpose: SECRET } as never, by: who, principal: `${who}@n`, actor: 'owner' });
  expect('plan' in out).toBe(true);
  expect(await adoptBarePlan(s, `${who}/shop.html`)).toBe(true);
  expect((await readAppPlan(s, `${who}/shop.html`))?.purpose).toBe(SECRET);
}

/** The rows of the plan namespace's bin that still hold this person's plan text, as `key appId`. */
async function leftovers(s: Storage, who: string): Promise<string[]> {
  const binned = await s.listDeletedMemory('app-plan');
  return binned
    .filter(r => JSON.stringify(r.value).includes(SECRET) && String((r.value as { appId?: string }).appId).startsWith(`${who}/`))
    .map(r => `${r.key} ${(r.value as { appId?: string }).appId}`);
}

describe.each(['sqlite', 'postgres-kysely'])('an adopted bare plan, %s', (name) => {
  const p = () => provs.find(x => x.name === name);

  it('the account erasure leaves no copy of the plan in the bin', async (ctx) => {
    if (!p()) return ctx.skip();
    const s = p()!.storage;
    const who = `erase${randomUUID().slice(0, 8)}`;
    await startAndAdopt(s, who);
    await eraseAppPlansOf(s, who);
    expect(await readAppPlan(s, `${who}/shop.html`)).toBeNull();
    expect(await leftovers(s, who), 'rows in the app-plan bin holding the erased person\'s plan').toEqual([]);
  });

  it('the app delete sweep leaves no copy of the plan in the bin', async (ctx) => {
    if (!p()) return ctx.skip();
    const s = p()!.storage;
    const who = `sweep${randomUUID().slice(0, 8)}`;
    await startAndAdopt(s, who);
    const step = APP_SWEEP_STEPS.find(x => x.name === 'plan')!;
    await step.run({
      storage: s, config: {} as AimeatConfig, appId: `${who}/shop.html`, nodeId: 'n', remaining: [], stableId: null,
      t: { ownerName: who, ownerGhii: `${who}@n`, filename: 'shop.html', buckets: [`${who}@n`] },
    } as never);
    expect(await readAppPlan(s, `${who}/shop.html`)).toBeNull();
    expect(await leftovers(s, who), 'rows in the app-plan bin holding the deleted app\'s plan').toEqual([]);
  });
});
