/**
 * @file test/unit/storage-conformance-provenance-hash.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the public lookup by content hash answers, on both storage providers (security review
 *   portion 51): SQLite always; Postgres when DATABASE_URL is set.
 *   - F-e2e0461187: many records another account states about the same bytes never take the place of the
 *     record this node observed or of the one that was there first, for a public record and for one an
 *     open workspace share serves; the answer says how many there are. A caller still finds their own
 *     private records, and an account's newest record, a correction, is the one shown.
 *   - Coherence C7: more than 200 records an open share serves are all recognised in one call.
 * @usage cd aimeat && pnpm exec vitest run test/unit/storage-conformance-provenance-hash.test.ts
 *   (with DATABASE_URL=postgresql://… for the Postgres half)
 * @version-history
 *   v1.1.0 — 2026-12-23 — An account with more records than it shows keeps the place of its first one.
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51, F-e2e0461187, C7).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID, createHash } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, MemoryRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { provenanceByHash, shareOpenedProvenanceIds } from '../../src/services/workspace/shared-provenance.js';

const SQLITE_PATH = `./test/.conformance-prov-hash-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'aimeat-conformance-001';
const CONFIG = { nodeId: NODE, aiLabelPublic: 'light', classificationMode: 'off' } as unknown as AimeatConfig;
const provs: Array<{ name: string; storage: Storage }> = [];

beforeAll(async () => {
  if (process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true' && !PG_URL) throw new Error('Postgres conformance requires DATABASE_URL.');
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  else console.warn('[conformance] DATABASE_URL not set — the Postgres half is skipped, sqlite still runs');
  console.info(`[conformance] providers checked: ${provs.map(p => p.name).join(', ')}`);
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + suffix)) { try { rmSync(SQLITE_PATH + suffix); } catch { /* the test's own scratch */ } }
});

const tag = randomUUID().slice(0, 8);
const who = (name: string) => `${name}${tag}@${NODE}`;
const hashOf = (text: string) => `sha256:${createHash('sha256').update(`${tag} ${text}`).digest('hex')}`;
const day = (n: number) => new Date(Date.UTC(2026, 10, 1) + n * 86_400_000).toISOString();

interface Stated { owner: string; hash: string | null; createdAt: string; generatedAt?: string; observed?: boolean; key?: string; visibility?: 'public' | 'private' }

/** One record and, with `key`, the memory record that carries it. */
async function state(storage: Storage, s: Stated): Promise<string> {
  const id = randomUUID();
  const generatedAt = s.generatedAt ?? s.createdAt;
  await storage.createAiProvenance({
    id, ownerGhii: s.owner, principal: s.owner, contentHash: s.hash, generatedAt, createdAt: s.createdAt,
    record: {
      spec: 'aimeat.provenance/v1', level: s.observed ? 'ai-generated' : 'original', humanInvolvement: 'none', generatedAt,
      attestation: { stampedBy: s.observed ? 'node' : 'principal', observed: !!s.observed },
    } as never,
  });
  await put(storage, s.owner, s.key ?? `notes.${id}`, { text: 'x' }, s.visibility ?? 'public', id);
  return id;
}
const put = (storage: Storage, ownerGaii: string, key: string, value: unknown, visibility: MemoryRecord['visibility'], aiProvenanceId?: string) =>
  storage.setMemory({ key, ownerGaii, value, visibility, tags: [], ttlHours: null, version: 1, createdAt: day(0), updatedAt: day(0), ...(aiProvenanceId ? { aiProvenanceId } : {}) } as MemoryRecord);

/** An organism with one workspace whose documents an open share serves. */
async function sharedWorkspace(storage: Storage, org: string, owner: string): Promise<(id: string) => string> {
  const name = owner.split('@')[0]!;
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: day(0) } as never);
  await storage.createOrganism({
    id: org, name: org, description: '', type: 'team', interests: [], creatorGhii: owner, createdBy: owner, owners: [owner],
    admins: [], members: [owner], agentGaiis: [], boardId: '', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 3, appealsEnabled: false },
    memoryNamespace: `organism.${org}`, createdAt: day(0), updatedAt: day(0),
  } as never);
  await storage.createMembership({ id: `m-${org}`, organismId: org, ghii: name, role: 'creator', status: 'active', joinedAt: day(0) } as never);
  await put(storage, owner, `organism.${org}.meta.workspaces`, { workspaces: [{ id: 'ws', name: 'WS', createdBy: name }] }, 'private');
  await put(storage, owner, `organism.${org}.w.ws.meta.manifest`, {
    manifestVersion: '1.0', id: org, name: 'WS', kind: 'project', status: 'active',
    objectTypes: [{ name: 'docs', namespace: 'doc', mode: 'document', backing: 'memory' }],
  }, 'private');
  await put(storage, owner, `organism.${org}.w.ws.meta.share`, { public: false, spaces: { docs: true }, docs: {}, access: 'open' }, 'private');
  return id => `organism.${org}.w.ws.doc.${id}.latest`;
}

describe('the lookup by content hash (F-e2e0461187)', () => {
  it('the record this node observed comes first, however many records other accounts state later', async () => {
    for (const { name, storage } of provs) {
      const hash = hashOf(`observed ${name}`);
      const real = await state(storage, { owner: who('alice'), hash, createdAt: day(5), observed: true });
      for (let i = 0; i < 30; i++) await state(storage, { owner: who('mallory'), hash, createdAt: day(6 + (i % 5)), generatedAt: '2036-01-01T00:00:00.000Z' });
      const seen = await provenanceByHash(storage, CONFIG, hash);
      expect.soft(seen.rows[0]?.id, name).toBe(real);
      expect.soft(seen.rows.filter(r => r.ownerGhii === who('mallory')).length, `${name}: a few of one account`).toBe(3);
      expect.soft(seen.total, `${name}: how many there are`).toBe(31);
    }
  });

  it('a stated record that was there first stays before later ones of many accounts', async () => {
    for (const { name, storage } of provs) {
      const hash = hashOf(`stated ${name}`);
      await state(storage, { owner: who('bob'), hash, createdAt: day(1) });
      for (let a = 0; a < 12; a++) for (let i = 0; i < 3; i++) await state(storage, { owner: who(`late${a}`), hash, createdAt: day(2 + a), generatedAt: '2036-01-01T00:00:00.000Z' });
      // A correction by the first account: the newest of its records is the one that comes first.
      const corrected = await state(storage, { owner: who('bob'), hash, createdAt: day(20) });
      const seen = await provenanceByHash(storage, CONFIG, hash);
      expect.soft(seen.rows[0]?.id, name).toBe(corrected);
      expect.soft(seen.rows.length, name).toBe(20);
      expect.soft(seen.total, name).toBe(38);
    }
  });

  it('a caller finds their own private records among them, and nobody else does', async () => {
    for (const { name, storage } of provs) {
      const hash = hashOf(`own ${name}`);
      for (let a = 0; a < 8; a++) for (let i = 0; i < 3; i++) await state(storage, { owner: who(`other${a}`), hash, createdAt: day(1), generatedAt: '2036-01-01T00:00:00.000Z' });
      const mine: string[] = [];
      for (let i = 0; i < 5; i++) mine.push(await state(storage, { owner: who('carol'), hash, createdAt: day(9), visibility: 'private' }));
      const seen = await provenanceByHash(storage, CONFIG, hash, who('carol'));
      expect.soft(seen.rows.filter(r => r.ownerGhii === who('carol')).map(r => r.id).sort(), name).toEqual([...mine].sort());
      expect.soft(seen.total, name).toBe(29);
      const anyone = await provenanceByHash(storage, CONFIG, hash);
      expect.soft(anyone.rows.some(r => r.ownerGhii === who('carol')), name).toBe(false);
      expect.soft(anyone.total, name).toBe(24);
    }
  });

  it('a record an open share serves keeps its place beside other accounts\' public and workspace records', async () => {
    for (const { name, storage } of provs) {
      const hash = hashOf(`shared ${name}`);
      const doc = await sharedWorkspace(storage, `orgs${tag}`, who('dave'));
      const real = await state(storage, { owner: who('dave'), hash, createdAt: day(1), observed: true, key: doc('page'), visibility: 'private' });
      for (let i = 0; i < 210; i++) await state(storage, { owner: who('mallory'), hash, createdAt: day(3), key: `organism.none${tag}.w.ws.doc.p${i}.latest`, visibility: 'private' });
      for (let a = 0; a < 8; a++) for (let i = 0; i < 3; i++) await state(storage, { owner: who(`many${a}`), hash, createdAt: day(2) });
      const seen = await provenanceByHash(storage, CONFIG, hash);
      expect.soft(seen.rows[0]?.id, name).toBe(real);
      expect.soft(seen.total, name).toBe(25);
    }
  }, 60_000);

  it('an account with more records than it shows keeps the place its first record gave it', async () => {
    for (const { name, storage } of provs) {
      const hash = hashOf(`first of many ${name}`);
      const doc = await sharedWorkspace(storage, `orgf${tag}`, who('grace'));
      for (const d of [1, 11, 12, 13]) await state(storage, { owner: who('bob'), hash, createdAt: day(d) });
      for (let i = 0; i < 3; i++) await state(storage, { owner: who('grace'), hash, createdAt: day(2), key: doc(`p${i}`), visibility: 'private' });
      for (let a = 0; a < 6; a++) for (let i = 0; i < 3; i++) await state(storage, { owner: who(`late${a}`), hash, createdAt: day(3) });
      expect.soft((await storage.findAiProvenanceByHash(hash)).items[0], `${name}: storage says when bob's first one was stored`)
        .toMatchObject({ ownerGhii: who('bob'), createdAt: day(13), accountFirstAt: day(1) });
      const seen = await provenanceByHash(storage, CONFIG, hash);
      expect.soft(seen.rows.slice(0, 6).map(r => r.ownerGhii), name).toEqual([...Array(3).fill(who('bob')), ...Array(3).fill(who('grace'))]);
      expect.soft(seen.total, name).toBe(25);
      expect.soft(seen.rows[0], `${name}: the answer has the record's own fields only`).not.toHaveProperty('accountFirstAt');
    }
  });

  it('an account whose records only a share serves keeps its place too, with more of them than are asked for', async () => {
    for (const { name, storage } of provs) {
      const hash = hashOf(`shared many ${name}`);
      const doc = await sharedWorkspace(storage, `orgm${tag}`, who('heidi'));
      for (let i = 0; i < 52; i++) await state(storage, { owner: who('heidi'), hash, createdAt: day(1 + i), key: doc(`p${i}`), visibility: 'private' });
      await state(storage, { owner: who('bob'), hash, createdAt: day(2) });
      expect.soft((await provenanceByHash(storage, CONFIG, hash)).rows.map(r => r.ownerGhii), name).toEqual([...Array(3).fill(who('heidi')), who('bob')]);
    }
  });

  it('answers an empty list and a total of zero for bytes nobody stated anything about', async () => {
    for (const { name, storage } of provs) expect.soft(await provenanceByHash(storage, CONFIG, hashOf(`none ${name}`)), name).toEqual({ rows: [], total: 0, truncated: false });
  });
});

describe('the records an open share serves, asked by id (C7)', () => {
  it('250 published pages are all recognised in one call, and one that is not shared is not', async () => {
    for (const { name, storage } of provs) {
      const doc = await sharedWorkspace(storage, `orgc${tag}`, who('erin'));
      const ids: string[] = [];
      for (let i = 0; i < 250; i++) ids.push(await state(storage, { owner: who('erin'), hash: null, createdAt: day(1), key: doc(`p${i}`), visibility: 'private' }));
      const closed = await state(storage, { owner: who('erin'), hash: null, createdAt: day(1), visibility: 'private' });
      const opened = await shareOpenedProvenanceIds(storage, CONFIG, [...ids, closed]);
      expect.soft(opened.size, name).toBe(250);
      expect.soft(opened.has(closed), name).toBe(false);
    }
  }, 120_000);
});
