/**
 * @file test/unit/prover-ft3-preview-jsonb.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The preview of a network's rules says a role that lets people attach own nodes is unchanged
 *   when it is, on both backends: PostgreSQL answers a stored object with its keys in another order
 *   (security review portion 47; services/federation/network/internal/rules-preview.ts). Reads and writes one
 *   memory record of its own and removes it; without DATABASE_URL it checks SQLite only.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-ft3-preview-jsonb.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { describe, it, expect, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { getHubNetwork, NETWORK_GAII } from '../../src/services/federation/network/store.js';
import { rulesPreview } from '../../src/services/federation/network/internal/rules-preview.js';
import { defaultRoles, type NetworkRole } from '../../src/services/federation/network/documents.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('prover-ft3-preview-jsonb');

const PG_URL = process.env.DATABASE_URL ?? '';
const open: Storage[] = [];
afterAll(async () => { for (const s of open) await (s as unknown as { close?: () => void | Promise<void> }).close?.(); });

/** The template roles, the first of which lets each person attach two personal nodes, in the order cleanRoles writes. */
const roles = (): NetworkRole[] => {
  const all = defaultRoles();
  return all.map((r, i) => (i === 0 ? { ...r, own_nodes: { kinds: ['personal'], max: 2, as_role: all[all.length - 1]!.id } } : r)) as NetworkRole[];
};

describe.each(['sqlite', ...(PG_URL ? ['postgres-kysely'] : [])] as const)('the preview on %s', provider => {
  it('names no change when the rows say what the rules in force say', async () => {
    const storage = provider === 'sqlite'
      ? await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' })
      : await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL });
    open.push(storage);
    const id = `prover-${randomUUID().slice(0, 8)}`;
    const key = `network.hub.${id}`;
    const at = new Date().toISOString();
    await storage.setMemory({
      key, ownerGaii: NETWORK_GAII, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
      value: { id, name: id, createdAt: at, createdBy: 'alice', roles: roles(), rulesVersion: 1, revocationsVersion: 1, members: [] },
    } as never);
    try {
      const net = (await getHubNetwork(storage, id))!;
      expect(rulesPreview(net, roles()).changes.map(c => c.text)).toEqual([]);
    } finally { await storage.deleteMemory(NETWORK_GAII, key); }
  });
});

describe('the preview, with the stored keys in the order PostgreSQL answers them', () => {
  it('names no change (red without a database too)', () => {
    const stored = roles().map(r => (r.own_nodes ? { ...r, own_nodes: { max: r.own_nodes.max, kinds: r.own_nodes.kinds, as_role: r.own_nodes.as_role } } : r));
    const net = { id: 'x', name: 'x', roles: stored, rulesVersion: 1, members: [] };
    expect(rulesPreview(net as never, roles()).changes.map(c => c.text)).toEqual([]);
  });
});
