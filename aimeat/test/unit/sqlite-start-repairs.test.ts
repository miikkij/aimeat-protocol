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
 *   v1.1.0 — 2026-12-26 — The membership row that stays has the role the organism's own lists give.
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 61b: F-7cc6533253, F-c2a7edaf2e).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type Database from 'better-sqlite3';
import DatabaseCtor from 'better-sqlite3';
import { initializeSchema } from '../../src/storage/providers/sqlite/schema.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, OrganismMembershipRecord, OrganismRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { subscribeToBoard, CALLBACK_FAILURES_MAX } from '../../src/services/boards/subscriptions.js';
import { removeOrganismOwner } from '../../src/services/organism/ownership.js';
import { checkOrganismNamespaceAccess } from '../../src/services/organism/namespace-access.js';
import { people, NODE as KIT_NODE, type TestStorage } from './erasure-test-kit.js';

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

  describe('two membership rows of a person in an organism that is there', () => {
    let s: TestStorage;
    let sdb: Database.Database;
    beforeEach(async () => {
      s = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as TestStorage;
      sdb = (s as unknown as { db: Database.Database }).db;
    });
    afterEach(() => s.close());

    const organism = async (id: string, lists: { creatorGhii: string; owners: string[]; admins: string[]; members: string[] }) => {
      await s.createOrganism({
        id, name: 'Choir', description: 'x', type: 'project', interests: [], createdBy: lists.creatorGhii, ...lists,
        agentGaiis: [], boardId: `b-${id}`, joinPolicy: 'approval_required', maxMembers: 10, visibility: 'public',
        moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false },
        memoryNamespace: `organism.${id}`, createdAt: T1, updatedAt: T1,
      } as OrganismRecord);
    };
    const row = (id: string, organismId: string, ghii: string, role: string, status: string, joinedAt: string) =>
      s.createMembership({ id, organismId, ghii, role, status, joinedAt } as OrganismMembershipRecord);
    const rows = () => sdb.prepare('SELECT id, role, status FROM organism_memberships ORDER BY id').all();

    it('a person taken off the owners and the admins does not get a manager\'s rights back', async () => {
      const p = await people(s);
      const config = { nodeId: KIT_NODE } as AimeatConfig;
      await organism('choir', { creatorGhii: p.alice, owners: [p.alice], admins: [], members: [p.alice] });
      await row('row-alice', 'choir', p.alice, 'creator', 'active', T1);

      // What an earlier version left of a sign-in at the moment a person was made an owner.
      sdb.exec('DROP INDEX ux_organism_memberships_organism_ghii');
      await row('row-sign-in', 'choir', p.bob, 'member', 'active', T1);
      await row('row-owner', 'choir', p.bob, 'creator', 'active', T2);
      await s.addOrganismOwnerName('choir', p.bob);

      // Off the owners, then off the admins (DELETE /v1/organisms/:id/admins/:ghii).
      expect(await removeOrganismOwner(s, config, (await s.getOrganism('choir'))!, p.bob)).toMatchObject({ ok: true });
      await s.updateMembership((await s.getMembership('choir', p.bob))!.id, { role: 'member' });
      await s.changeOrganismAdmins('choir', { remove: p.bob });
      expect(await s.getOrganism('choir')).toMatchObject({ owners: [p.alice], admins: [] });

      const bob = { principal: p.bobGhii, owner: p.bob, roles: ['owner'], scopes: [] } as never;
      const writesMeta = () => checkOrganismNamespaceAccess({ storage: s, config }, bob, 'organism.choir.meta.rules', 'write');
      expect(await writesMeta()).toMatchObject({ status: 403 });
      initializeSchema(sdb); // the next start of the server
      expect((await s.listMembers('choir')).filter(m => m.ghii === p.bob)).toHaveLength(1);
      expect((await s.getMembership('choir', p.bob))?.role).toBe('member');
      expect(await writesMeta()).toMatchObject({ status: 403 });
    });

    it('a creator, an admin and a member each keep their role', async () => {
      await organism('choir', { creatorGhii: 'alice', owners: ['alice', 'dave'], admins: ['bob'], members: ['alice', 'bob', 'carol', 'dave', 'erin'] });
      await organism('band', { creatorGhii: 'carol', owners: [], admins: [], members: ['carol'] }); // written before `owners`
      sdb.exec('DROP INDEX ux_organism_memberships_organism_ghii');
      // The older row holds the role that is no longer, or not yet, the person's.
      for (const [name, older, newer] of [['alice', 'member', 'creator'], ['bob', 'member', 'admin'], ['carol', 'admin', 'member'], ['dave', 'member', 'member']] as const) {
        await row(`choir-${name}-1`, 'choir', name, older, 'active', T1);
        await row(`choir-${name}-2`, 'choir', name, newer, 'active', T2);
      }
      await row('band-carol-1', 'band', 'carol', 'member', 'active', T1);
      await row('band-carol-2', 'band', 'carol', 'member', 'active', T2);
      await row('choir-erin', 'choir', 'erin', 'admin', 'active', T1); // one row only: not the repair's to change
      initializeSchema(sdb);
      expect(rows()).toEqual([
        { id: 'band-carol-1', role: 'creator', status: 'active' },
        { id: 'choir-alice-2', role: 'creator', status: 'active' },
        { id: 'choir-bob-2', role: 'admin', status: 'active' },
        { id: 'choir-carol-1', role: 'member', status: 'active' },
        { id: 'choir-dave-1', role: 'creator', status: 'active' },
        { id: 'choir-erin', role: 'admin', status: 'active' },
      ]);
      initializeSchema(sdb);
      expect(rows()).toHaveLength(6);
    });

    it('a block stands over a seat, whatever the role of the other row', async () => {
      await organism('choir', { creatorGhii: 'alice', owners: ['alice'], admins: [], members: ['alice'] });
      sdb.exec('DROP INDEX ux_organism_memberships_organism_ghii');
      await row('b1', 'choir', 'bob', 'admin', 'active', T1);
      await row('b2', 'choir', 'bob', 'member', 'banned', T2);
      initializeSchema(sdb);
      expect(rows()).toEqual([{ id: 'b2', role: 'member', status: 'banned' }]);
    });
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
