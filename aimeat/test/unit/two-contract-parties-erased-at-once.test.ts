/**
 * @file test/unit/two-contract-parties-erased-at-once.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two accounts with a contract between them are erased at the same moment, each on its own
 *   process of the node (several processes on one PostgreSQL database are a supported deployment:
 *   docs/it-adoption/18-scope-and-deployment-patterns.md). The erasure of one tells the other party that
 *   the contract ended (recordAccountEvent), after the commit. Neither erasure may lose a
 *   step to the other: each ends with its name released. PostgreSQL only: SQLite has one writer, and one
 *   process runs its erasures one after another (removeWithClassificationAudit).
 * @usage cd aimeat && node --env-file=.env.test.postgres-kysely --import tsx scripts/test-unit-postgres.ts test/unit/two-contract-parties-erased-at-once.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial, with the fix.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, NODE } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { persistEntitlement, type MeteredEntitlement } from '../../src/services/metered/entitlements.js';

requirePostgresWhenAsked('two-contract-parties-erased-at-once');
const { names, storageOf } = twoProviders(process.env.DATABASE_URL ? ['postgres-kysely'] : []);
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', encryptionKey: 'ab'.repeat(32) } as unknown as AimeatConfig;

/** The erasure as a second process of the node runs it: its own copy of every module. */
async function secondProcess(): Promise<typeof eraseOwner> {
  vi.resetModules();
  (await import('../../src/utils/gaii.js')).setThisNodeId(NODE);
  return (await import('../../src/services/owner/erasure.js')).eraseOwner;
}

function contract(consumerGaii: string, providerGhii: string): MeteredEntitlement {
  const at = new Date().toISOString();
  const ext = `ext-${randomUUID().slice(0, 8)}`;
  return {
    entitlementId: randomUUID(), consumerGaii, appId: null, providerGhii, ext, action: 'a',
    capabilityLabel: `${ext}/a`, unit: 'morsels', pricePerCall: 1, currency: null,
    pricing: { model: 'per_call' }, budget: { capUnits: null, spentUnits: 0, calls: 0 }, rakePercent: null,
    contractRef: `test:${ext}.a`, escrowParty: null, state: 'active', createdAt: at, createdBy: consumerGaii, updatedAt: at,
  } as MeteredEntitlement;
}

describe.skipIf(!names.length).each(names.length ? names : ['none'])('two parties of one contract erased at once: %s', which => {
  it.each([1, 2, 3])('both erasures finish every step (run %i)', async () => {
    const s = storageOf(which);
    setThisNodeId(NODE);
    const eraseThere = await secondProcess();
    const p = await people(s);
    await persistEntitlement(s, contract(p.aliceGhii, p.bobGhii));
    // Both erasures have begun, that is, each holds its own account, before either goes on.
    const real = s.holdAccountForErasure.bind(s);
    let begun = 0;
    let bothBegan!: () => void;
    const both = new Promise<void>(r => { bothBegan = r; });
    (s as unknown as Record<string, unknown>).holdAccountForErasure = async (name: string) => {
      await real(name);
      if (++begun === 2) bothBegan();
      await both;
    };
    try {
      const erase = (by: typeof eraseOwner, name: string) => by(s, NODE, name, config)
        .then(r => ({ reservedFor: r.nameReservedFor ?? null }), (e: unknown) => ({ error: String(e) }));
      const [alice, bob] = await Promise.all([erase(eraseOwner, p.alice), erase(eraseThere, p.bob)]);
      expect({ alice, bob }).toEqual({ alice: { reservedFor: null }, bob: { reservedFor: null } });
    } finally { delete (s as unknown as Record<string, unknown>).holdAccountForErasure; }
  }, 40_000);
});
