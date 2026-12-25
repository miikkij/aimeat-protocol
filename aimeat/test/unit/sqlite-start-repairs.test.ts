/**
 * @file test/unit/sqlite-start-repairs.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The SQLite repairs that run at a start and what holds after them
 *   (storage/providers/sqlite/repos/start-repairs.ts): one subscription of an identity on a board, so an
 *   address the follower replaced is not called again; one membership row of a person in an organism; and
 *   the page files of 2026-10-17 made the owner's once, so a file the owner makes public later stays
 *   public. Each repair also runs on a database an earlier version left with the rows it repairs.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sqlite-start-repairs.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 61b: F-7cc6533253, F-c2a7edaf2e).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type Database from 'better-sqlite3';
import DatabaseCtor from 'better-sqlite3';
import { initializeSchema } from '../../src/storage/providers/sqlite/schema.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';
import { subscribeToBoard, CALLBACK_FAILURES_MAX } from '../../src/services/boards/subscriptions.js';

const T1 = '2026-01-01T10:00:00.000Z';
const T2 = '2026-01-02T10:00:00.000Z';
const T3 = '2026-01-03T10:00:00.000Z';
const NODE = 'n1';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;

describe('one subscription of an identity on a board', () => {
  let s: Storage & { close(): void };
  beforeEach(async () => { s = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof s; });
  afterEach(() => s.close());

  it('a follower who subscribes again with a new address has one row, and the replaced address stays off', async () => {
    await s.createBoard({ id: 'talk', name: 'Talk', visibility: 'public', ownerGaii: ALICE, allowedGaiis: [], createdAt: T1 });
    const deps = { storage: s, config: { ...loadConfig().config, nodeId: NODE } };
    const bob = { gaii: BOB, roles: ['owner'] } as never;
    // Names DNS does not answer for: the service keeps such an address and checks it again at each send.
    const old = await subscribeToBoard(deps, bob, { boardId: 'talk', callbackUrl: 'https://old.invalid/hook' });
    expect(old).toMatchObject({ ok: true });
    for (let i = 0; i < CALLBACK_FAILURES_MAX; i++) await s.recordBoardCallback('talk', BOB, false);
    const next = await subscribeToBoard(deps, bob, { boardId: 'talk', callbackUrl: 'https://new.invalid/hook' });
    expect(next).toMatchObject({ ok: true });
    await s.recordBoardCallback('talk', BOB, true);

    const rows = await s.listBoardSubscriptions('talk');
    expect(rows.map(r => r.callbackUrl)).toEqual(['https://new.invalid/hook']);
    expect((await s.getBoardSubscription('talk', BOB))?.callbackUrl).toBe('https://new.invalid/hook');
    // Another follower and the same follower on another board keep their own rows.
    await s.createBoard({ id: 'news', name: 'News', visibility: 'public', ownerGaii: ALICE, allowedGaiis: [], createdAt: T1 });
    expect(await subscribeToBoard(deps, bob, { boardId: 'news' })).toMatchObject({ ok: true });
    expect(await subscribeToBoard(deps, { gaii: ALICE, roles: ['owner'] } as never, { boardId: 'talk' })).toMatchObject({ ok: true });
    expect(await s.listBoardSubscriptions('talk')).toHaveLength(2);
    expect(await s.listSubscriptionsByAgent(BOB)).toHaveLength(2);
  });
});

describe('a database an earlier version left', () => {
  let db: Database.Database;
  beforeEach(() => { db = new DatabaseCtor(':memory:'); initializeSchema(db); });
  afterEach(() => { db.close(); });

  it('keeps the newest of two subscriptions of one identity, and refuses a second one after that', () => {
    db.exec('DROP INDEX IF EXISTS ux_board_subscriptions_board_gaii');
    const add = db.prepare('INSERT INTO board_subscriptions (id, boardId, gaii, callbackUrl, createdAt) VALUES (?, ?, ?, ?, ?)');
    add.run('s-new', 'talk', BOB, 'https://new.invalid/hook', T2);
    add.run('s-old', 'talk', BOB, 'https://old.invalid/hook', T1);
    add.run('s-alice', 'talk', ALICE, null, T1);
    add.run('s-news', 'news', BOB, null, T1);
    initializeSchema(db);
    expect(db.prepare('SELECT id FROM board_subscriptions ORDER BY id').all()).toEqual([{ id: 's-alice' }, { id: 's-new' }, { id: 's-news' }]);
    expect(() => add.run('s-third', 'talk', BOB, null, T3)).toThrow(/UNIQUE/);
  });

  it('keeps one membership of a person: a block first, then an active seat with the stronger role, then an invitation', () => {
    db.exec('DROP INDEX IF EXISTS ux_organism_memberships_organism_ghii');
    const add = db.prepare('INSERT INTO organism_memberships (id, organismId, ghii, role, status, joinedAt) VALUES (?, ?, ?, ?, ?, ?)');
    add.run('b1', 'choir', 'bob', 'admin', 'active', T1);
    add.run('b2', 'choir', 'bob', 'member', 'banned', T2);
    add.run('c1', 'choir', 'carol', 'member', 'active', T1);
    add.run('c2', 'choir', 'carol', 'creator', 'active', T2);
    add.run('d1', 'choir', 'dave', 'admin', 'invited', T1);
    add.run('d2', 'choir', 'dave', 'member', 'active', T2);
    add.run('e1', 'choir', 'erin', 'member', 'active', T1);
    add.run('e2', 'band', 'erin', 'member', 'active', T1);
    initializeSchema(db);
    expect((db.prepare('SELECT id FROM organism_memberships ORDER BY id').all() as { id: string }[]).map(r => r.id))
      .toEqual(['b2', 'c2', 'd2', 'e1', 'e2']);
    expect(() => add.run('e3', 'choir', 'erin', 'member', 'active', T3)).toThrow(/UNIQUE/);
  });

  describe('page files', () => {
    const add = (key: string) => db.prepare("INSERT INTO storage_files (ownerGaii, key, visibility, mimeType, createdAt) VALUES (?, ?, 'public', 'text/html', ?)").run(ALICE, key, T1);
    const level = (key: string) => (db.prepare('SELECT visibility FROM storage_files WHERE key = ?').get(key) as { visibility: string }).visibility;
    const PAGES = ['portfolio/index.html', 'company/co-1/index.html'];
    const OTHERS = ['company/docs/handbook/index.html', 'company/index.html', 'company/co-1/index.htm', 'notes/index.html'];

    it('an old public page file becomes the owner\'s at the first start, and only the page file', () => {
      // An earlier version stored the pages public and kept no record of the repair.
      db.exec("DELETE FROM system_settings WHERE key LIKE 'migration:0103%'");
      for (const k of [...PAGES, ...OTHERS]) add(k);
      initializeSchema(db);
      for (const k of PAGES) expect(level(k), k).toBe('owner');
      for (const k of OTHERS) expect(level(k), k).toBe('public');
    });

    it('a file the owner makes public stays public over the next starts', () => {
      for (const k of [...PAGES, ...OTHERS]) add(k);
      initializeSchema(db);
      initializeSchema(db);
      for (const k of [...PAGES, ...OTHERS]) expect(level(k), k).toBe('public');
    });
  });
});
