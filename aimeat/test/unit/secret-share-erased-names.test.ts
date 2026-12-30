/**
 * @file secret-share-erased-names.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description After a person's account is erased, no other person's secret share names them: not as the one who
 *   filled or withdrew it, not in its log, not in its list of recipients (security review portion 98). Runs on
 *   SQLite always, and on PostgreSQL when DATABASE_URL is set.
 *
 *   FAIL FIRST on the code before: every one of those places still named the person and their agent.
 *   USE KEPT: the share stays with its maker, its log keeps every event, the other recipient still picks it up,
 *   and what other people did keeps their names.
 * @structure one case per provider: erase the shares step, then the owner record
 * @usage node node_modules/vitest/vitest.mjs run test/unit/secret-share-erased-names.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { SecretShareRecord } from '../../src/storage/types/secret-shares.js';
import { erasedPartyPseudonym } from '../../src/storage/erased-party.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('secret-share-erased-names');
const PG_URL = process.env.DATABASE_URL ?? '';
const RUN = randomUUID().slice(0, 8);
const NODE = 'names-node';
const id = (name: string) => `${name}${RUN}@${NODE}`;
const ALICE = id('alice'), BOB = id('bob'), BOBS_AGENT = `helper#${BOB}`, CAROL = id('carol');
// Another person whose name begins with the erased one's.
const BOBBY = id('bobby');
const provs: Array<{ name: string; storage: Storage }> = [];

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);
afterAll(async () => {
  for (const { storage } of provs) {
    await storage.deleteSecretSharesByOwner(ALICE).catch(() => 0);
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  }
});

const T = (n: number) => `2026-12-0${n}T10:00:00.000Z`;
function share(over: Partial<SecretShareRecord>): SecretShareRecord {
  return {
    id: `ss-${randomUUID().slice(0, 12)}`, ownerGhii: ALICE, createdBy: ALICE, organismId: null, kind: 'share',
    name: 'WIFI', note: '', secretFormat: 'text', fileName: null, fileType: null, ciphertext: 'iv:tag:ct', sizeBytes: 9,
    protectionLevel: 'open', recipients: { people: [], agents: true, organism: false, code: false },
    codeHash: null, codeLogin: false, codeSalt: null, retention: 'keep', maxPickups: null, expiresAt: null, pickups: 0,
    status: 'ready', depositTokenHash: null, requestExpiresAt: null, depositedAt: T(1), depositedBy: ALICE, check: null,
    e2eKeys: null, createdAt: T(1), updatedAt: T(1), revokedAt: null, revokedBy: null, ...over,
  };
}
const PSEUDONYM = /^erased:[0-9a-f]{24}(\.\d+)?$/;

describe('an erased person on another person\'s secret share', () => {
  it('is named nowhere, and the share and its log stay', async () => {
    for (const { name, storage } of provs) {
      const at = new Date().toISOString();
      const owner = BOB.split('@')[0];
      await storage.createOwner({ name: owner, displayName: owner, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
      await storage.createGHII({
        username: owner, nodeId: NODE, ghii: BOB, displayName: owner, verificationLevel: 0,
        ownerName: owner, totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: at, updatedAt: at,
      } as never);

      const filled = share({
        kind: 'request', depositedBy: BOBS_AGENT, protectionLevel: 'e2e',
        recipients: { people: [CAROL, BOB, BOBBY], agents: true, organism: false, code: false },
        e2eKeys: [{ ghii: BOB, keyId: 'k-bob', wrapped: 'w1' }, { ghii: CAROL, keyId: 'k-carol', wrapped: 'w2' }],
      });
      await storage.createSecretShare(filled, [
        { shareId: filled.id, ghii: CAROL, role: 'pickup' }, { shareId: filled.id, ghii: BOB, role: 'pickup' },
        { shareId: filled.id, ghii: BOBBY, role: 'pickup' }, { shareId: filled.id, ghii: BOB, role: 'deposit' },
      ]);
      const withdrawn = share({ status: 'revoked', ciphertext: null, organismId: `org-${RUN}`, revokedAt: T(3), revokedBy: BOB });
      await storage.createSecretShare(withdrawn, []);
      const log = [
        { kind: 'deposited' as const, actor: BOBS_AGENT, onBehalfOf: BOB }, { kind: 'picked_up' as const, actor: BOB, onBehalfOf: BOB },
        { kind: 'picked_up' as const, actor: BOBBY, onBehalfOf: BOBBY }, { kind: 'picked_up' as const, actor: 'code', onBehalfOf: 'code' },
      ];
      for (const [i, e] of log.entries()) await storage.addSecretShareEvent({ id: `ev-${randomUUID()}`, shareId: filled.id, at: T(i + 1), detail: {}, ...e });

      // The two steps of services/owner/erasure.ts that reach these tables.
      const pseudonym = erasedPartyPseudonym();
      expect(await storage.deleteSecretSharesByOwner(BOB, pseudonym), `${name}: none of them is the person's own`).toBe(0);
      await storage.deleteOwner(owner);

      const kept = (await storage.getSecretShare(filled.id))!;
      const gone = (await storage.getSecretShare(withdrawn.id))!;
      const events = await storage.listSecretShareEvents(filled.id, 10);
      const all = JSON.stringify([kept, gone, events]);
      expect(all, `${name}: still names the person`).not.toContain(BOB);
      expect(kept.depositedBy, name).toMatch(PSEUDONYM);
      expect(gone.revokedBy, name).toMatch(PSEUDONYM);
      expect(kept.recipients.people, name).toEqual([CAROL, pseudonym, BOBBY]);

      // USE KEPT: the share, its log and the other people are as they were.
      expect(kept, name).toMatchObject({ status: 'ready', ownerGhii: ALICE, e2eKeys: [{ ghii: CAROL, keyId: 'k-carol', wrapped: 'w2' }] });
      expect(kept.recipients, name).toMatchObject({ agents: true, organism: false, code: false });
      expect(events.map(e => e.kind), name).toEqual(['picked_up', 'picked_up', 'picked_up', 'deposited']);
      expect(events.map(e => e.onBehalfOf).slice(0, 2), name).toEqual(['code', BOBBY]);
      expect(await storage.listSecretShareMembers(filled.id), name).toHaveLength(2);
      expect((await storage.claimSecretSharePickup(filled.id, T(5)))?.pickups, name).toBe(1);
    }
  });
});
