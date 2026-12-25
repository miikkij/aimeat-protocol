/**
 * @file test/unit/storage-conformance-publish-attempts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The publish attempts answer the same on both storage providers: what stayed in flight
 *   becomes `unconfirmed` with its own times, one row or every old one, and a row in another state or a
 *   younger one is left alone; a claimed row is claimed by one of two callers; a waiting row holds its
 *   post until the wait ends, and is found by the person whose account it goes to.
 *
 *   Runs SQLite always and PostgreSQL when DATABASE_URL is set (AIMEAT_CONFORMANCE_REQUIRE_POSTGRES=true
 *   makes a missing DATABASE_URL a failure).
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/storage-conformance-publish-attempts.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, decisions of portions 53 and 54).
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../src/storage/interface.js';
import type { NewPublishAttempt } from '../../src/models/connection-schemas.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';

requirePostgresWhenAsked('storage-conformance-publish-attempts');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const iso = (ms: number) => new Date(ms).toISOString();

const open = (s: Storage, over: Partial<NewPublishAttempt> = {}) => {
  const id = randomUUID();
  return s.openPublishAttempt({
    id, idempotencyKey: id, publisher: `alice-${id}@attempts-node`, connectionId: `c-${id}`, delegationId: null,
    storageKey: '', status: 'in_flight', ...over,
  });
};

describe.each(names)('publish attempts, %s', (backend) => {
  it('unconfirmStaleAttempts settles the old ones in flight, and no other', async () => {
    const s = storageOf(backend);
    const old = await open(s), held = await open(s, { status: 'held' });
    await new Promise(r => setTimeout(r, 5));
    const cut = iso(Date.now());
    await new Promise(r => setTimeout(r, 5));
    const young = await open(s);
    const settled = await s.unconfirmStaleAttempts(cut, 'nobody knows');
    expect(settled.map(a => a.id)).toContain(old.id);
    expect(settled.map(a => a.id)).not.toContain(held.id);
    expect(settled.map(a => a.id)).not.toContain(young.id);
    expect(await s.getPublishAttempt(old.id)).toMatchObject({ status: 'unconfirmed', error: 'nobody knows', createdAt: old.createdAt });
    expect((await s.getPublishAttempt(held.id))!.status).toBe('held');
    expect((await s.getPublishAttempt(young.id))!.status).toBe('in_flight');
    // Asked again, it has nothing left to settle.
    expect((await s.unconfirmStaleAttempts(cut, 'again')).map(a => a.id)).not.toContain(old.id);
  });

  it('settles one row when it is named', async () => {
    const s = storageOf(backend);
    const one = await open(s), other = await open(s);
    const after = iso(Date.now() + 60_000);
    expect((await s.unconfirmStaleAttempts(after, 'x', one.id)).map(a => a.id)).toEqual([one.id]);
    expect((await s.getPublishAttempt(other.id))!.status).toBe('in_flight');
  });

  it('reopenPublishAttempt gives a row to one of two callers', async () => {
    const s = storageOf(backend);
    const row = await open(s, { status: 'held' });
    const both = await Promise.all([1, 2].map(() => s.reopenPublishAttempt(row.id, 'in_flight', ['held'])));
    expect(both.filter(Boolean)).toHaveLength(1);
    expect(await s.reopenPublishAttempt(row.id, 'in_flight', ['held'])).toBeUndefined();
  });

  const post = { caption: 'kaunis päivä "nyt"', params: { community: 'news', nested: { a: [1, 2] } }, file: { sha256: 'abc', version: 'v1' } };

  it('keeps the post of a waiting attempt, and drops it when it goes out or ends', async () => {
    const s = storageOf(backend);
    const row = await open(s, { status: 'held', post });
    expect((await s.getPublishAttempt(row.id))!.post).toEqual(post);
    const approved = { ...post, approved: { by: 'alice@attempts-node', at: iso(0), fingerprint: 'f' } };
    expect((await s.reopenPublishAttempt(row.id, 'queued', ['held'], approved))!.post).toEqual(approved);
    expect((await s.getPublishAttempt(row.id))!.post).toEqual(approved);
    expect((await s.reopenPublishAttempt(row.id, 'in_flight', ['queued']))!.post).toBeUndefined();
    expect((await s.getPublishAttempt(row.id))!.post).toBeUndefined();
  });

  it('endWaitingAttempt ends a wait once, and nothing that does not wait', async () => {
    const s = storageOf(backend);
    const held = await open(s, { status: 'held', post }), queued = await open(s, { status: 'queued', post });
    const flying = await open(s);
    const both = await Promise.all([1, 2].map(() => s.endWaitingAttempt(held.id, 'refused', 'the owner said no')));
    expect(both.filter(Boolean)).toHaveLength(1);
    expect(await s.getPublishAttempt(held.id)).toMatchObject({ status: 'refused', error: 'the owner said no', createdAt: held.createdAt });
    expect((await s.getPublishAttempt(held.id))!.post).toBeUndefined();
    expect(await s.endWaitingAttempt(queued.id, 'failed', 'the account is gone')).toMatchObject({ status: 'failed' });
    expect(await s.endWaitingAttempt(flying.id, 'failed', 'x')).toBeUndefined();
    expect((await s.getPublishAttempt(flying.id))!.status).toBe('in_flight');
  });

  it('channelOwner names the accounts of a person and of their agents, and nobody else\'s', async () => {
    const s = storageOf(backend);
    const alice = `alice-${randomUUID()}@attempts-node`;
    const account = async (principal: string) => {
      const id = randomUUID(), at = iso(Date.now());
      await s.createConnection({
        id, principal, provider: 'x', mode: 'shared', instance: null, accountLabel: 'a', externalId: id, credential: 'sealed',
        credentialShape: 'oauth2', scopes: [], expiresAt: null, status: 'active', lastOkAt: null, lastError: null,
        providerClientId: null, createdAt: at, updatedAt: at,
      });
      return (await open(s, { status: 'held', connectionId: id })).id;
    };
    const own = await account(alice), agents = await account(`helper#${alice}`);
    await account(`bob-${alice}`);
    await account(alice.toUpperCase());
    const found = await s.listPublishAttempts({ channelOwner: alice, status: ['held', 'queued'] });
    expect(found.map(a => a.id).sort()).toEqual([own, agents].sort());
    expect(await s.countPublishAttempts({ channelOwner: alice, status: 'held' })).toBe(2);
  });
});
