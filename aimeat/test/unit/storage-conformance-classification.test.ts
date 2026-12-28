/**
 * @file test/unit/storage-conformance-classification.test.ts
 * @author Jouni Miikki
 * @description The two storage providers agree on the classification tables (TARGET-082): the
 *   classification audit log's upsert and the content labels' prefix read. Same pattern as
 *   storage-conformance.test.ts: SQLite always; Postgres when DATABASE_URL is set, where a connection
 *   error fails the suite, and AIMEAT_CONFORMANCE_REQUIRE_POSTGRES=true refuses a missing URL.
 *
 *   - addClassificationAudit merges rows with the same address (minute, reader, action, scope, kind,
 *     key) across calls and inside one batch: counts add, firstAt is the earliest, lastAt the latest;
 *   - a row older than the stored one never overwrites its label or reader kind (a retried flush);
 *     a newer one does;
 *   - getContentLabelsUnder returns the rows of one kind and scope whose key starts with a prefix,
 *     taking the prefix literally ('_' and '%' are characters, not wildcards), and nothing else.
 * @usage cd aimeat && pnpm exec vitest run test/unit/storage-conformance-classification.test.ts
 *   (with DATABASE_URL=postgresql://… for the Postgres half)
 * @version-history
 *   v1.1.0 — 2026-12-28 — The sums by reader and key, and another owner on one owner's rows with one label.
 *   v1.0.0 — 2026-09-30 — Initial (TARGET-082 test gaps).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, ClassificationAuditRow, ContentLabelRow } from '../../src/storage/interface.js';

const SQLITE_PATH = `./test/.conformance-classification-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const REQUIRE_POSTGRES = process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true';

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];
/** Scopes this run wrote under, removed at the end so a shared Postgres database keeps nothing. */
const scopes = new Set<string>();

beforeAll(async () => {
  if (REQUIRE_POSTGRES && !PG_URL) {
    throw new Error('Postgres conformance requires DATABASE_URL; a SQLite-only run cannot satisfy this check.');
  }
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) {
    provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  } else {
    console.warn('[conformance] DATABASE_URL not set — the Postgres half is skipped, sqlite still runs');
  }
  console.info(`[conformance] providers checked: ${provs.map(p => p.name).join(', ')}`);
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) {
    for (const scope of scopes) {
      await storage.deleteClassificationAuditByScope(scope);
      await storage.deleteContentLabelsByScope(scope);
    }
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  }
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch */ } }
  }
});

function newScope(): string {
  const scope = `conf-${randomUUID()}@test-node`;
  scopes.add(scope);
  return scope;
}

const MINUTE = '2026-09-30T12:00:00.000Z';

function auditRow(scope: string, over: Partial<ClassificationAuditRow> = {}): ClassificationAuditRow {
  return {
    id: randomUUID(), minute: MINUTE, scope, ownerGaii: scope, kind: 'memory', key: 'notes.a', label: 'sisainen',
    reader: `claude#${scope}`, readerKind: 'ai', action: 'shown', purpose: null, count: 1,
    firstAt: '2026-09-30T12:00:10.000Z', lastAt: '2026-09-30T12:00:10.000Z', ...over,
  };
}

function labelRow(scope: string, key: string, kind: ContentLabelRow['kind'] = 'memory'): ContentLabelRow {
  return {
    id: randomUUID(), kind, scope, key, ownerGaii: scope, label: 'luottamuksellinen', source: 'human', locked: true,
    suggestion: null, justification: null, humanSaid: null, history: [], setBy: scope, updatedAt: MINUTE,
  };
}

describe('the storage providers agree on the classification tables (TARGET-082)', () => {
  it('the audit upsert merges one address into one row, across calls and inside a batch', async () => {
    for (const { name, storage } of provs) {
      const scope = newScope();
      await storage.addClassificationAudit([auditRow(scope, { count: 2 })]);
      await storage.addClassificationAudit([
        auditRow(scope, { firstAt: '2026-09-30T12:00:05.000Z', lastAt: '2026-09-30T12:00:20.000Z' }),
        auditRow(scope, { count: 3, firstAt: '2026-09-30T12:00:30.000Z', lastAt: '2026-09-30T12:00:40.000Z', purpose: 'chat' }),
      ]);
      const rows = await storage.listClassificationAudit({ scope });
      expect(rows.length, name).toBe(1);
      expect(rows[0], name).toMatchObject({
        count: 6, firstAt: '2026-09-30T12:00:05.000Z', lastAt: '2026-09-30T12:00:40.000Z', purpose: 'chat',
      });
    }
  });

  it('an older row never overwrites a newer label; a newer row does', async () => {
    for (const { name, storage } of provs) {
      const scope = newScope();
      const at = (s: number) => `2026-09-30T12:00:${String(s).padStart(2, '0')}.000Z`;
      await storage.addClassificationAudit([auditRow(scope, { label: 'luottamuksellinen', readerKind: 'human', firstAt: at(30), lastAt: at(30) })]);
      // A retried flush of an older row, in a call of its own.
      await storage.addClassificationAudit([auditRow(scope, { label: 'sisainen', readerKind: 'ai', firstAt: at(10), lastAt: at(10) })]);
      let [row] = await storage.listClassificationAudit({ scope });
      expect(row, name).toMatchObject({ label: 'luottamuksellinen', readerKind: 'human', count: 2, firstAt: at(10), lastAt: at(30) });

      await storage.addClassificationAudit([auditRow(scope, { label: 'erittain-luottamuksellinen', readerKind: 'ai', firstAt: at(50), lastAt: at(50) })]);
      [row] = await storage.listClassificationAudit({ scope });
      expect(row, name).toMatchObject({ label: 'erittain-luottamuksellinen', readerKind: 'ai', count: 3, lastAt: at(50) });
    }
  });

  it('adds the counts up by reader and key, over the rows the filter names and no others', async () => {
    for (const { name, storage } of provs) {
      const scope = newScope();
      const other = newScope();
      const at = (min: number) => `2026-09-30T12:${String(min).padStart(2, '0')}:00.000Z`;
      const use = (min: number, over: Partial<ClassificationAuditRow> = {}) => auditRow(scope, {
        minute: at(min), key: 'ai-permission:a_b', label: 'permission:named', reader: 'program:B', firstAt: at(min), lastAt: at(min), ...over,
      });
      await storage.addClassificationAudit([
        use(1, { count: 3 }), use(2, { count: 4, label: 'permission:approved' }), use(3, { action: 'used', count: 2 }), use(4, { action: 'refused' }),
        // The same time for two readers: their names decide the order, capitals first.
        use(5, { reader: 'program:a' }), use(5, { reader: 'program:Z' }),
        use(6, { key: 'ai-permission:aXb', reader: 'program:a' }),
        // Not in the sum: another label, another key, another scope, an earlier day.
        use(7, { action: 'changed', label: 'results' }), use(8, { key: 'notes.a' }), use(9, { scope: other }),
        use(0, { lastAt: '2026-09-01T00:00:00.000Z', firstAt: '2026-09-01T00:00:00.000Z', action: 'used', count: 50 }),
      ]);
      const filter = { scope, keyPrefix: 'ai-permission:', labelPrefix: 'permission:', since: '2026-09-15T00:00:00.000Z' };
      const sums = await storage.sumClassificationAudit(filter);
      expect(sums, name).toEqual([
        { reader: 'program:a', key: 'ai-permission:aXb', shown: 1, used: 0, refused: 0, lastAt: at(6) },
        { reader: 'program:Z', key: 'ai-permission:a_b', shown: 1, used: 0, refused: 0, lastAt: at(5) },
        { reader: 'program:a', key: 'ai-permission:a_b', shown: 1, used: 0, refused: 0, lastAt: at(5) },
        { reader: 'program:B', key: 'ai-permission:a_b', shown: 7, used: 2, refused: 1, lastAt: at(4) },
      ]);
      expect(await storage.sumClassificationAudit({ ...filter, limit: 2 }), name).toEqual(sums.slice(0, 2));
      // The prefix is taken literally: '_' is a character.
      expect((await storage.sumClassificationAudit({ ...filter, keyPrefix: 'ai-permission:a_' })).map(s => s.key), name).not.toContain('ai-permission:aXb');
      expect((await storage.sumClassificationAudit({ ...filter, since: undefined })).find(s => s.reader === 'program:B')?.used, name).toBe(52);
      expect(await storage.sumClassificationAudit({ ...filter, scope: newScope() }), name).toEqual([]);
    }
  });

  it('sets another owner on the rows of one owner with one label, up to a time, and on no others', async () => {
    for (const { name, storage } of provs) {
      const scope = newScope();
      const owner = `erin${randomUUID().slice(0, 8)}@test-node`;
      const at = (min: number) => `2026-09-30T13:${String(min).padStart(2, '0')}:00.000Z`;
      const row = (min: number, over: Partial<ClassificationAuditRow> = {}) => auditRow(scope, {
        minute: at(min), ownerGaii: owner, key: `k${min}`, label: 'result', action: 'changed', firstAt: at(min), lastAt: at(min), ...over,
      });
      await storage.addClassificationAudit([row(1), row(2), row(3, { label: 'sisainen' }), row(4, { ownerGaii: 'dave@test-node' }), row(5)]);
      expect(await storage.renameClassificationAuditOwner({ ownerGaii: owner, label: 'result', to: 'erased:x', before: at(5) }), name).toBe(2);
      const holders = async () => Object.fromEntries((await storage.listClassificationAudit({ scope })).map(r => [r.key, r.ownerGaii]));
      expect(await holders(), name).toEqual({ k1: 'erased:x', k2: 'erased:x', k3: owner, k4: 'dave@test-node', k5: owner });
      expect(await storage.renameClassificationAuditOwner({ ownerGaii: owner, label: 'result', to: 'erased:x' }), name).toBe(1);
      expect(await holders(), name).toMatchObject({ k3: owner, k4: 'dave@test-node', k5: 'erased:x' });
      expect(await storage.renameClassificationAuditOwner({ ownerGaii: owner, label: 'result', to: 'erased:x' }), name).toBe(0);
    }
  });

  // Secaudit 2026-10, STO-1: the erased person's name stayed as the reader in somebody else's audit.
  it('deleting an account keeps the rows where it read somebody else\'s content, under the erasure\'s pseudonym', async () => {
    for (const { name, storage } of provs) {
      const node = 'aimeat-conformance-001';
      const reader = `erasedrdr${Date.now()}${Math.floor(Math.random() * 1000)}`;
      const ghii = `${reader}@${node}`;
      const gaii = `bot#${reader}@${node}`;
      const now = new Date().toISOString();
      await storage.createOwner({ name: reader, displayName: reader, publicKey: 'pk', roles: ['owner'], createdAt: now });
      await storage.createGHII({ username: reader, nodeId: node, ghii, displayName: reader, verificationLevel: 0, ownerName: reader, totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: now, updatedAt: now } as never);
      await storage.createAgent({ name: 'bot', owner: reader, gaii, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], createdAt: now, lastSeen: now } as never);
      // Somebody else's content, read by the person and by their agent at the same address.
      const scope = newScope();
      await storage.addClassificationAudit([auditRow(scope, { reader: ghii, readerKind: 'human' }), auditRow(scope, { reader: gaii })]);

      await storage.deleteOwner(reader);

      const rows = await storage.listClassificationAudit({ scope });
      expect(rows.length, name).toBe(2);
      for (const r of rows) {
        expect(r.reader.startsWith('erased:'), `${name}: ${r.reader}`).toBe(true);
        expect(r.reader.includes(reader), `${name}: ${r.reader}`).toBe(false);
      }
    }
  }, 60_000);

  it('getContentLabelsUnder reads exactly the keys under each prefix, of one kind and one scope', async () => {
    for (const { name, storage } of provs) {
      const scope = newScope();
      const other = newScope();
      const keys = ['doc.a', 'doc.b.c', 'doc', 'docx.a', 'do.c', 'a_b.x', 'axb.y', 'p%q.z', 'pxq.z'];
      for (const k of keys) await storage.putContentLabel(labelRow(scope, k));
      await storage.putContentLabel(labelRow(other, 'doc.other'));
      await storage.putContentLabel(labelRow(scope, 'doc.file', 'file'));

      const got = (await storage.getContentLabelsUnder('memory', scope, ['doc.', 'a_b.', 'p%q.', 'doc.'])).map(r => r.key).sort();
      expect(got, name).toEqual(['a_b.x', 'doc.a', 'doc.b.c', 'p%q.z']);
      const row = (await storage.getContentLabelsUnder('memory', scope, ['doc.a'])).find(r => r.key === 'doc.a');
      expect(row, name).toMatchObject({ scope, kind: 'memory', label: 'luottamuksellinen', locked: true });
      expect(await storage.getContentLabelsUnder('memory', scope, []), name).toEqual([]);
      expect((await storage.getContentLabelsUnder('file', scope, ['doc.'])).map(r => r.key), name).toEqual(['doc.file']);
    }
  });
});
