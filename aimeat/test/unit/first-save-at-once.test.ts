/**
 * @file test/unit/first-save-at-once.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Several first requests at the same moment all succeed: the second save of a new secret
 *   replaces the first one, and the chat agent of an account is made once. Before, one of them failed
 *   on the unique key and the person got a 500 (found by test/e2e-garbage-in.ts).
 * @usage DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/first-save-at-once.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import { loadConfig } from '../../src/config.js';
import { ensureChatAgent } from '../../src/services/chat/agent.js';
import type { Storage } from '../../src/storage/interface.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('first-save-at-once');
const PG_URL = process.env.DATABASE_URL ?? '';
const stores: Array<[string, () => Promise<Storage>]> = [['sqlite', () => createStorage({ provider: 'sqlite', sqlitePath: ':memory:' })]];
if (PG_URL) stores.push(['postgres-kysely', () => createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL })]);

describe.each(stores)('%s', (_name, open) => {
  it('eight saves of one new secret leave one secret', async () => {
    const s = await open();
    const alice = `alice${randomUUID().slice(0, 8)}@n`;
    const at = new Date().toISOString();
    await Promise.all(Array.from({ length: 8 }, (_, i) => s.setSecret({ ownerGaii: alice, name: 'API_KEY', ciphertext: `c${i}`, setAt: at, updatedAt: at } as never)));
    const kept = await s.listSecrets(alice);
    expect(kept.map(k => k.name)).toEqual(['API_KEY']);
    expect(kept[0].ciphertext).toMatch(/^c[0-7]$/);
    await s.deleteSecret(alice, 'API_KEY');
  });

  it('four first requests of one person give one chat agent, and one of them made it', async () => {
    const s = await open();
    const { config } = loadConfig();
    const name = `alice${randomUUID().slice(0, 8)}`;
    const at = new Date().toISOString();
    await s.createGHII({ username: name, ownerName: name, ghii: `${name}@${config.nodeId}`, nodeId: config.nodeId, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
    const made = await Promise.all(Array.from({ length: 4 }, () => ensureChatAgent(s, config, name)));
    expect(new Set(made.map(m => m.gaii)).size).toBe(1);
    expect(made.filter(m => m.created)).toHaveLength(1);
    expect(made.every(m => m.scopes.length > 0)).toBe(true);
    await s.deleteAgent(made[0].gaii);
  });
});
