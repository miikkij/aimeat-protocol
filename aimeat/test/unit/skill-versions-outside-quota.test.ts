/**
 * @file test/unit/skill-versions-outside-quota.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The versions the node keeps of a published skill take nothing from the memory quota
 *   (security review portion 81, U4-10; Jouni, 2026-12-26), on SQLite and, with DATABASE_URL, on
 *   PostgreSQL:
 *   - the kept total holds a skill's manifest and files and leaves its versions out, live and in the bin,
 *     for a person's skill and for a workspace's; skillVersionBytes names what was left out;
 *   - a file whose name contains `.versions.` and any other key count as before;
 *   - a person whose skill has ten large versions still writes a note, and the same bytes in ordinary
 *     records are refused;
 *   - a write by hand to a key of that shape stays within the quota, one record and a batch;
 *   - a SQLite database whose triggers counted the versions is counted again at its next start;
 *   - the PostgreSQL migration holds the same patterns as SKILL_VERSION_KEYS.
 * @structure provs · the totals · the quota · the older database · one rule
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/skill-versions-outside-quota.test.ts
 * @version-history
 *   2026-12-26 — Writes to version keys at the same moment take the last room once (change-prover).
 *   2026-12-26 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, MemoryRecord } from '../../src/storage/interface.js';
import { isSkillVersionKey, skillVersionKeySql } from '../../src/storage/memory-totals.js';
import { applyMemoryTotals } from '../../src/storage/providers/sqlite/schema-memory-totals.js';
import { fileKey, manifestKey, versionKey, wsFileKey, wsVersionKey } from '../../src/services/skill/refs.js';
import { memoryCeilings } from '../../src/services/memory/ceilings.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import { endAppGrant } from '../../src/services/app-access/grant-end.js';
import { loadConfig } from '../../src/config.js';
import { cpuNow } from '../helpers/cpu-time.js';

const SQLITE_PATH = `./test/.skill-versions-quota-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const RUN = randomUUID().slice(0, 8);
const config = { ...loadConfig().config, memoryQuotaMb: 1 };
const provs: { name: string; storage: Storage }[] = [];
const owners: string[] = [];

beforeAll(async () => {
  if (process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true' && !PG_URL) throw new Error('Postgres conformance requires DATABASE_URL.');
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) {
    for (const o of owners) await storage.deleteAllMemory(o).catch(() => 0);
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  }
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

function owner(name: string, p: string): string {
  const o = `${name}${RUN}${p.slice(0, 2)}@${config.nodeId}`;
  owners.push(o);
  return o;
}

const put = (s: Storage, ownerGaii: string, key: string, size: number): Promise<MemoryRecord> => {
  const now = new Date().toISOString();
  return s.setMemory({ key, ownerGaii, value: 'y'.repeat(size), visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
};
/** A string value of `n` characters is stored with its two quotes. */
const stored = (n: number): number => n + 2;

describe('the kept total leaves a skill\'s versions out and nothing else', () => {
  it('a person\'s skill: manifest and files count, the versions do not, live or deleted', async () => {
    for (const { name, storage: s } of provs) {
      const alice = owner('alice', name);
      await put(s, alice, manifestKey('guide'), 100);
      await put(s, alice, fileKey('guide', 'SKILL.md'), 1000);
      await put(s, alice, versionKey('guide', '1.0.0'), 5000);
      await put(s, alice, versionKey('guide', '1.0.1'), 6000);
      const total = stored(100) + stored(1000);
      expect((await s.getMemoryTotals(alice)).bytes, name).toBe(total);
      expect((await s.getMemoryTotals(alice)).keys, name).toBe(4);
      expect(await s.sumMemoryBytesForOwners([alice]), name).toBe(total);
      expect(await s.skillVersionBytes(alice), name).toBe(stored(5000) + stored(6000));

      // An overwrite, a delete and the way back move the versions' sum and not the quota's.
      await put(s, alice, versionKey('guide', '1.0.1'), 7000);
      await s.deleteMemory(alice, versionKey('guide', '1.0.0'));
      expect((await s.getMemoryTotals(alice)).bytes, name).toBe(total);
      expect(await s.binnedMemoryBytes(alice), name).toBe(0);
      expect((await s.listBinnedMemory(alice, { limit: 10 })).map(r => r.byteSize), name).toEqual([0]);
      expect(await s.skillVersionBytes(alice), name).toBe(stored(5000) + stored(7000));
      await s.deleteMemory(alice, fileKey('guide', 'SKILL.md'));
      expect(await s.binnedMemoryBytes(alice), name).toBe(stored(1000));

      await s.deleteAllMemory(alice);
      expect(await s.getMemoryTotals(alice), name).toEqual({ keys: 0, bytes: 0 });
      expect(await s.skillVersionBytes(alice), name).toBe(0);
    }
  });

  it('a workspace\'s skill too, and another account\'s total does not move', async () => {
    for (const { name, storage: s } of provs) {
      const [alice, bob] = [owner('alicews', name), owner('bobws', name)];
      await put(s, bob, 'note', 50);
      await put(s, alice, wsFileKey('org-1', 'ws-1', 'guide', 'SKILL.md'), 300);
      await put(s, alice, wsVersionKey('org-1', 'ws-1', 'guide', '2.0.0'), 9000);
      expect((await s.getMemoryTotals(alice)).bytes, name).toBe(stored(300));
      expect(await s.skillVersionBytes(alice), name).toBe(stored(9000));
      expect((await s.getMemoryTotals(bob)).bytes, name).toBe(stored(50));
    }
  });

  it('a file with .versions. in its name and a key that only looks alike count as before', async () => {
    const counted = [
      fileKey('guide', 'references/api.versions.md'), 'skills.guide.versions', 'my.skills.guide.versions.1.0.0', 'notes.versions.1',
      wsFileKey('org-1', 'ws-1', 'guide', 'references/api.versions.md'), 'organism.org-1.w.ws-1.tasks.guide.versions.1',
    ];
    expect(counted.filter(isSkillVersionKey)).toEqual([]);
    expect([versionKey('guide', '1.0.0'), versionKey('guide', '1.0.0-rc.1'), wsVersionKey('org-1', 'ws-1', 'guide', '1.0.0')].every(isSkillVersionKey)).toBe(true);
    for (const { name, storage: s } of provs) {
      const carol = owner('carol', name);
      for (const key of counted) await put(s, carol, key, 400);
      expect((await s.getMemoryTotals(carol)).bytes, name).toBe(counted.length * stored(400));
      expect(await s.skillVersionBytes(carol), name).toBe(0);
    }
  });
});

describe('the memory quota beside a skill with many versions', () => {
  it('a note is stored beside ten large versions; the same bytes in ordinary records refuse it', async () => {
    for (const { name, storage } of provs) {
      const [alice, bob] = [owner('aliceq', name), owner('bobq', name)];
      for (let i = 0; i < 10; i++) {
        await put(storage, alice, versionKey('guide', `1.0.${i}`), 200_000);
        await put(storage, bob, `notes.${i}`, 200_000);
      }
      const note = [{ key: 'notes.new', value: 'z'.repeat(1000) }];
      expect((await memoryCeilings({ storage, config }, alice, note)).ok, name).toBe(true);
      expect(await memoryCeilings({ storage, config }, bob, note), name).toMatchObject({ ok: false, refusal: { status: 413, code: 'QUOTA_EXCEEDED' } });
    }
  });

  it('a write by hand to a version\'s key is measured with the versions counted', async () => {
    for (const { name, storage } of provs) {
      const dave = owner('dave', name);
      for (let i = 0; i < 5; i++) await put(storage, dave, versionKey('mine', `1.0.${i}`), 200_000);
      const byHand = [{ key: versionKey('mine', '9.9.9'), value: 'z'.repeat(200_000) }];
      expect(await memoryCeilings({ storage, config }, dave, byHand), name).toMatchObject({ ok: false, refusal: { code: 'QUOTA_EXCEEDED' } });
      // Within the quota it is stored, as any record.
      const erin = owner('erin', name);
      expect((await memoryCeilings({ storage, config }, erin, byHand)).ok, name).toBe(true);
    }
  });

  it('writes by hand to such keys at the same moment take the last room once, as ordinary keys do', async () => {
    const wide = { ...config, memoryMaxValueSizeKb: 1024 };
    for (const { name, storage } of provs) {
      for (const [who, keyOf] of [['frank', (i: number) => `at-once.${i}`], ['grace', (i: number) => versionKey('mine', `1.0.${i}`)]] as const) {
        const target = owner(who, name);
        const account = target.split('@')[0]!;
        const at = new Date().toISOString();
        await storage.createOwner({ name: account, displayName: account, publicKey: 'pk', roles: ['owner'], createdAt: at });
        await storage.createGHII({ username: account, nodeId: config.nodeId, ghii: target, displayName: account, verificationLevel: 0, totpEnabled: false, ownerName: account, createdAt: at, updatedAt: at });
        const write = (i: number) => writeMemoryRecord({ storage, config: wide }, { principal: target, targetGaii: target, scopes: [], roles: ['owner'] },
          { key: keyOf(i), value: 'x'.repeat(600 * 1024), visibility: 'private', pipeline: 'test' } as never);
        const out = await Promise.all(Array.from({ length: 6 }, (_, i) => write(i)));
        expect(out.map(r => (r.ok ? 'stored' : r.code)).sort(), `${name} ${who}`).toEqual([...Array.from({ length: 5 }, () => 'QUOTA_EXCEEDED'), 'stored']);
        await storage.deleteOwner(account, target);
      }
    }
  });
});

describe('a database from before', () => {
  it('SQLite: triggers that counted the versions are made again and the totals counted from the rows', () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE memory (ownerGaii TEXT, key TEXT, archived INTEGER DEFAULT 0, deletedAt TEXT, byteSize INTEGER, PRIMARY KEY (ownerGaii, key))');
    applyMemoryTotals(db);
    // The share as it was before: every row not archived.
    const made = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'").all() as Array<{ name: string; sql: string }>;
    for (const t of made) {
      db.exec(`DROP TRIGGER ${t.name}`);
      db.exec(['new', 'old'].reduce((sql, r) => sql.replaceAll(` AND NOT ${skillVersionKeySql(`${r}.key`, 'GLOB')}`, ''), t.sql));
    }
    const insert = db.prepare('INSERT INTO memory (ownerGaii, key, byteSize) VALUES (?, ?, ?)');
    insert.run('alice@n', 'note', 10);
    insert.run('alice@n', versionKey('guide', '1.0.0'), 5000);
    const bytes = (): number => (db.prepare("SELECT bytes FROM memory_totals WHERE ownerGaii = 'alice@n'").get() as { bytes: number }).bytes;
    expect(bytes()).toBe(5010);
    applyMemoryTotals(db);
    expect(bytes()).toBe(10);
    insert.run('alice@n', versionKey('guide', '1.0.1'), 700);
    expect(bytes()).toBe(10);
    db.close();
  });
});

describe('the other column of migration 0202', () => {
  it('an app grant ended by its owner carries the moment, and one ended in another way does not', async () => {
    for (const { name, storage: s } of provs) {
      const who = `gend${RUN}${name.slice(0, 2)}`;
      const at = new Date(Date.now() - 60_000).toISOString();
      const grant = (id: string) => ({
        grantId: `${id}-${who}`, app: `${who}/${id}.html`, appName: id, appOrigin: 'https://x.apps.aimeat.test', owner: who, gaii: `${who}@${config.nodeId}`,
        scopes: ['memory:read'], refreshTokenHash: `rt-${id}-${who}`, createdAt: at, lastUsedAt: null, revoked: false,
      });
      await s.createOwner({ name: who, displayName: who, publicKey: 'pk', roles: ['owner'], createdAt: at });
      await s.createAppGrant(grant('mine'));
      await s.createAppGrant(grant('other'));
      await endAppGrant(s, grant('mine'), 'owner');
      await endAppGrant(s, grant('other'));
      const read = Object.fromEntries((await s.listAppGrantsByOwner(who)).map(g => [g.appName, g]));
      expect(read.mine.revoked && read.other.revoked, name).toBe(true);
      expect(Date.parse(read.mine.endedByOwnerAt ?? ''), name).toBeGreaterThan(Date.parse(at));
      expect(read.other.endedByOwnerAt ?? null, name).toBeNull();
      await s.deleteOwner(who, `${who}@${config.nodeId}`);
    }
  });
});

describe('the question about one key', () => {
  it('a long key of dots is answered at once', () => {
    const base = 'organism.a.w.b.skills.c.versions';
    const start = cpuNow();
    for (const key of [`${base}${'.'.repeat(990)}`, `skills${'.versions'.repeat(110)}`, `organism${'.w.skills.versions'.repeat(60)}x`]) isSkillVersionKey(key);
    expect(cpuNow() - start).toBeLessThan(200);
  });

  it('answers as the SQL condition does, a line end and a wildcard character in the key included', () => {
    const db = new Database(':memory:');
    const ask = db.prepare(`SELECT ${skillVersionKeySql('k', 'GLOB')} AS yes FROM (SELECT ? AS k)`);
    const keys = [
      versionKey('guide', '1.0.0'), versionKey('guide', '1.0\n.0'), versionKey('gu\nide', '1'), 'skills..versions.', 'skills.*.versions.*', 'skills.a.b.versions.c',
      'skills.a.versions.b.versions.c', wsVersionKey('org-1', 'ws-1', 'guide', '1.0.0'), 'organism.a.w.b.skills.c.d.versions.1', 'organism.....skills..versions.',
      fileKey('guide', 'references/api.versions.md'), 'skills.guide.versions', 'Skills.guide.versions.1', '', '.', '技能.versions.1', 'skills.技能.versions.1',
    ];
    for (const key of keys) expect(isSkillVersionKey(key), JSON.stringify(key)).toBe((ask.get(key) as { yes: number }).yes === 1);
    db.close();
  });
});

describe('one rule', () => {
  it('the PostgreSQL migration holds the patterns of SKILL_VERSION_KEYS', () => {
    const dir = path.join(process.cwd(), 'src/storage/providers/postgres-kysely/migrations');
    const sql = readdirSync(dir).sort().map(f => readFileSync(path.join(dir, f), 'utf8'))
      .filter(s => s.includes('FUNCTION memory_totals_byte_share')).at(-1)!;
    const oneSpace = (s: string): string => s.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')');
    expect(oneSpace(sql)).toContain(`NOT $2 AND NOT ${skillVersionKeySql('$1', 'LIKE')} THEN $3`);
  });
});
