/**
 * @file test/unit/external-account-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Erasing an outsider's account (federation phase D.1, services/account/external.ts) removes
 *   its outsider mark. An erased name is released for reuse, so a mark left under the node's own
 *   namespace makes the next person who registers the name an outsider: their organism list is cut, they
 *   are refused a new organism, and the hourly round closes their account once the old end date is past.
 *   Runs on SQLite in memory, and on Postgres too when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/external-account-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (change-prover run on federation phase D).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { externalMarkOf, markExternal } from '../../src/services/account/external.js';
import { createOrganismRecord } from '../../src/services/organism/lifecycle.js';

requirePostgresWhenAsked('external-account-erasure');

type TestStorage = Storage & { close(): void | Promise<void> };
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])];
const providers = new Map<string, TestStorage>();
beforeAll(async () => {
  for (const name of names) providers.set(name, await createStorage({
    provider: name === 'sqlite' ? 'sqlite' : 'postgres-kysely',
    sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL,
  }) as TestStorage);
}, 60_000);
afterAll(async () => { for (const s of providers.values()) await s.close(); });

const NODE = 'outsider-erasure-test';
const config = { nodeId: NODE } as AimeatConfig;

async function makeAccount(s: Storage, name: string): Promise<void> {
  const now = new Date().toISOString();
  await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
  await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name,
    verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now } as never);
}

/** An erased outsider, and a new person who registered the freed name. */
async function erasedThenReused(s: Storage, base: string, provider: string): Promise<string> {
  const name = provider === 'sqlite' ? base : `${base}${randomUUID().slice(0, 8)}`;
  await makeAccount(s, name);
  await markExternal(s, name, { days: 30, organismId: 'org-1' });
  expect(await externalMarkOf(s, name)).not.toBeNull();
  await eraseOwner(s, NODE, name, config);
  expect(await s.getOwner(name)).toBeFalsy();
  return name;
}

describe.each(names)('%s: erasing an outsider account removes its outsider mark', provider => {
  it('the erased person leaves no mark under their name', async () => {
    const s = providers.get(provider)!;
    const dave = await erasedThenReused(s, 'dave', provider);
    expect(await externalMarkOf(s, dave)).toBeNull();
  });

  it('a new person under the freed name is not treated as an outsider', async () => {
    const s = providers.get(provider)!;
    const erin = await erasedThenReused(s, 'erin', provider);
    await makeAccount(s, erin);
    // A one-letter name is refused INVALID_INPUT by an ordinary account; an outsider is refused before that.
    const r = await createOrganismRecord({ storage: s, config }, erin, { name: 'x' } as never);
    expect(r.ok ? 'ok' : r.code).toBe('INVALID_INPUT');
  });
});
