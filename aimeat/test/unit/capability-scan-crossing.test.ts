/**
 * @file test/unit/capability-scan-crossing.test.ts
 * @description An extension switched on while a full capability scan runs stays runnable: the scan's
 *   cleanup neither disables nor deletes the row its activation answered for. Two moments: the row was
 *   active and unchanged, so the activation wrote nothing; and the activation wrote between the
 *   cleanup's read and its write.
 * @usage cd aimeat && pnpm exec vitest run test/unit/capability-scan-crossing.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, ExtensionRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { activateExtension, deactivateExtension, uninstallExtension } from '../../src/services/extension/lifecycle.js';
import { aggregateExtensionNow, runCapabilityAggregation } from '../../src/services/capabilities/aggregator.js';
import { assertCapabilityRunnable } from '../../src/services/capabilities/invoke.js';

requirePostgresWhenAsked('capability-scan-crossing');

const NODE = 'aimeat-unit-tp3-001';
const config = { nodeId: NODE, scheduleMaxPerOwner: 50 } as AimeatConfig;
const PG_URL = process.env.DATABASE_URL ?? '';
const PATH = `./test/.capability-scan-crossing-${process.pid}.db`;
const provs: Array<{ name: string; storage: Storage }> = [];

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 120_000);
afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => unknown }).close?.();
  for (const s of ['', '-wal', '-shm']) rmSync(PATH + s, { force: true });
});

const ext = (name: string): ExtensionRecord => ({
  name, version: '1.0.0', description: 'd', author: 'alice', status: 'active', requiredApis: [],
  actions: [{ id: 'act', method: 'POST', path: `/v1/ext/${name}/act`, inputSchema: {}, outputSchema: {}, scriptContent: 'export default async()=>({})' }],
  config: {}, limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 10 }, federation: { advertise: false, capabilities: [] }, installedBy: 'alice', installedAt: new Date().toISOString(), activatedAt: null,
} as unknown as ExtensionRecord);

/** A storage whose `method` answers what it read, and then lets `during` run before the caller goes on. */
function pausedAfter(storage: Storage, method: 'listExtensions' | 'listCapabilitiesBySourceType' | 'getExtension', during: () => Promise<void>): Storage {
  let done = false;
  return new Proxy(storage, {
    get(target, key) {
      const real = Reflect.get(target, key, target) as unknown;
      if (typeof real !== 'function') return real;
      if (key !== method) return (real as (...a: unknown[]) => unknown).bind(target);
      return async (...args: unknown[]) => {
        const read = await (real as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        if (!done) { done = true; await new Promise(r => setTimeout(r, 10)); await during(); }
        return read;
      };
    },
  });
}

/** What a caller of the action gets from the capability row: 'runs', 'no row', or the refusal's code. */
async function answer(storage: Storage, ref: string): Promise<string> {
  const row = await storage.getCapability(ref);
  if (!row) return 'no row';
  try { assertCapabilityRunnable(row); return 'runs'; } catch (e) { return `${(e as { statusCode: number }).statusCode} ${(e as { code: string }).code}`; }
}

const clean = async (storage: Storage, name: string): Promise<void> => {
  await storage.deleteExtension(name);
  await storage.deleteCapability(`ext:${name}:act`);
};

describe('an extension that goes live while the scan runs', () => {
  it('switched off and on again across the start of a scan: its action runs', async () => {
    const got: Record<string, string> = {};
    for (const { name: prov, storage } of provs) {
      const name = `scancross-${randomUUID().slice(0, 8)}`;
      await storage.createExtension(ext(name));
      await aggregateExtensionNow(config, storage, name);
      await deactivateExtension({ storage, config }, name);
      await runCapabilityAggregation(config, pausedAfter(storage, 'listExtensions', async () => {
        await activateExtension({ storage, config }, (await storage.getExtension(name))!, `alice@${NODE}`);
      }));
      got[prov] = `${(await storage.getExtension(name))?.status}: ${await answer(storage, `ext:${name}:act`)}`;
      await clean(storage, name);
    }
    expect(got).toEqual(Object.fromEntries(provs.map(p => [p.name, 'active: runs'])));
  }, 120_000);

  it('uninstalled and installed again at the same version across the start of a scan: its action runs', async () => {
    const got: Record<string, string> = {};
    for (const { name: prov, storage } of provs) {
      const name = `scancross-${randomUUID().slice(0, 8)}`;
      await storage.createExtension(ext(name));
      await aggregateExtensionNow(config, storage, name);
      await uninstallExtension({ storage, config }, name);
      await runCapabilityAggregation(config, pausedAfter(storage, 'listExtensions', async () => {
        await storage.createExtension(ext(name));
        await aggregateExtensionNow(config, storage, name);
      }));
      got[prov] = `${(await storage.getExtension(name))?.status}: ${await answer(storage, `ext:${name}:act`)}`;
      await clean(storage, name);
    }
    expect(got).toEqual(Object.fromEntries(provs.map(p => [p.name, 'active: runs'])));
  }, 120_000);

  it('switched on between the cleanup\'s read and its write: its action runs', async () => {
    const got: Record<string, string> = {};
    for (const { name: prov, storage } of provs) {
      const name = `scancross-${randomUUID().slice(0, 8)}`;
      await storage.createExtension(ext(name));
      await aggregateExtensionNow(config, storage, name);
      await deactivateExtension({ storage, config }, name);
      await runCapabilityAggregation(config, storage); // off for a whole scan: its row is disabled
      await runCapabilityAggregation(config, pausedAfter(storage, 'listCapabilitiesBySourceType', async () => {
        await activateExtension({ storage, config }, (await storage.getExtension(name))!, `alice@${NODE}`);
      }));
      got[prov] = `${(await storage.getExtension(name))?.status}: ${await answer(storage, `ext:${name}:act`)}`;
      await clean(storage, name);
    }
    expect(got).toEqual(Object.fromEntries(provs.map(p => [p.name, 'active: runs'])));
  }, 120_000);

  it('switched on between the cleanup\'s own read of the extension and its write: its action runs', async () => {
    const got: Record<string, string> = {};
    for (const { name: prov, storage } of provs) {
      const name = `scancross-${randomUUID().slice(0, 8)}`;
      await storage.createExtension(ext(name));
      await aggregateExtensionNow(config, storage, name);
      await deactivateExtension({ storage, config }, name);
      await runCapabilityAggregation(config, pausedAfter(storage, 'getExtension', async () => {
        await activateExtension({ storage, config }, (await storage.getExtension(name))!, `alice@${NODE}`);
      }));
      got[prov] = `${(await storage.getExtension(name))?.status}: ${await answer(storage, `ext:${name}:act`)}`;
      await clean(storage, name);
    }
    expect(got).toEqual(Object.fromEntries(provs.map(p => [p.name, 'active: runs'])));
  }, 120_000);

  it('switched off and left off: the scan switches its row off', async () => {
    for (const { storage } of provs) {
      const name = `scancross-${randomUUID().slice(0, 8)}`;
      await storage.createExtension(ext(name));
      await aggregateExtensionNow(config, storage, name);
      await deactivateExtension({ storage, config }, name);
      await runCapabilityAggregation(config, storage);
      expect(await answer(storage, `ext:${name}:act`)).toBe('410 CAPABILITY_GONE');
      await clean(storage, name);
    }
  }, 120_000);

  it('control: switched on while no scan runs, its action runs', async () => {
    for (const { storage } of provs) {
      const name = `scancross-${randomUUID().slice(0, 8)}`;
      await storage.createExtension(ext(name));
      await aggregateExtensionNow(config, storage, name);
      await deactivateExtension({ storage, config }, name);
      await activateExtension({ storage, config }, (await storage.getExtension(name))!, `alice@${NODE}`);
      await runCapabilityAggregation(config, storage);
      expect(await answer(storage, `ext:${name}:act`)).toBe('runs');
      await clean(storage, name);
    }
  }, 120_000);
});
