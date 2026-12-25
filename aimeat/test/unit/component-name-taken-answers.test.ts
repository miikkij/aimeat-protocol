/**
 * @file test/unit/component-name-taken-answers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a failed insert of an MSM and of a cortex means, the same on both providers
 *   (security review portion 60, coherence C6 and C7). Two registrations of one MSM name at the same
 *   moment: one is stored and the other answers MSM_NAME_TAKEN, which the route turns into 409. A cortex
 *   insert says "already exists" for a taken name only; an insert the database refuses for another
 *   reason keeps that reason. On SQLite and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/component-name-taken-answers.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, now } from './erasure-test-kit.js';
import type { CortexExtensionRecord, MsmRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('component-name-taken-answers');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const msm = (name: string, registeredBy: string): MsmRecord => ({
  name, definition: { service: { name } }, category: 'data', authType: 'none', actionsCount: 0, registeredBy, registeredAt: now(), updatedAt: now(),
});
const cortex = (name: string, over: Partial<CortexExtensionRecord> = {}): CortexExtensionRecord => ({
  name, namespace: 'alice', shortName: name.split('/')[1], apiVersion: 'v1', version: '1.0.0', description: 'Charts', author: 'alice', tags: ['charts'],
  labels: {}, status: 'inactive', visibility: 'private', installedAt: now(), installedBy: 'alice', manifest: 'x', components: [],
  activationArtifacts: { schemaKeys: [], promptKeys: [], actionIds: [], boardIds: [], seedDataKeys: [], ontologyKeys: [], libFiles: [] }, ...over,
} as CortexExtensionRecord);

/** The error a rejected call gives, or null when it was stored. */
const errorOf = (p: Promise<unknown>): Promise<Error | null> => p.then(() => null, (e: unknown) => e as Error);

describe.each(names)('a taken name and a refused insert: %s', which => {
  it('two registrations of one MSM name at the same moment: one is stored, the other is told the name is taken', async () => {
    const s = storageOf(which);
    const name = `weather-${randomUUID()}`;
    const errors = await Promise.all([errorOf(s.createMsm(msm(name, 'alice'))), errorOf(s.createMsm(msm(name, 'bob')))]);
    expect(errors.filter(e => e === null).length).toBe(1);
    expect(errors.find(e => e !== null)?.message).toBe('MSM_NAME_TAKEN');
    const kept = await s.getMsm(name);
    expect(['alice', 'bob']).toContain(kept?.registeredBy);
    // The name is free again when the one that has it is deleted.
    expect(await s.deleteMsm(name)).toBe(true);
    expect((await s.createMsm(msm(name, 'carol'))).registeredBy).toBe('carol');
    await s.deleteMsm(name);
  });

  it('an MSM the database refuses for another reason is not called a taken name', async () => {
    const s = storageOf(which);
    const e = await errorOf(s.createMsm({ ...msm(`weather-${randomUUID()}`, 'alice'), category: null as never }));
    expect(e).toBeInstanceOf(Error);
    expect(e!.message).not.toContain('MSM_NAME_TAKEN');
  });

  it('a cortex insert the database refuses keeps its own reason', async () => {
    const s = storageOf(which);
    const name = `alice/charts-${randomUUID()}`;
    const e = await errorOf(s.createCortexExtension(cortex(name, { manifest: null as never })));
    expect(e).toBeInstanceOf(Error);
    expect(e!.message).not.toContain('already exists');
    expect(e!.message.toLowerCase()).toContain('manifest'); // the column the database names
    expect(await s.getCortexExtension(name)).toBeNull();
  });

  it('a cortex under a taken name answers "already exists", and the stored one stays', async () => {
    const s = storageOf(which);
    const name = `alice/charts-${randomUUID()}`;
    await s.createCortexExtension(cortex(name));
    const e = await errorOf(s.createCortexExtension(cortex(name, { version: '2.0.0' })));
    expect(e?.message).toBe(`Cortex extension "${name}" already exists`);
    expect((await s.getCortexExtension(name))?.version).toBe('1.0.0');
    await s.deleteCortexExtension(name);
  });
});
