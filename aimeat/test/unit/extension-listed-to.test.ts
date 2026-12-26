/**
 * @file test/unit/extension-listed-to.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which extensions stay in everyone's list after they are switched off. One that ran keeps
 *   its place, also when its record is from before a package install wrote the day it became active; one
 *   nobody ever activated stays its owner's draft, whether or not somebody switches it off.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-listed-to.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { ExtensionRecord, Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { deactivateExtension } from '../../src/services/extension/lifecycle.js';
import { extensionsListedTo } from '../../src/services/extension/listed-to.js';

const config = { nodeId: 'aimeat-unit-listed-001' } as AimeatConfig;
const INSTALLED = '2026-11-01T08:00:00.000Z';
let storage: Storage;

const row = (name: string, status: 'active' | 'inactive'): ExtensionRecord => ({
  name, version: '1.0.0', description: 'd', author: 'alice', status, requiredApis: [], actions: [], config: {},
  limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 10 }, federation: { advertise: false, capabilities: [] },
  installedBy: 'alice', installedAt: INSTALLED,
} as unknown as ExtensionRecord);

const seenByBob = async (): Promise<string[]> =>
  extensionsListedTo(await storage.listExtensions(), { auth: { sub: 'bob', owner: 'bob' }, operator: false }).map(e => e.name);

beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }); });
afterAll(async () => { await (storage as unknown as { close?: () => unknown }).close?.(); });

describe('an extension that is switched off', () => {
  it('stays in everyone\'s list when it ran, with no activation day on its record', async () => {
    await storage.createExtension(row('ran', 'active'));
    await deactivateExtension({ storage, config }, 'ran');
    expect((await storage.getExtension('ran'))).toMatchObject({ status: 'inactive', activatedAt: INSTALLED });
    expect(await seenByBob()).toContain('ran');
  });

  it('stays its owner\'s draft when nobody ever activated it', async () => {
    await storage.createExtension(row('draft', 'inactive'));
    await deactivateExtension({ storage, config }, 'draft');
    expect((await storage.getExtension('draft'))?.activatedAt ?? null).toBeNull();
    expect(await seenByBob()).not.toContain('draft');
  });
});
