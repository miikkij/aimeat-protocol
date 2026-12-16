/**
 * @file place-held-on-version.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description When a member leaves or is erased, services/workspace/place-held.ts rewrites the rows
 *   the organism takes over: the writer tag, and at an erasure the identity fields of the value. Two
 *   places read the row and then wrote it back without its version (movePlaceContent's step 4 and
 *   scrubPlaceWriter), so another member's edit that landed between the read and the write was lost
 *   (security review 2026-12-13, portion 6, beside C6 of place-files.ts). Driven on SQLite; the edit
 *   is made right after the row is read. The uses kept: the writer tag and the pseudonym are written.
 * @usage cd aimeat && pnpm exec vitest run test/unit/place-held-on-version.test.ts
 * @version-history
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-13 — Initial (each race test was red before the fix).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, OrganismRecord, OrganismMembershipRecord, GHIIRecord, MemoryRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { movePlaceContent, scrubPlaceWriter } from '../../src/services/workspace/place-held.js';
import { organismNamespace, writtenByTag } from '../../src/services/organism/own-namespace.js';

const NODE = 'test-node';
const ORG = 'c58d1f3b-2222-4333-8444-a555b666c7dd';
const ROOT = `organism.${ORG}.w.ws1`;
const KEY = `${ROOT}.shared.notes.from-bob.latest`;
const NS = organismNamespace(ORG);
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const config = { nodeId: NODE } as AimeatConfig;
const now = () => new Date().toISOString();
const bob = { name: 'bob', ghii: BOB, identities: [BOB] };

function ghii(name: string): GHIIRecord {
  return { username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() } as GHIIRecord;
}

async function put(storage: Storage, ownerGaii: string, key: string, value: unknown, tags: string[] = []): Promise<void> {
  await storage.setMemory({ key, ownerGaii, value, visibility: 'private', tags, ttlHours: null, version: 1, createdAt: now(), updatedAt: now() } as MemoryRecord);
}

async function world(): Promise<SqliteStorage> {
  const storage = new SqliteStorage(':memory:');
  for (const name of ['alice', 'bob']) await storage.createGHII(ghii(name));
  await storage.createOrganism({
    id: ORG, name: 'Harbour', description: 'x', type: 'project', interests: [], creatorGhii: ALICE, createdBy: ALICE, owners: [ALICE], admins: [], members: [ALICE, BOB], agentGaiis: [],
    boardId: 'b-place', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${ORG}`, createdAt: now(), updatedAt: now(),
  } as OrganismRecord);
  await storage.createMembership({ id: 'm-a', organismId: ORG, ghii: 'alice', role: 'creator', status: 'active', joinedAt: now() } as OrganismMembershipRecord);
  await storage.createMembership({ id: 'm-b', organismId: ORG, ghii: 'bob', role: 'member', status: 'active', joinedAt: now() } as OrganismMembershipRecord);
  await put(storage, ALICE, `organism.${ORG}.meta.workspaces`, { workspaces: [{ id: 'ws1', name: 'Notes', createdAt: now(), createdBy: 'alice' }] });
  await put(storage, ALICE, `${ROOT}.meta.manifest`, { manifestVersion: '1.0', name: 'Notes', kind: 'project', objectTypes: [{ name: 'notes', namespace: 'shared.notes', mode: 'document', backing: 'memory' }] });
  return storage;
}

/** alice edits the organism's copy of KEY right after the code under test reads it, once. */
function editAfterRead(storage: SqliteStorage): Storage {
  let fired = false;
  return new Proxy(storage, {
    get(t, prop) {
      if (prop === 'getMemory') return async (owner: string, key: string) => {
        const rec = await t.getMemory(owner, key);
        if (!fired && rec && owner === NS && key === KEY) {
          fired = true;
          const v = rec.value as Record<string, unknown>;
          await t.setMemory({ ...rec, value: { ...v, markdown: `${String(v.markdown)} Alice added this meanwhile.` }, updatedAt: now() });
        }
        return rec;
      };
      const v = Reflect.get(t, prop, t);
      return typeof v === 'function' ? v.bind(t) : v;
    },
  }) as unknown as Storage;
}

describe('the rows an organism takes over keep an edit made while they are rewritten', () => {
  let storage: SqliteStorage;
  beforeEach(async () => { storage = await world(); });

  it('a departure: the moved row keeps the edit and takes the writer tag', async () => {
    await put(storage, BOB, KEY, { id: 'from-bob', title: 'B', markdown: 'Bob wrote this.' });
    await movePlaceContent({ storage: editAfterRead(storage), config }, bob, { organismIds: [ORG] });
    const rec = await storage.getMemory(NS, KEY);
    expect((rec!.value as { markdown: string }).markdown).toBe('Bob wrote this. Alice added this meanwhile.');
    expect(rec!.tags).toContain(writtenByTag(BOB));
  });

  it('an erasure scrub: the row keeps the edit and takes the pseudonym', async () => {
    await put(storage, NS, KEY, { id: 'from-bob', title: 'B', markdown: 'Bob wrote this.', author: BOB }, [writtenByTag(BOB)]);
    const changed = await scrubPlaceWriter({ storage: editAfterRead(storage), config }, bob, 'erased:p1');
    expect(changed).toBe(1);
    const rec = await storage.getMemory(NS, KEY);
    expect(rec!.value).toMatchObject({ markdown: 'Bob wrote this. Alice added this meanwhile.', author: 'erased:p1' });
    expect(rec!.tags).toEqual([writtenByTag('erased:p1')]);
  });

  it('keeps the use: a departure with no other write moves the row and tags its writer', async () => {
    await put(storage, BOB, KEY, { id: 'from-bob', title: 'B', markdown: 'Bob wrote this.' });
    const r = await movePlaceContent({ storage, config }, bob, { organismIds: [ORG] });
    expect(r.rows).toBe(1);
    expect(await storage.getMemory(BOB, KEY)).toBeNull();
    const rec = await storage.getMemory(NS, KEY);
    expect(rec!.value).toMatchObject({ markdown: 'Bob wrote this.' });
    expect(rec!.tags).toContain(writtenByTag(BOB));
  });

  it('keeps the use: a scrub with no other write puts the pseudonym in the tag and the value', async () => {
    await put(storage, NS, KEY, { id: 'from-bob', title: 'B', markdown: 'Bob wrote this.', author: BOB }, [writtenByTag(BOB)]);
    expect(await scrubPlaceWriter({ storage, config }, bob, 'erased:p1')).toBe(1);
    const rec = await storage.getMemory(NS, KEY);
    expect(rec!.value).toMatchObject({ markdown: 'Bob wrote this.', author: 'erased:p1' });
    expect(rec!.tags).toEqual([writtenByTag('erased:p1')]);
  });
});
