/**
 * @file test/unit/storage-conformance-agent-removal.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the removal of an agent asks of the store, on both providers: deleteAgent with `madeAt`
 *   acts on the agent made at that time and on no later one of the name, revokeSessionsByGaii with
 *   `issuedBefore` leaves a later session, updateAgent with `onlyIf` leaves an agent that has another key, and listIdentitiesNamedInConversations names every identity of the
 *   node that a conversation holds. Also the answers of a full group at one moment, which each provider
 *   orders in its own way.
 *
 *   A run without DATABASE_URL checks SQLite only, and a configured Postgres that does not connect
 *   fails the suite.
 * @structure provs · onEach · agent · cases
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/storage-conformance-agent-removal.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-29 — updateAgent with `onlyIf.publicKey`.
 *   v1.1.0 — 2026-12-22 — stampAgentIfMadeAt is gone; the sessions of a time and the identities with their
 *     threads (security review portion 31, round 11).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, round 10).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { answerGroupInvitation } from '../../src/services/conversation/group-manage.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const SQLITE_PATH = `./test/.conformance-agent-removal-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const REQUIRE_POSTGRES = process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true';

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];
const RUN = randomUUID().slice(0, 8);
// A node id of its own, so the list over every conversation holds this run's rows only.
const NODE = `node${RUN}`;
const OWNER = `alice${RUN}`;
const AT = '2026-12-01T00:00:00.123Z';
const LATER = '2026-12-01T00:00:00.124Z';

beforeAll(async () => {
  if (REQUIRE_POSTGRES && !PG_URL) throw new Error('Postgres conformance requires DATABASE_URL.');
  setThisNodeId(NODE);
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  for (const { storage } of provs) await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: `pk-${OWNER}`, roles: ['owner'], createdAt: AT } as never);
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) {
    await storage.deleteOwner(OWNER).catch(() => false);
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  }
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

async function onEach<T>(fn: (s: Storage) => Promise<T>): Promise<T> {
  const answers: T[] = [];
  for (const { storage } of provs) answers.push(await fn(storage));
  for (const v of answers.slice(1)) expect(v).toEqual(answers[0]);
  return answers[0]!;
}

async function agent(s: Storage, name: string, createdAt = AT): Promise<string> {
  const gaii = `${name}#${OWNER}@${NODE}`;
  await s.createAgent({
    name, owner: OWNER, gaii, publicKey: `pk-${randomUUID()}`, trustScore: 50, morselBalance: 0,
    capabilities: [], defaultScopes: ['memory:read'], createdAt, lastSeen: createdAt, registeredBy: OWNER,
  } as never);
  return gaii;
}

describe('revokeSessionsByGaii with issuedBefore', () => {
  const DAY = 86_400_000;
  const session = (s: Storage, sessionId: string, gaii: string, issuedAt: string) =>
    s.createSession({ sessionId, gaii, owner: OWNER, issuedAt, expiresAt: new Date(Date.now() + DAY).toISOString() } as never);

  it('ends the sessions issued at that time or before it, and leaves a later one and another agent\'s', async () => {
    expect(await onEach(async s => {
      const [gaii, other] = [`signed#${OWNER}@${NODE}`, `other#${OWNER}@${NODE}`];
      const id = (n: string) => `${n}-${RUN}`;
      await session(s, id('old'), gaii, '2026-11-01T00:00:00.000Z');
      await session(s, id('same'), gaii, AT);
      await session(s, id('later'), gaii, LATER);
      await session(s, id('other'), other, AT);
      const ended = await s.revokeSessionsByGaii(gaii, AT);
      const revoked = [];
      for (const n of ['old', 'same', 'later', 'other']) revoked.push(await s.isSessionRevoked(id(n)));
      return { ended, revoked, again: await s.revokeSessionsByGaii(gaii, AT), rest: await s.revokeSessionsByGaii(gaii), last: await s.isSessionRevoked(id('later')) };
    })).toEqual({ ended: 2, revoked: [true, true, false, false], again: 0, rest: 1, last: true });
  });
});

describe('updateAgent with onlyIf', () => {
  it('writes while the agent has that key, and changes nothing once it has another', async () => {
    expect(await onEach(async s => {
      const gaii = await agent(s, 'keyed');
      await s.updateAgent(gaii, { publicKey: 'first' });
      const written = await s.updateAgent(gaii, { publicKey: 'second', displayName: 'Two' }, { publicKey: 'first' });
      const late = await s.updateAgent(gaii, { publicKey: 'third', displayName: 'Three' }, { publicKey: 'first' });
      const now = await s.getAgent(gaii);
      return { written: written?.publicKey, late, key: now?.publicKey, name: now?.displayName };
    })).toEqual({ written: 'second', late: null, key: 'second', name: 'Two' });
  });

  it('two at once on one key: one writes, the other gets null', async () => {
    expect(await onEach(async s => {
      const gaii = await agent(s, 'raced');
      await s.updateAgent(gaii, { publicKey: 'first' });
      const both = await Promise.all(['a', 'b'].map(publicKey => s.updateAgent(gaii, { publicKey }, { publicKey: 'first' })));
      const winner = both.filter(Boolean);
      return { wrote: winner.length, kept: winner[0]?.publicKey === (await s.getAgent(gaii))?.publicKey };
    })).toEqual({ wrote: 1, kept: true });
  });
});

describe('deleteAgent with madeAt', () => {
  const remember = (s: Storage, gaii: string) => s.setMemory({ key: 'note', ownerGaii: gaii, value: 'x', visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT } as never);

  it('deletes the agent made at that time with what is its own', async () => {
    expect(await onEach(async s => {
      const gaii = await agent(s, 'gone');
      await remember(s, gaii);
      return { deleted: await s.deleteAgent(gaii, AT), agent: await s.getAgent(gaii), note: await s.getMemory(gaii, 'note') };
    })).toEqual({ deleted: true, agent: null, note: null });
  });

  it('leaves a later agent of the name and everything of it', async () => {
    expect(await onEach(async s => {
      const gaii = await agent(s, 'newer', LATER);
      await remember(s, gaii);
      const deleted = await s.deleteAgent(gaii, AT);
      return { deleted, made: (await s.getAgent(gaii))?.createdAt, note: (await s.getMemory(gaii, 'note'))?.value };
    })).toEqual({ deleted: false, made: LATER, note: 'x' });
  });

  it('two at once: one deletes, the other answers that there is none', async () => {
    expect(await onEach(async s => {
      const gaii = await agent(s, 'twice');
      return (await Promise.all([s.deleteAgent(gaii, AT), s.deleteAgent(gaii, AT)])).sort();
    })).toEqual([false, true]);
  });

  it('without madeAt it deletes whichever has the name, as before', async () => {
    expect(await onEach(async s => {
      const gaii = await agent(s, 'plain', LATER);
      return [await s.deleteAgent(gaii), await s.deleteAgent(gaii)];
    })).toEqual([true, false]);
  });
});

describe('listIdentitiesNamedInConversations', () => {
  it('names each identity of the node once per thread, with the thread: members, invited and openers, and nobody of another node', async () => {
    const [ALICE, BOB] = [`${OWNER}@${NODE}`, `bob${RUN}@${NODE}`];
    const out = await onEach(async s => {
      const put = (id: string, over: Record<string, unknown>) => s.createConversation({ id: `${id}-${RUN}`, kind: 'group', subject: id, participants: [ALICE], createdBy: ALICE, createdAt: AT, updatedAt: AT, ...over } as never);
      await put('g1', { participants: [ALICE, `scout#${ALICE}`, `scout#${ALICE}.example`, `eco:news#${ALICE}`, `far#carol@other-node`] });
      await put('g2', { participants: [BOB, `scout#${ALICE}`], invited: [`helper#${BOB}`], createdBy: `Opener#${BOB}` });
      await put('g3', { invited: [] });
      return (await s.listIdentitiesNamedInConversations(NODE)).map(n => [n.identity, n.conversationId.slice(0, 2)]);
    });
    expect(out).toEqual([
      [`Opener#${BOB}`, 'g2'], [ALICE, 'g1'], [ALICE, 'g3'], [BOB, 'g2'], [`eco:news#${ALICE}`, 'g1'],
      [`helper#${BOB}`, 'g2'], [`scout#${ALICE}`, 'g1'], [`scout#${ALICE}`, 'g2'],
    ]);
  });
});

describe('a full group whose invitations are all answered at one moment', () => {
  it('keeps every answer: 63 people, those who accept are members and the others are not', async () => {
    const [ALICE, people] = [`${OWNER}@${NODE}`, Array.from({ length: 63 }, (_, i) => `p${i}x${RUN}@${NODE}`)];
    const accepts = (i: number) => i % 7 !== 0;
    const out = await onEach(async s => {
      const id = `full-${RUN}`;
      await s.createConversation({ id, kind: 'group', subject: 'All', participants: [ALICE], invited: people, createdBy: ALICE, createdAt: AT, updatedAt: AT } as never);
      const ctx = { storage: s, config: { nodeId: NODE }, peers: new Map() } as never;
      const answers = await Promise.allSettled(people.map((actor, i) => answerGroupInvitation(ctx, { actor, conversationId: id, accept: accepts(i) } as never)));
      const now = (await s.getConversation(id))!;
      return {
        failed: answers.filter(a => a.status === 'rejected' || !(a.value as { ok: boolean }).ok).length,
        members: [...now.participants].sort(), invited: now.invited ?? [],
      };
    });
    expect(out).toEqual({ failed: 0, members: [ALICE, ...people.filter((_, i) => accepts(i))].sort(), invited: [] });
  }, 60_000);
});
